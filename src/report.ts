// The battle report's messages between clients: the active GM tells everyone (or the GMs) to open the
// report of an encounter it just stored, and that its narrative is being written, is ready or failed.
// The socket is wired in chronicle.ts; this module only holds the sender, so aggregator.ts and ai.ts
// can announce without importing the socket.

import { settings } from "./settings.js";

export type ReportMessage =
  | { type: "show", recordId: string, narrating: boolean }
  | { type: "narrative", recordId: string, state: "writing" | "ready" | "failed" };

type Sender = (message: ReportMessage, gmsOnly: boolean) => void;
let sender: Sender | null = null;

export function setReportSender(fn: Sender): void { sender = fn; }

/** Records whose narrative is being written, as this client was told */
export const writing = new Set<string>();

/** Open the report on the clients the setting names (nothing when it is off) */
export function announceReport(recordId: string, narrating: boolean): void {
  const mode = settings.battleReport;
  if (mode === "off") return;
  sender?.({ type: "show", recordId, narrating }, mode === "gm");
}

/** A narrative's progress, to every client (an open report shows it whatever the setting) */
export function announceNarrative(recordId: string, state: "writing" | "ready" | "failed"): void {
  sender?.({ type: "narrative", recordId, state }, false);
}
