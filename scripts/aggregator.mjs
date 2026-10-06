// GM-authoritative aggregation: owns the active encounter, dedups events, renders the recap,
// and persists each closed encounter to the history ring buffer (Phase 2).

import { MODULE_ID, settings } from "./settings.mjs";
import { summarize } from "./summarize.mjs";
import { pushEncounter, getEntry } from "./history.mjs";
import { recordCareer } from "./career.mjs";
import { setTick, broadcastTick } from "./ticker.mjs";
import { narrateEncounter, buildBrief } from "./ai.mjs";
import { captureEndState } from "./capture.mjs";

/** Push a running summary of the active encounter to any open ticker (and players, if enabled). */
function notifyTick() {
  const summary = active ? { ...summarize(active, settings.mvpWeights), round: active.rounds } : null;
  setTick(summary);
  if (active && settings.liveTicker === "everyone") broadcastTick(summary);
}

let active = null;          // active Encounter or null
const seenEventIds = new Set();

export function isGM() { return !!game.user?.isGM; }

// --- Crash / reload recovery -------------------------------------------------------------------
// The active encounter lives only in the GM's memory. To survive a GM reload or crash mid-combat it
// is snapshotted: throttled to a world setting (durable across crashes) and synchronously to
// localStorage on page unload (captures the final moment of a clean reload). Restored on GM ready.
const SNAP_KEY = "activeSnapshot";
const lsKey = () => `${MODULE_ID}.snapshot.${game.world?.id}`;
let persistTimer = null;

// Throttle: write the current active encounter to the world setting at most once every ~2s while
// events keep arriving, so a hard crash loses at most the last couple of seconds.
function schedulePersist() {
  if (!isGM() || persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    if (isGM() && active) game.settings.set(MODULE_ID, SNAP_KEY, active).catch(() => {});
  }, 2000);
}

async function clearSnapshot() {
  if (persistTimer) { clearTimeout(persistTimer); persistTimer = null; }
  try { localStorage.removeItem(lsKey()); } catch (e) {}
  try { if (isGM() && game.settings.get(MODULE_ID, SNAP_KEY)) await game.settings.set(MODULE_ID, SNAP_KEY, null); } catch (e) {}
}

/** Synchronous flush for `pagehide` — localStorage only; async settings writes never finish on unload. */
export function flushActiveToLocalStorage() {
  if (!isGM() || !active) return;
  try { localStorage.setItem(lsKey(), JSON.stringify(active)); } catch (e) {}
}

function loadActive(snap) {
  active = snap;
  seenEventIds.clear();
  for (const e of snap.events ?? []) if (e.id) seenEventIds.add(e.id);
  notifyTick();
}

/** GM ready: recover an in-progress encounter a reload/crash would otherwise lose. Prefers the
 *  candidate with the most events (they only grow within an encounter). If its combat is still
 *  running, resume aggregating; otherwise finalize what was captured. Falls back to a fresh open. */
export async function recoverOrOpen(combat) {
  if (!isGM()) return;
  let ls = null;
  try { const raw = localStorage.getItem(lsKey()); if (raw) ls = JSON.parse(raw); } catch (e) {}
  const ws = game.settings.get(MODULE_ID, SNAP_KEY) || null;
  const best = [ls, ws].filter(s => s?.events?.length).sort((a, b) => b.events.length - a.events.length)[0] ?? null;

  if (best) {
    loadActive(best);
    if (combat?.started && best.combatId === combat.id) {          // same fight still running — keep going
      active.rounds = Math.max(active.rounds ?? 0, combat.round ?? 0);
      try { localStorage.removeItem(lsKey()); } catch (e) {}
      schedulePersist();
      return;
    }
    await closeEncounter(best.combatId === combat?.id ? combat : null);  // fight ended while away — finalize
    if (combat?.started && best.combatId !== combat.id) openEncounter(combat);
    return;
  }
  if (combat?.started) openEncounter(combat);                     // nothing to recover
}

export function openEncounter(combat) {
  active = {
    id: foundry.utils.randomID(),
    combatId: combat?.id,
    sceneId: combat?.scene?.id,
    startWorldTime: game.time?.worldTime ?? 0,
    rounds: combat?.round ?? 0,
    combatants: (combat?.combatants ?? []).map(c => ({
      uuid: c.actor?.uuid, name: c.name, disposition: c.token?.disposition
    })),
    events: []
  };
  seenEventIds.clear();
  notifyTick();
}

export function markRound(round) {
  if (active && typeof round === "number") active.rounds = Math.max(active.rounds, round);
  notifyTick();
  schedulePersist();
}

/** Append an event (idempotent by event.id). Attaches to the in-progress combat, or opens a loose
 * encounter if combat isn't tracked (e.g. combatStart was missed because the page reloaded mid-fight). */
export function recordEvent(event) {
  if (!event?.id || seenEventIds.has(event.id)) return;
  if (!active) {
    if (game.combat) openEncounter(game.combat);
    else {
      active = { id: foundry.utils.randomID(), startWorldTime: game.time?.worldTime ?? 0, rounds: 0, combatants: [], events: [], loose: true };
      seenEventIds.clear();
    }
  }
  seenEventIds.add(event.id);
  active.events.push(event);
  notifyTick();
  schedulePersist();
}

export async function closeEncounter(combat) {
  const enc = active;
  active = null;
  seenEventIds.clear();
  setTick(null);
  await clearSnapshot();     // recovery data is no longer needed once the encounter is closing
  if (!enc) return;
  enc.endWorldTime = game.time?.worldTime ?? 0;
  // Trust the combat's own round count at close, and floor to 1 round when anything actually happened —
  // so a recap isn't lost just because combatStart was missed or the fight never advanced a round.
  enc.rounds = Math.max(enc.rounds ?? 0, combat?.round ?? 0, enc.events.length ? 1 : 0);
  if (enc.rounds < settings.minRoundsForRecap) return;
  // Snapshot before summarizing: who ended the fight on their feet decides which drops to 0 were deaths.
  enc.endState = captureEndState(combat, enc);
  enc.summary = summarize(enc, settings.mvpWeights);

  const sceneId = enc.sceneId ?? combat?.scene?.id;
  const record = {
    id: enc.id,
    timestamp: Date.now(),
    worldTime: enc.endWorldTime,
    sceneId,
    sceneName: game.scenes?.get(sceneId)?.name,
    combatId: enc.combatId ?? combat?.id,
    summary: enc.summary,
    brief: buildBrief(enc)   // keep the factual brief so the narrative can be regenerated later
  };
  await pushEncounter(record);                              // persist regardless of chat visibility
  await recordCareer(enc.summary, enc.id).catch(err => console.error(`${MODULE_ID} | career update failed`, err));

  const html = await renderRecap(enc.summary);
  if (settings.writeToJournal) {
    await appendToJournal(record, html).catch(err => console.error(`${MODULE_ID} | journal write failed`, err));
  }
  await postRecap(html, settings.postRecapTo);

  // AI narrative (opt-in, GM-only, billable) — fire-and-forget so it never blocks the recap.
  narrateEncounter(enc, record.id).catch(err => console.error(`${MODULE_ID} | narrate failed`, err));
}

export async function renderRecap(summary) {
  return foundry.applications.handlebars.renderTemplate(
    `modules/${MODULE_ID}/templates/recap-card.hbs`, { summary });
}

/** Post a rendered recap card to chat. `to` follows the postRecapTo setting; "none" suppresses. */
export async function postRecap(html, to) {
  if (to === "none") return;
  const messageData = { content: html, flags: { [MODULE_ID]: { recap: true } } };
  if (to === "gm") messageData.whisper = ChatMessage.getWhisperRecipients("GM").map(u => u.id);
  await ChatMessage.create(messageData);
}

/** Re-render and re-post a stored encounter (used by the browser). Always shows it to at least the GM. */
export async function repostFromHistory(id) {
  const entry = getEntry(id);
  if (!entry) return;
  const html = await renderRecap(entry.summary);
  await postRecap(html, settings.postRecapTo === "none" ? "gm" : settings.postRecapTo);
}

async function appendToJournal(record, html) {
  const name = settings.journalName || "Campaign Chronicle";
  let entry = game.journal?.getName(name);
  if (!entry) entry = await JournalEntry.create({ name });
  if (!entry) return;
  const when = record.timestamp ? new Date(record.timestamp).toLocaleString() : "";
  await entry.createEmbeddedDocuments("JournalEntryPage", [{
    name: `${record.sceneName || "Encounter"}${when ? ` — ${when}` : ""}`,
    type: "text",
    text: { content: html, format: CONST.JOURNAL_ENTRY_PAGE_FORMATS.HTML }
  }]);
}
