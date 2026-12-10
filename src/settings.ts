import type { MvpWeights } from "./model.js";

export const MODULE_ID = "encounter-chronicle";

export function registerSettings(): void {
  game.settings.register(MODULE_ID, "enabled", {
    name: "EC.settings.enabled.name",
    hint: "EC.settings.enabled.hint",
    scope: "world", config: true, type: Boolean, default: true
  });

  game.settings.register(MODULE_ID, "postRecapTo", {
    name: "EC.settings.postRecapTo.name",
    hint: "EC.settings.postRecapTo.hint",
    scope: "world", config: true, type: String, default: "gm",
    choices: { none: "EC.settings.postRecapTo.none", gm: "EC.settings.postRecapTo.gm", players: "EC.settings.postRecapTo.players" }
  });

  game.settings.register(MODULE_ID, "minRoundsForRecap", {
    name: "EC.settings.minRoundsForRecap.name",
    hint: "EC.settings.minRoundsForRecap.hint",
    scope: "world", config: true, type: Number, default: 1
  });

  game.settings.register(MODULE_ID, "historySize", {
    name: "EC.settings.historySize.name",
    hint: "EC.settings.historySize.hint",
    scope: "world", config: true, type: Number, default: 50, range: { min: 5, max: 500, step: 5 }
  });

  game.settings.register(MODULE_ID, "careerScope", {
    name: "EC.settings.careerScope.name",
    hint: "EC.settings.careerScope.hint",
    scope: "world", config: true, type: String, default: "playerOwned",
    choices: { playerOwned: "EC.settings.careerScope.playerOwned", characters: "EC.settings.careerScope.characters" }
  });

  game.settings.register(MODULE_ID, "writeToJournal", {
    name: "EC.settings.writeToJournal.name",
    hint: "EC.settings.writeToJournal.hint",
    scope: "world", config: true, type: Boolean, default: false
  });

  game.settings.register(MODULE_ID, "journalName", {
    name: "EC.settings.journalName.name",
    hint: "EC.settings.journalName.hint",
    scope: "world", config: true, type: String, default: "Campaign Chronicle"
  });

  // MVP scoring weights — how much each contribution counts toward the MVP score.
  game.settings.register(MODULE_ID, "scoreWeightDamage", {
    name: "EC.settings.scoreWeightDamage.name", hint: "EC.settings.scoreWeightDamage.hint",
    scope: "world", config: true, type: Number, default: 1
  });
  game.settings.register(MODULE_ID, "scoreWeightKill", {
    name: "EC.settings.scoreWeightKill.name", hint: "EC.settings.scoreWeightKill.hint",
    scope: "world", config: true, type: Number, default: 25
  });
  game.settings.register(MODULE_ID, "scoreWeightSave", {
    name: "EC.settings.scoreWeightSave.name", hint: "EC.settings.scoreWeightSave.hint",
    scope: "world", config: true, type: Number, default: 15
  });
  game.settings.register(MODULE_ID, "scoreWeightHeal", {
    name: "EC.settings.scoreWeightHeal.name", hint: "EC.settings.scoreWeightHeal.hint",
    scope: "world", config: true, type: Number, default: 0.5
  });

  game.settings.register(MODULE_ID, "liveTicker", {
    name: "EC.settings.liveTicker.name",
    hint: "EC.settings.liveTicker.hint",
    scope: "world", config: true, type: String, default: "off",
    choices: { off: "EC.settings.liveTicker.off", gm: "EC.settings.liveTicker.gm", everyone: "EC.settings.liveTicker.everyone" }
  });

  game.settings.register(MODULE_ID, "battleReport", {
    name: "EC.settings.battleReport.name",
    hint: "EC.settings.battleReport.hint",
    scope: "world", config: true, type: String, default: "everyone",
    choices: { off: "EC.settings.battleReport.off", gm: "EC.settings.battleReport.gm", everyone: "EC.settings.battleReport.everyone" }
  });

  // --- AI narrative (optional; billable; sends encounter data to the configured provider) ---
  game.settings.register(MODULE_ID, "aiNarrative", {
    name: "EC.settings.aiNarrative.name", hint: "EC.settings.aiNarrative.hint",
    scope: "world", config: true, type: Boolean, default: false
  });
  game.settings.register(MODULE_ID, "aiProvider", {
    name: "EC.settings.aiProvider.name", hint: "EC.settings.aiProvider.hint",
    scope: "world", config: true, type: String, default: "anthropic",
    choices: { anthropic: "EC.settings.aiProvider.anthropic", ollama: "EC.settings.aiProvider.ollama", custom: "EC.settings.aiProvider.custom" }
  });
  game.settings.register(MODULE_ID, "aiModel", {
    name: "EC.settings.aiModel.name", hint: "EC.settings.aiModel.hint",
    scope: "world", config: true, type: String, default: "claude-sonnet-5"
  });
  game.settings.register(MODULE_ID, "aiEndpoint", {
    name: "EC.settings.aiEndpoint.name", hint: "EC.settings.aiEndpoint.hint",
    scope: "world", config: true, type: String, default: ""
  });
  game.settings.register(MODULE_ID, "aiFallbackModel", {
    name: "EC.settings.aiFallbackModel.name", hint: "EC.settings.aiFallbackModel.hint",
    scope: "world", config: true, type: String, default: ""
  });
  game.settings.register(MODULE_ID, "aiReasoningOff", {
    name: "EC.settings.aiReasoningOff.name", hint: "EC.settings.aiReasoningOff.hint",
    scope: "world", config: true, type: Boolean, default: true
  });
  // API key is per-user (client scope) so it is never synced to players.
  game.settings.register(MODULE_ID, "aiApiKey", {
    name: "EC.settings.aiApiKey.name", hint: "EC.settings.aiApiKey.hint",
    scope: "client", config: true, type: String, default: ""
  });
  game.settings.register(MODULE_ID, "aiTone", {
    name: "EC.settings.aiTone.name", hint: "EC.settings.aiTone.hint",
    scope: "world", config: true, type: String, default: "heroic",
    choices: { heroic: "EC.settings.aiTone.heroic", gritty: "EC.settings.aiTone.gritty", dramatic: "EC.settings.aiTone.dramatic", comedic: "EC.settings.aiTone.comedic" }
  });
  game.settings.register(MODULE_ID, "aiLength", {
    name: "EC.settings.aiLength.name", hint: "EC.settings.aiLength.hint",
    scope: "world", config: true, type: Number, default: 150, range: { min: 60, max: 400, step: 10 }
  });

  // Award on/off and renames, edited through the Awards settings menu.
  game.settings.register(MODULE_ID, "awards", {
    scope: "world", config: false, type: Object, default: {}
  });

  // Persistent history ring buffer (not user-editable).
  // Collection id of the world compendium holding the encounter history.
  game.settings.register(MODULE_ID, "historyPack", {
    scope: "world", config: false, type: String, default: ""
  });

  // Timestamp of the last "Previously on…" recap; encounters newer than this are "this session".
  game.settings.register(MODULE_ID, "lastSessionRecapTs", {
    scope: "world", config: false, type: Number, default: 0
  });

  // Snapshot of the in-progress encounter written by 0.8.x. Snapshots now go to the active GM's
  // localStorage; this is only read once on upgrade (aggregator readSnapshot) and then cleared.
  game.settings.register(MODULE_ID, "activeSnapshot", {
    scope: "world", config: false, type: Object, default: null
  });
}

export const settings = {
  get enabled() { return game.settings.get(MODULE_ID, "enabled"); },
  get postRecapTo() { return game.settings.get(MODULE_ID, "postRecapTo"); },
  get minRoundsForRecap() { return game.settings.get(MODULE_ID, "minRoundsForRecap"); },
  get historySize() { return game.settings.get(MODULE_ID, "historySize"); },
  get careerScope() { return game.settings.get(MODULE_ID, "careerScope"); },
  get writeToJournal() { return game.settings.get(MODULE_ID, "writeToJournal"); },
  get journalName() { return game.settings.get(MODULE_ID, "journalName"); },
  get liveTicker() { return game.settings.get(MODULE_ID, "liveTicker"); },
  get battleReport() { return game.settings.get(MODULE_ID, "battleReport"); },
  get aiNarrative() { return game.settings.get(MODULE_ID, "aiNarrative"); },
  get aiProvider() { return game.settings.get(MODULE_ID, "aiProvider"); },
  get aiModel() { return game.settings.get(MODULE_ID, "aiModel"); },
  get aiFallbackModel() { return game.settings.get(MODULE_ID, "aiFallbackModel"); },
  get aiEndpoint() { return game.settings.get(MODULE_ID, "aiEndpoint"); },
  get aiApiKey() { return game.settings.get(MODULE_ID, "aiApiKey"); },
  get aiReasoningOff() { return game.settings.get(MODULE_ID, "aiReasoningOff"); },
  get aiTone() { return game.settings.get(MODULE_ID, "aiTone"); },
  get aiLength() { return game.settings.get(MODULE_ID, "aiLength"); },
  get mvpWeights(): MvpWeights {
    return {
      damage: game.settings.get(MODULE_ID, "scoreWeightDamage"),
      kill: game.settings.get(MODULE_ID, "scoreWeightKill"),
      clutchSave: game.settings.get(MODULE_ID, "scoreWeightSave"),
      heal: game.settings.get(MODULE_ID, "scoreWeightHeal")
    };
  }
};
