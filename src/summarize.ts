// Pure award/highlight engine: events in -> summary out. No Foundry dependencies, so it is
// trivially unit-testable. Missing fields skip an award rather than throwing.

import { present } from "./util.js";
import type { ChronicleEvent, Difficulty, EndState, HitDetail, MvpWeights, Participant } from "./model.js";

export const DEFAULT_MVP_WEIGHTS: MvpWeights = { damage: 1, kill: 25, clutchSave: 15, heal: 0.5 };

const CONCENTRATION_WINDOW_MS = 30000;

/** Events in telling order: a concentration save and its end, which midi resolves before it
 *  finishes the attack that caused them, follow that attack. */
export function narrativeOrder(events: ChronicleEvent[]): ChronicleEvent[] {
  const ids = new Set(events.map(e => e.id));
  const followers = new Map<string, ChronicleEvent[]>();
  for (const e of events) {
    if (!e.afterEventId || !ids.has(e.afterEventId) || e.afterEventId === e.id) continue;
    if (!followers.has(e.afterEventId)) followers.set(e.afterEventId, []);
    followers.get(e.afterEventId)!.push(e);
  }
  const out: ChronicleEvent[] = [];
  for (const e of events) {
    if (e.afterEventId && ids.has(e.afterEventId) && e.afterEventId !== e.id) continue;
    out.push(e);
    for (const f of followers.get(e.id) ?? []) out.push({ ...f, round: e.round });
  }
  return out;
}

/** Credit each broken concentration to whoever damaged the caster. Concentration counts as broken
 *  when the caster failed a concentration save or was at 0 HP as it ended; the breaker is the source
 *  of the damage to the caster nearest in time. Times are when the GM received each event (recvAt):
 *  midi finishes a workflow after its concentration check, so the damage can arrive after the end.
 *  Mutates the concentrationEnded events. */
export function attributeConcentration(events: ChronicleEvent[]): ChronicleEvent[] {
  const near = (a: ChronicleEvent, b: ChronicleEvent) => a.recvAt != null && Math.abs(a.recvAt - b.recvAt!) <= CONCENTRATION_WINDOW_MS;
  for (const end of events) {
    if (end.kind !== "concentrationEnded" || end.brokenByUuid || end.recvAt == null) continue;
    const failed = events.some(e => e.kind === "concentrationSave" && e.success === false && e.sourceUuid === end.sourceUuid && near(e, end));
    if (!failed && !end.downed) continue;
    const hits = events.filter(e => e.sourceUuid && e.sourceUuid !== end.sourceUuid && near(e, end)
      && (e.damageByTarget ?? []).some(t => t.uuid === end.sourceUuid && (t.amount ?? 0) > 0));
    const hit = hits.sort((a, b) => Math.abs(a.recvAt! - end.recvAt!) - Math.abs(b.recvAt! - end.recvAt!))[0];
    if (!hit) continue;
    Object.assign(end, { brokenByUuid: hit.sourceUuid, brokenByTokenUuid: hit.sourceTokenUuid, brokenByName: hit.sourceName, brokenByDisposition: hit.sourceDisposition, afterEventId: hit.id });
    const save = events.find(e => e.kind === "concentrationSave" && e.success === false && e.sourceUuid === end.sourceUuid && near(e, end) && !e.afterEventId);
    if (save) save.afterEventId = hit.id;
  }
  return events;
}

/** What summarize reads of an encounter */
export interface SummaryInput {
  rounds?: number;
  events?: ChronicleEvent[];
  endState?: EndState[];
  difficulty?: Difficulty | null;
}

/** One combatant's running totals */
interface Tally {
  key: string;
  uuid: string;
  name: string;
  disposition?: number;
  damage: number;
  healing: number;
  damageTaken: number;
  kills: number;
  hits: number;
  misses: number;
  nat20: number;
  nat1: number;
  crits: number;
  fumbles: number;
  maxHit: number;
  maxHitDetail?: HitDetail;
  savesMade: number;
  savesFailed: number;
  conditionsInflicted: number;
  score: number;
  img?: string | null;
  reactions: number;
  spellSlots: number;
  slotLevels: Record<number, number>;
  consumables: number;
  deathSuccesses: number;
  deathFailures: number;
  stabilized: number;
  concentrationLost: number;
  concentrationBroken: number;
  lostTo: string[];
  dealtTo: Record<string, number>;
  takenFrom: Record<string, number>;
}

type TallyNumber = { [K in keyof Tally]-?: Tally[K] extends number ? K : never }[keyof Tally];

export interface BiggestHit {
  value: number;
  sourceName?: string | null;
  sourceDisposition?: number;
  itemName?: string | null;
  targetName?: string | null;
  round?: number;
  cpr: boolean;
}

export type Summary = ReturnType<typeof summarize>;
export type SummaryActor = Summary["perActor"][number];

/** @param weights partial override of DEFAULT_MVP_WEIGHTS */
export function summarize(encounter: SummaryInput | null | undefined, weights?: Partial<MvpWeights> | null) {
  const MVP_WEIGHTS = { ...DEFAULT_MVP_WEIGHTS, ...(weights ?? {}) };
  const events = encounter?.events ?? [];
  // Final state per actor, when it was captured. A drop to 0 HP is an event; whether it was a death
  // is a state — a character healed back up before the fight ended is not a casualty.
  const endByUuid = new Map((encounter?.endState ?? []).map(e => [e.uuid, e]));
  const isFatal = (uuid: string | null | undefined) => {
    const end = uuid ? endByUuid.get(uuid) : undefined;
    if (!end) return true;            // gone from the field (or no snapshot) — treat as a death
    return end.dead || end.hp <= 0;
  };
  // An actor fighting with several tokens (five tokens of one linked goblin actor) is counted per
  // token; otherwise per actor, so events that only know the actor (conditions) still land in the
  // same row. `uuid` stays the actor's, for career stats.
  const tokensByActor = new Map<string, Set<string>>();
  const noteToken = (uuid: string | null | undefined, tokenUuid: string | null | undefined) => {
    if (!uuid || !tokenUuid) return;
    if (!tokensByActor.has(uuid)) tokensByActor.set(uuid, new Set());
    tokensByActor.get(uuid)!.add(tokenUuid);
  };
  for (const ev of events) {
    noteToken(ev.sourceUuid, ev.sourceTokenUuid);
    for (const t of [...(ev.targets ?? []), ...(ev.damageByTarget ?? [])]) noteToken(t.uuid, t.tokenUuid);
  }
  const keyFor = (uuid: string, tokenUuid: string | null | undefined) => ((tokensByActor.get(uuid)?.size ?? 0) > 1 ? (tokenUuid ?? uuid) : uuid);

  const byActor = new Map<string, Tally>();

  const bucket = (uuid: string | null | undefined, name: string | null | undefined, disposition: number | undefined, tokenUuid: string | null | undefined): Tally | null => {
    if (!uuid) return null;
    const key = keyFor(uuid, tokenUuid);
    let b = byActor.get(key);
    if (!b) {
      b = { key, uuid, name: name ?? uuid, disposition: undefined, damage: 0, healing: 0, damageTaken: 0,
            kills: 0, hits: 0, misses: 0, nat20: 0, nat1: 0, crits: 0, fumbles: 0, maxHit: 0,
            savesMade: 0, savesFailed: 0, conditionsInflicted: 0, score: 0,
            img: undefined, reactions: 0, spellSlots: 0, slotLevels: {}, consumables: 0,
            deathSuccesses: 0, deathFailures: 0, stabilized: 0, concentrationLost: 0, concentrationBroken: 0, lostTo: [],
            dealtTo: {}, takenFrom: {} };
      byActor.set(key, b);
    }
    if (name) b.name = name;
    if (disposition != null) b.disposition = disposition;
    return b;
  };

  let biggestHit: BiggestHit | null = null;
  let partyDamage = 0, enemyDamage = 0;
  const killEvents: ChronicleEvent[] = [];
  const reviveEvents: ChronicleEvent[] = [];
  const damageByType: Record<string, number> = {};      // type -> total dealt
  const conditionCounts: Record<string, number> = {};   // label -> count

  for (const ev of events) {
    const src = bucket(ev.sourceUuid, ev.sourceName, ev.sourceDisposition, ev.sourceTokenUuid);
    if (src) {
      if (ev.sourceImg && !src.img) src.img = ev.sourceImg;
      if (ev.reaction) src.reactions += 1;
      if (ev.spellSlot) { src.spellSlots += 1; src.slotLevels[ev.spellSlot] = (src.slotLevels[ev.spellSlot] ?? 0) + 1; }
      if (ev.consumable) src.consumables += 1;
    }

    if (ev.kind === "attack" || ev.kind === "spell" || ev.kind === "damage") {
      if (src) {
        if (ev.hit === true) src.hits += 1;
        else if (ev.hit === false) src.misses += 1;
        // Prefer the natural die; fall back to crit/fumble only when the die is unknown.
        if (ev.d20 === 20 || (ev.d20 == null && ev.crit)) src.nat20 += 1;
        if (ev.d20 === 1 || (ev.d20 == null && ev.fumble)) src.nat1 += 1;
        // Critical hits / fumbles as their own metric (a crit can be an expanded-range non-20).
        if (ev.crit) src.crits += 1;
        if (ev.fumble) src.fumbles += 1;
      }
      const dmg = ev.totalDamage ?? 0;
      if (dmg > 0) {
        if (src) src.damage += dmg;
        const single = ev.maxSingleHit ?? dmg;   // largest single-target hit, not the AoE sum
        if (src && single > src.maxHit) {
          src.maxHit = single;
          src.maxHitDetail = { value: single, itemName: ev.itemName, targetName: ev.targets?.length === 1 ? ev.targets[0]?.name : undefined, round: ev.round };
        }
        if (!biggestHit || single > biggestHit.value) {
          biggestHit = { value: single, sourceName: ev.sourceName, sourceDisposition: ev.sourceDisposition, itemName: ev.itemName, targetName: ev.targets?.length === 1 ? ev.targets[0]?.name : undefined, round: ev.round, cpr: !!ev.cpr };
        }
        for (const [type, n] of Object.entries(ev.damageByType ?? {})) damageByType[type] = (damageByType[type] ?? 0) + n;
      } else if (dmg < 0 && src) {
        src.healing += -dmg;
      }
      // Damage taken, per target (drives the Tank award; disposition lets us scope to allies).
      for (const t of ev.damageByTarget ?? []) {
        const tb = bucket(t.uuid, t.name, t.disposition, t.tokenUuid);
        if (!tb || (t.amount ?? 0) <= 0) continue;
        tb.damageTaken += t.amount;
        // Who hurt whom, for each side's nemesis and favourite target.
        if (src && src !== tb) {
          if (t.name) src.dealtTo[t.name] = (src.dealtTo[t.name] ?? 0) + t.amount;
          if (src.name) tb.takenFrom[src.name] = (tb.takenFrom[src.name] ?? 0) + t.amount;
        }
      }
    }

    if (ev.kind === "heal" && src) src.healing += Math.abs(ev.totalDamage ?? 0);

    if (ev.kind === "kill") {
      killEvents.push(ev);
      if (src) src.kills += 1;
    }

    if (ev.kind === "revive") reviveEvents.push(ev);

    if (ev.kind === "save" && src) {
      if (ev.saved === true) src.savesMade += 1;
      else if (ev.saved === false) src.savesFailed += 1;
    }

    if (ev.kind === "deathSave" && src) {
      if (ev.success) src.deathSuccesses += 1; else src.deathFailures += 1;
      if (ev.stabilized) src.stabilized += 1;
    }

    if (ev.kind === "concentrationEnded" && src) {
      src.concentrationLost += 1;
      if (ev.brokenByUuid) {
        const breaker = bucket(ev.brokenByUuid, ev.brokenByName, ev.brokenByDisposition, ev.brokenByTokenUuid);
        if (breaker) breaker.concentrationBroken += 1;
        if (ev.brokenByName && !src.lostTo.includes(ev.brokenByName)) src.lostTo.push(ev.brokenByName);
      }
    }

    if (ev.kind === "condition") {
      if (src) src.conditionsInflicted += 1;
      const label = ev.conditionLabel ?? ev.conditionId;
      if (label) conditionCounts[label] = (conditionCounts[label] ?? 0) + 1;
    }

    // Damage *dealt by* each side, keyed on the source's disposition (lines up with the per-actor
    // totals). Sources with no clear allegiance (neutral, environment) count toward neither.
    if ((ev.totalDamage ?? 0) > 0) {
      if (ev.sourceDisposition === 1) partyDamage += ev.totalDamage!;
      else if (ev.sourceDisposition === -1) enemyDamage += ev.totalDamage!;
    }
  }

  for (const b of byActor.values()) {
    b.score = b.damage * MVP_WEIGHTS.damage + b.kills * MVP_WEIGHTS.kill
      + b.savesMade * MVP_WEIGHTS.clutchSave + b.healing * MVP_WEIGHTS.heal;
  }

  const actors = [...byActor.values()];
  // Most "party" awards prefer allies (disposition 1); fall back to everyone if disposition is unknown.
  const friendly = actors.filter(a => a.disposition === 1);
  const pool = friendly.length ? friendly : actors;
  const topOf = (arr: Tally[], key: TallyNumber) => arr.filter(a => (a[key] ?? 0) > 0).sort((a, b) => b[key] - a[key])[0] ?? null;

  const mvp = topOf(pool, "score");
  const tank = topOf(pool, "damageTaken");
  const healer = topOf(pool, "healing");
  const luckiest = topOf(pool, "nat20");
  const unluckiest = topOf(pool, "nat1");
  const whiffer = topOf(pool, "misses");
  const ironWill = topOf(pool, "savesMade");
  const doomed = topOf(pool, "savesFailed");
  const crowdControl = topOf(pool, "conditionsInflicted");
  const spellbreaker = topOf(pool, "concentrationBroken");

  const firstKill = killEvents.find(k => !k.unattributed && k.sourceName) ?? null;
  const firstBlood = firstKill ? { name: firstKill.sourceName, targetName: firstKill.targets?.[0]?.name, round: firstKill.round } : null;

  // Multikill — most kills by one source within a single round (>= 2).
  const perSourceRound: Record<string, { name?: string | null, round?: number, count: number }> = {};
  for (const k of killEvents) {
    if (k.unattributed || !k.sourceUuid) continue;
    const key = `${k.sourceUuid}|${k.round ?? 0}`;
    (perSourceRound[key] ??= { name: k.sourceName, round: k.round, count: 0 }).count += 1;
  }
  const bestMulti = Object.values(perSourceRound).sort((a, b) => b.count - a.count)[0];
  const multikill = bestMulti && bestMulti.count >= 2 ? bestMulti : null;

  const topType = Object.entries(damageByType).sort((a, b) => b[1] - a[1])[0];
  const topDamageType = topType ? { type: topType[0], value: Math.round(topType[1]) } : null;
  const conditions = Object.entries(conditionCounts).sort((a, b) => b[1] - a[1]).map(([label, count]) => ({ label, count }));

  const endState = encounter?.endState ?? [];
  const topKey = (map: Record<string, number> | undefined) => Object.entries(map ?? {}).sort((a, b) => b[1] - a[1])[0]?.[0];
  const killMeta = killEvents.map(k => {
    const t: Participant = k.targets?.[0] ?? {};
    return {
      sourceUuid: k.sourceUuid, sourceName: k.sourceName,
      targetUuid: t.uuid, targetName: t.name, targetDisposition: t.disposition,
      itemName: k.itemName, round: k.round, cpr: !!k.cpr,
      unattributed: k.unattributed ?? !k.sourceName,
      fatal: isFatal(t.uuid)
    };
  });

  return {
    rounds: encounter?.rounds ?? 0,
    eventCount: events.length,
    partyDamage, enemyDamage,
    mvp: mvp && (mvp.score > 0) ? { name: mvp.name, img: mvp.img, score: Math.round(mvp.score), damage: Math.round(mvp.damage), kills: mvp.kills } : null,
    biggestHit,
    kills: killMeta,
    foeDeaths: killMeta.filter(k => k.fatal && k.targetDisposition === -1).length,
    partyLosses: killMeta.filter(k => k.fatal && k.targetDisposition === 1).map(k => k.targetName).filter(present),
    // Went down and got back up: narrated as a near miss, never as a casualty.
    knockdowns: killMeta.filter(k => !k.fatal).map(k => ({ name: k.targetName, disposition: k.targetDisposition, round: k.round })).filter(k => k.name),
    revives: reviveEvents.map(r => ({ sourceName: r.sourceName, targetName: r.targets?.[0]?.name, itemName: r.itemName, round: r.round, unattributed: !!r.unattributed })),
    endState: endState.length ? endState : undefined,
    stillDown: endState.filter(e => e.disposition === 1 && (e.dead || e.hp <= 0)).map(e => e.name).filter(present),
    partyStanding: endState.filter(e => e.disposition === 1 && !e.dead && e.hp > 0).map(e => e.name).filter(present),
    luckiest: luckiest ? { name: luckiest.name, nat20: luckiest.nat20 } : null,
    unluckiest: unluckiest ? { name: unluckiest.name, nat1: unluckiest.nat1 } : null,
    whiffer: whiffer ? { name: whiffer.name, misses: whiffer.misses } : null,
    tank: tank ? { name: tank.name, damageTaken: Math.round(tank.damageTaken) } : null,
    healer: healer ? { name: healer.name, healing: Math.round(healer.healing) } : null,
    ironWill: ironWill ? { name: ironWill.name, saves: ironWill.savesMade } : null,
    doomed: doomed ? { name: doomed.name, fails: doomed.savesFailed } : null,
    crowdControl: crowdControl ? { name: crowdControl.name, conditions: crowdControl.conditionsInflicted } : null,
    spellbreaker: spellbreaker ? { name: spellbreaker.name, count: spellbreaker.concentrationBroken } : null,
    firstBlood, multikill, topDamageType, conditions,
    difficulty: encounter?.difficulty ?? undefined,
    deathSaves: actors.filter(a => a.deathSuccesses || a.deathFailures).map(a => ({ name: a.name, made: a.deathSuccesses, failed: a.deathFailures, stabilized: a.stabilized > 0 })),
    concentrationLost: actors.filter(a => a.concentrationLost).map(a => ({ name: a.name, count: a.concentrationLost, brokenBy: a.lostTo })),
    resources: {
      spellSlots: friendly.reduce((n, a) => n + a.spellSlots, 0),
      consumables: friendly.reduce((n, a) => n + a.consumables, 0),
      reactions: friendly.reduce((n, a) => n + a.reactions, 0)
    },
    perActor: actors.map(a => ({ uuid: a.uuid, key: a.key, name: a.name, disposition: a.disposition, damage: Math.round(a.damage), healing: Math.round(a.healing), damageTaken: Math.round(a.damageTaken), kills: a.kills, hits: a.hits, misses: a.misses, nat20: a.nat20, nat1: a.nat1, crits: a.crits, fumbles: a.fumbles, maxHit: Math.round(a.maxHit), savesMade: a.savesMade, savesFailed: a.savesFailed, conditionsInflicted: a.conditionsInflicted,
      img: a.img, reactions: a.reactions, spellSlots: a.spellSlots, slotLevels: a.slotLevels, consumables: a.consumables,
      deathSuccesses: a.deathSuccesses, deathFailures: a.deathFailures, concentrationLost: a.concentrationLost, concentrationBroken: a.concentrationBroken,
      dealtTo: a.dealtTo, takenFrom: a.takenFrom, nemesis: topKey(a.takenFrom), favouriteTarget: topKey(a.dealtTo),
      maxHitDetail: a.maxHitDetail })),
    damageChart: damageChart(actors)
  };
}

/** Damage dealt per combatant for the recap's bar chart: the top dealers, each with its bar as a
 *  percentage of the highest, and its side (party / foe / other). */
function damageChart(actors: Tally[], limit = 8) {
  const rows = actors.filter(a => a.damage > 0).sort((a, b) => b.damage - a.damage).slice(0, limit);
  const max = rows[0]?.damage ?? 0;
  return rows.map(a => ({
    name: a.name, img: a.img, damage: Math.round(a.damage),
    pct: max ? Math.max(2, Math.round((a.damage / max) * 100)) : 0,
    side: a.disposition === 1 ? "party" : a.disposition === -1 ? "foe" : "other"
  }));
}
