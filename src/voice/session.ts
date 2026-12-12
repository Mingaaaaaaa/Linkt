/**
 * 创建一次识别的 Promise。
 *
 * 引擎约定「Promise 总会 settle」，但交互层可能是先 cancel（reject）再 await，
 * 或直接把 Promise 丢掉（用户切走了）。挂一个空 catch 可以避免浏览器控制台 /
 * Node 报 Unhandled rejection 噪音；对调用方抛出 / 捕获的行为没有影响。
 */
export const settlePromise = <T>(
  executor: (
    resolve: (value: T) => void,
    reject: (reason: unknown) => void,
  ) => void,
): Promise<T> => {
  const promise = new Promise<T>(executor);
  promise.catch(() => undefined);
  return promise;
};
