// ChronicleBrowser — ApplicationV2 window listing past encounters from the history ring buffer.
// Each row expands to the full recap card and its round-by-round timeline; rows can be re-posted to
// chat, narrated or deleted, and the history exported.

import { MODULE_ID, settings } from "./settings.mjs";
import { getHistory, getEntry, removeEntry, clearHistory } from "./history.mjs";
import { repostFromHistory, hiddenFoes, hideFoeNames, hideNamesInText } from "./aggregator.mjs";
import { CareerSheet } from "./CareerSheet.mjs";
import { generateSessionRecap } from "./sessionRecap.mjs";
import { regenerateNarrative, systemPrompt, narrativeBrief, estimateRequest, aiConfigured } from "./ai.mjs";
import { applyAwardConfig, awardLabels } from "./awards.mjs";
import { historyMarkdown, historyCsv, download } from "./export.mjs";

const { ApplicationV2, HandlebarsApplicationMixin, DialogV2 } = foundry.applications.api;

const TONES = ["heroic", "gritty", "dramatic", "comedic"];

export class ChronicleBrowser extends HandlebarsApplicationMixin(ApplicationV2) {
  #narrating = false;
  static DEFAULT_OPTIONS = {
    id: "encounter-chronicle-browser",
    classes: ["encounter-chronicle", "ec-browser-app"],
    window: { title: "EC.browser.title", icon: "fas fa-scroll", resizable: true },
    position: { width: 480, height: 660 },
    actions: {
      toggle: ChronicleBrowser.#onToggle,
      repost: ChronicleBrowser.#onRepost,
      narrate: ChronicleBrowser.#onNarrate,
      delete: ChronicleBrowser.#onDelete,
      clearAll: ChronicleBrowser.#onClearAll,
      openCareer: ChronicleBrowser.#onOpenCareer,
      sessionRecap: ChronicleBrowser.#onSessionRecap,
      exportMarkdown: ChronicleBrowser.#onExportMarkdown,
      exportCsv: ChronicleBrowser.#onExportCsv
    }
  };

  static PARTS = {
    body: { template: `modules/${MODULE_ID}/templates/chronicle-browser.hbs`, scrollable: [".ec-history"] }
  };

  async _prepareContext(options) {
    const ctx = await super._prepareContext(options);
    const isGM = !!game.user?.isGM;
    ctx.entries = (await getHistory()).reverse().map(e => {
      const entry = { ...e, summary: applyAwardConfig(e.summary), when: e.timestamp ? new Date(e.timestamp).toLocaleString() : "", killCount: e.summary?.kills?.length ?? 0 };
      // Players get the read-only view, with foes' names hidden when midi-qol hides them.
      const hidden = isGM ? null : hiddenFoes(entry.summary);
      if (hidden) {
        entry.summary = hideFoeNames(entry.summary);
        entry.timeline = (entry.timeline ?? []).map(r => ({ ...r, lines: r.lines.map(l => hideNamesInText(l, hidden)) }));
        entry.narrative = null;
      }
      return entry;
    });
    ctx.ecLabels = awardLabels();
    ctx.isGM = isGM;
    ctx.canNarrate = isGM;
    return ctx;
  }

  static #onToggle(event, target) {
    target.closest(".ec-history-entry")?.classList.toggle("expanded");
  }

  static async #onRepost(event, target) {
    await repostFromHistory(target.dataset.entryId);
  }

  /** Ask for a tone and an optional GM note, showing the request's estimated size, then (re)generate. */
  static async #onNarrate(event, target) {
    if (this.#narrating) return;                       // one at a time; the call takes seconds
    const entryId = target.dataset.entryId;
    const entry = await getEntry(entryId);
    if (!entry) return;
    if (!aiConfigured()) { ui.notifications?.warn(game.i18n.localize("EC.ai.notConfigured")); return; }
    const choice = await ChronicleBrowser.#askNarrateOptions(entry);
    if (!choice) return;
    this.#narrating = true;
    target.classList.add("ec-busy");
    try {
      await regenerateNarrative(entryId, choice);
      ui.notifications?.info(game.i18n.localize("EC.ai.done"));
    } catch (err) {
      console.error(`${MODULE_ID} | narrative regeneration failed`, err);
      ui.notifications?.warn(game.i18n.localize("EC.ai.failed"));
    } finally {
      this.#narrating = false;
      this.render();
    }
  }

  static async #askNarrateOptions(entry) {
    const current = settings.aiTone || "heroic";
    const est = estimateRequest(systemPrompt(current), narrativeBrief(entry, ""));
    const options = TONES.map(t => `<option value="${t}" ${t === current ? "selected" : ""}>${game.i18n.localize(`EC.settings.aiTone.${t}`)}</option>`).join("");
    const content = `
      <div class="form-group"><label>${game.i18n.localize("EC.narrate.tone")}</label><select name="tone">${options}</select></div>
      <div class="form-group stacked"><label>${game.i18n.localize("EC.narrate.note")}</label>
        <textarea name="note" rows="3" placeholder="${foundry.utils.escapeHTML(game.i18n.localize("EC.narrate.notePlaceholder"))}"></textarea></div>
      <p class="hint">${game.i18n.format("EC.narrate.estimate", { model: foundry.utils.escapeHTML(settings.aiModel), input: est.inputTokens, output: est.outputTokens })}</p>`;
    return DialogV2.prompt({
      window: { title: game.i18n.localize(entry.narrative ? "EC.browser.regenerate" : "EC.browser.narrate") },
      content,
      ok: {
        label: game.i18n.localize("EC.narrate.generate"),
        callback: (event, button) => ({ tone: button.form.elements.tone.value, note: button.form.elements.note.value })
      },
      rejectClose: false
    });
  }

  static async #onDelete(event, target) {
    await removeEntry(target.dataset.entryId);
    this.render();
  }

  static async #onClearAll() {
    const ok = await DialogV2.confirm({
      window: { title: game.i18n.localize("EC.browser.clearAll") },
      content: `<p>${game.i18n.localize("EC.browser.clearConfirm")}</p>`
    });
    if (ok) { await clearHistory(); this.render(); }
  }

  static #onOpenCareer() {
    new CareerSheet().render(true);
  }

  static async #onSessionRecap() {
    await generateSessionRecap();
    this.render();
  }

  static async #onExportMarkdown() {
    download(await historyMarkdown(), "text/markdown", "encounter-chronicle");
  }

  static async #onExportCsv() {
    download(await historyCsv(), "text/csv", "encounter-chronicle");
  }
}
