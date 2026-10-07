// Unit tests for the summary fields and difficulty rating added with the enhancements.
import { test } from "node:test";
import assert from "node:assert/strict";
import { summarize } from "../scripts/summarize.mjs";

const PC = { sourceUuid: "Actor.pc", sourceName: "Aria", sourceDisposition: 1 };
const FOE = { sourceUuid: "Actor.orc", sourceName: "Orc", sourceDisposition: -1 };
const hit = (src, target, amount, over = {}) => ({
  kind: "attack", ...src, hit: true, round: 1, totalDamage: amount, maxSingleHit: amount,
  damageByTarget: [{ uuid: target.sourceUuid, name: target.sourceName, disposition: target.sourceDisposition, amount }], ...over
});

test("nemesis and favourite target come from who hurt whom", () => {
  const s = summarize({ events: [hit(PC, FOE, 7), hit(PC, FOE, 3), hit(FOE, PC, 5)] });
  const aria = s.perActor.find(a => a.name === "Aria");
  assert.equal(aria.favouriteTarget, "Orc");
  assert.equal(aria.nemesis, "Orc");
  assert.equal(aria.dealtTo.Orc, 10);
  assert.equal(aria.takenFrom.Orc, 5);
});

test("damage chart ranks dealers with bars relative to the top and a side", () => {
  const s = summarize({ events: [hit(PC, FOE, 10), hit(FOE, PC, 4)] });
  assert.deepEqual(s.damageChart.map(r => [r.name, r.pct, r.side]), [["Aria", 100, "party"], ["Orc", 40, "foe"]]);
});

test("resources count only the party's spending", () => {
  const s = summarize({ events: [
    hit(PC, FOE, 1, { spellSlot: 1, reaction: true }),
    hit(PC, FOE, 1, { consumable: true }),
    hit(FOE, PC, 1, { spellSlot: 2, reaction: true, consumable: true })
  ] });
  assert.deepEqual(s.resources, { spellSlots: 1, consumables: 1, reactions: 1 });
});

test("death saves and lost concentration are listed per combatant", () => {
  const s = summarize({ events: [
    { kind: "deathSave", ...PC, success: false },
    { kind: "deathSave", ...PC, success: true, stabilized: true },
    { kind: "concentrationEnded", ...PC },
    { kind: "concentrationEnded", ...PC }
  ] });
  assert.deepEqual(s.deathSaves, [{ name: "Aria", made: 1, failed: 1, stabilized: true }]);
  assert.deepEqual(s.concentrationLost, [{ name: "Aria", count: 2, brokenBy: [] }]);
});

test("whiffer and doomed go to the most misses and failed saves", () => {
  const s = summarize({ events: [
    hit(PC, FOE, 0, { hit: false }), hit(PC, FOE, 0, { hit: false }),
    { kind: "save", saved: false, ...PC }
  ] });
  assert.deepEqual(s.whiffer, { name: "Aria", misses: 2 });
  assert.deepEqual(s.doomed, { name: "Aria", fails: 1 });
});

test("difficulty compares foe XP with the party's budget", async () => {
  class Actor {}
  const actor = (type, details) => Object.assign(new Actor(), { uuid: `Actor.${Math.random()}`, type, system: { details } });
  globalThis.Actor = Actor;
  globalThis.CONFIG = { DND5E: { ENCOUNTER_DIFFICULTY: { 3: [150, 225, 400] } } };
  globalThis.fromUuidSync = () => null;
  const { computeDifficulty } = await import("../scripts/capture.mjs");
  const combat = (xp) => ({ combatants: [
    { actor: actor("character", { level: 3 }), token: { disposition: 1 } },
    { actor: actor("character", { level: 3 }), token: { disposition: 1 } },
    { actor: actor("npc", { xp: { value: xp } }), token: { disposition: -1 } }
  ] });
  const d = computeDifficulty(combat(450), {});
  assert.deepEqual(d.budget, { low: 300, moderate: 450, high: 800 });
  assert.equal(d.rating, "moderate");
  assert.equal(computeDifficulty(combat(100), {}).rating, "trivial");
  assert.equal(computeDifficulty(combat(900), {}).rating, "high");
  assert.equal(computeDifficulty({ combatants: combat(50).combatants.slice(0, 2) }, {}), null);
});

test("broken concentration is credited to the nearest damage after a failed save", async () => {
  const { attributeConcentration } = await import("../scripts/summarize.mjs");
  const caster = { sourceUuid: "Actor.mage", sourceName: "Mage", sourceDisposition: -1 };
  const events = [
    hit(PC, caster, 4, { recvAt: 1000 }),
    hit({ sourceUuid: "Actor.pc2", sourceName: "Bran", sourceDisposition: 1 }, caster, 8, { recvAt: 50000 }),
    { kind: "concentrationSave", ...caster, success: false, recvAt: 50500 },
    { kind: "concentrationEnded", ...caster, itemName: "Hold Person", recvAt: 51000 },
    { kind: "concentrationEnded", ...caster, itemName: "Bless", recvAt: 200000 }   // dropped later: not broken
  ];
  attributeConcentration(events);
  assert.equal(events[3].brokenByName, "Bran");
  assert.equal(events[4].brokenByName, undefined);
  const s = summarize({ events });
  assert.deepEqual(s.spellbreaker, { name: "Bran", count: 1 });
  assert.deepEqual(s.concentrationLost, [{ name: "Mage", count: 2, brokenBy: ["Bran"] }]);
});

test("a caster at 0 HP loses concentration to whoever dropped them, even without a save", async () => {
  const { attributeConcentration } = await import("../scripts/summarize.mjs");
  const caster = { sourceUuid: "Actor.mage", sourceName: "Mage", sourceDisposition: -1 };
  const events = [
    { kind: "concentrationEnded", ...caster, downed: true, recvAt: 1000 },
    hit(PC, caster, 20, { recvAt: 1800 })   // midi's workflow completes after concentration ends
  ];
  attributeConcentration(events);
  assert.equal(events[0].brokenByName, "Aria");
});

test("a broken concentration's save and end are told after the attack that caused them", async () => {
  const { attributeConcentration, narrativeOrder } = await import("../scripts/summarize.mjs");
  const caster = { sourceUuid: "Actor.mage", sourceName: "Mage", sourceDisposition: -1 };
  const events = [
    { id: "save", kind: "concentrationSave", ...caster, success: false, recvAt: 1000, round: 1 },
    { id: "end", kind: "concentrationEnded", ...caster, recvAt: 1100, round: 1 },
    { id: "hit", ...hit(PC, caster, 6, { recvAt: 1500, round: 1 }) },
    { id: "next", kind: "attack", ...PC, hit: false, recvAt: 3000, round: 1 }
  ];
  attributeConcentration(events);
  assert.deepEqual(narrativeOrder(events).map(e => e.id), ["hit", "save", "end", "next"]);
});
