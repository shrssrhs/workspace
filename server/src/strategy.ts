import { get, run } from './db.ts';
import { newId, nowIso } from './ids.ts';
import { findCloudModel, discoverLocal, providerInfo } from './catalog.ts';
import { getCloudProvider, type ModelRequest } from './providers/chat.ts';
import { streamLmStudio, streamOllama } from './providers/local.ts';
import { decryptSecret } from './security.ts';
import type { RunRow } from './runs.ts';
import { modelCostMicros } from './money.ts';

// A model selects a transformation. Its response is never evaluated as code.
export async function strategy(row: RunRow, source: string) {
  const id = row.model_id!,
    seed = findCloudModel(id);
  const signal = AbortSignal.timeout(60000);
  const request: ModelRequest = {
    modelId: id,
    maxOutputTokens: 256,
    messages: [
      {
        role: 'system',
        content:
          'Select one search-query normalization strategy to fix the provided failing test. Return exactly one word: TRIM, TRIM_START, TRIM_END or KEEP.',
      },
      {
        role: 'user',
        content: `${row.instruction}\n${source}\nsearch(["Dune","Emma"],"  Dun  ") expected ["Dune"], got []`,
      },
    ],
  };
  let stream;
  if (seed) {
    const credential = get<{ key_ciphertext: string }>(
      'SELECT key_ciphertext FROM provider_credentials WHERE account_id=? AND provider=?',
      row.account_id,
      seed.provider,
    );
    if (!credential) throw Error('Нет ключа пользователя');
    stream = getCloudProvider(seed.provider)!.stream(request, signal, {
      apiKey: decryptSecret(credential.key_ciphertext),
      baseUrl: providerInfo(seed.provider)!.baseUrl,
    });
  } else {
    const model = (await discoverLocal(signal)).flatMap((r) => r.models).find((m) => m.id === id);
    if (!model) throw Error('Локальная модель недоступна');
    stream = (model.provider === 'lmstudio' ? streamLmStudio : streamOllama)(model.label, request, signal);
  }
  let text = '',
    usage;
  for await (const e of stream) {
    if (e.type === 'text_delta') text += e.delta;
    if (e.type === 'error') throw Error('Не удалось получить решение модели: ' + e.code);
    if (e.type === 'usage') usage = e;
    if (
      get<{ cancel_requested: number }>('SELECT cancel_requested FROM runs WHERE id=?', row.id)?.cancel_requested
    )
      break;
  }
  if (seed) {
    const p = seed.pricing,
      known = usage && p.inputPerMillionMicros !== null && p.outputPerMillionMicros !== null;
    const amount = known
      ? modelCostMicros(usage!, {
          inputPerMillionMicros: p.inputPerMillionMicros!,
          outputPerMillionMicros: p.outputPerMillionMicros!,
        }) + (p.requestMicros ?? 0)
      : 0;
    const now = nowIso();
    run(
      `INSERT INTO usage_entries(id,account_id,run_id,category,source,description,amount_micros,status,billable,model_id,provider,occurred_at,created_at) VALUES(?,?,?,'model_byok',?,?,?, ?,0,?,?,?,?)`,
      newId('use'),
      row.account_id,
      row.id,
      seed.provider,
      seed.label + ' · BYOK',
      amount,
      known ? 'reference' : 'reference_price_unknown',
      id,
      seed.provider,
      now,
      now,
    );
  }
  const choices = {
    TRIM: 'query.trim()',
    TRIM_START: 'query.trimStart()',
    TRIM_END: 'query.trimEnd()',
    KEEP: 'query',
  };
  const key = text.trim().toUpperCase();
  if (!Object.hasOwn(choices, key))
    throw Error('Модель не выбрала допустимое преобразование. Изменение не применено.');
  return choices[key as keyof typeof choices];
}
