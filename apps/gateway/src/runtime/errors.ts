/** 带 HTTP 状态码的业务错误 */
export class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

export type ProviderErrorCategory =
  | 'network'
  | 'timeout'
  | 'auth'
  | 'not_found'
  | 'rate_limit'
  | 'server'
  | 'invalid_request'
  | 'context_length'
  | 'protocol'
  | 'cancelled';

export type ProviderErrorMeta = {
  category?: ProviderErrorCategory;
  code?: string;
  retryAfterMs?: number;
};

/** 模型服务调用错误：保留原始状态，同时给出可展示、可统计的稳定分类。 */
export class ProviderError extends Error {
  public readonly category: ProviderErrorCategory;
  public readonly code: string | null;
  public readonly retryAfterMs: number | null;

  constructor(
    message: string,
    public readonly status?: number,
    public readonly retryable = false,
    meta: ProviderErrorMeta = {},
  ) {
    super(message);
    this.name = 'ProviderError';
    this.category = meta.category ?? (retryable ? 'server' : 'invalid_request');
    this.code = meta.code ?? null;
    this.retryAfterMs = meta.retryAfterMs ?? null;
  }
}

export function isAbortError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return error.name === 'AbortError' || error.name === 'TimeoutError';
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
