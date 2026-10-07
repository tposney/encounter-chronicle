// Encounter Chronicle — entry point. Observe-only: wires hooks, routes events to the GM aggregator
// via socketlib, opens/closes encounters on combat boundaries, posts the recap.

import { MODULE_ID, registerSettings, settings } from "./settings.mjs";
import { eventFromWorkflow, killsFromWorkflow, revivesFromWorkflow, savesFromWorkflow, eventFromApplyDamage, eventFromDeath, eventFromRevive, eventFromCondition, eventFromDeathSave, eventFromConcentrationEnded, eventFromConcentrationSave, isMidiConcentrationCheck } from "./capture.mjs";
import { isActiveGM, openEncounter, closeEncounter, markRound, recordEvent, recordRemoteEvent, recoverOrOpen, flushActiveToLocalStorage, repostFromHistory } from "./aggregator.mjs";
import { ChronicleBrowser } from "./ChronicleBrowser.mjs";
import { CareerSheet } from "./CareerSheet.mjs";
import { LiveTicker } from "./LiveTicker.mjs";
import { setTick, setBroadcaster } from "./ticker.mjs";
import { generateSessionRecap, resetSessionMarker } from "./sessionRecap.mjs";
import { regenerateNarrative } from "./ai.mjs";
import { AwardsConfig } from "./awards.mjs";

let socket = null;
let ticker = null;

function shouldShowTicker() {
  const mode = settings.liveTicker;
  if (mode === "gm") return !!game.user?.isGM;
  return mode === "everyone";
}

function openTicker() {
  if (!shouldShowTicker()) return;
  if (!ticker) ticker = new LiveTicker();
  ticker.render(true);
}

function closeTicker() {
  ticker?.close();
  ticker = null;
}

export function openBrowser() { return new ChronicleBrowser().render(true); }
export function openCareer() { return new CareerSheet().render(true); }

/** Route a built event to the active GM's aggregator (directly if that is this client). */
function emit(event) {
  if (!event || !settings.enabled) return;
  if (isActiveGM()) return recordEvent(event);
  const gm = game.users?.activeGM;
  if (gm && socket) socket.executeAsUser("recordEvent", gm.id, event).catch(err => console.error(`${MODULE_ID} | event forward failed`, err));
}

Hooks.once("init", () => {
  registerSettings();
  // {{ecPlural n "EC.unit.kill"}} -> the EC.unit.kill.one / .other string for n, by the language's plural rules.
  Handlebars.registerHelper("ecPlural", (n, key) => {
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
  game.modules.get(MODULE_ID).api = { openBrowser, openCareer, ChronicleBrowser, CareerSheet, LiveTicker, generateSessionRecap, resetSessionMarker, regenerateNarrative };
  // Register the recap card and timeline as partials (the browser embeds the card; the card the timeline).
  await foundry.applications.handlebars.loadTemplates([`modules/${MODULE_ID}/templates/recap-card.hbs`, `modules/${MODULE_ID}/templates/timeline.hbs`]);
  // Recover an in-progress encounter that a reload/crash would otherwise have lost (falls back to a
  // fresh open, or does nothing if there's no combat and nothing to recover).
  if (settings.enabled && isActiveGM()) await recoverOrOpen();
  if (settings.enabled && game.combat?.started) openTicker();
  // Capture the final state synchronously as the page unloads (localStorage; async writes won't finish).
  window.addEventListener("pagehide", () => flushActiveToLocalStorage());
});

// Live ticker lifecycle — runs on every client (players see it too in "everyone" mode).
Hooks.on("combatStart", () => { if (settings.enabled) openTicker(); });
Hooks.on("deleteCombat", () => closeTicker());

Hooks.once("socketlib.ready", () => {
  // socketlib is a required relationship; guard anyway.
  if (globalThis.socketlib) {
    socket = globalThis.socketlib.registerModule(MODULE_ID);
    socket.register("recordEvent", recordRemoteEvent);   // executed on the active GM
    socket.register("tick", setTick);                     // active GM -> others: live ticker updates
    // GMs get the full running summary; players a reduced one (party rows only).
    setBroadcaster((gmSummary, playerSummary) => {
      const others = (game.users ?? []).filter(u => u.active && !u.isSelf);
      const gms = others.filter(u => u.isGM).map(u => u.id);
      const players = settings.liveTicker === "everyone" ? others.filter(u => !u.isGM).map(u => u.id) : [];
      if (gms.length) socket.executeForUsers("tick", gms, gmSummary);
      if (players.length) socket.executeForUsers("tick", players, playerSummary);
    });
  }
});

// A recap whispered to the GM gets a button that shows it to everyone (foe names hidden as usual).
Hooks.on("renderChatMessageHTML", (message, html) => {
  if (!game.user?.isGM || !message.whisper?.length) return;
  const recordId = message.getFlag(MODULE_ID, "recordId");
  const card = html.querySelector?.(".encounter-chronicle-recap");
  if (!recordId || !card) return;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "ec-share";
  button.innerHTML = `<i class="fas fa-users"></i> ${game.i18n.localize("EC.recap.share")}`;
  button.addEventListener("click", async () => {
    button.disabled = true;
    try { await repostFromHistory(recordId, "players"); }
    catch (err) { console.error(`${MODULE_ID} | sharing recap failed`, err); button.disabled = false; }
  });
  card.append(button);
});

// --- Primary capture: one rich event per resolved midi-qol workflow, plus any kills it caused ---
Hooks.on("midi-qol.RollComplete", (workflow) => {
  if (!settings.enabled) return;
  try {
    if (isMidiConcentrationCheck(workflow)) return;
    emit(eventFromWorkflow(workflow));
    for (const save of savesFromWorkflow(workflow)) emit(save);
    for (const kill of killsFromWorkflow(workflow)) emit(kill);
    for (const revive of revivesFromWorkflow(workflow)) emit(revive);
  } catch (err) { console.error(`${MODULE_ID} | RollComplete capture failed`, err); }
});

// --- Conditions: a status effect applied to an actor during combat (best-effort attribution). ---
Hooks.on("createActiveEffect", (effect) => {
  if (!settings.enabled || !isActiveGM()) return;
  if (!effect?.statuses?.size) return;
  try { emit(eventFromCondition(effect)); }
  catch (err) { console.error(`${MODULE_ID} | condition capture failed`, err); }
});

// --- Death saves, on whichever client rolled them. ---
Hooks.on("dnd5e.rollDeathSaveV2", (rolls, details) => {
  if (!settings.enabled) return;
  try { emit(eventFromDeathSave(rolls, details)); }
  catch (err) { console.error(`${MODULE_ID} | death save capture failed`, err); }
});

// --- Concentration saves, on whichever client rolled them. ---
Hooks.on("dnd5e.rollConcentrationV2", (rolls, details) => {
  if (!settings.enabled) return;
  try { emit(eventFromConcentrationSave(rolls, details)); }
  catch (err) { console.error(`${MODULE_ID} | concentration save capture failed`, err); }
});

// --- Concentration ending during combat (its effect deleted). ---
Hooks.on("deleteActiveEffect", (effect) => {
  if (!settings.enabled || !isActiveGM()) return;
  try { emit(eventFromConcentrationEnded(effect)); }
  catch (err) { console.error(`${MODULE_ID} | concentration capture failed`, err); }
});

// --- Out-of-band damage/healing (manual, region, macro). midi-qol fires this hook for its own
// workflow damage too, tagging options.midi.sourceActorUuid — skip those (already captured above). ---
Hooks.on("dnd5e.applyDamage", (actor, amount, options) => {
  if (!settings.enabled) return;
  if (options?.midi?.sourceActorUuid) return;
  try { emit(eventFromApplyDamage(actor, amount, options)); }
  catch (err) { console.error(`${MODULE_ID} | applyDamage capture failed`, err); }
});

// Out-of-band deaths and recoveries: an actor crossing 0 HP by something other than midi (manual
// edit, region/environment). preUpdateActor runs only on the client making the update, which may be
// a player, so it records the old HP in the update options; updateActor, which runs on every client,
// then lets the active GM detect the crossing. midi-driven updates (options.midi) are skipped — those
// are captured via RollComplete. Capture only happens during a started combat (see capture.mjs).
const HP_PATH = "system.attributes.hp.value";
Hooks.on("preUpdateActor", (actor, changes, options) => {
  if (!settings.enabled || options?.midi) return;
  if (foundry.utils.getProperty(changes, HP_PATH) === undefined) return;
  options[MODULE_ID] = { oldHP: actor.system?.attributes?.hp?.value ?? 0 };
});

Hooks.on("updateActor", (actor, changes, options) => {
  if (!settings.enabled || !isActiveGM() || options?.midi) return;
  const oldHP = options?.[MODULE_ID]?.oldHP;
  const newHP = foundry.utils.getProperty(changes, HP_PATH);
  if (oldHP === undefined || newHP === undefined) return;
  try {
    if (oldHP > 0 && newHP <= 0) emit(eventFromDeath(actor));
    else if (oldHP <= 0 && newHP > 0) emit(eventFromRevive(actor, newHP));
  } catch (err) { console.error(`${MODULE_ID} | hp crossing capture failed`, err); }
});

// Surface a character's career stats from a header button on player-owned actor sheets.
Hooks.on("getHeaderControlsActorSheetV2", (app, controls) => {
  const actor = app?.document;
  if (!settings.enabled || !actor?.hasPlayerOwner) return;
  controls.push({
    label: game.i18n.localize("EC.career.title"),
    icon: "fas fa-medal",
    onClick: () => new CareerSheet({ actorId: actor.id, focusName: actor.name }).render(true)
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
