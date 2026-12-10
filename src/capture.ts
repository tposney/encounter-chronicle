// Builds ChronicleEvents from midi-next's cues and world facts, on the active GM (which gets every cue and every
// fact handled "gm"). A use is recorded from its use.end cue: its per-target outcomes give damage applied by type,
// saves, drops to 0 and the attack's die. Damage no use applied, death and concentration saves and concentration
// ending come from facts. Conditions and the combat itself come from Foundry's hooks. Every field is optional; no
// source object is changed.

import type { ChronicleEvent, DamageTarget, Difficulty, DifficultyRating, Encounter, EndState, Participant } from "./model.js";
import { field, str } from "./util.js";
import type { Dnd5eActorSystem, MidiConcentrationChanged, MidiConcentrationRolled, MidiCue, MidiDamageApplied, MidiDeathSaveRolled, MidiFactAbout, MidiHpChanged } from "./types.js";

type CombatMarker = Pick<ChronicleEvent, "combatId" | "round" | "turn">;
/** A combat as captureEndState / computeDifficulty read it (tests pass plain objects) */
interface CombatLike {
  combatants?: Iterable<{ actor?: Actor.Implementation | null, token?: { name?: string, disposition?: number } | null }>;
}

/** dnd5e's system data of an actor (fvtt-types has no dnd5e types) */
export function actorSystem(actor: Actor.Implementation | null | undefined): Dnd5eActorSystem | undefined {
  return actor?.system as Dnd5eActorSystem | undefined;
}

/** An actor's type as a plain string (fvtt-types knows no dnd5e actor types) */
export const actorType = (actor: Actor.Implementation): string => actor.type;

function now(): number {
  return game.time?.worldTime ?? 0;   // deterministic, survives reload
}

/** The started combat an actor is fighting in: the one listing it as a combatant, else the viewed
 *  combat if that has started. Null outside combat — nothing is captured then. */
export function combatFor(actor: Actor.Implementation | null | undefined): Combat.Implementation | null {
  const started = game.combats?.filter(c => c.started) ?? [];
  if (actor) {
    // A live actor from a hook or workflow is a stored document; Foundry matches unlinked token actors by identity.
    const own = started.find(c => c.getCombatantsByActor?.(actor as Actor.Stored)?.length);
    if (own) return own;
  }
  return game.combat?.started ? game.combat : null;
}

function combatMarker(combat: Combat.Implementation | null): CombatMarker {
  return combat ? { combatId: combat.id, round: combat.round, turn: combat.turn } : {};
}

/** An actor's disposition: its token's when it has one (unlinked), else its prototype token's. */
function dispositionOf(actor: Actor.Implementation | null | undefined): number | undefined {
  return actor?.token?.disposition ?? actor?.prototypeToken?.disposition;
}

function actorTarget(actor: Actor.Implementation | null | undefined): Participant {
  return { uuid: actor?.uuid, tokenUuid: actor?.token?.uuid, name: actor?.token?.name ?? actor?.name, disposition: dispositionOf(actor) };
}

/** A token's creature and the token's name and disposition; an actor's when the uuid names one */
function participant(uuid: string | undefined): Participant & { actor?: Actor.Implementation } {
  const doc: unknown = uuid ? fromUuidSync(uuid, { strict: false }) : null;
  if (doc instanceof TokenDocument) return { uuid: doc.actor?.uuid ?? doc.uuid, tokenUuid: doc.uuid, name: doc.name, disposition: doc.disposition, actor: doc.actor ?? undefined };
  if (doc instanceof Actor) return { ...actorTarget(doc), actor: doc };
  return {};
}

const hpOf = (actor: Actor.Implementation | undefined) => Number(actorSystem(actor)?.attributes?.hp?.value) || 0;
const sumOf = (byType: Record<string, number>) => Object.values(byType).reduce((total, n) => total + (Number(n) || 0), 0);

/**
 * midi's concentration check: a save on a temporary item (not in the actor's items) that only its own creature makes.
 * Its concentration.rolled fact is what is recorded.
 */
function isConcentrationCheck(cue: MidiCue): boolean {
  if (cue.item && fromUuidSync(cue.item, { strict: false })) return false;
  const [only, ...rest] = cue.outcomes;
  return !!only && !rest.length && only.target === cue.source && !!only.save && !only.attack && !only.damage;
}

/**
 * Everything a finished use did, from midi-next's use.end cue: the use itself (damage and healing it applied, its
 * attack's d20, criticals, resources spent), each target's save (credited to the saver), and each target it dropped
 * to 0 hit points or brought back from 0.
 */
export function eventsFromUseCue(cue: MidiCue): ChronicleEvent[] {
  if (cue.cue !== "use.end" || cue.part) return [];
  const source = participant(cue.source ?? cue.actor);
  const itemDoc: unknown = cue.item ? fromUuidSync(cue.item, { strict: false }) : null;
  const item = itemDoc instanceof Item ? itemDoc : null;
  const actor = source.actor ?? (item?.parent instanceof Actor ? item.parent : undefined);
  if (!actor || isConcentrationCheck(cue)) return [];
  const combat = combatFor(actor);
  if (!combat) return [];
  const marker = { ts: now(), ...combatMarker(combat) };
  const activityDoc: unknown = cue.activity ? fromUuidSync(cue.activity, { strict: false }) : null;
  const activityType = str(field(activityDoc, "type"));
  const activation = str(field(field(activityDoc, "activation"), "type"));
  const by = {
    sourceUuid: actor.uuid, sourceTokenUuid: source.tokenUuid, sourceName: source.name ?? actor.name,
    sourceDisposition: source.disposition ?? dispositionOf(actor), itemName: cue.itemName ?? item?.name
  };
  const cpr = !!field(item?.flags, "chris-premades");

  let damage = 0, healing = 0, maxSingle = 0;
  const damageByType: Record<string, number> = {};
  const damageByTarget: DamageTarget[] = [];
  const out: ChronicleEvent[] = [];
  const targets = cue.targets.map(uuid => participant(uuid));
  for (const outcome of cue.outcomes) {
    const target = participant(outcome.target);
    const { actor: targetActor, ...who } = target;
    if (outcome.save) {
      out.push({ id: foundry.utils.randomID(), ...marker, kind: "save", saved: outcome.save.success, ability: outcome.save.ability, dc: outcome.save.dc,
        d20: outcome.save.natural, sourceUuid: who.uuid, sourceTokenUuid: who.tokenUuid, sourceName: who.name, sourceDisposition: who.disposition });
    }
    const d = outcome.damage;
    if (!d) continue;
    const lost = (d.hp ?? 0) + (d.temp ?? 0);
    const healed = d.healed ?? 0;
    damage += lost;
    healing += healed;
    maxSingle = Math.max(maxSingle, lost);
    for (const [type, n] of Object.entries(d.applied)) if (n > 0 && type !== "healing" && type !== "temphp") damageByType[type] = (damageByType[type] ?? 0) + n;
    if (lost || healed) damageByTarget.push({ ...who, amount: lost - healed });
    if (d.droppedToZero) out.push({ id: foundry.utils.randomID(), ...marker, kind: "kill", ...by, cpr, targets: [who] });
    // Brought back from 0: it had 0 or less before this healing
    else if (healed > 0 && targetActor && hpOf(targetActor) > 0 && hpOf(targetActor) - healed <= 0) {
      out.push({ id: foundry.utils.randomID(), ...marker, kind: "revive", ...by, newHP: hpOf(targetActor), targets: [who] });
    }
  }

  const attack = cue.outcomes.filter(o => o.attack);
  const total = damage - healing;
  const kind: ChronicleEvent["kind"] = attack.length ? "attack" : total > 0 ? "damage" : total < 0 ? "heal" : "spell";
  const spellLevel = cue.tags?.spellLevel;
  const itemType = item?.type ?? cue.sound?.itemType;
  const targetsDown = total === 0 && targets.length > 0 && targets.every(t => t.actor && hpOf(t.actor) <= 0);
  out.unshift({
    id: foundry.utils.randomID(), ...marker, kind, ...by, sourceImg: actor.img,
    activityType, spellLevel,
    targets: targets.map(({ actor: _actor, ...who }) => who),
    hit: attack.length ? attack.some(o => o.attack?.hit) : undefined,
    targetsDown: targetsDown || undefined,
    crit: !!cue.critical, fumble: !!cue.fumble,
    d20: cue.attackRoll?.natural,
    cpr,
    reaction: activation === "reaction" || undefined,
    spellSlot: itemType === "spell" && Number(spellLevel) > 0 ? Number(spellLevel) : undefined,
    consumable: itemType === "consumable" || undefined,
    totalDamage: total,
    maxSingleHit: maxSingle,
    damageByType,
    damageByTarget
  });
  return out;
}

const SKIP_STATUSES = new Set(["dead", "unconscious"]);   // covered by kills, not "crowd control"

/** A condition (status effect) applied to an actor, attributed to the effect's origin if known.
 *  Only real dnd5e conditions count — CONFIG.statusEffects also holds action-economy markers
 *  (reaction / bonus action), cover, concentration, flanking, etc., which are not "crowd control". */
export function eventFromCondition(effect: ActiveEffect.Implementation): ChronicleEvent | null {
  const conditionTypes = CONFIG.DND5E?.conditionTypes ?? {};
  const implies = (s: string) => conditionTypes[s]?.statuses ?? [];
  const all = [...(effect?.statuses ?? [])];
  // The effect's own condition, not one it implies (Unconscious carries Incapacitated).
  const id = all.find(s => conditionTypes[s] && !SKIP_STATUSES.has(s) && !all.some(o => implies(o).includes(s)));
  if (!id) return null;
  const target = effect.parent;
  if (!(target instanceof Actor)) return null;
  // Not newly inflicted when the target already has it from another effect, directly, implied
  // (Incapacitated by Unconscious) or as a rider (Prone with Unconscious).
  const others = new Set<string>();
  for (const e of target.effects) if (e.id !== effect.id) for (const s of e.statuses ?? []) others.add(s);
  if (others.has(id) || [...others].some(o => implies(o).includes(id) || (conditionTypes[o]?.riders ?? []).includes(id))) return null;
  const combat = combatFor(target);
  if (!combat) return null;
  const cfg = CONFIG.statusEffects?.find(c => c.id === id);
  const origin: unknown = effect.origin ? fromUuidSync(effect.origin) : null;
  const srcActor = origin instanceof Actor ? origin : (field(origin, "actor") ?? field(origin, "parent"));
  const src = srcActor instanceof Actor ? srcActor : null;
  if (src && src.uuid === target.uuid) return null;     // self-applied isn't crowd control
  return {
    id: foundry.utils.randomID(), ts: now(), ...combatMarker(combat), kind: "condition",
    conditionId: id, conditionLabel: cfg?.name ? game.i18n.localize(cfg.name) : id,
    sourceUuid: src?.uuid, sourceTokenUuid: src?.token?.uuid, sourceName: src?.token?.name ?? src?.name, sourceDisposition: dispositionOf(src),
    targets: [{ uuid: target.uuid, tokenUuid: target.token?.uuid, name: target.token?.name ?? target.name, disposition: dispositionOf(target) }]
  };
}

/** A fact's creature */
function factActor(payload: MidiFactAbout): Actor.Implementation | null {
  const doc: unknown = fromUuidSync(payload.actorUuid, { strict: false });
  return doc instanceof Actor ? doc : null;
}

function self(actor: Actor.Implementation) {
  return { sourceUuid: actor.uuid, sourceTokenUuid: actor.token?.uuid, sourceName: actor.token?.name ?? actor.name, sourceDisposition: dispositionOf(actor) };
}

/**
 * Damage or healing no use applied (creature.damaged / creature.healed without a workflow: a rule's damage, a region,
 * a macro). Hit points set directly (a sheet edit) aren't damage dealt; their drop to 0 is recorded from hp.changed.
 */
export function eventFromOutsideDamage(payload: MidiDamageApplied, healing: boolean): ChronicleEvent | null {
  if (payload.workflowId || payload.direct || !payload.amount) return null;
  const actor = factActor(payload);
  const combat = combatFor(actor);
  if (!actor || !combat) return null;
  const target = actorTarget(actor);
  const amount = healing ? -payload.amount : payload.amount;
  return { id: foundry.utils.randomID(), ts: now(), ...combatMarker(combat), kind: healing ? "heal" : "damage", sourceName: game.i18n.localize("EC.capture.environment"),
    targets: [target], totalDamage: amount, damageByType: healing ? {} : { ...payload.types }, damageByTarget: healing ? [] : [{ ...target, amount }] };
}

/**
 * A drop to 0 hit points or a return from 0 that no use caused (creature.hp.changed without a workflow): unattributed.
 * A use's own are recorded from its cue, with who did it.
 */
export function eventFromHpCrossing(payload: MidiHpChanged): ChronicleEvent | null {
  if (payload.workflowId) return null;
  const { before, after } = payload.hp;
  const down = before > 0 && after <= 0, up = before <= 0 && after > 0;
  if (!down && !up) return null;
  const actor = factActor(payload);
  const combat = combatFor(actor);
  if (!actor || !combat) return null;
  return { id: foundry.utils.randomID(), ts: now(), ...combatMarker(combat), kind: down ? "kill" : "revive", unattributed: true,
    ...(up ? { newHP: after } : {}), targets: [actorTarget(actor)] };
}

/** A death save (deathSave.rolled): a natural 20 brings the creature back, three successes stabilise it */
export function eventFromDeathSave(payload: MidiDeathSaveRolled): ChronicleEvent | null {
  const actor = factActor(payload);
  const combat = combatFor(actor);
  if (!actor || !combat) return null;
  return {
    id: foundry.utils.randomID(), ts: now(), ...combatMarker(combat), kind: "deathSave", ...self(actor),
    success: payload.success, nat20: payload.critical, nat1: payload.fumble,
    stabilized: payload.outcome === "stable" || undefined, revived: payload.outcome === "revive" || undefined
  };
}

/** A save to keep concentrating (concentration.rolled); a failure lets the end be credited to whoever caused the damage */
export function eventFromConcentrationSave(payload: MidiConcentrationRolled): ChronicleEvent | null {
  const actor = factActor(payload);
  const combat = combatFor(actor);
  if (!actor || !combat) return null;
  return { id: foundry.utils.randomID(), ts: now(), ...combatMarker(combat), kind: "concentrationSave", ...self(actor), success: payload.success };
}

/** Concentration ending, however (concentration.ended): what was concentrated on is its origin */
export function eventFromConcentrationEnded(payload: MidiConcentrationChanged): ChronicleEvent | null {
  const actor = factActor(payload);
  const combat = combatFor(actor);
  if (!actor || !combat) return null;
  const origin: unknown = payload.originUuid ? fromUuidSync(payload.originUuid, { strict: false }) : null;
  // An activity's name is often its item's: the item's name reads better
  const itemName = str(field(field(origin, "item"), "name")) ?? str(field(origin, "name"));
  return {
    id: foundry.utils.randomID(), ts: now(), ...combatMarker(combat), kind: "concentrationEnded", ...self(actor),
    itemName, downed: (Number(actorSystem(actor)?.attributes?.hp?.value) || 0) <= 0 || undefined
  };
}

/** Final state of every combatant at combat end. This is what settles whether a character who was
 *  dropped to 0 actually died: the drop is an event, the outcome is a state. Read from the combat's
 *  own combatant list, falling back to the encounter's roster when the combat is already gone. */
export function captureEndState(combat: CombatLike | null, enc: Partial<Encounter> | null): EndState[] {
  const out: EndState[] = [];
  const seen = new Set<string>();
  const add = (actor: Actor.Implementation | null | undefined, tokenDoc: { name?: string, disposition?: number } | null | undefined) => {
    const uuid = actor?.uuid;
    if (!actor || !uuid || seen.has(uuid)) return;
    seen.add(uuid);
    const hp = actorSystem(actor)?.attributes?.hp ?? {};
    const statuses = actor.statuses ?? new Set<string>();
    out.push({
      uuid,
      name: tokenDoc?.name ?? actor.name,
      disposition: tokenDoc?.disposition ?? actor.prototypeToken?.disposition,
      hp: Number(hp.value) || 0,
      hpMax: Number(hp.max) || 0,
      dead: statuses.has("dead"),
      unconscious: statuses.has("unconscious")
    });
  };
  for (const c of combat?.combatants ?? []) add(c.actor, c.token);
  for (const c of enc?.combatants ?? []) {
    if (!c.uuid || seen.has(c.uuid)) continue;
    const actor = fromUuidSync(c.uuid);
    if (actor instanceof Actor) add(actor, actor.token ?? actor.prototypeToken);
  }
  return out;
}

/** Encounter difficulty from dnd5e's own data: the foes' XP (system.details.xp.value, derived from
 *  CR) against the party's XP budget (CONFIG.DND5E.ENCOUNTER_DIFFICULTY per character level, as
 *  [low, moderate, high]). Party members are the friendly player characters in the fight. */
export function computeDifficulty(combat: CombatLike | null, enc: Partial<Encounter> | null): Difficulty | null {
  const table = CONFIG.DND5E?.ENCOUNTER_DIFFICULTY;
  if (!table) return null;
  const actors = new Map<string | null, { actor: Actor.Implementation, disposition?: number }>();
  for (const c of combat?.combatants ?? []) if (c.actor) actors.set(c.actor.uuid, { actor: c.actor, disposition: c.token?.disposition });
  for (const c of enc?.combatants ?? []) {
    if (!c.uuid || actors.has(c.uuid)) continue;
    const actor = fromUuidSync(c.uuid);
    if (actor instanceof Actor) actors.set(c.uuid, { actor, disposition: c.disposition });
  }
  let xp = 0, foes = 0;
  const budget = [0, 0, 0];
  let partySize = 0;
  for (const { actor, disposition } of actors.values()) {
    if (disposition === -1 && actorType(actor) === "npc") {
      xp += Number(actorSystem(actor)?.details?.xp?.value) || 0;
      foes += 1;
    } else if (disposition === 1 && actorType(actor) === "character") {
      const row = table[Number(actorSystem(actor)?.details?.level) || 0];
      if (!row) continue;
      row.forEach((v, i) => { budget[i] += Number(v) || 0; });
      partySize += 1;
    }
  }
  if (!foes || !partySize) return null;
  const [low, moderate, high] = budget;
  const rating: DifficultyRating = xp >= high ? "high" : xp >= moderate ? "moderate" : xp >= low ? "low" : "trivial";
  return { xp, foes, partySize, budget: { low, moderate, high }, rating };
}
