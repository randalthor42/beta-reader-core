/**
 * Runs at most `limit` tasks at once; the rest wait in order. A task queued
 * with `{ first: true }` takes the next free slot ahead of the waiting ones
 * (the two-pass strategy uses it so the sequential extraction chain, which
 * every later review waits on, never queues behind reviews).
 *
 * @param {number} limit
 * @returns {<T>(task: () => Promise<T>|T, how?: {first?: boolean}) => Promise<T>}
 */
export function createLimiter(limit) {
  let active = 0;
  const queue = [];
  const next = () => {
    if (active >= limit || !queue.length) return;
    active += 1;
    const { task, resolve, reject } = queue.shift();
    Promise.resolve().then(task).then(resolve, reject).finally(() => {
      active -= 1;
      next();
    });
  };
  return (task, { first = false } = {}) => new Promise((resolve, reject) => {
    queue[first ? 'unshift' : 'push']({ task, resolve, reject });
    next();
  });
}
