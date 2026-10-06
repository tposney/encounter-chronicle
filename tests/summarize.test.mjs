// Unit tests for the pure award engine. Run with: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { summarize } from "../scripts/summarize.mjs";

const PC = { uuid: "Actor.pc", name: "Aria", disposition: 1 };
const GOB = "Actor.gob";

const attack = (over = {}) => ({
  kind: "attack", sourceUuid: PC.uuid, sourceName: PC.name, sourceDisposition: 1, sourceTokenUuid: "Scene.s.Token.pc",
  hit: true, round: 1, totalDamage: 0, damageByTarget: [], ...over
});

test("MVP score uses damage, kills, saves and healing weights", () => {
  const s = summarize({ rounds: 2, events: [
    attack({ totalDamage: 10, maxSingleHit: 10 }),
    { kind: "kill", sourceUuid: PC.uuid, sourceName: PC.name, round: 1, targets: [{ uuid: "Actor.x", name: "Orc", disposition: -1 }] },
    { kind: "save", saved: true, sourceUuid: PC.uuid, sourceName: PC.name, sourceDisposition: 1 }
  ] }, { damage: 1, kill: 25, clutchSave: 15, heal: 0.5 });
  assert.equal(s.mvp.name, "Aria");
  assert.equal(s.mvp.score, 10 + 25 + 15);
});

test("biggest hit is the largest single-target hit, not an AoE sum, and records the source's side", () => {
  const s = summarize({ events: [attack({ kind: "damage", totalDamage: 30, maxSingleHit: 12 }), attack({ totalDamage: 15, maxSingleHit: 15 })] });
  assert.equal(s.biggestHit.value, 15);
  assert.equal(s.biggestHit.sourceDisposition, 1);
});

test("a linked actor with several tokens gets a row per token", () => {
  const ev = (tok, dmg) => ({ kind: "attack", sourceUuid: GOB, sourceTokenUuid: tok, sourceName: "Goblin", sourceDisposition: -1, hit: true, totalDamage: dmg });
  const s = summarize({ events: [ev("T.1", 3), ev("T.2", 5), ev("T.1", 2)] });
  const rows = s.perActor.filter(a => a.uuid === GOB);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map(r => r.damage).sort(), [5, 5]);
});

test("an actor with one token keeps one row when some events only know the actor", () => {
  const s = summarize({ events: [
    attack({ totalDamage: 4 }),
    { kind: "condition", sourceUuid: PC.uuid, sourceName: PC.name, conditionLabel: "Prone", targets: [{ uuid: "Actor.x", name: "Orc" }] }
  ] });
  const rows = s.perActor.filter(a => a.uuid === PC.uuid);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].damage, 4);
  assert.equal(rows[0].conditionsInflicted, 1);
});

test("a drop to 0 is a knockdown when the closing state shows the target standing", () => {
  const s = summarize({
    events: [{ kind: "kill", sourceUuid: GOB, sourceName: "Goblin", round: 1, targets: [{ uuid: PC.uuid, name: PC.name, disposition: 1 }] }],
    endState: [{ uuid: PC.uuid, name: PC.name, disposition: 1, hp: 5, dead: false }]
  });
  assert.equal(s.kills[0].fatal, false);
  assert.deepEqual(s.partyLosses, []);
  assert.deepEqual(s.knockdowns.map(k => k.name), ["Aria"]);
  assert.deepEqual(s.partyStanding, ["Aria"]);
});

test("damage dealt is split by the source's side; environment damage counts toward damage taken", () => {
  const s = summarize({ events: [
    attack({ totalDamage: 8 }),
    { kind: "attack", sourceUuid: GOB, sourceName: "Goblin", sourceDisposition: -1, hit: true, totalDamage: 6 },
    { kind: "damage", sourceName: "Environment", totalDamage: 3, targets: [{ uuid: PC.uuid, name: PC.name, disposition: 1 }],
      damageByTarget: [{ uuid: PC.uuid, name: PC.name, disposition: 1, amount: 3 }] }
  ] });
  assert.equal(s.partyDamage, 8);
  assert.equal(s.enemyDamage, 6);
  assert.equal(s.tank.name, "Aria");
  assert.equal(s.tank.damageTaken, 3);
});

test("party awards prefer allies; per-actor rows carry disposition", () => {
  const s = summarize({ events: [
    attack({ totalDamage: 5, d20: 20 }),
    { kind: "attack", sourceUuid: GOB, sourceName: "Goblin", sourceDisposition: -1, hit: true, totalDamage: 50, d20: 20 }
  ] });
  assert.equal(s.mvp.name, "Aria");
  assert.equal(s.luckiest.name, "Aria");
  assert.equal(s.perActor.find(a => a.uuid === GOB).disposition, -1);
});
