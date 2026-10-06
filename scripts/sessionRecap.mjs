// "Previously on…" — weave the encounters since the last session marker into one recap (AI prose
// when configured, otherwise a plain digest), posted to chat and the chronicle journal. GM-only.

import { MODULE_ID, settings } from "./settings.mjs";
import { getHistory } from "./history.mjs";
import { callLLM, aiConfigured, proseToHtml } from "./ai.mjs";
import { appendChronicleJournalPage } from "./journal.mjs";

const MARKER = "lastSessionRecapTs";

function fmtDate(ts) { return ts ? new Date(ts).toLocaleDateString() : ""; }

function encLine(rec) {
  const s = rec.summary ?? {};
  const bits = [];
  if (s.mvp) bits.push(`MVP ${s.mvp.name}`);
  const kills = (s.kills ?? []).map(k => k.unattributed ? `${k.targetName} fell` : `${k.sourceName} downed ${k.targetName}`).join("; ");
  if (kills) bits.push(kills);
  return `${rec.sceneName || "Encounter"} (${s.rounds ?? "?"} rounds)${bits.length ? `: ${bits.join(". ")}` : ""}`;
}

function buildBrief(records) {
  const out = ["Encounters since the last session, in order:\n"];
  for (const r of records) {
    out.push(`### ${r.sceneName || "Encounter"} (${fmtDate(r.timestamp)})`);
    out.push(r.narrative || encLine(r));   // reuse the per-encounter narrative if one was generated
    out.push("");
  }
  return out.join("\n");
}

function systemPrompt() {
  const tone = settings.aiTone || "heroic";
  const len = Math.round((settings.aiLength || 150) * 1.5);
  return `You are a Dungeon Master opening the next session with a "Previously on…" recap. Weave the following encounters, in order, into one cohesive ${tone} narrative of about ${len} words. Use the characters' names and carry the momentum and stakes across the fights. Do not invent events beyond what is given. Past tense, third person. Output only the prose.`;
}

const RATING_ORDER = { trivial: 0, low: 1, moderate: 2, high: 3 };

/** The best moments across a set of encounters, as label/text pairs. Pure data from the summaries. */
export function buildHighlights(records) {
  const out = [];
  const esc = foundry.utils.escapeHTML;
  let big = null, toughest = null;
  const kills = {}, mvps = {}, nat20s = {};
  const losses = [];
  for (const r of records) {
    const s = r.summary ?? {};
    if (s.biggestHit?.value && (!big || s.biggestHit.value > big.hit.value)) big = { hit: s.biggestHit, scene: r.sceneName };
    for (const k of s.kills ?? []) if (!k.unattributed && k.sourceName) kills[k.sourceName] = (kills[k.sourceName] ?? 0) + 1;
    if (s.mvp?.name) mvps[s.mvp.name] = (mvps[s.mvp.name] ?? 0) + 1;
    for (const a of s.perActor ?? []) if (a.nat20 && a.disposition === 1) nat20s[a.name] = (nat20s[a.name] ?? 0) + a.nat20;
    for (const n of s.partyLosses ?? []) losses.push(n);
    const weight = (RATING_ORDER[s.difficulty?.rating] ?? -1) * 100 + (s.rounds ?? 0);
    if (!toughest || weight > toughest.weight) toughest = { weight, record: r, s };
  }
  const top = (m) => Object.entries(m).sort((a, b) => b[1] - a[1])[0];
  const L = (k) => game.i18n.localize(`EC.session.highlight.${k}`);
  if (big) out.push([L("biggestHit"), `${big.hit.value} — ${esc(big.hit.sourceName ?? "")}${big.hit.itemName ? ` (${esc(big.hit.itemName)})` : ""}${big.hit.targetName ? ` → ${esc(big.hit.targetName)}` : ""}${big.scene ? `, ${esc(big.scene)}` : ""}`]);
  const tk = top(kills); if (tk) out.push([L("mostKills"), `${esc(tk[0])} (${tk[1]})`]);
  const tm = top(mvps); if (tm) out.push([L("mostMvps"), `${esc(tm[0])} (${tm[1]})`]);
  const tn = top(nat20s); if (tn) out.push([L("luckiest"), `${esc(tn[0])} (${tn[1]}× nat 20)`]);
  if (toughest && records.length > 1) {
    const d = toughest.s.difficulty;
    out.push([L("toughest"), `${esc(toughest.record.sceneName || game.i18n.localize("EC.recap.encounter"))} — ${toughest.s.rounds ?? "?"} ${game.i18n.localize("EC.recap.rounds").toLowerCase()}${d ? `, ${game.i18n.localize(`EC.difficulty.${d.rating}`)}` : ""}`]);
  }
  if (losses.length) out.push([L("fallen"), esc(losses.join(", "))]);
  return out;
}

function digestHtml(records) {
  const highlights = buildHighlights(records)
    .map(([label, text]) => `<li><strong>${foundry.utils.escapeHTML(label)}:</strong> ${text}</li>`).join("");
  const items = records.map(r => `<li>${foundry.utils.escapeHTML(encLine(r))}</li>`).join("");
  return `${highlights ? `<h4>${foundry.utils.escapeHTML(game.i18n.localize("EC.session.highlights"))}</h4><ul class="ec-highlights">${highlights}</ul>` : ""}<ul>${items}</ul>`;
}

async function postChat(html) {
  await ChatMessage.create({
    content: `<div class="encounter-chronicle-recap ec-session"><header class="ec-header"><i class="fas fa-book-open"></i><h3>${game.i18n.localize("EC.session.title")}</h3></header>${html}</div>`,
    flags: { [MODULE_ID]: { sessionRecap: true } }
  });
}

/** Generate and post a session recap of encounters newer than the marker (or `since`). */
export async function generateSessionRecap({ since, advance = true, plain = false } = {}) {
  if (!game.user?.isGM) return;
  const from = since ?? (game.settings.get(MODULE_ID, MARKER) ?? 0);
  const records = (await getHistory()).filter(r => (r.timestamp ?? 0) > from);
  if (!records.length) { ui.notifications?.info(game.i18n.localize("EC.session.none")); return; }

  let html;
  try {
    html = (!plain && aiConfigured())
      ? proseToHtml(await callLLM(systemPrompt(), buildBrief(records)))
      : digestHtml(records);
  } catch (err) {
    console.error(`${MODULE_ID} | session recap failed`, err);
    ui.notifications?.warn(game.i18n.localize("EC.session.failed"));
    html = digestHtml(records);                              // graceful fallback to a plain digest
  }

  await postChat(html);
  await appendChronicleJournalPage(`${game.i18n.localize("EC.session.title")} — ${new Date().toLocaleDateString()}`, html);
  if (advance) await game.settings.set(MODULE_ID, MARKER, Math.max(...records.map(r => r.timestamp ?? 0)));
  ui.notifications?.info(game.i18n.localize("EC.session.done"));
}

/** Clear the marker so the next session recap covers the whole history again. */
export async function resetSessionMarker() {
  if (!game.user?.isGM) return;
  await game.settings.set(MODULE_ID, MARKER, 0);
  ui.notifications?.info(game.i18n.localize("EC.session.reset"));
}
