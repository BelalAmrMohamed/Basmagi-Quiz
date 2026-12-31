// UI toasts and info dialogs leave multi-second timers behind, and node waits for them before the test file can exit.
// Unref anything longer than a second (no test waits that long).
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...args) => {
  const timer = realSetTimeout(fn, ms, ...args);
  if (ms > 1000) timer.unref?.();
  return timer;
};
