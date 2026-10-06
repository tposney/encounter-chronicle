// Lifetime "career" stats, scoped to player-owned actors and stored on each actor as
// flags.encounter-chronicle.career — so a character's history travels with it on export/import.
// GM-authoritative: only the GM folds an encounter's results in (one actor update per PC).

import { MODULE_ID } from "./settings.mjs";

const CAREER_KEY = "career";

export function getCareer(actor) {
  return actor?.getFlag?.(MODULE_ID, CAREER_KEY) ?? null;
}

/** Fold one encounter's per-actor results into each player-owned actor's career flag (GM only).
 *  Idempotent per encounter: re-folding the same encounter id is a no-op. */
export async function recordCareer(summary, encounterId) {
  if (!game.user?.isGM) return;
  const rounds = summary?.rounds ?? 0;
  const now = Date.now();
  for (const row of rowsByActor(summary?.perActor)) {
    if (!row.uuid) continue;
    const actor = await fromUuid(row.uuid);
    if (!actor?.hasPlayerOwner) continue;                     // player characters only
    const prev = actor.getFlag(MODULE_ID, CAREER_KEY) ?? {};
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
      biggestHit: Math.max(prev.biggestHit ?? 0, row.maxHit ?? 0),
      firstSeen: prev.firstSeen ?? now,
      lastSeen: now,
      lastEncounterId: encounterId
    });
  }
}

const SUMMED = ["damage", "damageTaken", "healing", "kills", "hits", "misses", "nat20", "nat1", "crits", "fumbles", "savesMade", "savesFailed", "conditionsInflicted"];

/** One row per actor: an actor with several tokens in the fight has a row per token in the summary. */
function rowsByActor(perActor) {
  const byUuid = new Map();
  for (const row of perActor ?? []) {
    if (!row.uuid) continue;
    const prev = byUuid.get(row.uuid);
    if (!prev) { byUuid.set(row.uuid, { ...row }); continue; }
    for (const k of SUMMED) prev[k] = (prev[k] ?? 0) + (row[k] ?? 0);
    prev.maxHit = Math.max(prev.maxHit ?? 0, row.maxHit ?? 0);
  }
  return [...byUuid.values()];
}

/** Career records for every player-owned actor that has one, for the leaderboard view. */
export function getPartyCareers() {
  const out = [];
  for (const actor of game.actors ?? []) {
    if (!actor.hasPlayerOwner) continue;
    const c = actor.getFlag(MODULE_ID, CAREER_KEY);
    if (c) out.push({ actorId: actor.id, img: actor.img, ...c });
  }
  return out;
}

export async function resetActorCareer(actorId) {
  const actor = game.actors?.get(actorId);
  if (actor?.getFlag(MODULE_ID, CAREER_KEY)) await actor.unsetFlag(MODULE_ID, CAREER_KEY);
}

export async function resetAllCareers() {
  for (const actor of game.actors ?? []) {
    if (actor.getFlag(MODULE_ID, CAREER_KEY)) await actor.unsetFlag(MODULE_ID, CAREER_KEY);
  }
}
