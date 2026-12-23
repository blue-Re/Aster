/**
 * 运行中的"等待用户输入"注册表：审批（approval）与提问（question）。
 * 运行（SSE 请求）挂起等待，用户通过 REST 接口提交决定后唤醒。
 */
type Waiter = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  cleanup: () => void;
};

const waiters = new Map<string, Waiter>();

function abortError(): Error {
  const error = new Error('已取消');
  error.name = 'AbortError';
  return error;
}

export function waitForInteraction<T>(key: string, signal?: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const onAbort = (): void => {
      waiters.delete(key);
      reject(abortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    waiters.set(key, {
      resolve: (value) => {
        signal?.removeEventListener('abort', onAbort);
        resolve(value as T);
      },
      reject: (error) => {
        signal?.removeEventListener('abort', onAbort);
        reject(error);
      },
      cleanup: () => signal?.removeEventListener('abort', onAbort),
    });
  });
}

/** 用户提交了审批 / 回答后调用；返回 false 表示没有等待中的交互 */
export function resolveInteraction(key: string, value: unknown): boolean {
  const waiter = waiters.get(key);
  if (!waiter) return false;
  waiters.delete(key);
  waiter.cleanup();
  waiter.resolve(value);
  return true;
}

export function hasPendingInteraction(key: string): boolean {
  return waiters.has(key);
}
