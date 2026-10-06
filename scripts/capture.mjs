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

function combatMarker() {
  const c = game.combat;
  return c ? { round: c.round, turn: c.turn } : {};
}

function tokenList(set) {
  const out = [];
  for (const t of set ?? []) {
    const doc = t?.document ?? t;
    const actor = t?.actor ?? doc?.actor;
    out.push({ uuid: actor?.uuid ?? doc?.uuid, name: t?.name ?? doc?.name ?? actor?.name, disposition: doc?.disposition });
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
      return { uuid: actor?.uuid ?? doc?.uuid, name: t?.name ?? doc?.name, disposition: doc?.disposition };
    }
  }
  const doc = entry.targetUuid ? fromUuidSync(entry.targetUuid) : null;     // token document
  return { uuid: entry.actorUuid ?? entry.targetUuid, name: doc?.name, disposition: doc?.disposition };
}

/** Primary event from a resolved midi-qol Workflow (midi-qol.RollComplete). */
export function eventFromWorkflow(workflow) {
  if (!workflow?.activity && !workflow?.item) return null;
  const dl = Array.from(workflow.damageList ?? []);
  const hasAttack = !!workflow.activity?.hasAttack;

  let totalApplied = 0, maxSingle = 0;
  const damageByTarget = [];
  for (const d of dl) {
    const amt = appliedHP(d);
    totalApplied += amt;
    if (amt > maxSingle) maxSingle = amt;
    const tgt = resolveTarget(d, workflow);
    damageByTarget.push({ uuid: tgt.uuid, name: tgt.name, disposition: tgt.disposition, amount: amt });
  }

  let kind = "spell";
  if (hasAttack) kind = "attack";
  else if (totalApplied > 0) kind = "damage";
  else if (totalApplied < 0) kind = "heal";

  return {
    id: foundry.utils.randomID(),
    ts: now(),
    ...combatMarker(),
    kind,
    sourceUuid: workflow.actor?.uuid,
    sourceName: workflow.token?.name ?? workflow.actor?.name,
    sourceDisposition: workflow.token?.document?.disposition ?? workflow.token?.disposition,
    itemName: workflow.item?.name,
    activityType: workflow.activity?.type,
    spellLevel: workflow.spellLevel,
    targets: tokenList(workflow.targets),
    hit: hasAttack ? (workflow.hitTargets?.size ?? 0) > 0 : undefined,
    crit: !!workflow.isCritical,
    fumble: !!workflow.isFumble,
    d20: typeof workflow.diceRoll === "number" ? workflow.diceRoll : undefined,
    cpr: !!workflow.item?.flags?.["chris-premades"],   // automated by Chris's Premades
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
    return {
      id: foundry.utils.randomID(), ts: now(), ...combatMarker(), kind: "save", saved, ability, dc,
      sourceUuid: actor?.uuid, sourceName: token?.name ?? doc?.name ?? actor?.name,
      sourceDisposition: doc?.disposition
    };
  };
  const out = [];
  for (const t of workflow.saves ?? []) out.push(mk(t, true));
  for (const t of workflow.failedSaves ?? []) out.push(mk(t, false));
  return out;
}

/** A condition (status effect) applied to an actor, attributed to the effect's origin if known.
 *  Only real dnd5e conditions count — CONFIG.statusEffects also holds action-economy markers
 *  (reaction / bonus action), cover, concentration, flanking, etc., which are not "crowd control". */
export function eventFromCondition(effect) {
  const conditionTypes = CONFIG.DND5E?.conditionTypes ?? {};
  const statuses = [...(effect?.statuses ?? [])];
  const id = statuses.find(s => !SKIP_STATUSES.has(s) && conditionTypes[s]);
  if (!id) return null;
  const target = effect.parent;
  if (!(target instanceof Actor)) return null;
  const cfg = CONFIG.statusEffects?.find(c => c.id === id);
  const origin = effect.origin ? fromUuidSync(effect.origin) : null;
  const srcActor = origin instanceof Actor ? origin : (origin?.actor ?? origin?.parent);
  const src = srcActor instanceof Actor ? srcActor : null;
  if (src && src.uuid === target.uuid) return null;     // self-applied isn't crowd control
  return {
    id: foundry.utils.randomID(), ts: now(), ...combatMarker(), kind: "condition",
    conditionId: id, conditionLabel: cfg?.name ? game.i18n.localize(cfg.name) : id,
    sourceUuid: src?.uuid, sourceName: src?.name, sourceDisposition: src?.prototypeToken?.disposition,
    targets: [{ uuid: target.uuid, name: target.name, disposition: target.prototypeToken?.disposition }]
  };
}

/** Kill events for targets this workflow brought to <=0 HP, attributed to the workflow's actor.
 *  Dropping to 0 is recorded as a fact, not as a death — whether it *was* a death is decided at
 *  combat end from the target's final state, since a downed character is routinely healed back up. */
export function killsFromWorkflow(workflow) {
  const out = [];
  for (const d of workflow.damageList ?? []) {
    if (d.wasHit === false) continue;                       // missed attacks apply no damage
    const oldHP = Number(d.oldHP), newHP = Number(d.newHP);
    if (Number.isFinite(oldHP) && Number.isFinite(newHP) && oldHP > 0 && newHP <= 0) {
      out.push({
        id: foundry.utils.randomID(),
        ts: now(),
        ...combatMarker(),
        kind: "kill",
        sourceUuid: workflow.actor?.uuid,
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
  const out = [];
  for (const d of workflow.damageList ?? []) {
    if (d.wasHit === false) continue;
    const oldHP = Number(d.oldHP), newHP = Number(d.newHP);
    if (Number.isFinite(oldHP) && Number.isFinite(newHP) && oldHP <= 0 && newHP > 0) {
      out.push({
        id: foundry.utils.randomID(),
        ts: now(),
        ...combatMarker(),
        kind: "revive",
        sourceUuid: workflow.actor?.uuid,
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
  return {
    id: foundry.utils.randomID(),
    ts: now(),
    ...combatMarker(),
    kind: "revive",
    unattributed: true,
    newHP,
    targets: [{
      uuid: actor?.uuid,
      name: actor?.token?.name ?? actor?.name,
      disposition: actor?.token?.disposition ?? actor?.prototypeToken?.disposition
    }]
  };
}

/** An unattributed death — an actor dropped to <=0 HP by something other than a midi workflow
 *  (manual HP edit, region/environment damage). No killer is known, so none is attributed. */
export function eventFromDeath(actor) {
  return {
    id: foundry.utils.randomID(),
    ts: now(),
    ...combatMarker(),
    kind: "kill",
    unattributed: true,
    targets: [{
      uuid: actor?.uuid,
      name: actor?.token?.name ?? actor?.name,
      disposition: actor?.token?.disposition ?? actor?.prototypeToken?.disposition
    }]
  };
}

/** Out-of-band damage/heal not driven by a midi workflow (dnd5e.applyDamage fires only for those). */
export function eventFromApplyDamage(actor, amount) {
  if (!actor || !amount) return null;
  return {
    id: foundry.utils.randomID(),
    ts: now(),
    ...combatMarker(),
    kind: amount >= 0 ? "damage" : "heal",
    sourceName: "Environment",
    targets: [{ uuid: actor.uuid, name: actor.name, disposition: actor.token?.disposition }],
    totalDamage: amount,
    damageByType: {}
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
