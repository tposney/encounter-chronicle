// Optional AI narrative: turns an encounter's event log into a prose battle report and writes it to
// the campaign journal. GM-only, opt-in, billable. Provider-agnostic (Anthropic / Ollama / custom).

import { MODULE_ID, settings } from "./settings.js";
import { narrativeOrder, type Summary } from "./summarize.js";
import { getEntry, updateEntry } from "./history.js";
import { appendChronicleJournalPage } from "./journal.js";
import { present } from "./util.js";
import { announceNarrative } from "./report.js";
import type { ChronicleEvent, Encounter, HistoryRecord, TimelineRound } from "./model.js";

interface AnthropicResponse { content?: { type?: string, text?: string }[] }
interface OllamaResponse { message?: { content?: string } }
interface CustomResponse { choices?: { message?: { content?: string } }[], content?: string }
interface CustomRequestBody {
  model: string;
  max_tokens: number;
  messages: { role: string, content: string }[];
  reasoning?: { enabled: boolean };
}

const ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";
const REQUEST_TIMEOUT_MS = 120000;
// The event part of a brief is capped so a long fight's record stays a reasonable size in history.
const MAX_EVENT_CHARS = 12000;

export function systemPrompt(toneOverride?: string): string {
  const tone = toneOverride || settings.aiTone || "heroic";
  const len = settings.aiLength || 150;
  return [
    `You are a Dungeon Master's chronicler. Turn the factual combat log below into an engaging, ${tone} prose recap of about ${len} words.`,
    `Past tense, third person. Use the characters' names. Capture the turning points — big hits, kills, clutch saves, conditions.`,
    `Break it into 2-4 short paragraphs separated by a blank line. Never return one unbroken block of text.`,
    ``,
    `Accuracy rules. These override style; a flat sentence is better than a wrong one:`,
    `- Credit each action only to the character the log credits. Never move a kill, hit, save or spell from one character to another.`,
    `- The list of deaths is exhaustive and already says who killed whom. Describe no other death, and never let one character absorb another's kill — especially not in the closing sentence.`,
    `- "Most effective combatant overall" is a computed score. It does NOT mean that character killed everything or acted alone. Do not restate it as a kill count.`,
    `- Use only the numbers given. Do not add, round, or re-derive them.`,
    `- Dropping to 0 hit points is not dying. Anyone the log describes as dropped to 0 and then back up, or as standing at the end, survived — never call them dead, dying, lost, or still down.`,
    `- The closing state of the party is given explicitly. Do not contradict it or leave a character down that the log says recovered.`,
    `- Invent no events, wounds, or outcomes the log does not state. If the log shows no damage taken, describe no injuries. Do not assign classes or races the log does not give.`,
    `- The log records no pronouns. Prefer each character's name; where a pronoun is unavoidable use "they/them" for EVERY character without exception. A name that sounds masculine or feminine is not evidence — ignore it. Never write he/him/his or she/her/hers.`,
    `- Match singular and plural to the counts given: one kill is "an enemy", not "enemies".`,
    ``,
    `Output only the narrative prose: no headings, lists, or preamble.`
  ].join("\n");
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** "Sodden Corpse, Sodden Corpse, …" -> "Sodden Corpse ×11" */
function tallyNames(names: string[]): string {
  const counts = new Map<string, number>();
  for (const n of names) counts.set(n, (counts.get(n) ?? 0) + 1);
  return [...counts].map(([n, c]) => c > 1 ? `${n} ×${c}` : n).join(", ");
}

export function describeEvent(e: ChronicleEvent): string | null {
  const who = e.sourceName || "Someone";
  const tgt = (e.targets ?? []).map(t => t.name).filter(Boolean).join(", ");
  const dmg = e.totalDamage ?? 0;
  switch (e.kind) {
    case "attack":
      if (e.hit !== false && e.targetsDown) return `${who} struck the fallen ${tgt || "foe"} with ${e.itemName || "an attack"}.`;
      return `${who} ${e.hit === false ? "missed" : "hit"} ${tgt || "a foe"} with ${e.itemName || "an attack"}${e.hit !== false && dmg > 0 ? ` for ${dmg}` : ""}${e.crit ? " (critical hit)" : ""}${e.fumble ? " (fumble)" : ""}.`;
    case "spell":
    case "damage":
      return `${who} used ${e.itemName || "an ability"}${tgt ? ` on ${tgt}` : ""}${dmg > 0 ? ` for ${dmg} damage` : ""}.`;
    case "heal": {
      const self = (e.targets ?? []).length === 1 && e.targets![0].uuid === e.sourceUuid;
      const amount = Math.abs(dmg);
      if (self) return e.itemName ? `${who} used ${e.itemName}, regaining ${amount} hit points.` : `${who} regained ${amount} hit points.`;
      return `${who} healed ${tgt || "an ally"} for ${amount}${e.itemName ? ` with ${e.itemName}` : ""}.`;
    }
    case "kill":
      return e.unattributed ? `${tgt || "A combatant"} was defeated.` : `${who} downed ${tgt || "a foe"}${e.itemName ? ` with ${e.itemName}` : ""}.`;
    case "revive":
      return e.unattributed
        ? `${tgt || "A combatant"} was back up on ${e.newHP ?? "some"} hit points.`
        : `${who} brought ${tgt || "a comrade"} back up${e.newHP ? ` to ${e.newHP} hit points` : ""}${e.itemName ? ` with ${e.itemName}` : ""}.`;
    case "save":
      return `${who} ${e.saved ? "succeeded on" : "failed"} a ${e.ability ? e.ability.toUpperCase() + " " : ""}save.`;
    case "condition":
      return e.sourceName
        ? `${who} left ${tgt || "a foe"} ${e.conditionLabel || "afflicted"}.`
        : `${tgt || "A combatant"} became ${e.conditionLabel || "afflicted"}.`;
    case "deathSave":
      if (e.nat20) return `${who} rolled a natural 20 on a death save and got back up.`;
      if (e.stabilized) return `${who} made a death save and stabilised.`;
      return `${who} ${e.success ? "made" : "failed"} a death save${e.nat1 ? " (a natural 1, two failures)" : ""}.`;
    case "concentrationEnded":
      return e.brokenByName
        ? `${e.brokenByName} broke ${who}'s concentration on ${e.itemName || "a spell"}.`
        : `${who}'s concentration on ${e.itemName || "a spell"} ended.`;
    case "concentrationSave":
      return e.success === false ? `${who} failed a concentration save.` : null;
    default:
      return null;
  }
}

const MAX_TIMELINE_LINES = 300;

/** The encounter as round-by-round lines, runs of identical lines collapsed ("… ×4"), for the browser's
 *  timeline and exports. Stored with the history record (the event log itself is not kept). */
export function buildTimeline(enc: Pick<Encounter, "events">): TimelineRound[] {
  const rounds: TimelineRound[] = [];
  let current: TimelineRound | null = null, pending: string | null = null, count = 0, lines = 0;
  const flush = () => {
    if (pending && current) current.lines.push(count > 1 ? `${pending.replace(/\.$/, "")} ×${count}.` : pending);
    pending = null; count = 0;
  };
  for (const e of narrativeOrder(enc.events ?? [])) {
    if (lines >= MAX_TIMELINE_LINES) break;
    const d = describeEvent(e);
    if (!d) continue;
    if (!current || current.round !== (e.round ?? null)) { flush(); current = { round: e.round ?? null, lines: [] }; rounds.push(current); }
    if (d === pending) { count++; continue; }
    flush(); pending = d; count = 1; lines++;
  }
  flush();
  return rounds.filter(r => r.lines.length);
}

/** A compact, factual brief the model turns into prose. Built from the in-memory encounter. */
export function buildBrief(enc: Encounter): string {
  const s: Partial<Summary> = enc.summary ?? {};
  const lines: string[] = [];
  const allies = (enc.combatants ?? []).filter(c => c.disposition === 1).map(c => c.name).filter(present);
  const foes = (enc.combatants ?? []).filter(c => c.disposition === -1).map(c => c.name).filter(present);
  if (allies.length) lines.push(`Party: ${tallyNames(allies)}.`);
  if (foes.length) lines.push(`Foes: ${tallyNames(foes)}.`);
  lines.push(`Rounds: ${s.rounds ?? enc.rounds ?? "?"}.`);

  // Collapse runs of identical events — a ticking aura can emit the same line dozens of times,
  // drowning the round and eating the event budget.
  let round: number | null | undefined = null, pending: string | null = null, pendingCount = 0, eventChars = 0, truncated = false;
  const push = (line: string) => { eventChars += line.length + 1; lines.push(line); };
  const flush = () => {
    if (pending) push(pendingCount > 1 ? `- ${pending.replace(/\.$/, "")} ×${pendingCount}.` : `- ${pending}`);
    pending = null; pendingCount = 0;
  };
  for (const e of narrativeOrder(enc.events ?? []).slice(0, 400)) {
    if (eventChars > MAX_EVENT_CHARS) { truncated = true; break; }
    if (e.round !== round) { flush(); round = e.round; push(`Round ${round ?? "?"}:`); }
    const d = describeEvent(e);
    if (!d) continue;
    if (d === pending) { pendingCount++; continue; }
    flush();
    pending = d; pendingCount = 1;
  }
  flush();
  if (truncated) lines.push(`(The rest of the fight's events are omitted; the totals below cover all of it.)`);

  const split = deathSplitLine(s, new Set(allies));
  lines.push(...summaryLines(s, !!split));
  if (split) lines.push(split);
  return lines.join("\n");
}

/** The parts of a brief derivable from the summary alone — shared with regeneration from history. */
function summaryLines(s: Partial<Summary>, splitKnown: boolean): string[] {
  const lines: string[] = [];

  // State attribution explicitly rather than leaving it to be inferred from the round lines —
  // models otherwise collapse every kill onto whoever is named as the standout.
  // A kill event can carry an effect's name (e.g. "Spiritual Weapon") while belonging to the
  // caster's actor; resolve back to the actor so one killer never appears under two labels.
  const nameByUuid = new Map((s.perActor ?? []).filter(a => a.uuid).map((a): [string | null | undefined, string] => [a.uuid, a.name]));
  const kills = (s.kills ?? []).map(k => {
    if (k.unattributed) return `${k.targetName || "a combatant"} fell (killer unrecorded)`;
    const who = nameByUuid.get(k.sourceUuid) ?? k.sourceName;
    return `${who} downed ${k.targetName || "a foe"}${k.itemName ? ` with ${k.itemName}` : ""}${k.round != null ? ` in round ${k.round}` : ""}`;
  });
  // "Takedown", not "death": a drop to 0 counts as a kill for the tally, but a character who was
  // healed back up did not die. Who actually stayed down is settled by the closing-state lines below.
  const caveat = splitKnown ? "" : ", a count that includes any party members who fell,";
  lines.push(kills.length
    ? `Exactly ${plural(kills.length, "takedown")} occurred — drops to 0 hit points${caveat} — and these are all of them: ${kills.join("; ")}.`
    : `Nobody was dropped.`);

  // Everything below is phrased as plain sentences rather than headed fields. Heading-shaped text
  // ("Tally:", "Biggest single hit:") gets echoed verbatim into the prose; sentences do not.
  const active = (s.perActor ?? []).filter(a => a.damage || a.healing || a.kills);
  for (const a of active) {
    const bits: string[] = [];
    if (a.damage) bits.push(`dealt ${a.damage} damage`);
    if (a.kills) bits.push(`scored ${plural(a.kills, "kill")}`);
    if (a.healing) bits.push(`restored ${plural(a.healing, "hit point")}`);
    lines.push(`${a.name} ${bits.join(" and ")}.`);
  }

  // Stated before the awards so the closing state is the last thing about anyone's fate the model reads.
  const knocked = s.knockdowns ?? [];
  if (knocked.length) {
    const names = tallyNames(knocked.map(k => k.name).filter(present));
    lines.push(`${names} dropped to 0 hit points during the fight but ${knocked.length === 1 ? "was" : "were"} back up before it ended. ${knocked.length === 1 ? "This is not a death" : "These are not deaths"} and must not be narrated as one.`);
  }
  if (s.stillDown?.length) lines.push(`When the fighting stopped ${tallyNames(s.stillDown)} was still down.`);
  else if (s.partyStanding?.length) lines.push(`When the fighting stopped every member of the party was conscious and on their feet: ${tallyNames(s.partyStanding)}.`);

  if (s.mvp) lines.push(`${s.mvp.name} was the most effective combatant overall.`);
  if (s.biggestHit) lines.push(`The hardest single blow was ${s.biggestHit.value} damage, struck by ${s.biggestHit.sourceName}.`);
  if (typeof s.partyDamage === "number") lines.push(`The party dealt ${s.partyDamage} damage in total and took ${s.enemyDamage}.`);
  return lines;
}

/** Who actually died, split by side — stated as fact so the model never has to infer it. */
function deathSplitLine(s: Partial<Summary>, allyNames: Set<string> | null): string | null {
  // Only takedowns nobody got up from. The tally above counts every drop; this counts casualties.
  const deaths = (s.kills ?? []).filter(k => k.fatal !== false);
  const total = deaths.length;
  if (!total) return null;
  let foes: number | undefined = s.foeDeaths;
  let losses: string[] | undefined = s.partyLosses;
  if (foes == null || losses == null) {                    // records predating the split
    const withDisp = deaths.filter(k => k.targetDisposition != null);
    if (withDisp.length === total) {                       // per-kill disposition survived
      losses = withDisp.filter(k => k.targetDisposition === 1).map(k => k.targetName).filter(present);
      foes = withDisp.filter(k => k.targetDisposition === -1).length;
    } else if (allyNames?.size) {                          // infer from the party roster
      losses = deaths.map(k => k.targetName).filter((n): n is string => present(n) && allyNames.has(n));
      foes = total - losses.length;
    } else {
      // No disposition and no roster: still state who died and how often, which is pure fact and
      // gives the model the per-victim counts it otherwise guesses at.
      const byTarget = new Map<string, number>();
      for (const k of deaths) if (k.targetName) byTarget.set(k.targetName, (byTarget.get(k.targetName) ?? 0) + 1);
      if (!byTarget.size) return null;
      const times = (n: number) => n === 1 ? "once" : n === 2 ? "twice" : `${n} times`;
      return [...byTarget].map(([n, c]) => `${n} fell ${times(c)}`).join(", ") + ".";
    }
  }
  const foePart = foes === 1 ? `1 was an enemy who never got up` : `${foes} were enemies who never got up`;
  return losses.length
    ? `${foePart}. The party lost ${tallyNames(losses)}.`
    : `${foePart}. The party lost nobody.`;
}

/**
 * Fallback brief for stored records saved before `brief` was persisted (or whose brief was lost).
 * The event log is gone, so the model is told not to invent a sequence it cannot know.
 */
export function buildBriefFromSummary(record: HistoryRecord | null | undefined): string {
  const s: Partial<Summary> = record?.summary ?? {};
  const lines: string[] = [];
  if (record?.sceneName) lines.push(`Scene: ${record.sceneName}.`);
  lines.push(`Rounds: ${s.rounds ?? "?"}.`);
  const named = (s.perActor ?? []).map(a => a.name).filter(present);
  if (named.length) lines.push(`Combatants: ${tallyNames(named)}.`);
  const split = deathSplitLine(s, null);
  lines.push(...summaryLines(s, !!split));
  if (split) lines.push(split);
  if (s.tank?.damageTaken) lines.push(`${s.tank.name} took the most punishment, ${s.tank.damageTaken} damage.`);
  if (s.conditions?.length) {
    const times = (n: number) => n === 1 ? "once" : `${n} times`;
    const [first, ...rest] = s.conditions;
    const tail = rest.map(x => `${x.label} ${times(x.count)}`);
    lines.push(`${first.label} landed ${times(first.count)}${tail.length ? `, ${tail.join(", ")}` : ""}.`);
  }
  lines.push(`No round-by-round log survives for this encounter — narrate from these totals only. Do not invent an order of events, a blow-by-blow, or who acted when.`);
  return lines.join("\n");
}

async function callAnthropic(system: string, brief: string, model: string = settings.aiModel): Promise<string> {
  const key = settings.aiApiKey;
  if (!key) throw new Error("No Anthropic API key set");
  const res = await fetch(ANTHROPIC_URL, {
    method: "POST",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: {
      "content-type": "application/json",
      "x-api-key": key,
      "anthropic-version": "2023-06-01",
      "anthropic-dangerous-direct-browser-access": "true"
    },
    body: JSON.stringify({ model, max_tokens: 1024, system, messages: [{ role: "user", content: brief }] })
  });
  if (!res.ok) throw new Error(`Anthropic ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const data: AnthropicResponse = await res.json();
  return (data.content ?? []).filter(c => c.type === "text").map(c => c.text).join("").trim();
}

async function callOllama(system: string, brief: string, model: string = settings.aiModel): Promise<string> {
  const base = settings.aiEndpoint || "http://localhost:11434";
  const res = await fetch(`${base.replace(/\/$/, "")}/api/chat`, {
    method: "POST",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model, stream: false, messages: [{ role: "system", content: system }, { role: "user", content: brief }] })
  });
  if (!res.ok) throw new Error(`Ollama ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const data: OllamaResponse = await res.json();
  return (data.message?.content ?? "").trim();
}

/** The body of a custom (OpenAI-compatible) request. OpenRouter is asked not to reason first unless the GM allows it:
 *  hidden reasoning is billed as output and counts against max_tokens, which can cut the narrative short. Other
 *  servers get no reasoning field, which some (OpenAI's) reject. */
export function customRequestBody(url: string, model: string, system: string, brief: string, reasoningOff = true): CustomRequestBody {
  const body: CustomRequestBody = { model, max_tokens: 1024, messages: [{ role: "system", content: system }, { role: "user", content: brief }] };
  if (reasoningOff && /^https:\/\/openrouter\.ai\//.test(url)) body.reasoning = { enabled: false };
  return body;
}

async function callCustom(system: string, brief: string, model: string = settings.aiModel): Promise<string> {
  const url = settings.aiEndpoint;
  if (!url) throw new Error("No custom endpoint set");
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (settings.aiApiKey) headers.authorization = `Bearer ${settings.aiApiKey}`;
  const res = await fetch(url, {
    method: "POST", headers,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    body: JSON.stringify(customRequestBody(url, model, system, brief, settings.aiReasoningOff))
  });
  if (!res.ok) throw new Error(`Custom ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const data: CustomResponse = await res.json();
  return (data.choices?.[0]?.message?.content ?? data.content ?? "").trim();
}

function callProvider(system: string, content: string, model: string): Promise<string> {
  switch (settings.aiProvider) {
    case "ollama": return callOllama(system, content, model);
    case "custom": return callCustom(system, content, model);
    default: return callAnthropic(system, content, model);
  }
}

/** Provider-agnostic call. On failure, retries once with the fallback model when one is set. */
export async function callLLM(system: string, content: string): Promise<string> {
  try {
    return await callProvider(system, content, settings.aiModel);
  } catch (err) {
    const fallback = settings.aiFallbackModel?.trim();
    if (!fallback || fallback === settings.aiModel) throw err;
    console.warn(`${MODULE_ID} | AI call failed with ${settings.aiModel}, retrying with ${fallback}`, err);
    return callProvider(system, content, fallback);
  }
}

/** A rough size of a request: about 4 characters per token, and the response capped at max_tokens. */
export function estimateRequest(system: string | undefined, brief: string | undefined): { inputTokens: number, outputTokens: number } {
  const inputTokens = Math.ceil(((system?.length ?? 0) + (brief?.length ?? 0)) / 4);
  const outputTokens = Math.min(1024, Math.ceil((settings.aiLength || 150) * 1.6));
  return { inputTokens, outputTokens };
}

/** Whether the current provider can be called: Ollama is local, a custom endpoint needs its URL
 *  (a local OpenAI-compatible server may need no key), Anthropic needs a key. */
export function aiConfigured(): boolean {
  switch (settings.aiProvider) {
    case "ollama": return true;
    case "custom": return !!settings.aiEndpoint;
    default: return !!settings.aiApiKey;
  }
}

export async function generateNarrative(enc: Encounter): Promise<string> {
  return callLLM(systemPrompt(), [...locationLines(enc.sceneId), buildBrief(enc)].join("\n"));
}

/** Wrap prose (with blank-line paragraphs) into safe HTML. */
export function proseToHtml(prose: string): string {
  return `<p>${foundry.utils.escapeHTML(prose).replace(/\n{2,}/g, "</p><p>").replace(/\n/g, "<br>")}</p>`;
}

/**
 * Journal body for a narrative: the prose plus a compact fact line, so the page is scannable
 * instead of an undifferentiated wall of text.
 */
function narrativePageHtml(prose: string, summary: Summary | undefined): string {
  const s: Partial<Summary> = summary ?? {};
  const bits: string[] = [];
  if (s.rounds) bits.push(plural(s.rounds, "round"));
  if (s.kills?.length) bits.push(plural(s.kills.length, "kill"));
  if (typeof s.partyDamage === "number") bits.push(`${s.partyDamage} damage dealt, ${s.enemyDamage} taken`);
  if (s.mvp) bits.push(`standout: ${s.mvp.name}`);
  const facts = bits.length
    ? `<hr><p class="ec-journal-facts"><em>${foundry.utils.escapeHTML(bits.join(" · "))}</em></p>`
    : "";
  return `<div class="ec-journal-narrative">${proseToHtml(prose)}${facts}</div>`;
}

/** Rewrite a previously written narrative page in place, or append one if it is gone. */
async function upsertNarrativePage(title: string, html: string, pageUuid: string | null | undefined): Promise<string | null> {
  if (pageUuid) {
    const page = await fromUuid(pageUuid).catch(() => null);
    if (page instanceof JournalEntryPage) {
      await page.update({ name: title, text: { content: html } });
      return page.uuid;
    }
  }
  return appendChronicleJournalPage(title, html);
}

function narrativeTitle(record: Partial<HistoryRecord> | null | undefined): string {
  const when = record?.timestamp ? new Date(record.timestamp).toLocaleString() : "";
  return `${record?.sceneName || game.i18n.localize("EC.recap.encounter")}${when ? ` — ${when}` : ""}`;
}

/** Generate a narrative for a just-closed encounter, write it to the journal, and store it on the
 *  history record. Fire-and-forget; never throws into the caller. GM-only. */
export async function narrateEncounter(enc: Encounter, recordId: string): Promise<void> {
  if (!settings.aiNarrative || !game.users?.activeGM?.isSelf) return;
  if (!(enc?.events?.length)) return;
  try {
    const prose = await generateNarrative(enc);
    if (!prose) { announceNarrative(recordId, "failed"); return; }
    const record = { id: recordId, sceneName: enc.sceneId ? game.scenes?.get(enc.sceneId)?.name : undefined, timestamp: Date.now() };
    const pageUuid = await upsertNarrativePage(narrativeTitle(record), narrativePageHtml(prose, enc.summary), null);
    await updateEntry(recordId, { narrative: prose, narrativePageUuid: pageUuid });
    announceNarrative(recordId, "ready");
    ui.notifications?.info(game.i18n.localize("EC.ai.done"));
  } catch (err) {
    console.error(`${MODULE_ID} | AI narrative failed`, err);
    announceNarrative(recordId, "failed");
    ui.notifications?.warn(game.i18n.localize("EC.ai.failed"));
  }
}

const MAX_LOCATION_CHARS = 600;

/** Where the fight happened: the scene name, and the start of the scene's linked journal text. */
function locationLines(sceneId: string | null | undefined, sceneName?: string): string[] {
  const lines: string[] = [];
  const scene = sceneId ? game.scenes?.get(sceneId) : null;
  const name = scene?.name ?? sceneName;
  if (name) lines.push(`The fight took place in ${name}.`);
  const journal = scene?.journal;
  const page = journal?.pages?.find(p => p.type === "text" && !!p.text?.content) ?? null;
  const text = page?.text?.content?.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  if (text) lines.push(`About the location: ${text.slice(0, MAX_LOCATION_CHARS)}${text.length > MAX_LOCATION_CHARS ? "…" : ""}`);
  return lines;
}

/** The brief for a stored encounter: location, an optional GM note, then the captured brief (or one
 *  rebuilt from the summary for older records). */
export function narrativeBrief(entry: HistoryRecord | null | undefined, note: string | undefined): string {
  const parts = [...locationLines(entry?.sceneId, entry?.sceneName)];
  if (note?.trim()) parts.push(`Note from the GM, to weave in where it fits: ${note.trim()}`);
  parts.push(entry?.brief || buildBriefFromSummary(entry));
  return parts.join("\n");
}

/**
 * Generate (or regenerate) the narrative for a stored encounter, replacing any existing prose and
 * rewriting its journal page in place. Unlike `narrateEncounter` this ignores the `aiNarrative`
 * toggle — that governs automatic generation on combat end; this is an explicit request.
 * Throws so the caller can surface the failure. GM-only.
 */
export async function regenerateNarrative(recordId: string, { tone, note }: { tone?: string, note?: string } = {}): Promise<string | null> {
  if (!game.user?.isGM) return null;
  const entry = await getEntry(recordId);
  if (!entry) throw new Error(`No stored encounter ${recordId}`);

  const brief = narrativeBrief(entry, note);
  const prose = (await callLLM(systemPrompt(tone), brief))?.trim();
  if (!prose) throw new Error("Model returned an empty narrative");

  const pageUuid = await upsertNarrativePage(narrativeTitle(entry), narrativePageHtml(prose, entry.summary), entry.narrativePageUuid);
  await updateEntry(recordId, { narrative: prose, narrativePageUuid: pageUuid });
  announceNarrative(recordId, "ready");
  return prose;
}
