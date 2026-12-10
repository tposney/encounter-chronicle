// The combat record's AC range from attacks: pure, so the unit tests can load it without Foundry

/**
 * What an attack's total tells of AC: a hit, at most the total; a miss, more than it. One that contradicts the range
 * means the AC changed (a spell, an effect): the range starts again from it.
 */
export function narrowAC(range: { atLeast?: number, atMost?: number }, hit: boolean, total: number) {
  if (hit) {
    if (range.atLeast !== undefined && total < range.atLeast) delete range.atLeast;
    range.atMost = Math.min(range.atMost ?? Infinity, total);
  } else {
    if (range.atMost !== undefined && total + 1 > range.atMost) delete range.atMost;
    range.atLeast = Math.max(range.atLeast ?? -Infinity, total + 1);
  }
}
