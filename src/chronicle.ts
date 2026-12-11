// Encounter Chronicle — entry point. Observe-only: on the active GM, records midi-next's cues and facts and
// Foundry's conditions and combats; opens/closes encounters on combat boundaries, posts the recap and the report.

import { MODULE_ID, registerSettings, settings } from "./settings.js";
import { eventFromCondition, eventFromConcentrationEnded, eventFromConcentrationSave, eventFromDeathSave, eventFromHpCrossing, eventFromOutsideDamage, eventsFromUseCue } from "./capture.js";
import { isActiveGM, openEncounter, closeEncounter, markRound, recordEvent, recoverOrOpen, flushActiveToLocalStorage, repostFromHistory } from "./aggregator.js";
import { ChronicleBrowser } from "./ChronicleBrowser.js";
import { CareerSheet } from "./CareerSheet.js";
import { LiveTicker } from "./LiveTicker.js";
import { setTick, setBroadcaster } from "./ticker.js";
import { generateSessionRecap, resetSessionMarker } from "./sessionRecap.js";
import { regenerateNarrative } from "./ai.js";
import { AwardsConfig } from "./awards.js";
import { field } from "./util.js";
import { BattleReport } from "./BattleReport.js";
import { setReportSender, writing } from "./report.js";
import { registerCombatRecord } from "./combatRecord.js";
import type { ChronicleEvent } from "./model.js";
import type { MidiConcentrationChanged, MidiConcentrationRolled, MidiCue, MidiDamageApplied, MidiDeathSaveRolled, MidiHpChanged } from "./types.js";

let ticker: LiveTicker | null = null;

function shouldShowTicker(): boolean {
  const mode = settings.liveTicker;
  if (mode === "gm") return !!game.user?.isGM;
  return mode === "everyone";
}

/** A combat the ticker follows: started, with combatants, on the scene being viewed (a combat with no scene: one of its
 * combatants is on it). A leftover combat (its tokens gone, no scene of its own) shows on every scene otherwise */
function tickerCombat(): Combat.Implementation | undefined {
  const viewed = canvas?.scene;
  return game.combats?.find(combat => {
    if (!combat.started || !combat.combatants.size) return false;
    if (combat.scene) return combat.scene === viewed;
    return combat.combatants.some(c => !!c.token && c.token.parent === viewed);
  });
}

function openTicker(): void {
  if (!shouldShowTicker()) return;
  if (!ticker) ticker = new LiveTicker();
  ticker.render(true);
}

/** Open or close the ticker to match the combats (as the scene, a combat or its combatants change) */
function syncTicker(): void {
  if (settings.enabled && tickerCombat()) { if (!ticker?.rendered) openTicker(); }
  else if (ticker) closeTicker();
}

function closeTicker(): void {
  ticker?.close();
  ticker = null;
}

export function openBrowser() { return new ChronicleBrowser().render(true); }
export function openCareer() { return new CareerSheet().render(true); }
export function showReport(recordId: string) { return BattleReport.show(recordId); }

/** Record events on the active GM, where every cue and every fact this module hears arrive */
function emit(events: ChronicleEvent | ChronicleEvent[] | null): void {
  if (!events || !settings.enabled || !isActiveGM()) return;
  for (const event of Array.isArray(events) ? events : [events]) recordEvent(event);
}

/** Use ids already recorded: a use's end is taken once */
const usesRecorded = new Set<string>();

function onCue(cue: MidiCue): void {
  if (cue?.cue !== "use.end" || !settings.enabled || !isActiveGM()) return;
  if (cue.useId) {
    if (usesRecorded.has(cue.useId)) return;
    usesRecorded.add(cue.useId);
    if (usesRecorded.size > 500) usesRecorded.delete(usesRecorded.values().next().value!);
  }
  try { emit(eventsFromUseCue(cue)); }
  catch (err) { console.error(`${MODULE_ID} | use capture failed`, err); }
}

/** midi-next's world facts, handled on the active GM (the facts' default place) */
function registerFacts(): boolean {
  const facts = globalThis.MidiQOL?.facts;
  if (!facts?.register) return false;
  const on = <P>(fact: string, handler: (payload: P) => ChronicleEvent | ChronicleEvent[] | null) =>
    facts.register(fact, `${MODULE_ID}.${fact}`, ((payload: P) => {
      if (!settings.enabled) return;
      try { emit(handler(payload)); }
      catch (err) { console.error(`${MODULE_ID} | ${fact} capture failed`, err); }
    }) as (payload: never) => unknown);
  on<MidiDamageApplied>("creature.damaged", p => eventFromOutsideDamage(p, false));
  on<MidiDamageApplied>("creature.healed", p => eventFromOutsideDamage(p, true));
  on<MidiHpChanged>("creature.hp.changed", eventFromHpCrossing);
  on<MidiDeathSaveRolled>("deathSave.rolled", eventFromDeathSave);
  on<MidiConcentrationRolled>("concentration.rolled", eventFromConcentrationSave);
  on<MidiConcentrationChanged>("concentration.ended", eventFromConcentrationEnded);
  return true;
}

Hooks.once("init", () => {
  registerSettings();
  // {{ecPlural n "EC.unit.kill"}} -> the EC.unit.kill.one / .other string for n, by the language's plural rules.
  Handlebars.registerHelper("ecPlural", (n: unknown, key: string) => {
    const form = game.i18n.pluralRules?.select(Number(n)) ?? (Number(n) === 1 ? "one" : "other");
    const exact = `${key}.${form}`;
    return game.i18n.has(exact) ? game.i18n.localize(exact) : game.i18n.localize(`${key}.other`);
  });
  game.settings.registerMenu(MODULE_ID, "browser", {
    name: "EC.settings.browser.name",
    label: "EC.settings.browser.label",
    hint: "EC.settings.browser.hint",
    icon: "fas fa-scroll",
    type: ChronicleBrowser,
    restricted: true
  });
  game.settings.registerMenu(MODULE_ID, "awards", {
    name: "EC.settings.awards.name",
    label: "EC.settings.awards.label",
    hint: "EC.settings.awards.hint",
    icon: "fas fa-trophy",
    type: AwardsConfig,
    restricted: true
  });
  game.settings.registerMenu(MODULE_ID, "career", {
    name: "EC.settings.career.name",
    label: "EC.settings.career.label",
    hint: "EC.settings.career.hint",
    icon: "fas fa-medal",
    type: CareerSheet,
    restricted: true
  });
});

// Adopt a combat that was already running when the page loaded — combatStart won't fire for it.
Hooks.once("ready", async () => {
  if (!registerFacts() && game.user?.isGM) ui.notifications?.warn(game.i18n.localize("EC.needsMidiNext"));
  // The hub's "since my last turn" and knowledge card read the combat record
  const midi = globalThis.MidiQOL;
  if (midi?.services && midi.reveals && midi.tokenFor) registerCombatRecord({ services: midi.services, reveals: midi.reveals, tokenFor: midi.tokenFor });
  game.modules.get(MODULE_ID)!.api = { openBrowser, openCareer, ChronicleBrowser, CareerSheet, LiveTicker, BattleReport, showReport, generateSessionRecap, resetSessionMarker, regenerateNarrative };
  // Register the recap card and timeline as partials (the browser embeds the card; the card the timeline).
  await foundry.applications.handlebars.loadTemplates([`modules/${MODULE_ID}/templates/recap-card.hbs`, `modules/${MODULE_ID}/templates/timeline.hbs`, `modules/${MODULE_ID}/templates/battle-report.hbs`]);
  // Recover an in-progress encounter that a reload/crash would otherwise have lost (falls back to a
  // fresh open, or does nothing if there's no combat and nothing to recover).
  if (settings.enabled && isActiveGM()) await recoverOrOpen();
  syncTicker();
  // Capture the final state synchronously as the page unloads (localStorage; async writes won't finish).
  window.addEventListener("pagehide", () => flushActiveToLocalStorage());
});

// Live ticker lifecycle — runs on every client (players see it too in "everyone" mode).
for (const hook of ["combatStart", "canvasReady", "updateCombat", "deleteCombat", "createCombatant", "deleteCombatant"] as const)
  Hooks.on(hook, () => syncTicker());

Hooks.once("socketlib.ready", () => {
  // socketlib is a required relationship; guard anyway.
  if (globalThis.socketlib) {
    const sock = globalThis.socketlib.registerModule(MODULE_ID);
    sock.register("tick", setTick);                     // active GM -> others: live ticker updates
    sock.register("report", onReportMessage);           // active GM -> everyone: open the battle report, narrative progress
    setReportSender((message, gmsOnly) => {
      const send = gmsOnly ? sock.executeForAllGMs("report", message) : sock.executeForEveryone("report", message);
      send.catch(err => console.error(`${MODULE_ID} | report message failed`, err));
    });
    // GMs get the full running summary; players a reduced one (party rows only).
    setBroadcaster((gmSummary, playerSummary) => {
      const others = (game.users ?? []).filter(u => u.active && !u.isSelf);
      const gms = others.filter(u => u.isGM).map(u => u.id);
      const players = settings.liveTicker === "everyone" ? others.filter(u => !u.isGM).map(u => u.id) : [];
      if (gms.length) sock.executeForUsers("tick", gms, gmSummary);
      if (players.length) sock.executeForUsers("tick", players, playerSummary);
    });
  }
});

/** The battle report's messages from the active GM (untrusted shape: checked before use) */
function onReportMessage(message: unknown): void {
  const recordId = field(message, "recordId");
  if (typeof recordId !== "string" || !recordId) return;
  if (field(message, "type") === "show") {
    if (field(message, "narrating") === true) writing.add(recordId);
    BattleReport.closeOthers(recordId);
    BattleReport.show(recordId).catch(err => console.error(`${MODULE_ID} | battle report failed`, err));
  } else if (field(message, "type") === "narrative") {
    if (field(message, "state") === "writing") writing.add(recordId);
    else writing.delete(recordId);
    BattleReport.refresh(recordId).catch(err => console.error(`${MODULE_ID} | battle report failed`, err));
  }
}

function cardButton(icon: string, label: string, className: string, onClick: (button: HTMLButtonElement) => Promise<unknown>): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = className;
  button.innerHTML = `<i class="fas ${icon}"></i> ${foundry.utils.escapeHTML(game.i18n.localize(label))}`;
  button.addEventListener("click", async () => {
    button.disabled = true;
    try { await onClick(button); }
    catch (err) { console.error(`${MODULE_ID} | ${className} failed`, err); }
    finally { button.disabled = false; }
  });
  return button;
}

// A recap card opens its battle report; one whispered to the GM also gets a button that shows it to
// everyone (foe names hidden as usual).
Hooks.on("renderChatMessageHTML", (message, html) => {
  const recordId = message.getFlag(MODULE_ID, "recordId");
  const card = html.querySelector?.(".encounter-chronicle-recap");
  if (!recordId || !card) return;
  const buttons = document.createElement("div");
  buttons.className = "ec-card-buttons";
  buttons.append(cardButton("fa-flag-checkered", "EC.report.open", "ec-open-report", () => BattleReport.show(recordId)));
  if (game.user?.isGM && message.whisper?.length) buttons.append(cardButton("fa-users", "EC.recap.share", "ec-share", () => repostFromHistory(recordId, "players")));
  card.append(buttons);
});

// --- A use, from its end cue: on the client that ran it, and as received on the others ---
Hooks.on("midi-qol.cue", onCue);
Hooks.on("midi-qol.cueReceived", onCue);

// --- Conditions: a status effect applied to an actor during combat (best-effort attribution). ---
Hooks.on("createActiveEffect", (effect) => {
  if (!settings.enabled || !isActiveGM()) return;
  if (!effect?.statuses?.size) return;
  try { emit(eventFromCondition(effect)); }
  catch (err) { console.error(`${MODULE_ID} | condition capture failed`, err); }
});

// Surface a character's career stats from a header button on player-owned actor sheets.
Hooks.on("getHeaderControlsActorSheetV2", (app, controls) => {
  const actor = app?.document;
  if (!settings.enabled || !actor?.hasPlayerOwner) return;
  controls.push({
    label: game.i18n.localize("EC.career.title"),
    icon: "fas fa-medal",
    // fvtt-types requires an action; core sets data-action from it either way and onClick handles the click.
    action: "encounterChronicleCareer",
    onClick: () => { new CareerSheet({ actorId: actor.id, focusName: actor.name }).render(true); }
  });
});

// --- Combat structure (GM owns the encounter lifecycle) ---
Hooks.on("combatStart", (combat) => {
  if (!settings.enabled || !isActiveGM()) return;
  openEncounter(combat);
});

// updateCombat rather than combatRound: combatRound fires before the round changes, and only on the
// client that advanced it (often a player ending their turn).
Hooks.on("updateCombat", (combat, changes) => {
  if (!settings.enabled || !isActiveGM() || !("round" in (changes ?? {}))) return;
  markRound(combat);
});

Hooks.on("deleteCombat", (combat) => {
  if (!settings.enabled || !isActiveGM()) return;
  closeEncounter(combat).catch(err => console.error(`${MODULE_ID} | recap failed`, err));
});
