// Builds ChronicleEvents from the automation event stream. Defensive: every field is optional,
// because workflow/document shapes vary across midi/dnd5e versions. No mutation of source objects.
//
// Damage and kills are read from workflow.damageList (the per-target applied-damage list:
// targetUuid, oldHP/newHP, totalDamage) — the same source midi's own RollStats uses — not the
// scalar damageTotal. This gives correct per-target damage (incl. spells/AoE/saves) and lets us
// attribute kills to the workflow's actor at RollComplete, when the data is present and complete.

function now() {
  return game.time?.worldTime ?? 0;   // deterministic, survives reload
}

/** The started combat an actor is fighting in: the one listing it as a combatant, else the viewed
 *  combat if that has started. Null outside combat — nothing is captured then. */
export function combatFor(actor) {
  const started = game.combats?.filter(c => c.started) ?? [];
  if (actor) {
    const own = started.find(c => c.getCombatantsByActor?.(actor)?.length);
    if (own) return own;
  }
  return game.combat?.started ? game.combat : null;
}

function combatMarker(combat) {
  return combat ? { combatId: combat.id, round: combat.round, turn: combat.turn } : {};
}

function tokenUuidOf(token) {
  const doc = token?.document ?? token;
  return doc?.uuid ?? undefined;
}

/** An actor's disposition: its token's when it has one (unlinked), else its prototype token's. */
function dispositionOf(actor) {
  return actor?.token?.disposition ?? actor?.prototypeToken?.disposition;
}

function actorTarget(actor) {
  return { uuid: actor?.uuid, tokenUuid: actor?.token?.uuid, name: actor?.token?.name ?? actor?.name, disposition: dispositionOf(actor) };
}

function tokenList(set) {
  const out = [];
  for (const t of set ?? []) {
    const doc = t?.document ?? t;
    const actor = t?.actor ?? doc?.actor;
    out.push({ uuid: actor?.uuid ?? doc?.uuid, tokenUuid: doc?.uuid, name: t?.name ?? doc?.name ?? actor?.name, disposition: doc?.disposition });
  }
  return out;
}

// HP actually removed by a damageList entry, not the raw rolled total — caps overkill (100 dmg to a
// 10-HP target counts as 10) and includes temp HP chipped through. Positive = damage, negative = heal.
// midi populates oldHP/newHP/hpDamage with the *would-be* damage even for misses (wasHit === false),
// and applies it only on a hit — so a missed entry must be treated as applying nothing.
function appliedHP(d) {
  if (d.wasHit === false) return 0;
  const hp = Number(d.hpDamage);
  if (Number.isFinite(hp)) return hp + Math.max(0, Number(d.tempDamage) || 0);
  const oldHP = Number(d.oldHP), newHP = Number(d.newHP);
  if (Number.isFinite(oldHP) && Number.isFinite(newHP)) return oldHP - newHP;   // fallback: HP delta
  return 0;                                                                     // unknown -> invent nothing
}

function damageByType(detail) {
  const out = {};
  for (const d of detail ?? []) {
    const type = d?.type ?? "untyped";
    out[type] = (out[type] ?? 0) + (Number(d?.value) || 0);
  }
  return out;
}

// Resolve a readable {uuid,name,disposition} for a damageList entry's target.
function resolveTarget(entry, workflow) {
  for (const t of workflow.targets ?? []) {
    const doc = t?.document ?? t;
    const actor = t?.actor ?? doc?.actor;
    if (doc?.uuid === entry.targetUuid || actor?.uuid === entry.actorUuid) {
      return { uuid: actor?.uuid ?? doc?.uuid, tokenUuid: doc?.uuid, name: t?.name ?? doc?.name, disposition: doc?.disposition };
    }
  }
  const doc = entry.targetUuid ? fromUuidSync(entry.targetUuid) : null;     // token document
  return { uuid: entry.actorUuid ?? entry.targetUuid, tokenUuid: doc?.uuid, name: doc?.name, disposition: doc?.disposition };
}

/** Primary event from a resolved midi-qol Workflow (midi-qol.RollComplete). */
export function eventFromWorkflow(workflow) {
  if (!workflow?.activity && !workflow?.item) return null;
  const combat = combatFor(workflow.actor);
  if (!combat) return null;
  const dl = Array.from(workflow.damageList ?? []);
  const hasAttack = !!workflow.activity?.hasAttack;

  let totalApplied = 0, maxSingle = 0;
  const damageByTarget = [];
  for (const d of dl) {
    const amt = appliedHP(d);
    totalApplied += amt;
    if (amt > maxSingle) maxSingle = amt;
    const tgt = resolveTarget(d, workflow);
    damageByTarget.push({ uuid: tgt.uuid, tokenUuid: tgt.tokenUuid, name: tgt.name, disposition: tgt.disposition, amount: amt });
  }

  const targetActors = Array.from(workflow.targets ?? []).map(t => t?.actor).filter(Boolean);
  const targetsDown = totalApplied === 0 && targetActors.length > 0
    && targetActors.every(a => (Number(a.system?.attributes?.hp?.value) || 0) <= 0);

  let kind = "spell";
  if (hasAttack) kind = "attack";
  else if (totalApplied > 0) kind = "damage";
  else if (totalApplied < 0) kind = "heal";

  return {
    id: foundry.utils.randomID(),
    ts: now(),
    ...combatMarker(combat),
    kind,
    sourceUuid: workflow.actor?.uuid,
    sourceTokenUuid: tokenUuidOf(workflow.token),
    sourceName: workflow.token?.name ?? workflow.actor?.name,
    sourceDisposition: workflow.token?.document?.disposition ?? workflow.token?.disposition,
    itemName: workflow.item?.name,
    activityType: workflow.activity?.type,
    spellLevel: workflow.spellLevel,
    targets: tokenList(workflow.targets),
    hit: hasAttack ? (workflow.hitTargets?.size ?? 0) > 0 : undefined,
    targetsDown: targetsDown || undefined,   // every target was already at 0 HP
    crit: !!workflow.isCritical,
    fumble: !!workflow.isFumble,
    d20: typeof workflow.diceRoll === "number" ? workflow.diceRoll : undefined,
    cpr: !!workflow.item?.flags?.["chris-premades"],   // automated by Chris's Premades
    sourceImg: workflow.actor?.img,
    reaction: workflow.activity?.activation?.type === "reaction" || undefined,
    // Resources spent: a levelled spell uses a slot of the cast level; a consumable is used up.
    spellSlot: (workflow.item?.type === "spell" && Number(workflow.spellLevel) > 0) ? Number(workflow.spellLevel) : undefined,
    consumable: workflow.item?.type === "consumable" || undefined,
    totalDamage: totalApplied,         // signed; negative = healing
    maxSingleHit: maxSingle,           // largest single-target hit (for "biggest hit")
    damageByType: damageByType(workflow.rawDamageDetail),
    damageByTarget                     // per-target applied HP (drives the Tank award)
  };
}

const SKIP_STATUSES = new Set(["dead", "unconscious"]);   // covered by kills, not "crowd control"

/** Save events — one per target that rolled a save on a save-bearing activity. The "source" is the
 *  saver (the actor who rolled), so saves credit the character making them, not the effect's caster. */
export function savesFromWorkflow(workflow) {
  const save = workflow.activity?.save;
  if (!save) return [];
  const ability = save.ability?.first?.() ?? (typeof save.ability === "string" ? save.ability : undefined);
  const dc = save.dc?.value;
  const mk = (token, saved) => {
    const doc = token?.document ?? token;
    const actor = token?.actor ?? doc?.actor;
    const combat = combatFor(actor);
    if (!combat) return null;
    return {
      id: foundry.utils.randomID(), ts: now(), ...combatMarker(combat), kind: "save", saved, ability, dc,
      sourceUuid: actor?.uuid, sourceTokenUuid: doc?.uuid, sourceName: token?.name ?? doc?.name ?? actor?.name,
      sourceDisposition: doc?.disposition
    };
  };
  const out = [];
  for (const t of workflow.saves ?? []) out.push(mk(t, true));
  for (const t of workflow.failedSaves ?? []) out.push(mk(t, false));
  return out.filter(Boolean);
}

/** A condition (status effect) applied to an actor, attributed to the effect's origin if known.
 *  Only real dnd5e conditions count — CONFIG.statusEffects also holds action-economy markers
 *  (reaction / bonus action), cover, concentration, flanking, etc., which are not "crowd control". */
export function eventFromCondition(effect) {
  const conditionTypes = CONFIG.DND5E?.conditionTypes ?? {};
  const implies = (s) => conditionTypes[s]?.statuses ?? [];
  const all = [...(effect?.statuses ?? [])];
  // The effect's own condition, not one it implies (Unconscious carries Incapacitated).
  const id = all.find(s => conditionTypes[s] && !SKIP_STATUSES.has(s) && !all.some(o => implies(o).includes(s)));
  if (!id) return null;
  const target = effect.parent;
  if (!(target instanceof Actor)) return null;
  // Not newly inflicted when the target already has it from another effect, directly, implied
  // (Incapacitated by Unconscious) or as a rider (Prone with Unconscious).
  const others = new Set();
  for (const e of target.effects) if (e.id !== effect.id) for (const s of e.statuses ?? []) others.add(s);
  if (others.has(id) || [...others].some(o => implies(o).includes(id) || (conditionTypes[o]?.riders ?? []).includes(id))) return null;
  const combat = combatFor(target);
  if (!combat) return null;
  const cfg = CONFIG.statusEffects?.find(c => c.id === id);
  const origin = effect.origin ? fromUuidSync(effect.origin) : null;
  const srcActor = origin instanceof Actor ? origin : (origin?.actor ?? origin?.parent);
  const src = srcActor instanceof Actor ? srcActor : null;
  if (src && src.uuid === target.uuid) return null;     // self-applied isn't crowd control
  return {
    id: foundry.utils.randomID(), ts: now(), ...combatMarker(combat), kind: "condition",
    conditionId: id, conditionLabel: cfg?.name ? game.i18n.localize(cfg.name) : id,
    sourceUuid: src?.uuid, sourceTokenUuid: src?.token?.uuid, sourceName: src?.token?.name ?? src?.name, sourceDisposition: dispositionOf(src),
    targets: [{ uuid: target.uuid, tokenUuid: target.token?.uuid, name: target.token?.name ?? target.name, disposition: dispositionOf(target) }]
  };
}

/** Kill events for targets this workflow brought to <=0 HP, attributed to the workflow's actor.
 *  Dropping to 0 is recorded as a fact, not as a death — whether it *was* a death is decided at
 *  combat end from the target's final state, since a downed character is routinely healed back up. */
export function killsFromWorkflow(workflow) {
  const combat = combatFor(workflow?.actor);
  if (!combat) return [];
  const out = [];
  for (const d of workflow.damageList ?? []) {
    if (d.wasHit === false) continue;                       // missed attacks apply no damage
    const oldHP = Number(d.oldHP), newHP = Number(d.newHP);
    if (Number.isFinite(oldHP) && Number.isFinite(newHP) && oldHP > 0 && newHP <= 0) {
      out.push({
        id: foundry.utils.randomID(),
        ts: now(),
        ...combatMarker(combat),
        kind: "kill",
        sourceUuid: workflow.actor?.uuid,
        sourceTokenUuid: tokenUuidOf(workflow.token),
        sourceName: workflow.token?.name ?? workflow.actor?.name,
        itemName: workflow.item?.name,
        cpr: !!workflow.item?.flags?.["chris-premades"],
        targets: [resolveTarget(d, workflow)]
      });
    }
  }
  return out;
}

/** Revivals this workflow caused — a target brought from <=0 HP back above 0. The counterpart to a
 *  kill event; without these a character who was healed up still reads as a casualty. */
export function revivesFromWorkflow(workflow) {
  const combat = combatFor(workflow?.actor);
  if (!combat) return [];
  const out = [];
  for (const d of workflow.damageList ?? []) {
    if (d.wasHit === false) continue;
    const oldHP = Number(d.oldHP), newHP = Number(d.newHP);
    if (Number.isFinite(oldHP) && Number.isFinite(newHP) && oldHP <= 0 && newHP > 0) {
      out.push({
        id: foundry.utils.randomID(),
        ts: now(),
        ...combatMarker(combat),
        kind: "revive",
        sourceUuid: workflow.actor?.uuid,
        sourceTokenUuid: tokenUuidOf(workflow.token),
        sourceName: workflow.token?.name ?? workflow.actor?.name,
        itemName: workflow.item?.name,
        newHP,
        targets: [resolveTarget(d, workflow)]
      });
    }
  }
  return out;
}

/** An out-of-band revival — brought back above 0 HP by something other than a midi workflow. */
export function eventFromRevive(actor, newHP) {
  const combat = combatFor(actor);
  if (!combat) return null;
  return {
    id: foundry.utils.randomID(),
    ts: now(),
    ...combatMarker(combat),
    kind: "revive",
    unattributed: true,
    newHP,
    targets: [actorTarget(actor)]
  };
}

/** An unattributed death — an actor dropped to <=0 HP by something other than a midi workflow
 *  (manual HP edit, region/environment damage). No killer is known, so none is attributed. */
export function eventFromDeath(actor) {
  const combat = combatFor(actor);
  if (!combat) return null;
  return {
    id: foundry.utils.randomID(),
    ts: now(),
    ...combatMarker(combat),
    kind: "kill",
    unattributed: true,
    targets: [actorTarget(actor)]
  };
}

/** Out-of-band damage/heal not driven by a midi workflow (dnd5e.applyDamage fires only for those). */
export function eventFromApplyDamage(actor, amount) {
  if (!actor || !amount) return null;
  const combat = combatFor(actor);
  if (!combat) return null;
  const target = actorTarget(actor);
  return {
    id: foundry.utils.randomID(),
    ts: now(),
    ...combatMarker(combat),
    kind: amount >= 0 ? "damage" : "heal",
    sourceName: game.i18n.localize("EC.capture.environment"),
    targets: [target],
    totalDamage: amount,
    damageByType: {},
    // Damage taken counts toward the Damage Sponge award like workflow damage does.
    damageByTarget: amount > 0 ? [{ ...target, amount }] : []
  };
}

/** A death saving throw (dnd5e.rollDeathSaveV2). Success is a d20 total of 10 or more; a natural 20
 *  brings the creature back to 1 HP, three successes stabilise it. */
export function eventFromDeathSave(rolls, details) {
  const actor = details?.subject;
  const roll = rolls?.[0];
  if (!actor || !roll) return null;
  const combat = combatFor(actor);
  if (!combat) return null;
  const d20 = roll.d20?.total ?? roll.dice?.[0]?.total;
  const updates = details.updates ?? {};
  const successes = foundry.utils.getProperty(updates, "system.attributes.death.success");
  return {
    id: foundry.utils.randomID(), ts: now(), ...combatMarker(combat), kind: "deathSave",
    sourceUuid: actor.uuid, sourceTokenUuid: actor.token?.uuid, sourceName: actor.token?.name ?? actor.name, sourceDisposition: dispositionOf(actor),
    d20, success: (roll.total ?? 0) >= (roll.options?.target ?? 10),
    nat20: d20 === 20, nat1: d20 === 1,
    stabilized: Number(successes) >= 3 || undefined,
    revived: d20 === 20 || Number(foundry.utils.getProperty(updates, "system.attributes.hp.value")) > 0 || undefined
  };
}

/** Concentration ending during combat (the concentration effect deleted) — broken by damage, dropped,
 *  or ended by the duration; the log can't tell which, so it records only that it ended. */
export function eventFromConcentrationEnded(effect) {
  const actor = effect?.parent;
  if (!(actor instanceof Actor) || !effect.statuses?.has(CONFIG.specialStatusEffects?.CONCENTRATING ?? "concentrating")) return null;
  const combat = combatFor(actor);
  if (!combat) return null;
  const itemData = effect.getFlag?.("dnd5e", "item") ?? {};
  return {
    id: foundry.utils.randomID(), ts: now(), ...combatMarker(combat), kind: "concentrationEnded",
    sourceUuid: actor.uuid, sourceTokenUuid: actor.token?.uuid, sourceName: actor.token?.name ?? actor.name, sourceDisposition: dispositionOf(actor),
    itemName: itemData.data?.name ?? actor.items?.get(itemData.id)?.name ?? effect.name,
    downed: (Number(actor.system?.attributes?.hp?.value) || 0) <= 0 || undefined
  };
}

/** midi-qol's concentration check: a save on a temporary item, which it rolls through dnd5e's
 *  concentration roll (captured from dnd5e.rollConcentrationV2). */
export function isMidiConcentrationCheck(workflow) {
  return workflow?.item?.system?.identifier === "concentration-check-midi-qol";
}

/** A concentration saving throw, on whichever client rolled it; a failure lets the end of the
 *  concentration be credited to whoever caused the damage. */
export function eventFromConcentrationSave(rolls, details = {}) {
  const actor = details.subject;
  const roll = rolls?.[0];
  if (!(actor instanceof Actor) || !roll) return null;
  const combat = combatFor(actor);
  if (!combat) return null;
  const target = roll.options?.target;
  return {
    id: foundry.utils.randomID(), ts: now(), ...combatMarker(combat), kind: "concentrationSave",
    sourceUuid: actor.uuid, sourceTokenUuid: actor.token?.uuid, sourceName: actor.token?.name ?? actor.name, sourceDisposition: dispositionOf(actor),
    success: target == null ? undefined : (roll.total ?? 0) >= target
  };
}

/** Final state of every combatant at combat end. This is what settles whether a character who was
 *  dropped to 0 actually died: the drop is an event, the outcome is a state. Read from the combat's
 *  own combatant list, falling back to the encounter's roster when the combat is already gone. */
export function captureEndState(combat, enc) {
  const out = [];
  const seen = new Set();
  const add = (actor, tokenDoc) => {
    const uuid = actor?.uuid;
    if (!uuid || seen.has(uuid)) return;
    seen.add(uuid);
    const hp = actor.system?.attributes?.hp ?? {};
    const statuses = actor.statuses ?? new Set();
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
export function computeDifficulty(combat, enc) {
  const table = CONFIG.DND5E?.ENCOUNTER_DIFFICULTY;
  if (!table) return null;
  const actors = new Map();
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
    if (disposition === -1 && actor.type === "npc") {
      xp += Number(actor.system?.details?.xp?.value) || 0;
      foes += 1;
    } else if (disposition === 1 && actor.type === "character") {
      const row = table[Number(actor.system?.details?.level) || 0];
      if (!row) continue;
      row.forEach((v, i) => { budget[i] += Number(v) || 0; });
      partySize += 1;
    }
  }
  if (!foes || !partySize) return null;
  const [low, moderate, high] = budget;
  const rating = xp >= high ? "high" : xp >= moderate ? "moderate" : xp >= low ? "low" : "trivial";
  return { xp, foes, partySize, budget: { low, moderate, high }, rating };
}
