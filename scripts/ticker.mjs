// Shared live-ticker state: the latest running summary of the active encounter. The GM computes it
// as events arrive (aggregator) and may broadcast it to players; the LiveTicker app renders it.

export const TICK_HOOK = "encounter-chronicle.tick";

let latest = null;
let broadcaster = null;

/** Update the latest running summary and notify any open ticker (local hook). */
export function setTick(summary) {
  latest = summary;
  Hooks.callAll(TICK_HOOK, summary);
}

export function getTick() { return latest; }

/** Chronicle registers how to push a tick to other clients (socket); aggregator calls broadcastTick. */
export function setBroadcaster(fn) { broadcaster = fn; }
export function broadcastTick(summary) { broadcaster?.(summary); }
