# Encounter Chronicle

Observes what midi-qol reports (its cues and world facts) and posts a **combat recap** with awards
(MVP, biggest hit, killing blows, luck) when combat ends. Observe-only — it never intercepts or
alters a roll.

- **System:** dnd5e 6.1+
- **Required:** socketlib, midi-qol 14.20+ (midi-next: cues and world facts). Branch `master` is the version for
  midi-qol 14.x, which reads midi's workflow at `midi-qol.RollComplete`.
- **Foundry:** v14

## Status — Phase 5 (Saves, Conditions & More Awards)

Recap chat card on combat end, a persistent browsable history of past encounters, per-character
lifetime career stats, a live ticker, and a broad award set including saves and conditions
(see `EncounterChronicle-design-2026-06-18.md` for the full design and roadmap).

What works:
- Records each use from midi's `use.end` cue (`midi-qol.cue` / `midi-qol.cueReceived`): its per-target outcomes
  give damage applied by type, saves (ability, DC, die), drops to 0 (kills) and returns from 0, and the attack's die.
- Damage no use applied, death saves, concentration saves and concentration ending come from midi's world facts
  (`MidiQOL.facts.register`, handled on the active GM); conditions and the combat itself from Foundry's hooks.
- One encounter per started combat, aggregated by the active GM only.
- Recap card at `deleteCombat`: MVP, biggest hit, luckiest/unluckiest, killing blows, party-vs-foe damage.
- **History** (world compendium "Encounter Chronicle History", created on first use): the last N encounters,
  one journal entry each, with a readable page (recap, then narrative or timeline). Fetched only when
  opened, unlike world settings and documents, which every client loads. Players have observer access.
- **Chronicle Browser** (ApplicationV2): list/expand past encounters, re-post to chat, delete, clear all.
  Players get a read-only view (from the career sheet's History button) with foe names hidden when
  midi-qol hides them.
  Open from the module settings menu or `game.modules.get("encounter-chronicle").api.openBrowser()`.
- **Awards**: MVP, biggest hit, luckiest/unluckiest, whiffer, Damage Sponge (most taken), Medic (most
  healing), Iron Will / Doomed (saves), Crowd Control (conditions), First Blood, Multikill, plus a top
  damage-type line and a conditions tally. Party-flavor awards prefer allied actors.
- **Live combat ticker** (optional): running scoreboard panel during combat (off / GM / everyone).
- **Optional journal output**: append each recap to a configurable journal entry.
- **AI narrative** (optional, GM-only, billable): on combat end, turns the event log into a prose battle
  report added to the chronicle journal. Anthropic (Claude) by default, or local Ollama / custom
  OpenAI-compatible endpoint. API key is stored per-user (never synced to players).
- **Career stats** (player characters only): lifetime totals stored on the actor as a flag (portable on
  export), shown in a party-leaderboard window. Open from the settings menu, the browser footer, or
  `game.modules.get("encounter-chronicle").api.openCareer()`.
- **Recap extras**: encounter difficulty (foe XP against the party's dnd5e XP budget), portraits, a
  damage bar chart, death saves, lost concentration, and the party's spell slots, consumables and
  reactions. With midi-qol's "Hide NPC names" set, foes' names are hidden on recaps players see.
- **Award settings**: turn any award off or rename it (settings menu "Recap awards").
- **Timeline**: each stored encounter keeps a round-by-round event list, shown in the browser.
- **Export**: history as Markdown or CSV (browser footer), career stats as CSV (career window).
- **Career highlights**: best hit (with scene and date), nemesis, favourite target, death saves,
  resources spent.
- **Narrate dialog**: pick the tone per request, add a GM note, and see an estimated token count
  before generating. The brief includes the scene name and the text of a journal linked to the scene.
  An optional fallback model is tried once if a request fails.
- **Session recap without AI** lists highlights (biggest hit, most kills and MVPs, luckiest, toughest
  fight, fallen) above the encounter list.
- Settings: enable, recap visibility (none/GM/everyone), minimum rounds, history size, journal output,
  MVP scoring weights.

## Build

TypeScript bundled by esbuild. `npm install`, then `npm run build` (type check, then bundle) writes `dist/`:
`encounter-chronicle.js` plus module.json, lang, styles and templates. `dist/` is what Foundry loads as the module folder.
`npm run typecheck` checks types only.

Tests: `npm test` compiles the Foundry-free modules (summarize, capture) to `tests/build/` and runs
`node --test tests/*.test.mjs` (no Foundry needed).

## Layout

```
src/chronicle.ts         entry: hook wiring + event routing + API
src/acRange.ts           the combat record's AC range from hits and misses (pure)
src/combatRecord.ts      midi's combatRecord provider (the hub's "since my last turn", creature knowledge)
src/capture.ts           event builders (midi cues and facts, conditions, end state, difficulty)
src/aggregator.ts        GM-side encounter state, dedup, recap, history persist, journal
src/summarize.ts         pure award engine (events -> summary)
src/history.ts           history compendium (one journal entry per encounter)
src/journal.ts           campaign chronicle journal (shared page append)
src/ticker.ts            live-ticker state and broadcast
src/career.ts            per-actor lifetime stats (actor-flag CRUD)
src/ai.ts                AI narrative (provider dispatch + journal write)
src/sessionRecap.ts      "Previously on…" session recap
src/export.ts            Markdown / CSV export
src/awards.ts            award settings (and their settings menu)
src/ChronicleBrowser.ts  ApplicationV2 history browser
src/CareerSheet.ts       ApplicationV2 career leaderboard
src/LiveTicker.ts        ApplicationV2 live ticker
src/settings.ts          settings
src/model.ts             the module's data types (events, encounters, records, careers)
src/types.d.ts           types for dnd5e, midi-qol's cues and facts, socketlib, settings, flags and hooks
src/util.ts              reading untyped data
module/                  module.json, templates/, styles/, lang/ (copied to dist/)
tools/                   build scripts
```
