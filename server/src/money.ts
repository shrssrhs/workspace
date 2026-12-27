export const MICROS = 1_000_000;

/** Строка/число долларов → целые микро-доллары. Без float-арифметики для денег. */
export function dollarsToMicros(value: string | number): number {
  const s = typeof value === 'number' ? value.toFixed(6) : value.trim().replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(s)) throw new Error('Некорректная сумма');
  const [whole, frac = ''] = s.split('.');
  const micros = (frac + '000000').slice(0, 6);
  // седьмой знак округляем вверх
  const rest = frac.slice(6);
  let result = BigInt(whole) * BigInt(MICROS) + BigInt(micros);
  if (rest && Number(rest[0]) >= 5) result += 1n;
  if (result > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Сумма слишком велика');
  return Number(result);
}

export function microsToDollarNumber(micros: number): number {
  return micros / MICROS;
}

export function formatMicrosUsd(micros: number, locale: 'ru' | 'en' = 'ru'): string {
  return new Intl.NumberFormat(locale === 'ru' ? 'ru-RU' : 'en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(micros / MICROS);
}

/** Точная строка без округления (для CSV и логов): 0.013333 */
export function microsToExactUsd(micros: number): string {
  const sign = micros < 0 ? '-' : '';
  const abs = Math.abs(micros);
  const whole = Math.floor(abs / MICROS);
  const frac = String(abs % MICROS).padStart(6, '0');
  return `${sign}${whole}.${frac}`;
}

/** Стоимость вычислений за фактическое время: rate за минуту, округление до микро-доллара. */
export function computeCostMicros(elapsedMs: number, ratePerMinuteMicros: number): number {
  if (elapsedMs <= 0 || ratePerMinuteMicros <= 0) return 0;
  return Math.round((elapsedMs * ratePerMinuteMicros) / 60_000);
}

export interface TokenPricing {
  inputPerMillionMicros: number;
  outputPerMillionMicros: number;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
}

export function modelCostMicros(usage: TokenUsage, pricing: TokenPricing): number {
  const inCost = (usage.inputTokens * pricing.inputPerMillionMicros) / 1_000_000;
  const outCost = (usage.outputTokens * pricing.outputPerMillionMicros) / 1_000_000;
  return Math.round(inCost + outCost);
}

export function clampInt(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(value)));
}
