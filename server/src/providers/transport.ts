import { config } from '../config.ts';

// In adapter mode the network branch is unreachable, even for a missing fixture.
export function request(url: string, init?: RequestInit): Promise<Response> {
  if (!config.testAdapters) {
    if (config.openrouterOnly && !['https://openrouter.ai/api/v1/models', 'https://openrouter.ai/api/v1/key', 'https://openrouter.ai/api/v1/chat/completions'].includes(url))
      throw Error('Only OpenRouter is enabled');
    return fetch(url, { ...init, redirect: 'error' });
  }
  return fixture(url, init);
}
async function fixture(url: string, init?: RequestInit) {
  const path = new URL(url).pathname;
  const body = JSON.parse(String(init?.body ?? '{}'));
  if (config.isTest && path.endsWith('/key')) {
    return new Headers(init?.headers).get('authorization') === 'Bearer fixture-router-key'
      ? Response.json({data:{label:'fixture'}})
      : new Response(null, {status:401});
  }
  if (path.endsWith('/api/v0/models'))
    return Response.json({
      data: [{ id: 'test-lm', type: 'llm', state: 'not-loaded', max_context_length: 4096 }],
    });
  if (path.endsWith('/api/tags'))
    return Response.json({ models: [{ name: 'test-ollama', details: { family: 'fixture' } }] });
  if (path.endsWith('/api/ps')) return Response.json({ models: [] });
  if (path.endsWith('/models')) return new Response(null, { status: 403 });
  if (config.isTest && (body.model === 'gpt-4.1-mini' ||
      (body.model === 'openrouter/free' && new Headers(init?.headers).get('authorization') === 'Bearer fixture-router-key')) &&
      path.endsWith('/chat/completions')) {
    if (body.tools?.[0]?.type==='openrouter:web_search' && body.tools[1]?.type==='openrouter:web_fetch' && body.max_tool_calls===4) {
      return new Response('data: {"choices":[{"delta":{"content":"Fixture research","annotations":[{"url_citation":{"url":"https://example.org/source"}}]}}]}\n\ndata: [DONE]\n\n');
    }
    return new Response(
      'data: {"choices":[{"delta":{"content":"Test transport"}}]}\n\ndata: {"usage":{"prompt_tokens":20,"completion_tokens":5},"choices":[]}\n\ndata: [DONE]\n\n',
    );
  }
  if (config.isTest && body.model === 'claude-sonnet-4-20250514' && path.endsWith('/messages')) {
    const events = [
      { type: 'message_start', message: { usage: { input_tokens: 20 } } },
      { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Test transport' } },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 5 } },
      { type: 'message_stop' },
    ];
    return new Response(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''));
  }
  if (!['test-lm', 'test-ollama'].includes(body.model)) return new Response(null, { status: 503 });
  const guided = body.messages?.[0]?.role === 'system';
  const text = guided
    ? 'TRIM'
    : `**Тестовый адаптер ${body.model}** · без инференса.\n\nПроверка потока, не ответ LLM.`;
  const ollama = path.endsWith('/api/chat');
  if (!ollama && !path.endsWith('/chat/completions')) return new Response(null, { status: 404 });
  const chunks = (text.match(/[\s\S]{1,6}/gu) ?? []).map((content) =>
    ollama
      ? JSON.stringify({ message: { content } }) + '\n'
      : `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`,
  );
  chunks.push(ollama ? '{"done":true}\n' : 'data: [DONE]\n\n');
  return new Response(
    new ReadableStream({
      async pull(controller) {
        if (init?.signal?.aborted || !chunks.length) {
          controller.close();
          return;
        }
        if (!guided) await new Promise((resolve) => setTimeout(resolve, 45));
        controller.enqueue(new TextEncoder().encode(chunks.shift()));
      },
    }),
  );
}
