/* The module's own data: events, encounters, history records and career records */
import type { Summary } from "./summarize.js";

/** A combatant as an event records it */
export interface Participant {
  uuid?: string | null;
  tokenUuid?: string | null;
  name?: string | null;
  disposition?: number;
}

export interface DamageTarget extends Participant {
  amount: number;
}

export type EventKind = "attack" | "spell" | "damage" | "heal" | "kill" | "revive" | "save" | "condition" | "deathSave" | "concentrationEnded" | "concentrationSave";

export interface ChronicleEvent {
  id: string;
  ts?: number;
  combatId?: string | null;
  round?: number;
  turn?: number | null;
  kind: EventKind;
  sourceUuid?: string | null;
  sourceTokenUuid?: string | null;
  sourceName?: string | null;
  sourceDisposition?: number;
  sourceImg?: string | null;
  itemName?: string | null;
  activityType?: string;
  spellLevel?: number;
  targets?: Participant[];
  hit?: boolean;
  targetsDown?: boolean;
  crit?: boolean;
  fumble?: boolean;
  d20?: number;
  cpr?: boolean;
  reaction?: boolean;
  spellSlot?: number;
  consumable?: boolean;
  totalDamage?: number;
  maxSingleHit?: number;
  damageByType?: Record<string, number>;
  damageByTarget?: DamageTarget[];
  saved?: boolean;
  ability?: string;
  dc?: number;
  conditionId?: string;
  conditionLabel?: string | null;
  unattributed?: boolean;
  newHP?: number;
  success?: boolean;
  nat20?: boolean;
  nat1?: boolean;
  stabilized?: boolean;
  revived?: boolean;
  downed?: boolean;
  brokenByUuid?: string | null;
  brokenByTokenUuid?: string | null;
  brokenByName?: string | null;
  brokenByDisposition?: number;
  afterEventId?: string;
  /** When the active GM received it (Date.now()) */
  recvAt?: number;
}

export interface EncounterCombatant {
  uuid?: string | null;
  name?: string | null;
  disposition?: number;
}

export interface EndState {
  uuid: string;
  name?: string | null;
  disposition?: number;
  hp: number;
  hpMax: number;
  dead: boolean;
  unconscious: boolean;
}

export type DifficultyRating = "trivial" | "low" | "moderate" | "high";

export interface Difficulty {
  xp: number;
  foes: number;
  partySize: number;
  budget: { low: number, moderate: number, high: number };
  rating: DifficultyRating;
}

/** An in-progress (or just closed) encounter, held by the active GM */
export interface Encounter {
  id: string;
  combatId: string;
  sceneId?: string | null;
  startWorldTime: number;
  endWorldTime?: number;
  rounds: number;
  combatants: EncounterCombatant[];
  events: ChronicleEvent[];
  endState?: EndState[];
  difficulty?: Difficulty;
  summary?: Summary;
}

export interface TimelineRound {
  round: number | null;
  lines: string[];
}

/** A closed encounter as stored in the history compendium */
export interface HistoryRecord {
  id: string;
  timestamp?: number;
  worldTime?: number;
  sceneId?: string | null;
  sceneName?: string;
  combatId?: string | null;
  summary?: Summary;
  brief?: string;
  timeline?: TimelineRound[];
  narrative?: string | null;
  narrativePageUuid?: string | null;
}

export interface HitDetail {
  value: number;
  itemName?: string | null;
  targetName?: string | null;
  round?: number;
  sceneName?: string;
  when?: number;
}

/** flags.encounter-chronicle.career on an actor */
export interface Career {
  name?: string | null;
  encounters?: number;
  rounds?: number;
  damageDealt?: number;
  damageTaken?: number;
  healingDone?: number;
  kills?: number;
  hits?: number;
  misses?: number;
  nat20?: number;
  nat1?: number;
  crits?: number;
  fumbles?: number;
  savesMade?: number;
  savesFailed?: number;
  conditionsInflicted?: number;
  reactions?: number;
  spellSlots?: number;
  consumables?: number;
  deathSuccesses?: number;
  deathFailures?: number;
  concentrationLost?: number;
  concentrationBroken?: number;
  dealtTo?: Record<string, number>;
  takenFrom?: Record<string, number>;
  biggestHit?: number;
  biggestHitDetail?: HitDetail | null;
  firstSeen?: number;
  lastSeen?: number;
  lastEncounterId?: string;
}

export interface AwardSetting {
  enabled?: boolean;
  label?: string;
}

/** The running summary the live ticker shows */
export type TickSummary = Summary & { round: number };

/** The reduced tick players get */
export interface PlayerTick {
  round: number;
  perActor: Summary["perActor"];
  biggestHit: { value: number, sourceName?: string | null } | null;
}

export type AnyTick = TickSummary | PlayerTick;

export interface MvpWeights {
  damage: number;
  kill: number;
  clutchSave: number;
  heal: number;
}
