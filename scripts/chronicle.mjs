// Encounter Chronicle — entry point. Observe-only: wires hooks, routes events to the GM aggregator
// via socketlib, opens/closes encounters on combat boundaries, posts the recap.

import { MODULE_ID, registerSettings, settings } from "./settings.mjs";
import { eventFromWorkflow, killsFromWorkflow, revivesFromWorkflow, savesFromWorkflow, eventFromApplyDamage, eventFromDeath, eventFromRevive, eventFromCondition } from "./capture.mjs";
import { isGM, openEncounter, closeEncounter, markRound, recordEvent, recoverOrOpen, flushActiveToLocalStorage } from "./aggregator.mjs";
import { ChronicleBrowser } from "./ChronicleBrowser.mjs";
import { CareerSheet } from "./CareerSheet.mjs";
import { LiveTicker } from "./LiveTicker.mjs";
import { setTick, setBroadcaster } from "./ticker.mjs";
import { generateSessionRecap, resetSessionMarker } from "./sessionRecap.mjs";
import { regenerateNarrative } from "./ai.mjs";

let socket = null;
let ticker = null;

function shouldShowTicker() {
  const mode = settings.liveTicker;
  if (mode === "gm") return isGM();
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

/** Route a built event to the GM aggregator (directly if GM, else over the wire). */
function emit(event) {
  if (!event || !settings.enabled) return;
  if (isGM()) recordEvent(event);
  else socket?.executeAsGM("recordEvent", event);
}

Hooks.once("init", () => {
  registerSettings();
  // {{ecPlural n "kill" "kills"}} -> "kill" when n === 1, else "kills".
  Handlebars.registerHelper("ecPlural", (n, singular, plural) => (Number(n) === 1 ? singular : plural));
  game.settings.registerMenu(MODULE_ID, "browser", {
    name: "EC.settings.browser.name",
    label: "EC.settings.browser.label",
    hint: "EC.settings.browser.hint",
    icon: "fas fa-scroll",
    type: ChronicleBrowser,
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
  // Register the recap card as a partial so the browser can embed it per entry.
  await foundry.applications.handlebars.loadTemplates([`modules/${MODULE_ID}/templates/recap-card.hbs`]);
  // Recover an in-progress encounter that a reload/crash would otherwise have lost (falls back to a
  // fresh open, or does nothing if there's no combat and nothing to recover).
  if (settings.enabled && isGM()) await recoverOrOpen(game.combat);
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
    socket.register("recordEvent", recordEvent);   // executed on the GM
    socket.register("tick", setTick);               // GM -> players: live ticker updates
    setBroadcaster((summary) => socket.executeForOthers("tick", summary));
  }
});

// --- Primary capture: one rich event per resolved midi-qol workflow, plus any kills it caused ---
Hooks.on("midi-qol.RollComplete", (workflow) => {
  if (!settings.enabled) return;
  try {
    emit(eventFromWorkflow(workflow));
    for (const kill of killsFromWorkflow(workflow)) emit(kill);
    for (const revive of revivesFromWorkflow(workflow)) emit(revive);
    for (const save of savesFromWorkflow(workflow)) emit(save);
  } catch (err) { console.error(`${MODULE_ID} | RollComplete capture failed`, err); }
});

// --- Conditions: a status effect applied to an actor during combat (best-effort attribution). ---
Hooks.on("createActiveEffect", (effect) => {
  if (!settings.enabled || !isGM() || !game.combat?.started) return;
  if (!effect?.statuses?.size) return;
  try { emit(eventFromCondition(effect)); }
  catch (err) { console.error(`${MODULE_ID} | condition capture failed`, err); }
});

// --- Out-of-band damage/healing (manual, region, macro). midi-qol fires this hook for its own
// workflow damage too, tagging options.midi.sourceActorUuid — skip those (already captured above). ---
Hooks.on("dnd5e.applyDamage", (actor, amount, options) => {
  if (!settings.enabled) return;
  if (options?.midi?.sourceActorUuid) return;
  try { emit(eventFromApplyDamage(actor, amount, options)); }
  catch (err) { console.error(`${MODULE_ID} | applyDamage capture failed`, err); }
});

// Out-of-band deaths: an actor dropped to <=0 HP by something other than midi (manual edit,
// region/environment). preUpdateActor still sees the old HP, so we can detect the crossing.
// Skip midi-driven updates (options.midi) — those are already captured via RollComplete — and
// only track during an active combat so out-of-combat HP edits don't accumulate forever.
Hooks.on("preUpdateActor", (actor, changes, options) => {
  if (!settings.enabled || !isGM() || options?.midi) return;
  if (!game.combat?.started) return;
  const newHP = foundry.utils.getProperty(changes, "system.attributes.hp.value");
  if (newHP === undefined) return;
  const oldHP = actor.system?.attributes?.hp?.value ?? 0;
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
  if (!settings.enabled || !isGM()) return;
  openEncounter(combat);
});

Hooks.on("combatRound", (combat) => {
  if (!settings.enabled || !isGM()) return;
  markRound(combat?.round);
});

Hooks.on("deleteCombat", (combat) => {
  if (!settings.enabled || !isGM()) return;
  closeEncounter(combat).catch(err => console.error(`${MODULE_ID} | recap failed`, err));
});
