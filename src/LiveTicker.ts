// LiveTicker — a small always-open panel that shows the running scoreboard during combat.
// Re-renders whenever a new tick arrives (TICK_HOOK).

import { MODULE_ID } from "./settings.js";
import { getTick, TICK_HOOK } from "./ticker.js";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

export class LiveTicker extends HandlebarsApplicationMixin(ApplicationV2) {
  #tickHookId: number | null = null;

  static override DEFAULT_OPTIONS = {
    id: "encounter-chronicle-ticker",
    classes: ["encounter-chronicle", "ec-ticker-app"],
    window: { title: "EC.ticker.title", icon: "fas fa-bolt", minimizable: true },
    position: { width: 240, height: "auto" as const }
  };

  static override PARTS = {
    body: { template: `modules/${MODULE_ID}/templates/live-ticker.hbs` }
  };

  protected override async _onRender(context: foundry.applications.api.ApplicationV2.RenderContext, options: foundry.applications.api.ApplicationV2.RenderOptions) {
    super._onRender?.(context, options);
    if (this.#tickHookId === null) {
      this.#tickHookId = Hooks.on(TICK_HOOK, () => { if (this.rendered) this.render(); });
    }
  }

  protected override _onClose(options: foundry.applications.api.ApplicationV2.RenderOptions) {
    if (this.#tickHookId !== null) { Hooks.off(TICK_HOOK, this.#tickHookId); this.#tickHookId = null; }
    super._onClose(options);
  }

  override async _prepareContext(options: foundry.applications.api.ApplicationV2.RenderOptions) {
    const ctx = await super._prepareContext(options);
    const s = getTick();
    const top = (s?.perActor ?? []).slice().sort((a, b) => (b.damage ?? 0) - (a.damage ?? 0)).slice(0, 5);
    return Object.assign(ctx, {
      round: s?.round ?? 0,
      top,
      biggestHit: s?.biggestHit ?? null,
      empty: !s || top.length === 0
    });
  }
}
