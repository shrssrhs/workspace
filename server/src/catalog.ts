import { config } from './config.ts';
import {request} from './providers/transport.ts'
import type {
  LocalRuntimeStatus,
  ModelCapabilities,
  ModelDescriptor,
  ModelPricing,
} from '../../shared/types.ts';

export const CATALOG_UPDATED_AT = '2025-06-10';
export const CATALOG_SOURCE = 'Каталог workspace, требуется сверка с прайсом провайдера';

export interface CloudModelSeed {
  id: string;
  provider: 'openai' | 'anthropic' | 'openrouter';
  providerLabel: string;
  family: string;
  label: string;
  description: string;
  capabilities: ModelCapabilities;
  pricing: { inputPerMillionMicros: number | null; outputPerMillionMicros: number | null };
}

const seeds: CloudModelSeed[] = [
  {
    id: 'openrouter/free',
    provider: 'openrouter',
    providerLabel: 'OpenRouter',
    family: 'Free Router',
    label: 'OpenRouter Free',
    description: 'OpenRouter выбирает доступную бесплатную модель для каждого запроса. Действуют лимиты провайдера.',
    capabilities: { vision: false, tools: false, streaming: true, contextWindow: null, maxOutputTokens: 2048 },
    pricing: { inputPerMillionMicros: 0, outputPerMillionMicros: 0 },
  },
  {
    id: 'gpt-4.1-mini',
    provider: 'openai',
    providerLabel: 'OpenAI',
    family: 'GPT-4.1',
    label: 'GPT-4.1 mini',
    description: 'Быстрая модель для повседневных задач и кода.',
    capabilities: { vision: true, tools: true, streaming: true, contextWindow: 1_047_576, maxOutputTokens: 32768 },
    pricing: { inputPerMillionMicros: 400_000, outputPerMillionMicros: 1_600_000 },
  },
  {
    id: 'gpt-4.1',
    provider: 'openai',
    providerLabel: 'OpenAI',
    family: 'GPT-4.1',
    label: 'GPT-4.1',
    description: 'Старшая модель семейства для сложных задач.',
    capabilities: { vision: true, tools: true, streaming: true, contextWindow: 1_047_576, maxOutputTokens: 32768 },
    pricing: { inputPerMillionMicros: 2_000_000, outputPerMillionMicros: 8_000_000 },
  },
  {
    id: 'claude-sonnet-4-20250514',
    provider: 'anthropic',
    providerLabel: 'Anthropic',
    family: 'Claude 4',
    label: 'Claude Sonnet 4',
    description: 'Сильная модель для кода, анализа и длинного контекста.',
    capabilities: { vision: true, tools: true, streaming: true, contextWindow: 200_000, maxOutputTokens: 8192 },
    pricing: { inputPerMillionMicros: 3_000_000, outputPerMillionMicros: 15_000_000 },
  },
  {
    id: 'claude-3-5-haiku-20241022',
    provider: 'anthropic',
    providerLabel: 'Anthropic',
    family: 'Claude 3.5',
    label: 'Claude 3.5 Haiku',
    description: 'Компактная и быстрая модель Anthropic.',
    capabilities: { vision: true, tools: true, streaming: true, contextWindow: 200_000, maxOutputTokens: 8192 },
    pricing: { inputPerMillionMicros: 800_000, outputPerMillionMicros: 4_000_000 },
  },
  {
    id: 'openai/gpt-4.1-mini',
    provider: 'openrouter',
    providerLabel: 'OpenRouter',
    family: 'GPT-4.1',
    label: 'GPT-4.1 mini через OpenRouter',
    description: 'Тот же GPT-4.1 mini, доступ через агрегатор OpenRouter.',
    capabilities: { vision: true, tools: true, streaming: true, contextWindow: 1_047_576, maxOutputTokens: 32768 },
    pricing: { inputPerMillionMicros: 400_000, outputPerMillionMicros: 1_600_000 },
  },
  {
    id: 'meta-llama/llama-3.3-70b-instruct',
    provider: 'openrouter',
    providerLabel: 'OpenRouter',
    family: 'Llama 3.3',
    label: 'Llama 3.3 70B Instruct',
    description: 'Открытая модель через OpenRouter; без анализа изображений.',
    capabilities: { vision: false, tools: true, streaming: true, contextWindow: 131_072, maxOutputTokens: 4096 },
    pricing: { inputPerMillionMicros: 590_000, outputPerMillionMicros: 790_000 },
  },
  {
    id: 'mistralai/mistral-small-3.2-24b-instruct',
    provider: 'openrouter',
    providerLabel: 'OpenRouter',
    family: 'Mistral Small',
    label: 'Mistral Small 3.2 24B',
    description: 'Компактная мультимодальная модель Mistral через OpenRouter.',
    capabilities: { vision: true, tools: false, streaming: true, contextWindow: 128_000, maxOutputTokens: 4096 },
    pricing: { inputPerMillionMicros: 75_000, outputPerMillionMicros: 200_000 },
  },
];

export const CLOUD_MODELS = seeds.filter((m) => !config.openrouterOnly || m.provider === 'openrouter');

const providers = [
  {
    id: 'openai',
    label: 'OpenAI',
    envKey: 'OPENAI_API_KEY',
    baseUrl: config.openaiBaseUrl,
    serverKey: config.openaiKey,
  },
  {
    id: 'anthropic',
    label: 'Anthropic',
    envKey: 'ANTHROPIC_API_KEY',
    baseUrl: config.anthropicBaseUrl,
    serverKey: config.anthropicKey,
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    envKey: 'OPENROUTER_API_KEY',
    baseUrl: config.openrouterBaseUrl,
    serverKey: config.openrouterKey,
  },
] as const;

export const PROVIDERS = providers.filter((p) => !config.openrouterOnly || p.id === 'openrouter');

export function providerInfo(id: string) {
  return PROVIDERS.find((p) => p.id === id);
}

export function cloudModelPricing(seed: CloudModelSeed): ModelPricing {
  return {
    inputPerMillionMicros: seed.pricing.inputPerMillionMicros,
    outputPerMillionMicros: seed.pricing.outputPerMillionMicros,
    source: seed.provider === 'openrouter' ? 'https://openrouter.ai/api/v1/models' : CATALOG_SOURCE,
    updatedAt: seed.provider === 'openrouter' ? '2026-12-27' : CATALOG_UPDATED_AT,
    note:
      seed.pricing.inputPerMillionMicros === null
        ? 'Провайдер не передал подтверждённую цену'
        : 'Цена справочная; перед оплатой сверьте с провайдером',
  };
}

export function cloudModelDescriptor(
  seed: CloudModelSeed,
  opts: { keyConfigured: boolean; hasBalance: boolean },
): ModelDescriptor {
  const available = opts.keyConfigured || opts.hasBalance;
  return {
    id: seed.id,
    provider: seed.provider,
    providerLabel: seed.providerLabel,
    family: seed.family,
    label: seed.label,
    source: 'cloud',
    available,
    availabilityNote: opts.keyConfigured
      ? 'Оплата вашим ключом провайдера'
      : opts.hasBalance
        ? 'Оплата с баланса workspace'
        : 'Нужен ключ провайдера или баланс workspace',
    keyConfigured: opts.keyConfigured,
    capabilities: seed.capabilities,
    pricing: cloudModelPricing(seed),
    description: seed.description,
  };
}

export function findCloudModel(id: string): CloudModelSeed | undefined {
  return CLOUD_MODELS.find((m) => m.id === id);
}

// ---------- Локальные рантаймы ----------

async function fetchJson(url: string, signal?: AbortSignal, timeoutMs = 1500): Promise<any> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const onAbort = () => ctrl.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const res = await request(url, { signal: ctrl.signal, headers: { accept: 'application/json' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

function localPricing(runtime: 'lmstudio' | 'ollama'): ModelPricing {
  return {
    inputPerMillionMicros: 0,
    outputPerMillionMicros: 0,
    source: runtime === 'lmstudio' ? 'LM Studio · собственное оборудование' : 'Ollama · собственное оборудование',
    updatedAt: new Date().toISOString().slice(0, 10),
    note: 'Модель локальная; вычисления оплачиваются отдельно только на арендованной машине',
  };
}

function guessVision(id: string): boolean {
  return /(llava|vision|[-_]vl\b|gemma3|minicpm-v|moondream|pixtral)/i.test(id);
}

export async function discoverLmStudio(signal?: AbortSignal): Promise<LocalRuntimeStatus> {
  const checkedAt = new Date().toISOString();
  const base = config.lmstudioBaseUrl;
  try {
    let raw: any;
    let viaV0 = true;
    try {
      raw = await fetchJson(`${base.replace(/\/v1$/, '')}/api/v0/models`, signal);
    } catch {
      viaV0 = false;
      raw = await fetchJson(`${base}/models`, signal);
    }
    const list: any[] = Array.isArray(raw?.data) ? raw.data : [];
    const models: ModelDescriptor[] = list
      .filter((m) => !m.type || m.type === 'llm' || m.type === 'vlm')
      .map((m) => {
        const id = String(m.id);
        const context = typeof m.max_context_length === 'number' ? m.max_context_length : null;
        const isVlm = m.type === 'vlm';
        return {
          id: `lmstudio:${id}`,
          provider: 'lmstudio',
          providerLabel: 'LM Studio',
          family: m.arch || m.publisher || 'Локальная модель',
          label: id,
          source: 'local' as const,
          available: true,
          availabilityNote: m.state === 'loaded' ? 'Загружена в память' : 'Будет загружена при первом запросе',
          capabilities: {
            vision: isVlm || guessVision(id),
            tools: false,
            streaming: true,
            contextWindow: context,
            maxOutputTokens: null,
          },
          pricing: localPricing('lmstudio'),
          local: {
            runtime: 'lmstudio' as const,
            format: m.format || (viaV0 ? undefined : 'GGUF'),
            quantization: m.quantization || undefined,
            sizeBytes: null,
            loaded: m.state ? m.state === 'loaded' : null,
            memoryBytes: null,
            estimatedFit: 'unknown' as const,
          },
        };
      });
    return {
      runtime: 'lmstudio',
      label: 'LM Studio',
      status: 'online',
      endpoint: base,
      lastCheckedAt: checkedAt,
      models,
    };
  } catch (err) {
    return {
      runtime: 'lmstudio',
      label: 'LM Studio',
      status: 'offline',
      endpoint: base,
      lastCheckedAt: checkedAt,
      error: err instanceof Error ? err.message : 'нет соединения',
      models: [],
    };
  }
}

export async function discoverOllama(signal?: AbortSignal): Promise<LocalRuntimeStatus> {
  const checkedAt = new Date().toISOString();
  const base = config.ollamaBaseUrl;
  try {
    const [tags, ps] = await Promise.all([
      fetchJson(`${base}/api/tags`, signal),
      fetchJson(`${base}/api/ps`, signal).catch(() => ({ models: [] })),
    ]);
    const loadedNames = new Set<string>((ps?.models ?? []).map((m: any) => String(m.name)));
    const models: ModelDescriptor[] = (tags?.models ?? []).map((m: any) => {
      const id = String(m.name);
      const details = m.details ?? {};
      return {
        id: `ollama:${id}`,
        provider: 'ollama',
        providerLabel: 'Ollama',
        family: details.family || 'Локальная модель',
        label: id,
        source: 'local' as const,
        available: true,
        availabilityNote: loadedNames.has(id) ? 'Загружена в память' : 'Будет загружена при первом запросе',
        capabilities: {
          vision: guessVision(id),
          tools: /(qwen|llama3\.[13]|mistral|firefunction|command-r)/i.test(id),
          streaming: true,
          contextWindow: null,
          maxOutputTokens: null,
        },
        pricing: localPricing('ollama'),
        local: {
          runtime: 'ollama' as const,
          format: details.format || undefined,
          quantization: details.quantization_level || undefined,
          sizeBytes: typeof m.size === 'number' ? m.size : null,
          loaded: loadedNames.has(id),
          memoryBytes: typeof ps?.models?.find((p: any) => p.name === id)?.size_vram === 'number'
            ? ps.models.find((p: any) => p.name === id).size_vram
            : null,
          estimatedFit: 'unknown' as const,
        },
      };
    });
    return { runtime: 'ollama', label: 'Ollama', status: 'online', endpoint: base, lastCheckedAt: checkedAt, models };
  } catch (err) {
    return {
      runtime: 'ollama',
      label: 'Ollama',
      status: 'offline',
      endpoint: base,
      lastCheckedAt: checkedAt,
      error: err instanceof Error ? err.message : 'нет соединения',
      models: [],
    };
  }
}

export async function discoverLocal(signal?: AbortSignal): Promise<LocalRuntimeStatus[]> {
  if (config.openrouterOnly) return [];
  return Promise.all([discoverLmStudio(signal), discoverOllama(signal)]);
}
