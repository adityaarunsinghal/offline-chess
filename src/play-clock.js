// Each tab observes its own foreground time. performance.timeOrigin puts their monotonic
// readings on the same timeline, independently of subsequent changes to the device's date.
const instant = () => Math.floor(performance.timeOrigin + performance.now());
const CHECKPOINT_MS = 4_000;
const MAX_SAMPLE_MS = CHECKPOINT_MS * 2;

export function createPlayClock({ now = instant, checkpoint }) {
  let watching;
  let timer;
  const pending = new Set();

  function sample() {
    if (watching) {
      const end = Math.floor(now());
      const { gameId, generation, start } = watching;
      // A suspended renderer may wake without a timely lifecycle event. Leave the entire
      // unobserved gap out. The next sample starts here, even when this one was skipped.
      const observedStart = end >= start && end - start <= MAX_SAMPLE_MS ? start : end;
      pending.add({ gameId, generation, start: observedStart, end });
      watching.start = end;
    }
    return [...pending];
  }

  function stop() {
    clearInterval(timer);
    watching = undefined;
  }

  function watch(gameId, generation) {
    if (watching?.gameId === gameId && watching?.generation === generation) return;
    stop();
    if (!gameId) return;
    watching = { gameId, generation, start: Math.floor(now()) };
    timer = setInterval(() => {
      if (globalThis.document?.hidden) stop();
      else checkpoint().catch(() => {}); // The store reports save failures and retains the sample for a retry.
    }, CHECKPOINT_MS);
  }

  return {
    watch, sample, stop,
    get running() { return Boolean(watching); },
    saved(batch) { for (const sample of batch) pending.delete(sample); },
  };
}

// The current game's observed intervals are kept in session metadata, never in a backup.
// Adjacent checkpoints coalesce, so one uninterrupted visit occupies one pair of numbers.
// Measuring their union also handles overlapping windows that reach IndexedDB out of order.
export function includePlayTime(current, samples) {
  const { active, clockGeneration = 0, clockWindows = [] } = current;
  if (!active) return current;
  const applicable = samples.filter(({ gameId, generation }) => gameId === active.id && generation === clockGeneration);
  if (!applicable.length) return current;
  const windows = [...clockWindows, ...applicable.map(({ start, end }) => [start, end])]
    .sort(([a], [b]) => a - b);
  const merged = [];
  let observed = 0;
  for (const [start, end] of windows) {
    const last = merged.at(-1);
    if (last && start <= last[1]) {
      observed += Math.max(0, end - last[1]);
      last[1] = Math.max(end, last[1]);
    } else {
      observed += end - start;
      merged.push([start, end]);
    }
  }
  const previous = clockWindows.reduce((total, [start, end]) => total + end - start, 0);
  const delta = observed - previous;
  if (!delta && active.activeMs !== undefined) return current;
  const timing = active.activeMs === undefined
    ? { activeMs: delta, partialPlayTime: true }
    : { activeMs: Math.min(Number.MAX_SAFE_INTEGER, active.activeMs + delta) };
  merged.forEach(Object.freeze);
  return Object.freeze({ ...current, active: Object.freeze({ ...active, ...timing }), clockWindows: Object.freeze(merged) });
}
