// Persistent encounter history — a ring buffer stored in a single GM-owned world setting.
// Holds the last N encounter records (summary + light metadata); oldest dropped as new ones arrive.
// Structured JSON so the browser and (future) campaign stats can read it without re-parsing chat.

import { MODULE_ID, settings } from "./settings.mjs";

/** All stored records, oldest-first. Returns a clone so callers can't mutate the setting in place. */
export function getHistory() {
  return foundry.utils.deepClone(game.settings.get(MODULE_ID, "encounterHistory") ?? []);
}

export function getEntry(id) {
  return getHistory().find(e => e.id === id) ?? null;
}

/** Append a record and trim to the configured cap (GM only — world setting write). */
export async function pushEncounter(record) {
  if (!game.user?.isGM) return;
  const max = Math.max(1, Number(settings.historySize) || 50);
  const next = (game.settings.get(MODULE_ID, "encounterHistory") ?? []).concat([record]);
  if (next.length > max) next.splice(0, next.length - max);
  await game.settings.set(MODULE_ID, "encounterHistory", next);
}

/** Shallow-merge a patch into a stored record (e.g. attach a generated narrative). */
export async function updateEntry(id, patch) {
  if (!game.user?.isGM) return;
  const history = game.settings.get(MODULE_ID, "encounterHistory") ?? [];
  const next = history.map(e => e.id === id ? { ...e, ...patch } : e);
  await game.settings.set(MODULE_ID, "encounterHistory", next);
}

export async function removeEntry(id) {
  if (!game.user?.isGM) return;
  const next = (game.settings.get(MODULE_ID, "encounterHistory") ?? []).filter(e => e.id !== id);
  await game.settings.set(MODULE_ID, "encounterHistory", next);
}

export async function clearHistory() {
  if (!game.user?.isGM) return;
  await game.settings.set(MODULE_ID, "encounterHistory", []);
}
