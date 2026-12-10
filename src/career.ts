// Lifetime "career" stats, scoped to player characters (see careerScope) and stored on each sidebar actor
// as flags.encounter-chronicle.career (an unlinked token's go to its base actor) — so a character's
// history travels with it on export/import.
// GM-authoritative: only the GM folds an encounter's results in (one actor update per PC).

import { MODULE_ID, settings } from "./settings.js";
import { actorType } from "./capture.js";
import type { Career } from "./model.js";
import type { Summary, SummaryActor } from "./summarize.js";

const CAREER_KEY = "career";

/** A career record with its actor, for the leaderboard */
export type PartyCareer = Career & { actorId: string, img: string | null };

export function getCareer(actor: Actor.Implementation | null | undefined): Career | null {
  return actor?.getFlag?.(MODULE_ID, CAREER_KEY) ?? null;
}

/** Fold one encounter's per-actor results into each player-owned actor's career flag (GM only).
 *  Idempotent per encounter: re-folding the same encounter id is a no-op. */
export async function recordCareer(summary: Summary | undefined, encounterId: string, { sceneName }: { sceneName?: string } = {}): Promise<void> {
  if (!game.user?.isGM) return;
  const rounds = summary?.rounds ?? 0;
  const now = Date.now();
  for (const [actor, row] of await rowsByActor(summary?.perActor)) {
    if (!tracksCareer(actor)) continue;
    const prev: Career = actor.getFlag(MODULE_ID, CAREER_KEY) ?? {};
    if (prev.lastEncounterId && prev.lastEncounterId === encounterId) continue;
    await actor.setFlag(MODULE_ID, CAREER_KEY, {
      name: row.name ?? actor.name,
      encounters: (prev.encounters ?? 0) + 1,
      rounds: (prev.rounds ?? 0) + rounds,
      damageDealt: (prev.damageDealt ?? 0) + (row.damage ?? 0),
      damageTaken: (prev.damageTaken ?? 0) + (row.damageTaken ?? 0),
      healingDone: (prev.healingDone ?? 0) + (row.healing ?? 0),
      kills: (prev.kills ?? 0) + (row.kills ?? 0),
      hits: (prev.hits ?? 0) + (row.hits ?? 0),
      misses: (prev.misses ?? 0) + (row.misses ?? 0),
      nat20: (prev.nat20 ?? 0) + (row.nat20 ?? 0),
      nat1: (prev.nat1 ?? 0) + (row.nat1 ?? 0),
      crits: (prev.crits ?? 0) + (row.crits ?? 0),
      fumbles: (prev.fumbles ?? 0) + (row.fumbles ?? 0),
      savesMade: (prev.savesMade ?? 0) + (row.savesMade ?? 0),
      savesFailed: (prev.savesFailed ?? 0) + (row.savesFailed ?? 0),
      conditionsInflicted: (prev.conditionsInflicted ?? 0) + (row.conditionsInflicted ?? 0),
      reactions: (prev.reactions ?? 0) + (row.reactions ?? 0),
      spellSlots: (prev.spellSlots ?? 0) + (row.spellSlots ?? 0),
      consumables: (prev.consumables ?? 0) + (row.consumables ?? 0),
      deathSuccesses: (prev.deathSuccesses ?? 0) + (row.deathSuccesses ?? 0),
      deathFailures: (prev.deathFailures ?? 0) + (row.deathFailures ?? 0),
      concentrationLost: (prev.concentrationLost ?? 0) + (row.concentrationLost ?? 0),
      concentrationBroken: (prev.concentrationBroken ?? 0) + (row.concentrationBroken ?? 0),
      dealtTo: mergeTally(prev.dealtTo, row.dealtTo),
      takenFrom: mergeTally(prev.takenFrom, row.takenFrom),
      biggestHit: Math.max(prev.biggestHit ?? 0, row.maxHit ?? 0),
      biggestHitDetail: (row.maxHit ?? 0) > (prev.biggestHit ?? 0) && row.maxHitDetail
        ? { ...row.maxHitDetail, sceneName, when: now }
        : (prev.biggestHitDetail ?? null),
      firstSeen: prev.firstSeen ?? now,
      lastSeen: now,
      lastEncounterId: encounterId
    });
  }
}

const SUMMED: SummedKey[] = ["damage", "damageTaken", "healing", "kills", "hits", "misses", "nat20", "nat1", "crits", "fumbles", "savesMade", "savesFailed", "conditionsInflicted",
  "reactions", "spellSlots", "consumables", "deathSuccesses", "deathFailures", "concentrationLost", "concentrationBroken"];
const MAP_LIMIT = 12;

type SummedKey = "damage" | "damageTaken" | "healing" | "kills" | "hits" | "misses" | "nat20" | "nat1" | "crits" | "fumbles" | "savesMade" | "savesFailed" | "conditionsInflicted"
  | "reactions" | "spellSlots" | "consumables" | "deathSuccesses" | "deathFailures" | "concentrationLost" | "concentrationBroken";

/** Add one encounter's name -> damage map into a running one, keeping the largest entries. */
function mergeTally(prev: Record<string, number> | undefined, next: Record<string, number> | undefined): Record<string, number> {
  const out: Record<string, number> = { ...(prev ?? {}) };
  for (const [name, n] of Object.entries(next ?? {})) out[name] = (out[name] ?? 0) + (Number(n) || 0);
  return Object.fromEntries(Object.entries(out).sort((a, b) => b[1] - a[1]).slice(0, MAP_LIMIT));
}

/** The sidebar actor a row is about: an unlinked token's base actor, so its career outlives the token */
async function careerActor(uuid: string): Promise<Actor.Implementation | null> {
  const doc = await fromUuid(uuid);
  if (!(doc instanceof Actor)) return null;
  return doc.isToken ? game.actors?.get(doc.id ?? "") ?? null : doc;
}

/** One row per sidebar actor: several tokens of one actor (linked or not) in the fight are a row each in the summary. */
async function rowsByActor(perActor: SummaryActor[] | undefined): Promise<[Actor.Implementation, SummaryActor][]> {
  const byActor = new Map<string, [Actor.Implementation, SummaryActor]>();
  for (const row of perActor ?? []) {
    const actor = row.uuid ? await careerActor(row.uuid) : null;
    if (!actor?.id) continue;
    const prev = byActor.get(actor.id)?.[1];
    if (!prev) { byActor.set(actor.id, [actor, { ...row }]); continue; }
    for (const k of SUMMED) prev[k] = (prev[k] ?? 0) + (row[k] ?? 0);
    if ((row.maxHit ?? 0) > (prev.maxHit ?? 0)) { prev.maxHit = row.maxHit; prev.maxHitDetail = row.maxHitDetail; }
    prev.dealtTo = mergeTally(prev.dealtTo, row.dealtTo);
    prev.takenFrom = mergeTally(prev.takenFrom, row.takenFrom);
  }
  return [...byActor.values()];
}

/** Career records for every player-owned actor that has one, for the leaderboard view. */
/** Whether an actor keeps career stats: player-owned actors, or with the "all player characters"
 *  setting any character actor (GM-run companions, solo play). */
export function tracksCareer(actor: Actor.Implementation | null | undefined): actor is Actor.Implementation {
  if (!actor) return false;
  return settings.careerScope === "characters" ? actorType(actor) === "character" || actor.hasPlayerOwner : actor.hasPlayerOwner;
}

export function getPartyCareers(): PartyCareer[] {
  const out: PartyCareer[] = [];
  for (const actor of game.actors ?? []) {
    if (!tracksCareer(actor)) continue;
    const c = actor.getFlag(MODULE_ID, CAREER_KEY);
    if (c) out.push({ actorId: actor.id!, img: actor.img, ...c });
  }
  return out;
}

export async function resetActorCareer(actorId: string | undefined): Promise<void> {
  const actor = actorId ? game.actors?.get(actorId) : undefined;
  if (actor?.getFlag(MODULE_ID, CAREER_KEY)) await actor.unsetFlag(MODULE_ID, CAREER_KEY);
}

export async function resetAllCareers(): Promise<void> {
  for (const actor of game.actors ?? []) {
    if (actor.getFlag(MODULE_ID, CAREER_KEY)) await actor.unsetFlag(MODULE_ID, CAREER_KEY);
  }
}
