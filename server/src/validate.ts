import type { ZodType } from 'zod';
import { ApiError } from './errors.ts';

export function parseBody<T>(schema: ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data);
  if (!result.success) {
    const issue = result.error.issues[0];
    const path = issue?.path?.join('.') || 'body';
    throw new ApiError(400, 'validation_error', `Некорректные данные (${path}): ${issue?.message ?? 'ошибка формата'}`);
  }
  return result.data;
}

export function intParam(value: unknown, fallback: number, min: number, max: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}
