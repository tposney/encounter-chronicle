// ChronicleBrowser — ApplicationV2 window listing past encounters from the history ring buffer.
// Each row expands to the full recap card; rows can be re-posted to chat or deleted.

import { MODULE_ID } from "./settings.mjs";
import { getHistory, removeEntry, clearHistory } from "./history.mjs";
import { repostFromHistory } from "./aggregator.mjs";
import { CareerSheet } from "./CareerSheet.mjs";
import { generateSessionRecap } from "./sessionRecap.mjs";
import { regenerateNarrative } from "./ai.mjs";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

export class ChronicleBrowser extends HandlebarsApplicationMixin(ApplicationV2) {
  #narrating = false;
  static DEFAULT_OPTIONS = {
    id: "encounter-chronicle-browser",
    classes: ["encounter-chronicle", "ec-browser-app"],
    window: { title: "EC.browser.title", icon: "fas fa-scroll", resizable: true },
    position: { width: 460, height: 640 },
    actions: {
      toggle: ChronicleBrowser.#onToggle,
      repost: ChronicleBrowser.#onRepost,
      narrate: ChronicleBrowser.#onNarrate,
      delete: ChronicleBrowser.#onDelete,
      clearAll: ChronicleBrowser.#onClearAll,
      openCareer: ChronicleBrowser.#onOpenCareer,
      sessionRecap: ChronicleBrowser.#onSessionRecap
    }
  };

  static PARTS = {
    body: { template: `modules/${MODULE_ID}/templates/chronicle-browser.hbs`, scrollable: [".ec-history"] }
  };

  async _prepareContext(options) {
    const ctx = await super._prepareContext(options);
    ctx.entries = getHistory().reverse().map(e => ({
      ...e,
      when: e.timestamp ? new Date(e.timestamp).toLocaleString() : "",
      killCount: e.summary?.kills?.length ?? 0
    }));
    ctx.canNarrate = !!game.user?.isGM;
    return ctx;
  }

  static #onToggle(event, target) {
    target.closest(".ec-history-entry")?.classList.toggle("expanded");
  }

  static async #onRepost(event, target) {
    await repostFromHistory(target.dataset.entryId);
  }

  // Explicit request — replaces any existing prose and rewrites the journal page in place.
  static async #onNarrate(event, target) {
    if (this.#narrating) return;                       // one at a time; the call takes seconds
    this.#narrating = true;
    target.classList.add("ec-busy");
    try {
      await regenerateNarrative(target.dataset.entryId);
      ui.notifications?.info(game.i18n.localize("EC.ai.done"));
    } catch (err) {
      console.error(`${MODULE_ID} | narrative regeneration failed`, err);
      ui.notifications?.warn(game.i18n.localize("EC.ai.failed"));
    } finally {
      this.#narrating = false;
      this.render();
    }
  }

  static async #onDelete(event, target) {
    await removeEntry(target.dataset.entryId);
    this.render();
  }

  static async #onClearAll() {
    const ok = await foundry.applications.api.DialogV2.confirm({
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
}
