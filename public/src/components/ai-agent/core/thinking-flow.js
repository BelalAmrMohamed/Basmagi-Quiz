// =============================================================================
// core/thinking-flow.js
// The ONE thinking block of a turn, as a small state machine over injected DOM helpers (so it runs against a fake
// DOM in tests). Every agent step writes into the same block; a live step ticks the block's label once a second
// (the label's own text only changes when the whole second does) until the step finishes.
//
// state: 0 = no thinking yet in the current step, 1 = live, 2 = finished.
// =============================================================================

export function createThinkingFlow({
  appendThinkingBlock,
  updateThinkingBlock,
  now = () => Date.now(),
  setIntervalFn = (fn, ms) => setInterval(fn, ms),
  clearIntervalFn = (id) => clearInterval(id),
  tickMs = 1000,
}) {
  const flow = { block: null, steps: 0, state: 0, start: 0, timer: null };

  const stopTick = () => {
    if (flow.timer != null) clearIntervalFn(flow.timer);
    flow.timer = null;
  };
  const startTick = () => {
    stopTick();
    // An empty patch re-renders the label from the block's own clock.
    flow.timer = setIntervalFn(() => { if (flow.block && flow.state === 1) updateThinkingBlock(flow.block, {}); }, tickMs);
  };

  return {
    get block() { return flow.block; },
    get steps() { return flow.steps; },
    get state() { return flow.state; },
    get ticking() { return flow.timer != null; },
    /** A new user turn (or an opened / started / branched conversation): the next thinking starts a new block. */
    newTurn() { stopTick(); flow.block = null; flow.steps = 0; flow.state = 0; flow.start = 0; },
    /** The turn's block, created empty when a tool runs before any thinking. */
    ensureBlock(dir) {
      flow.block ??= appendThinkingBlock(undefined, { dir, live: false });
      return flow.block;
    },
    /** Visible answer text ends the block: what follows it goes into a new one, so the order stays right. */
    breakBlock() { stopTick(); flow.block = null; flow.steps = 0; flow.start = 0; },
    /** A new agent step of the same turn: its thinking goes into the SAME block. */
    newStep() { stopTick(); flow.state = 0; },
    begin(text, dir) {
      flow.state = 1;
      flow.start = now();
      if (!flow.block) {
        flow.block = appendThinkingBlock(text, { dir, live: true });
        flow.steps = 1;
      } else {
        updateThinkingBlock(flow.block, { text, step: flow.steps, dir, live: true });
        flow.steps += 1;
      }
      startTick();
    },
    /** Streamed text of the live step. */
    stream(text, dir, live) {
      if (flow.state !== 1 || !flow.block) return;
      updateThinkingBlock(flow.block, { text, step: flow.steps - 1, dir, live });
    },
    finish(dir, text) {
      if (flow.state !== 1 || !flow.block) return;
      updateThinkingBlock(flow.block, {
        ...(typeof text === "string" ? { text, step: flow.steps - 1 } : {}),
        dir, live: false, collapse: true,
        ...(flow.start ? { addDurationMs: now() - flow.start } : {}),
      });
      flow.state = 2;
      flow.start = 0;
      stopTick();
    },
    /** Aligns the block with the answer's direction. */
    align(dir) { if (flow.block) updateThinkingBlock(flow.block, { dir }); },
    dispose() { stopTick(); },
  };
}
