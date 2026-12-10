// GM-authoritative aggregation: owns the in-progress encounters (one per started combat), dedups
// events, renders the recap, and persists each closed encounter to the history ring buffer.
// Only the active GM aggregates; every other client forwards its events to that GM.

import { MODULE_ID, settings } from "./settings.js";
import { summarize, attributeConcentration, type Summary } from "./summarize.js";
import { pushEncounter, getEntry, setPageRenderer, entryUuid } from "./history.js";
import { recordCareer } from "./career.js";
import { setTick, broadcastTick } from "./ticker.js";
import { narrateEncounter, buildBrief, buildTimeline, aiConfigured, proseToHtml } from "./ai.js";
import { captureEndState, computeDifficulty } from "./capture.js";
import { appendChronicleJournalPage } from "./journal.js";
import { applyAwardConfig, awardLabels } from "./awards.js";
import { field } from "./util.js";
import { announceReport } from "./report.js";
import type { ChronicleEvent, Encounter, HistoryRecord, PlayerTick, TickSummary, TimelineRound } from "./model.js";

/** The combat (or, recovered after it was deleted, just its id) an encounter closes on */
type ClosingCombat = Combat.Implementation | { id: string, combatants?: undefined, round?: undefined, scene?: undefined };
type RecapTarget = "none" | "gm" | "players";
/** Foes whose names players don't see, and what they see instead */
type HiddenNames = { label: string, foes: Set<string> };

/** The one client that aggregates: the active GM. Other GMs forward events like players do. */
export function isActiveGM(): boolean { return !!game.users?.activeGM?.isSelf; }

/** combatId -> { enc, seen: Set<eventId> } */
const encounters = new Map<string, { enc: Encounter, seen: Set<string> }>();

// --- Live ticker -------------------------------------------------------------------------------
const TICK_DELAY = 500;
let tickTimer: ReturnType<typeof setTimeout> | null = null;

/** Push a running summary of the viewed combat's encounter to the tickers, at most every 500 ms. */
function notifyTick(): void {
  if (tickTimer) return;
  tickTimer = setTimeout(() => {
    tickTimer = null;
    const entry = game.combat?.id ? encounters.get(game.combat.id) : undefined;
    const summary: TickSummary | null = entry ? { ...summarize(entry.enc, settings.mvpWeights), round: entry.enc.rounds } : null;
    setTick(summary);
    if (settings.liveTicker !== "off") broadcastTick(summary, playerTick(summary));
  }, TICK_DELAY);
}

/** What players see: only the party's rows, and the biggest hit only when a party member struck it,
 *  so the ticker doesn't reveal the names of foes the GM keeps hidden. */
function playerTick(summary: TickSummary | null): PlayerTick | null {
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
let persistTimer: ReturnType<typeof setTimeout> | null = null;

function writeSnapshot(): void {
  try {
    const data = Object.fromEntries([...encounters].map(([id, { enc }]) => [id, enc]));
    if (Object.keys(data).length) localStorage.setItem(lsKey(), JSON.stringify(data));
    else localStorage.removeItem(lsKey());
  } catch (e) { /* storage full or unavailable: recovery is best-effort */ }
}

function schedulePersist(): void {
  if (!isActiveGM() || persistTimer) return;
  persistTimer = setTimeout(() => { persistTimer = null; writeSnapshot(); }, PERSIST_DELAY);
}

/** Synchronous flush for `pagehide`. */
export function flushActiveToLocalStorage(): void {
  if (!isActiveGM()) return;
  writeSnapshot();
}

function readSnapshot(): Record<string, Encounter | null> {
  let data: Record<string, Encounter | null> | null = null;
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

function track(enc: Encounter): void {
  const seen = new Set((enc.events ?? []).map(e => e.id).filter((id): id is string => !!id));
  encounters.set(enc.combatId, { enc, seen });
}

/** Active GM on ready: resume encounters whose combat is still running, finalize those whose combat
 *  ended while no GM was connected, and open encounters for started combats with none. */
export async function recoverOrOpen(): Promise<void> {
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

export function openEncounter(combat: Combat.Implementation): void {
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

export function markRound(combat: Combat.Implementation): void {
  const entry = combat?.id ? encounters.get(combat.id) : undefined;
  if (entry && typeof combat.round === "number") entry.enc.rounds = Math.max(entry.enc.rounds, combat.round);
  notifyTick();
  schedulePersist();
}

/** Append an event to its combat's encounter (idempotent by event.id). Events for a combat that
 *  isn't tracked yet (combatStart missed by a reload) open it, if that combat has started. */
export function recordEvent(event: ChronicleEvent): void {
  if (!isActiveGM() || !event?.id || !event.combatId) return;
  let entry = encounters.get(event.combatId);
  if (!entry) {
    const combat = game.combats?.get(event.combatId);
    if (!combat?.started) return;
    openEncounter(combat);
    entry = encounters.get(event.combatId);
  }
  if (!entry) return;
  if (entry.seen.has(event.id)) return;
  entry.seen.add(event.id);
  event.recvAt ??= Date.now();
  entry.enc.events.push(event);
  notifyTick();
  schedulePersist();
}

export async function closeEncounter(combat: ClosingCombat): Promise<void> {
  const entry = combat?.id ? encounters.get(combat.id) : undefined;
  if (!entry) return;
  encounters.delete(combat.id!);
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
  const record: HistoryRecord = {
    id: enc.id,
    timestamp: Date.now(),
    worldTime: enc.endWorldTime,
    sceneId,
    sceneName: sceneId ? game.scenes?.get(sceneId)?.name : undefined,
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
  // The chronicle journal links to the history entry, the one readable copy (its page follows the record)
  if (settings.writeToJournal) await linkInChronicleJournal(record).catch(err => console.error(`${MODULE_ID} | journal write failed`, err));
  await postRecap(enc.summary, settings.postRecapTo, { recordId: record.id, timeline: record.timeline });
  announceReport(record.id, settings.aiNarrative && aiConfigured());

  // AI narrative (opt-in, GM-only, billable) — fire-and-forget so it never blocks the recap.
  narrateEncounter(enc, record.id).catch(err => console.error(`${MODULE_ID} | narrate failed`, err));
}

/** A page in the chronicle journal linking to an encounter's history entry */
async function linkInChronicleJournal(record: HistoryRecord): Promise<void> {
  const uuid = entryUuid(record.id);
  if (!uuid) return;
  const title = recordTitle(record);
  await appendChronicleJournalPage(title, `<p>@UUID[${uuid}]{${foundry.utils.escapeHTML(title)}}</p>`);
}

/** Journal page title for a stored encounter: scene and local date/time. */
export function recordTitle(record: HistoryRecord | null | undefined): string {
  const when = record?.timestamp ? new Date(record.timestamp).toLocaleString() : "";
  return `${record?.sceneName || game.i18n.localize("EC.recap.encounter")}${when ? ` — ${when}` : ""}`;
}

/** Render the recap card: award settings applied, and for a card players will see, foes' names
 *  hidden when midi-qol's "Hide NPC names" is set. */
export async function renderRecap(summary: Summary | undefined, { forPlayers = false, expanded = false, timeline = null }: { forPlayers?: boolean, expanded?: boolean, timeline?: TimelineRound[] | null } = {}): Promise<string> {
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
export async function recordPageHtml(record: HistoryRecord): Promise<string> {
  const card = await renderRecap(record.summary, { forPlayers: true, expanded: true, timeline: record.narrative ? null : record.timeline });
  if (!record.narrative) return card;
  return `${card}<h3>${foundry.utils.escapeHTML(game.i18n.localize("EC.recap.narrative"))}</h3>${proseToHtml(hideNamesInText(record.narrative, hiddenFoes(record.summary)))}`;
}
setPageRenderer(recordPageHtml);

/** midi-qol's "Hide NPC names" label, if it is active and set. */
function hiddenNameLabel(): string | null {
  if (!game.modules.get("midi-qol")?.active) return null;
  const label = globalThis.MidiQOL?.configSettings?.()?.hideNPCNames;
  return typeof label === "string" && label.trim() ? label.trim() : null;
}

/** A name as a player may see it: midi's label in place of anything but a player character's
 *  name, for records that keep names only (career rivals). */
export function nameForViewer<N extends string | null | undefined>(name: N): N | string {
  if (!name || game.user?.isGM) return name;
  const label = hiddenNameLabel();
  if (!label) return name;
  return game.actors?.some(a => a.hasPlayerOwner && a.name === name) ? name : label;
}

/** Names to hide from players in a summary: foes (hostile, not player-owned), when midi-qol's
 *  "Hide NPC names" is set. Null when nothing is hidden. */
export function hiddenFoes(summary: Summary | undefined): HiddenNames | null {
  const label = hiddenNameLabel();
  if (!label || !summary) return null;
  const foes = new Set<string>();
  for (const a of summary.perActor ?? []) {
    if (a.disposition !== -1 || !a.name) continue;
    const actor: unknown = a.uuid ? fromUuidSync(a.uuid) : null;
    if (!field(actor, "hasPlayerOwner")) foes.add(a.name);
  }
  return foes.size ? { label, foes } : null;
}

/** Replace hidden foes' names inside free text (timeline lines), longest name first. */
export function hideNamesInText(text: string, hidden: HiddenNames | null): string {
  if (!hidden || typeof text !== "string") return text;
  const names = [...hidden.foes].sort((a, b) => b.length - a.length).map(n => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return text.replace(new RegExp(`(?<!\\w)(?:${names.join("|")})(?!\\w)`, "g"), hidden.label);
}

/** Replace the names of foes (hostile, not player-owned) throughout a summary with midi's label. */
export function hideFoeNames(summary: Summary): Summary;
export function hideFoeNames(summary: Summary | undefined): Summary | undefined;
export function hideFoeNames(summary: Summary | undefined): Summary | undefined {
  const hidden = hiddenFoes(summary);
  if (!hidden) return summary;
  const { label, foes } = hidden;
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return foes.has(v) ? label : v;
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [foes.has(k) ? label : k, walk(x)]));
    return v;
  };
  // The same shape with names replaced
  return walk(summary) as Summary;
}

/** Post a recap card to chat. `to` follows the postRecapTo setting; "none" suppresses. */
export async function postRecap(summary: Summary | undefined, to: RecapTarget, { recordId, timeline }: { recordId?: string, timeline?: TimelineRound[] } = {}): Promise<void> {
  if (to === "none") return;
  const html = await renderRecap(summary, { forPlayers: to === "players", timeline });
  const messageData: ChatMessage.CreateData = { content: html, flags: { [MODULE_ID]: { recap: true, recordId } } };
  if (to === "gm") messageData.whisper = ChatMessage.getWhisperRecipients("GM").map(u => u.id);
  await ChatMessage.create(messageData);
}

/** Re-render and re-post a stored encounter (the browser, and a whispered card's "Show to players").
 *  Always shows it to at least the GM. */
export async function repostFromHistory(id: string, to?: RecapTarget): Promise<void> {
  const entry = await getEntry(id);
  if (!entry) return;
  await postRecap(entry.summary, to ?? (settings.postRecapTo === "none" ? "gm" : settings.postRecapTo), { recordId: id, timeline: entry.timeline });
}
