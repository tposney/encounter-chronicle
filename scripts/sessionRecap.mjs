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

function digestHtml(records) {
  const items = records.map(r => `<li>${foundry.utils.escapeHTML(encLine(r))}</li>`).join("");
  return `<ul>${items}</ul>`;
}

async function postChat(html) {
  await ChatMessage.create({
    content: `<div class="encounter-chronicle-recap ec-session"><header class="ec-header"><i class="fas fa-book-open"></i><h3>${game.i18n.localize("EC.session.title")}</h3></header>${html}</div>`,
    flags: { [MODULE_ID]: { sessionRecap: true } }
  });
}

/** Generate and post a session recap of encounters newer than the marker (or `since`). */
export async function generateSessionRecap({ since, advance = true } = {}) {
  if (!game.user?.isGM) return;
  const from = since ?? (game.settings.get(MODULE_ID, MARKER) ?? 0);
  const records = getHistory().filter(r => (r.timestamp ?? 0) > from);
  if (!records.length) { ui.notifications?.info(game.i18n.localize("EC.session.none")); return; }

  let html;
  try {
    html = aiConfigured()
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
