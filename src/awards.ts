// Award configuration: the GM can turn each recap award off or rename it. Stored in the "awards"
// world setting as { [key]: { enabled, label } }; a missing entry means enabled with the default label.
// Applied when a recap is drawn, so it also governs stored encounters shown in the browser.

import { MODULE_ID } from "./settings.js";
import { field } from "./util.js";
import { redrawPages } from "./history.js";
import type { AwardSetting } from "./model.js";
import type { Summary } from "./summarize.js";

/** Award keys in display order, with their default label (translation key) and icon. */
export type AwardKey = "mvp" | "biggestHit" | "luckiest" | "unluckiest" | "whiffer" | "tank" | "healer" | "ironWill" | "doomed" | "crowdControl" | "spellbreaker" | "firstBlood" | "multikill";

export const AWARDS: { key: AwardKey, label: string, icon: string }[] = [
  { key: "mvp", label: "EC.recap.mvp", icon: "fa-trophy" },
  { key: "biggestHit", label: "EC.recap.biggestHit", icon: "fa-burst" },
  { key: "luckiest", label: "EC.recap.luckiest", icon: "fa-dice-d20" },
  { key: "unluckiest", label: "EC.recap.unluckiest", icon: "fa-skull" },
  { key: "whiffer", label: "EC.recap.whiffer", icon: "fa-wind" },
  { key: "tank", label: "EC.recap.tank", icon: "fa-shield-halved" },
  { key: "healer", label: "EC.recap.healer", icon: "fa-kit-medical" },
  { key: "ironWill", label: "EC.recap.ironWill", icon: "fa-hand-fist" },
  { key: "doomed", label: "EC.recap.doomed", icon: "fa-heart-crack" },
  { key: "crowdControl", label: "EC.recap.crowdControl", icon: "fa-link" },
  { key: "spellbreaker", label: "EC.recap.spellbreaker", icon: "fa-wand-sparkles" },
  { key: "firstBlood", label: "EC.recap.firstBlood", icon: "fa-droplet" },
  { key: "multikill", label: "EC.recap.multikill", icon: "fa-explosion" }
];

function awardConfig(): Record<string, AwardSetting> {
  return game.settings.get(MODULE_ID, "awards") ?? {};
}

/** The label to show for an award: the GM's rename, else the translated default. */
export function awardLabels(): Record<string, string> {
  const cfg = awardConfig();
  return Object.fromEntries(AWARDS.map(a => [a.key, cfg[a.key]?.label?.trim() || game.i18n.localize(a.label)]));
}

/** A copy of a summary with disabled awards removed. */
export function applyAwardConfig(summary: Summary): Summary;
export function applyAwardConfig(summary: Partial<Summary>): Partial<Summary>;
export function applyAwardConfig(summary: Summary | undefined): Summary | undefined;
export function applyAwardConfig(summary: Partial<Summary> | undefined): Partial<Summary> | undefined {
  if (!summary) return summary;
  const cfg = awardConfig();
  const out: Partial<Summary> = { ...summary };
  for (const a of AWARDS) if (cfg[a.key]?.enabled === false) out[a.key] = null;
  return out;
}

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

/** Settings menu: a row per award with an on/off checkbox and an optional new name. */
export class AwardsConfig extends HandlebarsApplicationMixin(ApplicationV2) {
  static override DEFAULT_OPTIONS = {
    id: "encounter-chronicle-awards",
    tag: "form",
    classes: ["encounter-chronicle", "ec-awards-app"],
    window: { title: "EC.awards.title", icon: "fas fa-trophy" },
    position: { width: 420, height: "auto" as const },
    form: { handler: AwardsConfig.#onSubmit, closeOnSubmit: true },
    actions: { reset: AwardsConfig.#onReset }
  };

  static override PARTS = {
    body: { template: `modules/${MODULE_ID}/templates/awards-config.hbs` }
  };

  override async _prepareContext(options: foundry.applications.api.ApplicationV2.RenderOptions) {
    const ctx = await super._prepareContext(options);
    const cfg = awardConfig();
    return Object.assign(ctx, { awards: AWARDS.map(a => ({
      key: a.key, icon: a.icon,
      defaultLabel: game.i18n.localize(a.label),
      enabled: cfg[a.key]?.enabled !== false,
      label: cfg[a.key]?.label ?? ""
    })) });
  }

  static async #onSubmit(_event: Event | SubmitEvent, _form: HTMLFormElement, formData: foundry.applications.ux.FormDataExtended) {
    const data: unknown = foundry.utils.expandObject(formData.object);
    const out: Record<string, AwardSetting> = {};
    for (const a of AWARDS) {
      const row = field(data, a.key) ?? {};
      out[a.key] = { enabled: !!field(row, "enabled"), label: String(field(row, "label") ?? "").trim() };
    }
    await game.settings.set(MODULE_ID, "awards", out);
    // The history's pages show award names
    void redrawPages();
  }

  static async #onReset(this: AwardsConfig) {
    await game.settings.set(MODULE_ID, "awards", {});
    void redrawPages();
    this.render();
  }
}
