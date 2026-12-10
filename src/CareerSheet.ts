// CareerSheet — ApplicationV2 leaderboard of player-owned actors' lifetime career stats.

import { MODULE_ID } from "./settings.js";
import { getPartyCareers, resetActorCareer, resetAllCareers, type PartyCareer } from "./career.js";
import { careersCsv, download, topKey } from "./export.js";
import { nameForViewer } from "./aggregator.js";
import { ChronicleBrowser } from "./ChronicleBrowser.js";

type CareerSheetOptions = foundry.applications.api.ApplicationV2.Configuration & { actorId?: string | null, focusName?: string | null };

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

export class CareerSheet extends HandlebarsApplicationMixin(ApplicationV2) {
  declare actorId: string | null;
  declare focusName: string | null;

  constructor(options: Partial<CareerSheetOptions> = {}) {
    if (options.actorId) {
      options.id = `ec-career-${options.actorId}`;                      // distinct window per focused actor
      options.position = foundry.utils.mergeObject({ width: 440, height: "auto" as const }, options.position ?? {}); // compact card
    }
    super(options);
    this.actorId = options.actorId ?? null;
    this.focusName = options.focusName ?? null;
  }

  override get title(): string {
    const base = game.i18n.localize("EC.career.title");
    return this.focusName ? `${base}: ${this.focusName}` : base;
  }

  static override DEFAULT_OPTIONS = {
    id: "encounter-chronicle-career",
    classes: ["encounter-chronicle", "ec-career-app"],
    window: { title: "EC.career.title", icon: "fas fa-medal", resizable: true },
    position: { width: 895, height: 520 },
    actions: {
      resetOne: CareerSheet.#onResetOne,
      resetAll: CareerSheet.#onResetAll,
      exportCsv: CareerSheet.#onExportCsv,
      openHistory: CareerSheet.#onOpenHistory
    }
  };

  static override PARTS = {
    body: { template: `modules/${MODULE_ID}/templates/career-sheet.hbs`, scrollable: [".ec-career-table-wrap", ".ec-detail"] }
  };

  override async _prepareContext(options: foundry.applications.api.ApplicationV2.RenderOptions) {
    const ctx = await super._prepareContext(options);
    const careers = getPartyCareers().sort((a, b) => (b.damageDealt ?? 0) - (a.damageDealt ?? 0));
    const isGM = !!game.user?.isGM;   // resets are GM-only: players open this from their own sheet
    if (this.actorId) {
      const c = careers.find(x => x.actorId === this.actorId);
      return Object.assign(ctx, { isGM, isDetail: true, detail: c ? this.#decorate(c) : null });
    }
    return Object.assign(ctx, { isGM, careers });
  }

  /** Add derived rates/averages and formatted span to a career record for the single-actor card. */
  #decorate(c: PartyCareer) {
    const enc = c.encounters ?? 0;
    const hits = c.hits ?? 0, misses = c.misses ?? 0;
    const made = c.savesMade ?? 0, failed = c.savesFailed ?? 0;
    const pct = (n: number, d: number) => d > 0 ? Math.round((n / d) * 100) : null;
    const avg = (n: number | undefined) => enc > 0 ? Math.round((n ?? 0) / enc) : 0;
    const date = (t: number | undefined) => t ? new Date(t).toLocaleDateString() : null;
    const nemesis = topKey(c.takenFrom), favourite = topKey(c.dealtTo);
    return {
      ...c,
      hitRate: pct(hits, hits + misses),
      saveRate: pct(made, made + failed),
      avgDamage: avg(c.damageDealt),
      avgTaken: avg(c.damageTaken),
      firstSeenLabel: date(c.firstSeen),
      lastSeenLabel: date(c.lastSeen),
      // Story so far: who hurt this character most, who it hurt most, and its best hit.
      nemesis: nameForViewer(nemesis), nemesisDamage: nemesis ? c.takenFrom?.[nemesis] : undefined,
      favouriteTarget: nameForViewer(favourite), favouriteDamage: favourite ? c.dealtTo?.[favourite] : undefined,
      bestHit: c.biggestHitDetail
        ? { ...c.biggestHitDetail, targetName: nameForViewer(c.biggestHitDetail.targetName), whenLabel: date(c.biggestHitDetail.when) }
        : null
    };
  }

  static async #onResetOne(this: CareerSheet, _event: Event, target: HTMLElement) {
    const actorId = target.dataset.actorId;
    const name = target.dataset.actorName || game.i18n.localize("EC.career.thisCharacter");
    const ok = await foundry.applications.api.DialogV2.confirm({
      window: { title: game.i18n.localize("EC.career.reset") },
      content: `<p>${game.i18n.format("EC.career.resetOneConfirm", { name })}</p>`
    });
    if (ok) { await resetActorCareer(actorId); this.render(); }
  }

  static #onOpenHistory() {
    new ChronicleBrowser().render(true);
  }

  static #onExportCsv() {
    download(careersCsv(), "text/csv", "encounter-chronicle-careers");
  }

  static async #onResetAll(this: CareerSheet) {
    const ok = await foundry.applications.api.DialogV2.confirm({
      window: { title: game.i18n.localize("EC.career.resetAll") },
      content: `<p>${game.i18n.localize("EC.career.resetAllConfirm")}</p>`
    });
    if (ok) { await resetAllCareers(); this.render(); }
  }
}
