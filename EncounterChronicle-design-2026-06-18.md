# Encounter Chronicle — Design (2026-06-18)

A Foundry VTT module for dnd5e + midi-qol that observes the automation event stream and turns it into a per-encounter timeline, a combat **recap** with awards/highlights, and persistent **campaign stats**. Pure observer — it never intercepts or alters a workflow.

Target stack: Foundry v14, dnd5e 5.3.x, midi-qol-14x (required), CPR / DAE / convenient-effects (optional, for richer attribution). Required: `socketlib`, `lib-wrapper` is **not** needed (no patching).

---

## 1. Goals / non-goals

**Goals**
- Capture a structured record of what happened in combat with near-zero configuration.
- Produce a shareable recap (chat card + optional journal entry) at combat end.
- Maintain lifetime per-actor campaign stats and a "session highlights" reel.
- Be resilient: observing only, GM-authoritative, survives reloads and the occasional missed event.

**Non-goals**
- No new automation, no workflow modification, no patching of dnd5e/midi.
- Not an analytics dashboard for balancing (could come later); the payoff is player-facing flavor.
- Not a replacement for combat tracker / initiative modules.

---

## 2. Architecture

**Observer + GM-authoritative + socket aggregation** — mirrors `midi-qol/RollStats.ts`.

- Every client listens to hooks, but only the **GM** owns the canonical encounter log (avoids N-fold duplication and player-visibility gaps).
- Non-GM clients forward a minimal event payload to the GM via `socketlib` (`recordEvent`); the GM appends to the active encounter. This matches RollStats' `recordStats`/`saveAllStats` client→GM pattern.
- Capture is overwhelmingly driven by **one rich hook**: `midi-qol.RollComplete`, which delivers a fully-resolved `Workflow`. A handful of combat/dnd5e hooks supply structure and out-of-band events.

```
client hooks ──(socketlib: recordEvent)──▶ GM aggregator ──▶ active Encounter (in-memory)
                                                          └─▶ persist (flag/journal) on combat end
combat hooks (GM) ──▶ open/close Encounter, round/turn markers
```

No lib-wrapper. No `Actor#applyActiveEffects`/roll patching. If midi changes internals, at worst a field is missing and a highlight is skipped — never a broken roll.

---

## 3. Event sources (real hooks)

Primary capture is the Workflow at `midi-qol.RollComplete`; the rest fill gaps.

| Hook | Source | Captured |
|---|---|---|
| `midi-qol.RollComplete` | midi | **The main record.** One event per item/activity use, fully resolved: actor/item/activity, `attackTotal`/`isCritical`/`isFumble`, `hitTargets`/`hitTargetsEC`, `saves`/`failedSaves`/`superSavers`, `damageTotal` + per-type detail, targets, spell level. |
| `midi-qol.AttackRollComplete` | midi | Fallback/earlier attack detail if needed (crit/fumble, d20). Usually redundant with RollComplete. |
| `midi-qol.DamageRollComplete` | midi | Damage breakdown by type before application (for "biggest hit" and type tallies). |
| `dnd5e.preApplyDamage` / `dnd5e.applyDamage` | dnd5e | **Out-of-band damage/healing** not driven by a midi workflow (manual HP edits, environment, healing). Per CLAUDE.md note, `preApplyDamage` only fires for non-midi damage — perfect for catching what RollComplete misses. |
| `dnd5e.rollSavingThrow` / death-save path | dnd5e | Standalone saves/death saves (concentration, on-card saves) not part of an attacker's workflow. |
| `updateActor` (hp.value crossing 0) | Foundry | Detect downs/stabilize/deaths and killing-blow attribution (cross-reference the most recent damaging event). |
| `combatStart` / `combatRound` / `combatTurnChange` / `deleteCombat` | Foundry | Encounter open, round/turn markers, **encounter close → recap**. |
| `midi-qol.StatsUpdated` | midi | Optional: piggyback on midi's own stat aggregation rather than recomputing counters. |

Attribution niceties: CPR/dnd5e give the **named** item/activity (`workflow.item.name`, `activity.name`), so the log reads "Aelar cast *Counterspell*" not "used item 3".

---

## 4. Data model

```ts
type ChronicleEvent = {
  id: string;                 // foundry randomID
  ts: number;                 // game.time.worldTime at capture (NOT Date.now — deterministic)
  round?: number; turn?: number;
  kind: "attack" | "damage" | "heal" | "save" | "death-save" | "down" | "kill" | "spell" | "note";
  sourceUuid?: string;        // attacker/caster actor uuid
  sourceName?: string;
  itemName?: string; activityType?: string; spellLevel?: number;
  targets?: Array<{ uuid: string; name: string }>;
  // outcome
  hit?: boolean; crit?: boolean; fumble?: boolean;
  d20?: number;               // natural die for nat-20/nat-1 highlights
  saveAbility?: string; saveTotal?: number; saved?: boolean;
  damageByType?: Record<string, number>;
  totalDamage?: number;       // signed: negative = healing
};

type Encounter = {
  id: string;
  sceneId?: string;
  startWorldTime: number; endWorldTime?: number;
  rounds: number;
  combatants: Array<{ uuid: string; name: string; disposition: number }>;
  events: ChronicleEvent[];
  // derived on close:
  summary?: EncounterSummary;   // see §7
};

type CampaignActorStats = {        // reuses RollStats' field shape where possible
  numAttacks; numAttackCritical; numAttackFumble;
  numSaves; numSaveSuccess; numSaveFail;
  numConcentrationSaves; numConcentrationSuccess; numConcentrationFail;
  damageDealt; damageTaken; healingDone; healingReceived; kills; downs;
  biggestHit: { value: number; itemName: string; round: number; encounterId: string };
  // …extend as needed
};
```

`ts`/timestamps use `game.time.worldTime` (deterministic, survives reload) — **not** `Date.now()`.

---

## 5. Persistence

- **Active encounter:** in-memory on the GM client; periodically checkpointed to a world setting (`encounter-chronicle.active`) so a mid-combat GM reload doesn't lose it.
- **Closed encounters:** appended to a ring buffer in a world setting (`encounter-chronicle.history`, capped like RollStats' `MAXUNDO`), plus an optional **Journal entry** per encounter/session (the shareable artifact). Journal is the durable, player-visible home; the setting buffer is for the in-app browser.
- **Campaign stats:** world setting `encounter-chronicle.campaignStats` keyed by actor uuid. (Could later move to actor flags, but a single setting is simpler and matches RollStats.)
- Size guard: `events[]` can grow; cap per-encounter, and store damage detail compactly. Log (don't silently drop) when truncating.

---

## 6. GM authority & socket model (reuse RollStats pattern)

```ts
// socketlib handlers (GM-side)
"recordEvent"   (event: ChronicleEvent)          // player→GM append to active encounter
"closeEncounter"(encounterId)                    // force-close + recap
// GM broadcasts the recap card via ChatMessage (whisper rules per setting)
```

- Each client builds a `ChronicleEvent` from its local hook fire, then `socket.executeAsGM("recordEvent", event)`. The GM dedups by `event.id` (so the GM's own fire + a player echo don't double-count — same guard RollStats needs).
- Use socketlib's authenticated sender, not payload-supplied identity (lesson from the midi GM-socket review).
- Headless/no-GM-online: queue events to the world setting and reconcile when a GM connects.

---

## 7. Highlight / award engine

A pure function `summarize(encounter): EncounterSummary` run on close. Heuristics over `events[]`:

- **MVP** — weighted score (damage dealt + kills×K + clutch saves + healing×H), configurable weights.
- **Biggest Hit** — max single `totalDamage` (with item/target/round).
- **Killing Blows** — `kill` events with attributed source.
- **Clutch Save** — failed-then-succeeded concentration, or a save at <25% HP.
- **Luck** — count of nat-20s / nat-1s per actor → "Luckiest"/"Unluckiest die".
- **Whiffer** — most misses.
- **Damage sponge** — most damage taken.
- First blood, total party vs enemy damage, rounds, average damage/round.

All heuristics are data-driven and individually toggleable so a table can pick its flavor. Missing fields → that award is skipped, never errors.

---

## 8. Recap output

- **Chat card** on `deleteCombat`: a compact, styled card (Handlebars template + the module's CSS) with the headline stats and awards. Whisper/visibility per setting (GM-only vs all).
- **Journal entry** (optional): full timeline + summary, one entry per encounter or appended to a per-session page. This is the keepsake and the "session recap" the GM reads back.
- **Career page** (see UI): cumulative per-actor stats.

---

## 9. UI (ApplicationV2, house conventions)

All ApplicationV2 + DialogV2; use the Foundry `scrollable` class + `PARTS` scrollable config (no raw `overflow-y`), per the project's conventions.

- **Chronicle browser** (`ApplicationV2`, GM): list of past encounters (left), selected encounter timeline + summary (right, scrollable PART). Re-post recap / open journal / delete.
- **Career sheet** (per actor): a tab or a button on the actor sheet header (via `dnd5e.getActorSheetHeaderButtons` / tidy5e header API the way midi already integrates) showing `CampaignActorStats`.
- **Live ticker** (optional, opt-in): a small dockable panel showing the running encounter feed during combat.

---

## 10. Settings (`encounter-chronicle` namespace)

- `enabled` (world)
- `postRecapTo`: `none | gm | players` (recap card visibility)
- `writeJournal`: `none | perEncounter | perSession`
- `trackCampaignStats` (world bool)
- `awards`: multi-select of which highlights to compute/show
- `mvpWeights`: object (damage/kill/heal/save weights)
- `minEventsForRecap`: skip recaps for trivial 1-round skirmishes
- `historyLimit` (ring-buffer size)
- per-client: `showLiveTicker`

---

## 11. Module structure & build

Lean — no need for midi's full toolchain since there's no patching.

```
encounter-chronicle/
  module.json            // requires: socketlib; relationships: midi-qol (recommended), dnd5e system
  src/
    chronicle.ts         // init/ready hooks, hook registration, socket setup
    capture.ts           // hook handlers → ChronicleEvent builders (the midi/dnd5e knowledge lives here)
    aggregator.ts        // GM-side: active encounter, dedup, persistence
    summarize.ts         // pure highlight/award engine (unit-testable, no Foundry deps ideally)
    campaign.ts          // lifetime stats
    apps/                // ChronicleBrowser, CareerSheet, LiveTicker (ApplicationV2)
    settings.ts
  templates/             // recap card, browser, career (Handlebars)
  css/
  lang/en.json
```

- TypeScript + esbuild (mirror midi's `npm run build` = typeCheck + bundle). fvtt-types for typings.
- `summarize.ts` deliberately pure (events in → summary out) so the award heuristics can be unit-tested without a world — the one piece worth a test harness.

---

## 12. Edge cases & risks

- **Double-counting** (GM hears its own event + a player's echo) → dedup by `event.id`; only the acting client emits.
- **Multi-GM** → designate one aggregator (e.g. `preferredActiveGM()`-style pick, reuse midi's helper concept) to avoid two GMs both recording.
- **Out-of-combat events** → still capture (kind+ts), just bucket under a synthetic "no-combat" encounter or drop per setting. The recap is combat-scoped; the campaign stats are not.
- **Undo / re-rolls** → midi's undo and re-rolls can fire RollComplete more than once or reverse damage. Tolerable for flavor stats; if precision matters, key events to `workflow.id` and replace-on-rerun rather than append. (Lower priority — flavor, not bookkeeping.)
- **Reconnect / reload mid-combat** → checkpoint active encounter to the world setting.
- **Performance** → events are small; cap per-encounter; the heavy UI work happens only on open/close, not per roll.
- **Attribution gaps** → environmental/manual damage has no `source`; record as "environment". Killing-blow attribution is best-effort (most-recent damaging event to that target within a short window).
- **No midi present** → degrade to dnd5e hooks only (less rich; no hit/save granularity). Make midi a "recommended" relationship, not a hard requirement, if worth it.

---

## 13. Phased roadmap

Status as of 2026-06-18: Phases 1–7 shipped (module v0.7.0). Each phase is independently shippable and observe-only.

1. ✅ **MVP (v0.1)** — capture at `midi-qol.RollComplete` + combat hooks; in-memory encounter; recap chat card on `deleteCombat` with MVP, biggest hit, killing blows, luck. GM-authoritative via socketlib.
2. ✅ **Persistence + browser (v0.2)** — world-setting history ring buffer (capped, configurable) + ChronicleBrowser app (list / expand / re-post / delete / clear); optional journal output.
3. ✅ **Career stats (v0.3)** — per-character lifetime stats, **stored on the actor as a flag** (`flags.encounter-chronicle.career`, portable on export), folded once per encounter (idempotent); Career Stats leaderboard window + sheet header button. Scoped to player-owned actors.
4. ✅ **Polish (v0.4)** — live combat ticker (off / GM / everyone, broadcast over socketlib), configurable MVP weights, kill-count pluralization, out-of-band/manual-death capture, CPR-automated-ability badge.
5. ✅ **Saves, conditions & more awards (v0.5)** — per-saver save capture (Iron Will / Doomed); condition capture filtered to real `CONFIG.DND5E.conditionTypes`, excluding self-applied (Crowd Control + Conditions line); Damage Sponge, Medic, First Blood, Multikill, top-damage-type. Party-flavor awards prefer allied disposition.
6. ✅ **AI narrative (v0.6)** — on combat end, the event log → prose battle report added to the chronicle journal (and shown in the browser). Anthropic / Ollama / custom OpenAI-compatible; client-scoped API key. Opt-in, GM-only, fire-and-forget.
7. ✅ **"Previously On…" session recap (v0.7)** — weaves the encounters since the last session marker into one recap (AI prose, reusing per-encounter narratives, or a plain digest fallback), posted to chat + journal. Manual trigger; advances a session marker.

### Not yet built (candidate Phase 8+)
- Achievements / milestones on the career flag (e.g. "100 lifetime kills") with a toast and a trophy case on the career sheet.
- Campaign dashboard / trends across the history buffer (hit-rate, luck index, leaderboards over time); bestiary & rivalries (per-monster-type tallies).
- Encounter naming & notes; export (Discord webhook / Markdown / image); full combat-log/replay view (needs storing the trimmed event log per record).
- Resources-spent and downs/revives tracking; difficulty / near-TPK "how close was it" estimate.
- Module API hooks (`encounter-chronicle.recapReady`) for third-party extension.

---

## 14. Open questions — resolved

- **Recap home** → both: chat card always (visibility setting none/GM/everyone), optional journal output, AI prose to journal. ✔
- **Campaign stats storage** → **per-actor flags** for career (portable), **world-setting ring buffer** for encounter history. ✔
- **RollStats vs event log** → the event log is the single source of truth; RollStats is not consumed. ✔
- **Multi-GM aggregator election** → still open. Current behavior: every GM client records independently (fine for single-GM tables; could double-count with multiple active GMs). Revisit if multi-GM support is needed (preferred-GM election or dedupe by encounter id across GMs).
