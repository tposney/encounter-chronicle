// Shared live-ticker state: the latest running summary of the viewed combat's encounter. The active
// GM computes it as events arrive (aggregator) and sends it to the other clients; the LiveTicker app
// renders it.

import type { AnyTick, PlayerTick, TickSummary } from "./model.js";

export const TICK_HOOK = "encounter-chronicle.tick";

type Broadcaster = (gmSummary: TickSummary | null, playerSummary: PlayerTick | null) => void;

let latest: AnyTick | null = null;
let broadcaster: Broadcaster | null = null;

/** Update the latest running summary and notify any open ticker (local hook). */
export function setTick(summary: AnyTick | null): void {
  latest = summary;
  Hooks.callAll(TICK_HOOK, summary);
}

export function getTick(): AnyTick | null { return latest; }

/** Chronicle registers how to push ticks to other clients (socket); aggregator calls broadcastTick
 *  with the full summary for GMs and a reduced one for players. */
export function setBroadcaster(fn: Broadcaster): void { broadcaster = fn; }
export function broadcastTick(gmSummary: TickSummary | null, playerSummary: PlayerTick | null): void { broadcaster?.(gmSummary, playerSummary); }
