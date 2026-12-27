import { config } from '../config.ts';
import {request} from './transport.ts'
import { redactSecrets } from '../security.ts';
import type { ModelEvent, ModelRequest, ContentPart } from './chat.ts';

/**
 * Локальные рантаймы: LM Studio (OpenAI-совместимый /chat/completions) и Ollama (/api/chat).
 * Никаких фиктивных ответов: если рантайм недоступен или модель не найдена — возвращаем ошибку.
 */

function toLmStudioMessages(messages: ModelRequest['messages']) {
  return messages.map((m) => ({
    role: m.role,
    content:
      typeof m.content === 'string'
        ? m.content
        : m.content.map((p: ContentPart) =>
            p.type === 'text'
              ? { type: 'text', text: p.text }
              : { type: 'image_url', image_url: { url: `data:${p.mediaType};base64,${p.dataBase64}` } },
          ),
  }));
}

async function* readSseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let data: string[] = [];
  const flush = function* (): Generator<string> {
    if (data.length) {
      yield data.join('\n');
      data = [];
    }
  };
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx).replace(/\r$/, '');
        buffer = buffer.slice(idx + 1);
        if (line === '') yield* flush();
        else if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
      }
    }
    if (buffer.trim().startsWith('data:')) data.push(buffer.trim().slice(5).trimStart());
    yield* flush();
  } finally {
    try {
      await reader.cancel();
    } catch {
      // ignore
    }
  }
}

export async function* streamLmStudio(
  modelName: string,
  input: ModelRequest,
  signal: AbortSignal,
): AsyncGenerator<ModelEvent> {
  const url = `${config.lmstudioBaseUrl}/chat/completions`;
  let res: Response;
  try {
    res = await request(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer lm-studio' },
      body: JSON.stringify({
        model: modelName,
        messages: toLmStudioMessages(input.messages),
        stream: true,
        stream_options: { include_usage: true },
        ...(input.maxOutputTokens ? { max_tokens: input.maxOutputTokens } : {}),
      }),
      signal,
    });
  } catch (err) {
    if (signal.aborted) return;
    yield {
      type: 'error',
      code: 'local_unreachable',
      message: `LM Studio недоступен по адресу ${config.lmstudioBaseUrl}. Запустите LM Studio с локальным сервером. ${err instanceof Error ? redactSecrets(err.message) : ''}`.trim(),
      retryable: true,
    };
    return;
  }
  if (!res.ok || !res.body) {
    const detail = redactSecrets(await res.text().catch(() => '')).slice(0, 240);
    yield {
      type: 'error',
      code: res.status === 404 ? 'model_not_found' : 'local_error',
      message: `LM Studio ответил ошибкой ${res.status}. ${detail}`.trim(),
      retryable: res.status >= 500,
    };
    return;
  }
  let inputTokens = 0;
  let outputTokens = 0;
  let finishReason: string | null = null;
  try {
    for await (const raw of readSseData(res.body)) {
      if (raw === '[DONE]') break;
      let parsed: any;
      try {
        parsed = JSON.parse(raw);
      } catch {
        continue;
      }
      const delta = parsed.choices?.[0]?.delta?.content;
      if (typeof delta === 'string' && delta) yield { type: 'text_delta', delta };
      if (parsed.choices?.[0]?.finish_reason) finishReason = String(parsed.choices[0].finish_reason);
      if (parsed.usage) {
        inputTokens = Number(parsed.usage.prompt_tokens ?? 0);
        outputTokens = Number(parsed.usage.completion_tokens ?? 0);
      }
    }
  } catch (err) {
    if (!signal.aborted) {
      yield { type: 'error', code: 'stream_error', message: `LM Studio: поток прерван. ${err instanceof Error ? redactSecrets(err.message) : ''}`.trim(), retryable: true };
    }
    return;
  }
  if (signal.aborted) return;
  if (inputTokens || outputTokens) yield { type: 'usage', inputTokens, outputTokens };
  yield { type: 'done', finishReason };
}

export async function* streamOllama(
  modelName: string,
  input: ModelRequest,
  signal: AbortSignal,
): AsyncGenerator<ModelEvent> {
  const url = `${config.ollamaBaseUrl}/api/chat`;
  const messages = input.messages.map((m) => {
    if (typeof m.content === 'string') return { role: m.role, content: m.content };
    const texts: string[] = [];
    const images: string[] = [];
    for (const p of m.content) {
      if (p.type === 'text') texts.push(p.text);
      else images.push(p.dataBase64);
    }
    return { role: m.role, content: texts.join('\n'), ...(images.length ? { images } : {}) };
  });
  let res: Response;
  try {
    res = await request(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: modelName,
        messages,
        stream: true,
        ...(input.maxOutputTokens ? { options: { num_predict: input.maxOutputTokens } } : {}),
      }),
      signal,
    });
  } catch (err) {
    if (signal.aborted) return;
    yield {
      type: 'error',
      code: 'local_unreachable',
      message: `Ollama недоступна по адресу ${config.ollamaBaseUrl}. Запустите «ollama serve». ${err instanceof Error ? redactSecrets(err.message) : ''}`.trim(),
      retryable: true,
    };
    return;
  }
  if (!res.ok || !res.body) {
    const detail = redactSecrets(await res.text().catch(() => '')).slice(0, 240);
    yield {
      type: 'error',
      code: res.status === 404 ? 'model_not_found' : 'local_error',
      message: `Ollama ответила ошибкой ${res.status}. ${detail}`.trim(),
      retryable: res.status >= 500,
    };
    return;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let inputTokens = 0;
  let outputTokens = 0;
  let finishReason: string | null = null;
  let errored = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (!line) continue;
        let parsed: any;
        try {
          parsed = JSON.parse(line);
        } catch {
          continue;
        }
        if (parsed.error) {
          errored = true;
          yield { type: 'error', code: 'local_error', message: `Ollama: ${redactSecrets(String(parsed.error))}` };
          break;
        }
        const delta = parsed.message?.content;
        if (typeof delta === 'string' && delta) yield { type: 'text_delta', delta };
        if (parsed.done) {
          inputTokens = Number(parsed.prompt_eval_count ?? 0);
          outputTokens = Number(parsed.eval_count ?? 0);
          finishReason = parsed.done_reason ? String(parsed.done_reason) : 'stop';
        }
      }
      if (errored) break;
    }
  } catch (err) {
    if (!signal.aborted) {
      yield { type: 'error', code: 'stream_error', message: `Ollama: поток прерван. ${err instanceof Error ? redactSecrets(err.message) : ''}`.trim(), retryable: true };
    }
    return;
  } finally {
    try {
      await reader.cancel();
    } catch {
      // ignore
    }
  }
  if (signal.aborted || errored) return;
  if (inputTokens || outputTokens) yield { type: 'usage', inputTokens, outputTokens };
  yield { type: 'done', finishReason };
}

/** Встроенный демо-ответчик. Детерминированный, без сети; честно помечен как не языковая модель. */
export async function* streamBuiltinDemo(
  input: ModelRequest,
  signal: AbortSignal,
  stepMs: number,
): AsyncGenerator<ModelEvent> {
  const lastUser = [...input.messages].reverse().find((m) => m.role === 'user');
  const text =
    typeof lastUser?.content === 'string'
      ? lastUser.content
      : (lastUser?.content ?? []).filter((p): p is { type: 'text'; text: string } => p.type === 'text').map((p) => p.text).join('\n');
  const isRu = /[А-Яа-яЁё]/.test(text);
  const wantsCode = /(код|code|javascript|js|пример|example)/i.test(text);
  const lines: string[] = isRu
    ? [
        '**Демо-ответ встроенного ответчика workspace**',
        '',
        '> Это не языковая модель и не ответ LLM: текст собран по шаблону, чтобы проверить потоковый вывод, Markdown, формулы и подсветку кода без ключей и оплаты.',
        '',
        'Что уже работает в чате:',
        '',
        '- потоковый вывод и кнопка остановки;',
        '- ветвление при редактировании и повторе;',
        '- сравнение одного запроса в 2–3 колонки;',
        '- хранение черновика и вложений в пределах возможностей модели.',
        '',
        '| Режим | Кто отвечает | Стоимость |',
        '| --- | --- | --- |',
        '| Демо | встроенный ответчик | $0,00 |',
        '| Облако | OpenAI / Anthropic / OpenRouter | по прайсу провайдера |',
        '| Локально | LM Studio / Ollama | $0,00 на своём ПК |',
        '',
        'Формула стоимости запроса к облачной модели:',
        '',
        '$$C = \\frac{t_{\\text{in}}}{10^6}\\cdot p_{\\text{in}} + \\frac{t_{\\text{out}}}{10^6}\\cdot p_{\\text{out}}$$',
        '',
        ...(wantsCode
          ? [
              'Пример на JavaScript с подсветкой:',
              '',
              '```js',
              'export function estimateCostMicros(inputTokens, outputTokens, priceIn, priceOut) {',
              '  return Math.round((inputTokens * priceIn + outputTokens * priceOut) / 1_000_000);',
              '}',
              '```',
              '',
            ]
          : []),
        `Ваш запрос: «${text.slice(0, 120).replace(/\s+/g, ' ')}».`,
      ]
    : [
        '**Built-in demo responder of workspace**',
        '',
        '> This is not a language model or an LLM reply: the text is assembled from a template to exercise streaming, Markdown, math and code highlighting without keys or payment.',
        '',
        'What works in chat:',
        '',
        '- streaming output and stop button;',
        '- branching on edit and retry;',
        '- comparing one prompt across 2–3 columns;',
        '- drafts and image attachments within model capabilities.',
        '',
        '| Mode | Who answers | Cost |',
        '| --- | --- | --- |',
        '| Demo | built-in responder | $0.00 |',
        '| Cloud | OpenAI / Anthropic / OpenRouter | provider price |',
        '| Local | LM Studio / Ollama | $0.00 on your own PC |',
        '',
        'Request cost formula:',
        '',
        '$$C = \\frac{t_{\\text{in}}}{10^6}\\cdot p_{\\text{in}} + \\frac{t_{\\text{out}}}{10^6}\\cdot p_{\\text{out}}$$',
        '',
        '```js',
        "export const micros = (usd) => Math.round(usd * 1_000_000);",
        'console.log(micros(0.04)); // 40000',
        '```',
        '',
        `Your prompt: “${text.slice(0, 120).replace(/\s+/g, ' ')}”.`,
      ];
  const chunks = lines.join('\n').match(/[\s\S]{1,22}/gu) ?? [];
  const delay = Math.max(4, Math.min(stepMs / 3, 40));
  for (const chunk of chunks) {
    if (signal.aborted) return;
    await new Promise((r) => setTimeout(r, delay));
    if (signal.aborted) return;
    yield { type: 'text_delta', delta: chunk };
  }
  const outputText = lines.join('\n');
  yield { type: 'usage', inputTokens: Math.ceil(text.length / 3) + 16, outputTokens: Math.ceil(outputText.length / 3) };
  yield { type: 'done', finishReason: 'stop' };
}
