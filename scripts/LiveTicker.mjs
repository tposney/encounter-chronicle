// LiveTicker — a small always-open panel that shows the running scoreboard during combat.
// Re-renders whenever a new tick arrives (TICK_HOOK).

import { MODULE_ID } from "./settings.mjs";
import { getTick, TICK_HOOK } from "./ticker.mjs";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

export class LiveTicker extends HandlebarsApplicationMixin(ApplicationV2) {
  #tickHookId = null;

  static DEFAULT_OPTIONS = {
    id: "encounter-chronicle-ticker",
    classes: ["encounter-chronicle", "ec-ticker-app"],
    window: { title: "EC.ticker.title", icon: "fas fa-bolt", minimizable: true },
    position: { width: 240, height: "auto" }
  };

  static PARTS = {
    body: { template: `modules/${MODULE_ID}/templates/live-ticker.hbs` }
  };

  _onRender(context, options) {
    super._onRender?.(context, options);
    if (this.#tickHookId === null) {
      this.#tickHookId = Hooks.on(TICK_HOOK, () => { if (this.rendered) this.render(); });
    }
  }

  _onClose(options) {
    if (this.#tickHookId !== null) { Hooks.off(TICK_HOOK, this.#tickHookId); this.#tickHookId = null; }
    super._onClose(options);
  }

  async _prepareContext(options) {
    const ctx = await super._prepareContext(options);
    const s = getTick();
    ctx.round = s?.round ?? 0;
    ctx.top = (s?.perActor ?? []).slice().sort((a, b) => (b.damage ?? 0) - (a.damage ?? 0)).slice(0, 5);
    ctx.biggestHit = s?.biggestHit ?? null;
    ctx.empty = !s || ctx.top.length === 0;
    return ctx;
  }
}
