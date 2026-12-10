/* Type declarations for Encounter Chronicle: the hooks it listens to and fires, its settings and flags, and the parts of
 * dnd5e, midi-qol (midi-next's cues and facts) and socketlib it reads (none of which fvtt-types covers) */
import type { AnyTick, AwardSetting, Career, Encounter, HistoryRecord } from "./model.js";

export {};

/** dnd5e actor system data, as far as this module reads it */
export interface Dnd5eActorSystem {
  attributes?: { hp?: { value?: number | null, max?: number | null } };
  details?: { level?: number, xp?: { value?: number | null } };
}

/** midi-next's per-target result of a use (lib/outcomes.ts), as far as this module reads it */
export interface MidiTargetOutcome {
  /** Token document uuid */
  target: string;
  attack?: { hit: boolean, critical: boolean, fumble: boolean, natural?: number, total?: number };
  save?: { ability?: string, success: boolean, critical: boolean, fumble: boolean, natural?: number, total?: number, dc?: number };
  damage?: { rolled: Record<string, number>, applied: Record<string, number>, hp?: number, temp?: number, healed?: number, droppedToZero?: boolean };
  /** Effects the use applied to the target that are still on it */
  effects: string[];
}

/** midi-next's cue (lib/cues.ts): plain data at a use's points, on every client */
export interface MidiCue {
  cue: string;
  useId?: string;
  part?: string;
  raisedBy?: string;
  /** Token document uuid */
  source?: string;
  targets: string[];
  outcomes: MidiTargetOutcome[];
  activity?: string;
  item?: string;
  itemName?: string;
  attackRoll?: { natural?: number, total?: number, advantageMode?: number };
  actor?: string;
  tags: { kind?: string, spellLevel?: number, actionType?: string };
  sound: { itemType?: string };
  critical?: boolean;
  fumble?: boolean;
}

/** What every midi-next world fact carries (lib/worldFacts.ts) */
export interface MidiFactAbout { actorUuid: string, userId: string, messageUuid?: string, workflowId?: string }
export interface MidiDamageApplied extends MidiFactAbout { amount: number, types: Record<string, number>, direct?: boolean }
export interface MidiHpChanged extends MidiFactAbout { hp: { before: number, after: number, max: number }, temp: { before: number, after: number }, delta: number, applied: boolean }
export interface MidiConcentrationRolled extends MidiFactAbout { dc: number, total: number, success: boolean }
export interface MidiConcentrationChanged extends MidiFactAbout { effectUuid: string, originUuid?: string }
export interface MidiDeathSaveRolled extends MidiFactAbout {
  total: number, success: boolean, critical: boolean, fumble: boolean, successes: number, failures: number, outcome?: "death" | "stable" | "revive";
}
export interface MidiFactsApi {
  register(fact: string, id: string, handler: (payload: never) => unknown, options?: { on?: string, priority?: number }): () => void;
}

/** midi-next's combatRecord service (services/combatRecord/service.ts) */
export type RecordKind = "attacked" | "saved" | "damaged" | "healed" | "effectGained" | "effectEnded";
export interface RecordEvent {
  kind: RecordKind;
  round: number;
  turn: number;
  source?: { uuid?: string, name: string };
  item?: string;
  amount?: number;
  damageType?: string;
  effect?: string;
  outcome?: "hit" | "miss" | "critical" | "success" | "failure";
}
export interface Knowledge {
  name: string;
  ac?: { atLeast?: number, atMost?: number };
  saves?: { ability: string, seen: number, succeeded: number }[];
  resists?: string[];
  immune?: string[];
  vulnerable?: string[];
  uses?: string[];
  notes?: string[];
}
export interface EventsQuery { subject: string, since: "lastTurn" | { round: number, turn: number }, kinds?: RecordKind[], viewer: User.Implementation }
export interface KnowledgeQuery { subject: string, viewer: User.Implementation, by?: string }
export interface CombatRecordProvider {
  events?(query: EventsQuery): RecordEvent[];
  knowledge?(query: KnowledgeQuery): Knowledge | undefined;
}
/** What is known of one kind of creature */
export interface KindRecord {
  name: string;
  atLeast?: number;
  atMost?: number;
  saves: Record<string, { seen: number, succeeded: number }>;
  resists: string[];
  immune: string[];
  vulnerable: string[];
  uses: string[];
}
/** The parts of midi's API the combat record uses */
export interface MidiServicesApi {
  services: { register(serviceId: string, providerId: string, provider: CombatRecordProvider, options?: { label?: string, priority?: number }): unknown };
  reveals(query: { subject: string, user?: User.Implementation | null, target?: Actor.Implementation }): boolean;
  tokenFor(ref: Actor.Implementation | TokenDocument.Implementation | null | undefined): TokenDocument.Implementation | undefined;
}

export interface SocketlibSocket {
  register(name: string, fn: (...args: never[]) => unknown): void;
  executeAsUser(name: string, userId: string, ...args: unknown[]): Promise<unknown>;
  executeForUsers(name: string, userIds: string[], ...args: unknown[]): Promise<void>;
  executeForEveryone(name: string, ...args: unknown[]): Promise<void>;
  executeForAllGMs(name: string, ...args: unknown[]): Promise<void>;
}

declare global {
  var socketlib: { registerModule(moduleId: string): SocketlibSocket } | undefined;
  var MidiQOL: ({ configSettings?(): { hideNPCNames?: unknown } | undefined, facts?: MidiFactsApi } & Partial<MidiServicesApi>) | undefined;

  namespace CONFIG {
    interface SpecialStatusEffects {
      /** Set by Foundry since v12 (dnd5e's concentration) */
      CONCENTRATING: string;
    }
  }
  interface CONFIG {
    DND5E?: {
      conditionTypes?: Record<string, { statuses?: string[], riders?: string[] }>;
      /** XP budget per character level: [low, moderate, high] */
      ENCOUNTER_DIFFICULTY?: number[][];
    };
  }
}

type Settings = {
  enabled: boolean;
  postRecapTo: "none" | "gm" | "players";
  minRoundsForRecap: number;
  historySize: number;
  careerScope: "playerOwned" | "characters";
  writeToJournal: boolean;
  journalName: string;
  scoreWeightDamage: number;
  scoreWeightKill: number;
  scoreWeightSave: number;
  scoreWeightHeal: number;
  liveTicker: "off" | "gm" | "everyone";
  battleReport: "off" | "gm" | "everyone";
  aiNarrative: boolean;
  aiProvider: "anthropic" | "ollama" | "custom";
  aiModel: string;
  aiEndpoint: string;
  aiFallbackModel: string;
  aiReasoningOff: boolean;
  aiApiKey: string;
  aiTone: string;
  aiLength: number;
  awards: Record<string, AwardSetting>;
  knowledge: Record<string, KindRecord>;
  historyPack: string;
  lastSessionRecapTs: number;
  /** Mapped so it is an object type, which fvtt-types requires of a type: Object setting */
  activeSnapshot: { [K in keyof Encounter]: Encounter[K] } | null;
};

declare module "fvtt-types/configuration" {
  interface AssumeHookRan {
    ready: never;
  }
  namespace Hooks {
    interface HookConfig {
      /** midi-next: a use's cue on the client that raised it, and as received on the others */
      "midi-qol.cue": (cue: MidiCue) => void;
      "midi-qol.cueReceived": (cue: MidiCue) => void;
      "socketlib.ready": () => void;
      /** A new running summary for the live ticker (local) */
      "encounter-chronicle.tick": (summary: AnyTick | null) => void;
    }
  }
  interface SettingConfig extends ChronicleSettingConfig {}
  interface FlagConfig {
    Actor: { "encounter-chronicle": { career: Career } };
    JournalEntry: { "encounter-chronicle": { record: HistoryRecord } };
    ChatMessage: { "encounter-chronicle": { recap?: boolean, recordId?: string, sessionRecap?: boolean } };
    ActiveEffect: { dnd5e: { item?: { id?: string, data?: { name?: string } } } };
  }
  interface ModuleConfig {
    "encounter-chronicle": { api: Record<string, unknown> };
  }
}

type ChronicleSettingConfig = { [K in keyof Settings as `encounter-chronicle.${K}`]: Settings[K] };
