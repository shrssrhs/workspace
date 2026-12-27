export class ApiError extends Error {
  statusCode: number;
  code: string;
  details?: Record<string, unknown>;

  constructor(statusCode: number, code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'ApiError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export function errorBody(err: unknown): { statusCode: number; body: { error: string; message: string; details?: Record<string, unknown> } } {
  if (err instanceof ApiError) {
    return {
      statusCode: err.statusCode,
      body: { error: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) },
    };
  }
  const statusCode =
    typeof err === 'object' && err !== null && 'statusCode' in err && typeof (err as any).statusCode === 'number'
      ? Math.min(599, Math.max(400, (err as any).statusCode))
      : 500;
  const message =
    statusCode >= 500
      ? 'Внутренняя ошибка сервера. Подробности записаны в журнал.'
      : err instanceof Error
        ? err.message
        : 'Ошибка запроса';
  return { statusCode, body: { error: statusCode >= 500 ? 'internal_error' : 'bad_request', message } };
}
