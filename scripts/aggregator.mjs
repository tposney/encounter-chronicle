// GM-authoritative aggregation: owns the in-progress encounters (one per started combat), dedups
// events, renders the recap, and persists each closed encounter to the history ring buffer.
// Only the active GM aggregates; every other client forwards its events to that GM.

import { MODULE_ID, settings } from "./settings.mjs";
import { summarize, attributeConcentration } from "./summarize.mjs";
import { pushEncounter, getEntry, setPageRenderer } from "./history.mjs";
import { recordCareer } from "./career.mjs";
import { setTick, broadcastTick } from "./ticker.mjs";
import { narrateEncounter, buildBrief, buildTimeline, aiConfigured, proseToHtml } from "./ai.mjs";
import { captureEndState, computeDifficulty } from "./capture.mjs";
import { appendChronicleJournalPage } from "./journal.mjs";
import { applyAwardConfig, awardLabels } from "./awards.mjs";

/** The one client that aggregates: the active GM. Other GMs forward events like players do. */
export function isActiveGM() { return !!game.users?.activeGM?.isSelf; }

/** combatId -> { enc, seen: Set<eventId> } */
const encounters = new Map();

// --- Live ticker -------------------------------------------------------------------------------
const TICK_DELAY = 500;
let tickTimer = null;

/** Push a running summary of the viewed combat's encounter to the tickers, at most every 500 ms. */
function notifyTick() {
  if (tickTimer) return;
  tickTimer = setTimeout(() => {
    tickTimer = null;
    const entry = encounters.get(game.combat?.id);
    const summary = entry ? { ...summarize(entry.enc, settings.mvpWeights), round: entry.enc.rounds } : null;
    setTick(summary);
    if (settings.liveTicker !== "off") broadcastTick(summary, playerTick(summary));
  }, TICK_DELAY);
}

/** What players see: only the party's rows, and the biggest hit only when a party member struck it,
 *  so the ticker doesn't reveal the names of foes the GM keeps hidden. */
function playerTick(summary) {
  if (!summary) return null;
  const big = summary.biggestHit?.sourceDisposition === 1 ? summary.biggestHit : null;
  return {
    round: summary.round,
    perActor: (summary.perActor ?? []).filter(a => a.disposition === 1),
    biggestHit: big ? { value: big.value, sourceName: big.sourceName } : null
  };
}

// --- Crash / reload recovery -------------------------------------------------------------------
// The in-progress encounters live in the active GM's memory. They are snapshotted to that GM's
// localStorage (throttled, and synchronously on page unload) and restored on ready. localStorage
// rather than a world setting: a world-setting write is sent to every client, and the snapshot is
// only ever read back by the GM who wrote it.
const lsKey = () => `${MODULE_ID}.snapshot.${game.world?.id}`;
const PERSIST_DELAY = 2000;
let persistTimer = null;

function writeSnapshot() {
  try {
    const data = Object.fromEntries([...encounters].map(([id, { enc }]) => [id, enc]));
    if (Object.keys(data).length) localStorage.setItem(lsKey(), JSON.stringify(data));
    else localStorage.removeItem(lsKey());
  } catch (e) { /* storage full or unavailable: recovery is best-effort */ }
}

function schedulePersist() {
  if (!isActiveGM() || persistTimer) return;
  persistTimer = setTimeout(() => { persistTimer = null; writeSnapshot(); }, PERSIST_DELAY);
}

/** Synchronous flush for `pagehide`. */
export function flushActiveToLocalStorage() {
  if (!isActiveGM()) return;
  writeSnapshot();
}

function readSnapshot() {
  let data = null;
  try { const raw = localStorage.getItem(lsKey()); if (raw) data = JSON.parse(raw); } catch (e) {}
  // Snapshots written by 0.8.x went to a world setting; read one back once, then clear it.
  const legacy = game.settings.get(MODULE_ID, "activeSnapshot");
  if (legacy?.events?.length) {
    data ??= {};
    if (legacy.combatId && !data[legacy.combatId]) data[legacy.combatId] = legacy;
    game.settings.set(MODULE_ID, "activeSnapshot", null).catch(() => {});
  }
  return data ?? {};
}

function track(enc) {
  const seen = new Set((enc.events ?? []).map(e => e.id).filter(Boolean));
  encounters.set(enc.combatId, { enc, seen });
}

/** Active GM on ready: resume encounters whose combat is still running, finalize those whose combat
 *  ended while no GM was connected, and open encounters for started combats with none. */
export async function recoverOrOpen() {
  if (!isActiveGM()) return;
  for (const enc of Object.values(readSnapshot())) {
    if (!enc?.combatId || !enc.events?.length || encounters.has(enc.combatId)) continue;
    const combat = game.combats?.get(enc.combatId);
    track(enc);
    if (combat?.started) enc.rounds = Math.max(enc.rounds ?? 0, combat.round ?? 0);
    else await closeEncounter(combat ?? { id: enc.combatId });
  }
  for (const combat of game.combats ?? []) if (combat.started) openEncounter(combat);
  writeSnapshot();
  notifyTick();
}

export function openEncounter(combat) {
  if (!combat?.id || encounters.has(combat.id)) return;
  track({
    id: foundry.utils.randomID(),
    combatId: combat.id,
    sceneId: combat.scene?.id,
    startWorldTime: game.time?.worldTime ?? 0,
    rounds: combat.round ?? 0,
    combatants: (combat.combatants ?? []).map(c => ({
      uuid: c.actor?.uuid, name: c.name, disposition: c.token?.disposition
    })),
    events: []
  });
  notifyTick();
}

export function markRound(combat) {
  const entry = encounters.get(combat?.id);
  if (entry && typeof combat.round === "number") entry.enc.rounds = Math.max(entry.enc.rounds, combat.round);
  notifyTick();
  schedulePersist();
}

/** Append an event to its combat's encounter (idempotent by event.id). Events for a combat that
 *  isn't tracked yet (combatStart missed by a reload) open it, if that combat has started. */
export function recordEvent(event) {
  if (!isActiveGM() || !event?.id || !event.combatId) return;
  let entry = encounters.get(event.combatId);
  if (!entry) {
    const combat = game.combats?.get(event.combatId);
    if (!combat?.started) return;
    openEncounter(combat);
    entry = encounters.get(event.combatId);
  }
  if (entry.seen.has(event.id)) return;
  entry.seen.add(event.id);
  event.recvAt ??= Date.now();
  entry.enc.events.push(event);
  notifyTick();
  schedulePersist();
}

const EVENT_KINDS = new Set(["attack", "spell", "damage", "heal", "kill", "revive", "save", "condition", "deathSave", "concentrationEnded", "concentrationSave"]);
const MAX_EVENT_CHARS = 20000;

/** Socket entry point: an event forwarded by another client. Checks the shape before recording,
 *  since the payload comes from any connected user. */
export function recordRemoteEvent(event) {
  if (!event || typeof event !== "object" || Array.isArray(event)) return;
  if (typeof event.id !== "string" || typeof event.combatId !== "string" || !EVENT_KINDS.has(event.kind)) return;
  if (event.targets != null && !Array.isArray(event.targets)) return;
  if (event.damageByTarget != null && !Array.isArray(event.damageByTarget)) return;
  if (event.totalDamage != null && !Number.isFinite(event.totalDamage)) return;
  try { if (JSON.stringify(event).length > MAX_EVENT_CHARS) return; } catch (e) { return; }
  recordEvent(event);
}

export async function closeEncounter(combat) {
  const entry = encounters.get(combat?.id);
  if (!entry) return;
  encounters.delete(combat.id);
  if (game.combat?.id === combat.id || !game.combat) setTick(null);
  const enc = entry.enc;
  if (!enc.events.length) { writeSnapshot(); return; }

  enc.endWorldTime = game.time?.worldTime ?? 0;
  // Trust the combat's own round count at close, and floor to 1 round when anything actually happened.
  enc.rounds = Math.max(enc.rounds ?? 0, combat?.round ?? 0, 1);
  // Snapshot before summarizing: who ended the fight on their feet decides which drops to 0 were deaths.
  enc.endState = captureEndState(combat?.combatants ? combat : null, enc);
  try { enc.difficulty = computeDifficulty(combat?.combatants ? combat : null, enc) ?? undefined; }
  catch (err) { console.error(`${MODULE_ID} | difficulty failed`, err); }
  attributeConcentration(enc.events);
  enc.summary = summarize(enc, settings.mvpWeights);

  const sceneId = enc.sceneId ?? combat?.scene?.id;
  const record = {
    id: enc.id,
    timestamp: Date.now(),
    worldTime: enc.endWorldTime,
    sceneId,
    sceneName: game.scenes?.get(sceneId)?.name,
    combatId: enc.combatId,
    summary: enc.summary,
    brief: buildBrief(enc),   // keep the factual brief so the narrative can be regenerated later
    timeline: buildTimeline(enc)
  };
  await pushEncounter(record);
  writeSnapshot();            // the encounter is safely in history; drop it from the recovery snapshot
  await recordCareer(enc.summary, enc.id, { sceneName: record.sceneName }).catch(err => console.error(`${MODULE_ID} | career update failed`, err));

  // The minimum-rounds setting governs only the chat card; history and career keep every fight.
  if (enc.rounds < settings.minRoundsForRecap) return;
  if (settings.writeToJournal) {
    // The timeline stands in for the narrative when no narrative will be generated.
    const narrating = settings.aiNarrative && aiConfigured();
    const html = await renderRecap(enc.summary, { expanded: true, timeline: narrating ? null : record.timeline });
    await appendChronicleJournalPage(recordTitle(record), html).catch(err => console.error(`${MODULE_ID} | journal write failed`, err));
  }
  await postRecap(enc.summary, settings.postRecapTo, { recordId: record.id, timeline: record.timeline });

  // AI narrative (opt-in, GM-only, billable) — fire-and-forget so it never blocks the recap.
  narrateEncounter(enc, record.id).catch(err => console.error(`${MODULE_ID} | narrate failed`, err));
}

/** Journal page title for a stored encounter: scene and local date/time. */
export function recordTitle(record) {
  const when = record?.timestamp ? new Date(record.timestamp).toLocaleString() : "";
  return `${record?.sceneName || game.i18n.localize("EC.recap.encounter")}${when ? ` — ${when}` : ""}`;
}

/** Render the recap card: award settings applied, and for a card players will see, foes' names
 *  hidden when midi-qol's "Hide NPC names" is set. */
export async function renderRecap(summary, { forPlayers = false, expanded = false, timeline = null } = {}) {
  let shown = applyAwardConfig(summary);
  let rounds = timeline ?? [];
  if (forPlayers) {
    const hidden = hiddenFoes(summary);
    shown = hideFoeNames(shown);
    rounds = rounds.map(r => ({ ...r, lines: r.lines.map(l => hideNamesInText(l, hidden)) }));
  }
  return foundry.applications.handlebars.renderTemplate(
    `modules/${MODULE_ID}/templates/recap-card.hbs`, { summary: shown, expanded, recapTimeline: rounds, ecLabels: awardLabels() });
}

/** The readable page of an encounter's history compendium entry: the full recap, then the narrative
 *  or, without one, the timeline. Players can open the compendium, so foe names are hidden when
 *  midi-qol hides them. */
export async function recordPageHtml(record) {
  const card = await renderRecap(record.summary, { forPlayers: true, expanded: true, timeline: record.narrative ? null : record.timeline });
  if (!record.narrative) return card;
  return `${card}<h3>${foundry.utils.escapeHTML(game.i18n.localize("EC.recap.narrative"))}</h3>${proseToHtml(hideNamesInText(record.narrative, hiddenFoes(record.summary)))}`;
}
setPageRenderer(recordPageHtml);

/** midi-qol's "Hide NPC names" label, if it is active and set. */
function hiddenNameLabel() {
  if (!game.modules.get("midi-qol")?.active) return null;
  const label = globalThis.MidiQOL?.configSettings?.()?.hideNPCNames;
  return typeof label === "string" && label.trim() ? label.trim() : null;
}

/** A name as a player may see it: midi's label in place of anything but a player character's
 *  name, for records that keep names only (career rivals). */
export function nameForViewer(name) {
  if (!name || game.user?.isGM) return name;
  const label = hiddenNameLabel();
  if (!label) return name;
  return game.actors?.some(a => a.hasPlayerOwner && a.name === name) ? name : label;
}

/** Names to hide from players in a summary: foes (hostile, not player-owned), when midi-qol's
 *  "Hide NPC names" is set. Null when nothing is hidden. */
export function hiddenFoes(summary) {
  const label = hiddenNameLabel();
  if (!label || !summary) return null;
  const foes = new Set();
  for (const a of summary.perActor ?? []) {
    if (a.disposition !== -1 || !a.name) continue;
    const actor = a.uuid ? fromUuidSync(a.uuid) : null;
    if (!actor?.hasPlayerOwner) foes.add(a.name);
  }
  return foes.size ? { label, foes } : null;
}

/** Replace hidden foes' names inside free text (timeline lines), longest name first. */
export function hideNamesInText(text, hidden) {
  if (!hidden || typeof text !== "string") return text;
  const names = [...hidden.foes].sort((a, b) => b.length - a.length).map(n => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return text.replace(new RegExp(`(?<!\\w)(?:${names.join("|")})(?!\\w)`, "g"), hidden.label);
}

/** Replace the names of foes (hostile, not player-owned) throughout a summary with midi's label. */
export function hideFoeNames(summary) {
  const hidden = hiddenFoes(summary);
  if (!hidden) return summary;
  const { label, foes } = hidden;
  const walk = (v) => {
    if (typeof v === "string") return foes.has(v) ? label : v;
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [foes.has(k) ? label : k, walk(x)]));
    return v;
  };
  return walk(summary);
}

/** Post a recap card to chat. `to` follows the postRecapTo setting; "none" suppresses. */
export async function postRecap(summary, to, { recordId, timeline } = {}) {
  if (to === "none") return;
  const html = await renderRecap(summary, { forPlayers: to === "players", timeline });
  const messageData = { content: html, flags: { [MODULE_ID]: { recap: true, recordId } } };
  if (to === "gm") messageData.whisper = ChatMessage.getWhisperRecipients("GM").map(u => u.id);
  await ChatMessage.create(messageData);
}

/** Re-render and re-post a stored encounter (the browser, and a whispered card's "Show to players").
 *  Always shows it to at least the GM. */
export async function repostFromHistory(id, to) {
  const entry = await getEntry(id);
  if (!entry) return;
  await postRecap(entry.summary, to ?? (settings.postRecapTo === "none" ? "gm" : settings.postRecapTo), { recordId: id, timeline: entry.timeline });
}
