// BattleReport — the window every player sees when a combat ends: the outcome, the MVP, the awards as
// cards, the damage chart, the AI chronicle (when the GM has one written) and the timeline. Built from
// the stored history record, so it can be opened again from the browser or a recap card.

import { MODULE_ID } from "./settings.js";
import { getEntry } from "./history.js";
import { hiddenFoes, hideFoeNames, hideNamesInText } from "./aggregator.js";
import { AWARDS, applyAwardConfig, awardLabels, type AwardKey } from "./awards.js";
import { aiConfigured, proseToHtml, regenerateNarrative } from "./ai.js";
import { announceNarrative, writing } from "./report.js";
import { ChronicleBrowser } from "./ChronicleBrowser.js";
import type { HistoryRecord } from "./model.js";
import type { Summary } from "./summarize.js";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

const PARTY_COLOUR = "#4f8fe6";
const FOE_COLOUR = "#d9534f";
const OTHER_COLOUR = "#9a9a9a";
/** Delay between the award cards' entrances (ms) */
const STAGGER = 70;

type Outcome = "victory" | "defeat" | "ends";
type PerActor = Summary["perActor"][number];

const t = (key: string) => game.i18n.localize(key);
const plural = (n: number, key: string) => {
  const form = game.i18n.pluralRules?.select(n) ?? (n === 1 ? "one" : "other");
  return game.i18n.has(`${key}.${form}`) ? game.i18n.localize(`${key}.${form}`) : game.i18n.localize(`${key}.other`);
};

/** A combatant's colour: its player's for a player-owned creature, else by side */
function colourOf(a: PerActor | undefined): string {
  if (!a) return OTHER_COLOUR;
  const doc: unknown = a.uuid ? fromUuidSync(a.uuid) : null;
  const actor = doc instanceof Actor ? doc : doc instanceof TokenDocument ? doc.actor : null;
  const player = actor ? game.users?.find(u => !u.isGM && actor.testUserPermission(u, "OWNER")) : undefined;
  if (player?.color) return player.color.css;
  return a.disposition === 1 ? PARTY_COLOUR : a.disposition === -1 ? FOE_COLOUR : OTHER_COLOUR;
}

/** One award's card: who won it and the line beneath */
function awardDetail(key: AwardKey, s: Summary): { name?: string | null, detail: string } | null {
  switch (key) {
    case "biggestHit": return s.biggestHit ? {
      name: s.biggestHit.sourceName,
      detail: [`${s.biggestHit.value}`, s.biggestHit.itemName, s.biggestHit.targetName ? `→ ${s.biggestHit.targetName}` : ""].filter(Boolean).join(" · ")
    } : null;
    case "luckiest": return s.luckiest ? { name: s.luckiest.name, detail: `${s.luckiest.nat20}× ${t("EC.recap.nat20")}` } : null;
    case "unluckiest": return s.unluckiest ? { name: s.unluckiest.name, detail: `${s.unluckiest.nat1}× ${t("EC.recap.nat1")}` } : null;
    case "whiffer": return s.whiffer ? { name: s.whiffer.name, detail: `${s.whiffer.misses} ${plural(s.whiffer.misses, "EC.unit.miss")}` } : null;
    case "tank": return s.tank ? { name: s.tank.name, detail: `${s.tank.damageTaken} ${t("EC.recap.damageTaken")}` } : null;
    case "healer": return s.healer ? { name: s.healer.name, detail: `${s.healer.healing} ${t("EC.recap.healed")}` } : null;
    case "ironWill": return s.ironWill ? { name: s.ironWill.name, detail: `${s.ironWill.saves} ${plural(s.ironWill.saves, "EC.unit.saveMade")}` } : null;
    case "doomed": return s.doomed ? { name: s.doomed.name, detail: `${s.doomed.fails} ${plural(s.doomed.fails, "EC.unit.saveFailed")}` } : null;
    case "crowdControl": return s.crowdControl ? { name: s.crowdControl.name, detail: `${s.crowdControl.conditions} ${plural(s.crowdControl.conditions, "EC.unit.condition")}` } : null;
    case "spellbreaker": return s.spellbreaker ? { name: s.spellbreaker.name, detail: `${s.spellbreaker.count} ${plural(s.spellbreaker.count, "EC.unit.concentrationBroken")}` } : null;
    case "firstBlood": return s.firstBlood ? { name: s.firstBlood.name, detail: s.firstBlood.targetName ? `→ ${s.firstBlood.targetName}` : "" } : null;
    case "multikill": return s.multikill ? { name: s.multikill.name, detail: `${s.multikill.count} ${plural(s.multikill.count, "EC.unit.killInRound")}` } : null;
    default: return null;
  }
}

function outcomeOf(s: Summary): Outcome {
  const partyAtEnd = (s.endState ?? []).filter(e => e.disposition === 1);
  if (partyAtEnd.length && !s.partyStanding.length) return "defeat";
  if (s.foeDeaths > 0) return "victory";
  return "ends";
}

export class BattleReport extends HandlebarsApplicationMixin(ApplicationV2) {
  recordId: string;
  /** The record itself, when the caller has it (a preview); else read from the history */
  record: HistoryRecord | undefined;
  #narrating = false;

  constructor(options: Partial<foundry.applications.api.ApplicationV2.Configuration> & { recordId: string, record?: HistoryRecord }) {
    const { recordId, record, ...config } = options;
    super({ ...config, id: `encounter-chronicle-report-${recordId}` });
    this.recordId = recordId;
    this.record = record;
  }

  static override DEFAULT_OPTIONS = {
    classes: ["encounter-chronicle", "ec-report-app"],
    window: { title: "EC.report.title", icon: "fas fa-flag-checkered", resizable: true },
    position: { width: 720, height: 760 },
    actions: {
      narrate: BattleReport.#onNarrate,
      browser: BattleReport.#onBrowser,
      dismiss: BattleReport.#onDismiss
    }
  };

  static override PARTS = {
    report: { template: `modules/encounter-chronicle/templates/battle-report.hbs`, scrollable: [".ec-report-body"] }
  };

  /** Open (or bring forward and refresh) the report of a stored encounter */
  static async show(recordId: string): Promise<void> {
    const open = foundry.applications.instances.get(`encounter-chronicle-report-${recordId}`);
    if (open instanceof BattleReport) { await open.render({ force: true }); open.bringToFront(); return; }
    await new BattleReport({ recordId }).render({ force: true });
  }

  /** Close the reports of other encounters (a new combat's report replaces them) */
  static closeOthers(recordId: string): void {
    for (const app of foundry.applications.instances.values()) {
      if (app instanceof BattleReport && app.recordId !== recordId) void app.close();
    }
  }

  /** Refresh an open report (its narrative changed) */
  static async refresh(recordId: string): Promise<void> {
    const open = foundry.applications.instances.get(`encounter-chronicle-report-${recordId}`);
    if (open instanceof BattleReport) await open.render();
  }

  override async _prepareContext(options: foundry.applications.api.ApplicationV2.RenderOptions) {
    const context = await super._prepareContext(options);
    const entry: HistoryRecord | null = this.record ?? await getEntry(this.recordId);
    if (!entry?.summary) return Object.assign(context, { missing: true });
    const gm = !!game.user?.isGM;
    let s: Summary = applyAwardConfig(entry.summary);
    const hidden = gm ? null : hiddenFoes(entry.summary);
    if (!gm) s = hideFoeNames(s);
    const labels = awardLabels();
    const actorByName = new Map((s.perActor ?? []).map(a => [a.name, a]));
    const person = (name: string | null | undefined) => {
      const a = name ? actorByName.get(name) : undefined;
      return { name: name ?? "", img: a?.img, colour: colourOf(a), initial: (name ?? "?").charAt(0).toUpperCase() };
    };

    const outcome = outcomeOf(s);
    const mvpActor = s.mvp ? actorByName.get(s.mvp.name) : undefined;
    const mvp = s.mvp ? {
      ...person(s.mvp.name), label: labels.mvp, damage: s.mvp.damage, kills: s.mvp.kills, killUnit: plural(s.mvp.kills, "EC.unit.kill"),
      hits: mvpActor?.hits ?? 0, crits: mvpActor?.crits ?? 0, maxHit: mvpActor?.maxHit ?? 0
    } : null;

    const awards = AWARDS.filter(a => a.key !== "mvp").flatMap(a => {
      const won = awardDetail(a.key, s);
      return won?.name ? [{ key: a.key, icon: a.icon, label: labels[a.key], ...person(won.name), detail: won.detail }] : [];
    }).map((card, i) => ({ ...card, delay: (i + 2) * STAGGER }));

    const chart = (s.damageChart ?? []).map(row => ({ ...row, colour: colourOf(actorByName.get(row.name)), initial: (row.name ?? "?").charAt(0).toUpperCase() }));

    const stats = [
      { icon: "fa-swords", label: "EC.recap.partyDamage", value: s.partyDamage },
      { icon: "fa-shield-heart", label: "EC.recap.enemyDamage", value: s.enemyDamage },
      { icon: "fa-skull-crossbones", label: "EC.report.foesDown", value: s.foeDeaths },
      { icon: "fa-hourglass-half", label: "EC.recap.rounds", value: s.rounds }
    ];

    const narrative = entry.narrative ? proseToHtml(hideNamesInText(entry.narrative, hidden)) : "";
    const timeline = (entry.timeline ?? []).map(r => ({ ...r, lines: r.lines.map(l => hideNamesInText(l, hidden)) }));
    const when = entry.timestamp ? new Date(entry.timestamp).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "";

    return Object.assign(context, {
      outcome, outcomeLabel: t(`EC.report.${outcome}`),
      sceneName: entry.sceneName || t("EC.recap.encounter"), when,
      difficulty: s.difficulty ? { rating: s.difficulty.rating, label: t(`EC.difficulty.${s.difficulty.rating}`), xp: s.difficulty.xp } : null,
      stats, mvp, awards, chart,
      fallen: s.partyLosses ?? [], knockdowns: (s.knockdowns ?? []).filter(k => k.disposition === 1).map(k => k.name),
      narrative, writing: !narrative && (writing.has(this.recordId) || this.#narrating),
      canNarrate: gm && aiConfigured(), isGM: gm,
      timeline
    });
  }

  static async #onNarrate(this: BattleReport) {
    if (this.#narrating) return;
    this.#narrating = true;
    announceNarrative(this.recordId, "writing");
    await this.render();
    try {
      await regenerateNarrative(this.recordId);
    } catch (err) {
      console.error(`${MODULE_ID} | narrative failed`, err);
      ui.notifications?.warn(t("EC.ai.failed"));
      announceNarrative(this.recordId, "failed");
    } finally {
      this.#narrating = false;
      await this.render();
    }
  }

  static #onBrowser() {
    void new ChronicleBrowser().render(true);
  }

  static #onDismiss(this: BattleReport) { void this.close(); }
}
