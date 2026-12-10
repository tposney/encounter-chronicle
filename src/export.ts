// Export the encounter history and career stats as Markdown or CSV, saved through the browser's
// download (foundry.utils.saveDataToFile). GM-facing: nothing here touches the world.

import { getHistory } from "./history.js";
import { getPartyCareers, type PartyCareer } from "./career.js";
import { awardLabels, applyAwardConfig, AWARDS } from "./awards.js";
import { nameForViewer } from "./aggregator.js";
import type { Summary } from "./summarize.js";

const stamp = () => new Date().toISOString().slice(0, 10);
const when = (ts: number | undefined) => (ts ? new Date(ts).toLocaleString() : "");

function csvCell(v: unknown): string {
  const s = v == null ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
const csv = (rows: unknown[][]) => rows.map(r => r.map(csvCell).join(",")).join("\n") + "\n";

/** The whole history as Markdown: one section per encounter with awards, kills, narrative and timeline. */
export async function historyMarkdown(): Promise<string> {
  const labels = awardLabels();
  const out = [`# ${game.i18n.localize("EC.browser.title")}`, ""];
  for (const rec of (await getHistory()).reverse()) {
    const s: Partial<Summary> = applyAwardConfig(rec.summary ?? {});
    out.push(`## ${rec.sceneName || game.i18n.localize("EC.recap.encounter")} — ${when(rec.timestamp)}`, "");
    const facts = [`${game.i18n.localize("EC.recap.rounds")}: ${s.rounds ?? "?"}`];
    if (s.difficulty) facts.push(`${game.i18n.localize(`EC.difficulty.${s.difficulty.rating}`)} (${s.difficulty.xp} XP)`);
    facts.push(`${game.i18n.localize("EC.recap.partyDamage")}: ${s.partyDamage ?? 0}`, `${game.i18n.localize("EC.recap.enemyDamage")}: ${s.enemyDamage ?? 0}`);
    out.push(facts.join(" · "), "");
    for (const a of AWARDS) {
      const v = s[a.key];
      const name = v && "name" in v ? v.name : undefined;
      if (name) out.push(`- **${labels[a.key]}**: ${name}${a.key === "biggestHit" ? ` (${s.biggestHit?.value})` : ""}`);
      else if (a.key === "biggestHit" && s.biggestHit?.value) out.push(`- **${labels.biggestHit}**: ${s.biggestHit.value} — ${s.biggestHit.sourceName ?? ""}`);
    }
    // Headings and blank lines around every list: renderers that need a blank line before a list, or
    // four-space nesting, otherwise run the whole block into one paragraph.
    if (s.kills?.length) {
      out.push("", `### ${game.i18n.localize("EC.recap.killingBlows")}`, "");
      for (const k of s.kills) out.push(`- ${k.unattributed ? `${k.targetName} ${game.i18n.localize("EC.recap.defeated")}` : `${k.sourceName} → ${k.targetName}`}${k.round ? ` (R${k.round})` : ""}`);
    }
    if (rec.narrative) out.push("", `### ${game.i18n.localize("EC.recap.narrative")}`, "", rec.narrative);
    if (rec.timeline?.length) {
      out.push("", `### ${game.i18n.localize("EC.browser.timeline")}`);
      for (const r of rec.timeline) {
        out.push("", `#### ${game.i18n.format("EC.browser.round", { round: r.round ?? "?" })}`, "");
        for (const line of r.lines) out.push(`- ${line}`);
      }
    }
    out.push("");
  }
  return out.join("\n");
}

/** One CSV row per combatant per encounter. */
export async function historyCsv(): Promise<string> {
  const rows: unknown[][] = [["date", "scene", "rounds", "difficulty", "combatant", "damage", "damageTaken", "healing", "kills", "hits", "misses", "nat20", "nat1", "savesMade", "savesFailed", "spellSlots", "consumables", "reactions", "concentrationLost", "concentrationBroken"]];
  for (const rec of await getHistory()) {
    const s: Partial<Summary> = rec.summary ?? {};
    for (const a of s.perActor ?? []) {
      rows.push([when(rec.timestamp), rec.sceneName ?? "", s.rounds ?? "", s.difficulty?.rating ?? "", a.name, a.damage, a.damageTaken, a.healing, a.kills, a.hits, a.misses, a.nat20, a.nat1, a.savesMade, a.savesFailed, a.spellSlots ?? 0, a.consumables ?? 0, a.reactions ?? 0, a.concentrationLost ?? 0, a.concentrationBroken ?? 0]);
    }
  }
  return csv(rows);
}

/** One CSV row per player character's career. */
export function careersCsv(): string {
  const keys: (keyof PartyCareer)[] = ["encounters", "rounds", "damageDealt", "damageTaken", "healingDone", "kills", "biggestHit", "hits", "misses", "nat20", "nat1", "crits", "fumbles", "savesMade", "savesFailed", "conditionsInflicted", "deathSuccesses", "deathFailures", "reactions", "spellSlots", "consumables", "concentrationLost", "concentrationBroken"];
  const rows: unknown[][] = [["name", ...keys, "nemesis", "favouriteTarget"]];
  for (const c of getPartyCareers()) rows.push([c.name, ...keys.map(k => c[k] ?? 0), nameForViewer(topKey(c.takenFrom)) ?? "", nameForViewer(topKey(c.dealtTo)) ?? ""]);
  return csv(rows);
}

export function topKey(map: Record<string, number> | undefined): string | undefined {
  return Object.entries(map ?? {}).sort((a, b) => b[1] - a[1])[0]?.[0];
}

export function download(text: string, type: "text/csv" | "text/markdown", name: string): void {
  foundry.utils.saveDataToFile(text, type, `${name}-${stamp()}.${type === "text/csv" ? "csv" : "md"}`);
}
