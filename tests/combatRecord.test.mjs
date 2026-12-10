// The combat record's AC range from attacks (ported with midi's recorder, from midi-qol test/combatRecorderAc.test.ts)
import { test } from "node:test";
import assert from "node:assert/strict";
import { narrowAC } from "./build/combatRecord.mjs";

test("narrows: a hit is at most its total, a miss more than its total", () => {
  const range = {};
  narrowAC(range, true, 18);
  narrowAC(range, false, 13);
  narrowAC(range, true, 16);
  assert.deepEqual(range, { atLeast: 14, atMost: 16 });
});

test("a hit below what misses showed: the AC dropped, the range starts again", () => {
  const range = { atLeast: 41 };
  narrowAC(range, true, 14);
  assert.deepEqual(range, { atMost: 14 });
});

test("a miss above what hits showed: the AC rose, the range starts again", () => {
  const range = { atLeast: 10, atMost: 14 };
  narrowAC(range, false, 40);
  assert.deepEqual(range, { atLeast: 41 });
});
