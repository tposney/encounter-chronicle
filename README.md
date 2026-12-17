# Encounter Chronicle

Combat recaps for [midi-qol](https://github.com/tposney/midi-qol): when a combat ends, a battle report and a recap card
with awards (MVP, biggest hit, killing blows, luck), a history of past fights, each character's career figures and an
optional AI-written chronicle. It observes what midi-qol reports (its cues and world facts) and never intercepts or
changes a roll. Creature knowledge is midi's own, not this module's.

Version 14.20.0 is the first release of this line, for midi-qol 14.20.0 (midi-next). Branch `master` is the version for
earlier midi-qol 14.x, which reads midi's workflow at `midi-qol.RollComplete`.

## Requirements

- Foundry VTT 14
- dnd5e 6.1.0 or later
- midi-qol 14.20.0 or later (its cues and world facts; without them nothing is recorded)
- socketlib

## Installation

In Foundry, *Install Module* and paste the manifest URL:

    https://github.com/tposney/encounter-chronicle/releases/download/latest-next-beta/module.json

It is published on the same beta line as midi-qol 14.20 (`latest-next-beta`): Foundry offers its later releases to
those who installed from this URL.

## What it does

- **Recording**: one encounter per started combat, gathered by the active GM only. Each use is recorded from midi's
  `use.end` cue (damage applied by type, saves, drops to 0 and returns from 0, the attack's die); damage outside a use,
  death saves, concentration saves and concentration ending come from midi's world facts; conditions and the combat
  itself from Foundry's hooks. It is also midi's `combatRecord` provider (what midi's hub shows as "since my last
  turn").
- **Battle report** (setting: off / GM / everyone; default everyone): a window opened when combat ends (for fights long
  enough for a recap) with the outcome, the MVP, the awards as cards, a damage chart, the AI chronicle once written,
  and the timeline. It can be opened again from a recap card or the history browser.
- **Recap card** in chat (setting: none / GM / everyone; skipped below a minimum number of rounds): MVP, awards,
  party-vs-foe damage, encounter difficulty (foe XP against the party's dnd5e XP budget), death saves, lost
  concentration, and the party's spell slots, consumables and reactions used. With midi-qol's "Hide NPC names" set,
  foes' names are hidden on what players see.
- **Awards**: MVP (weights for damage, kills, saves and healing are settings), biggest hit, luckiest/unluckiest,
  Wild Swings, Damage Sponge, Medic, Iron Will / Doomed, Crowd Control, Spellbreaker, First Blood, Multikill, a top
  damage type and a conditions tally. Any award can be turned off or renamed (settings menu "Recap awards").
- **History** (world compendium "Encounter Chronicle History", created on first use; players have observer access):
  the last N encounters (default 50), one journal entry each with the recap, the chronicle and the round-by-round
  timeline.
- **Chronicle browser** (settings menu, or `api.openBrowser()`): list and expand past encounters, re-post to chat,
  open the battle report, narrate, delete, export the history as Markdown or CSV, and a "Previously on…" session recap
  of the fights since the last one (AI prose when configured, otherwise a digest of highlights). Players get a
  read-only view from the career sheet.
- **Career stats** (player characters; the setting chooses player-owned or all): lifetime totals stored as a flag on
  the sidebar actor (so they travel with an export), with highlights (best hit, nemesis, favourite target, death
  saves, resources spent), shown in a leaderboard window (settings menu, a
  header button on player-owned actor sheets, or `api.openCareer()`), exported as CSV.
- **Live ticker** (off / GM / everyone): a running scoreboard while a started combat has combatants on the viewed
  scene.
- **Journal** (optional): each fight gets a page in a named journal entry linking to its history entry, and session
  recaps are added there too.

## AI chronicle (optional)

Off by default. When **AI narrative recap** is on, the active GM's client sends the encounter's event log (plus the
scene's name and the start of its linked journal's text) to the configured provider when combat ends, and stores the
prose on the encounter's history entry. Requests are made from the GM's browser and may be billed by the provider.

- **AI provider**: Anthropic (Claude; the default, `https://api.anthropic.com/v1/messages`), Ollama (local; the
  endpoint is its base URL, default `http://localhost:11434`), or Custom (the full URL of an OpenAI-compatible chat
  completions endpoint, such as OpenRouter or a local server).
- **AI model**: the model id (default `claude-sonnet-5`), and an optional **Fallback AI model** tried once if a request
  fails.
- **AI API key**: required for Anthropic, sent as a bearer token to a custom endpoint when set, not used for Ollama.
  It is a client setting: it stays in the browser it is entered in and is never sent to players, so set it in the
  browser of the GM who runs the game.
- **Narrative tone** (heroic, gritty, dramatic, comedic) and **Narrative length** (words, default 150).
- **Turn off model reasoning (OpenRouter)**: for an openrouter.ai endpoint, ask the model not to reason first
  (reasoning is billed and can cut the narrative short).

A GM can also narrate (or rewrite) a stored encounter even when the automatic recap is off: from the browser, whose
dialog picks the tone, takes a note to weave in and shows an estimated token count before sending, or from the battle
report.

More on midi-next's companion modules: the
[midi-qol wiki](https://github.com/tposney/midi-qol/wiki/midi-next-Companion-Modules).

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
src/combatRecord.ts      midi's combatRecord provider (the hub's "since my last turn")
src/capture.ts           event builders (midi cues and facts, conditions, end state, difficulty)
src/aggregator.ts        GM-side encounter state, dedup, recap, history persist, journal
src/BattleReport.ts      ApplicationV2 battle report
src/report.ts            battle report messages between clients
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

## Releasing

As midi-qol: raise `version` in `package.json` (and `module.json`'s), add the changelog entry, then
`npm run release` (writes `package/module.json` and `package/encounter-chronicle-v<version>.zip`), commit `package/`, and
`npm run tag`. The tag starts `.github/workflows/release.yml`: the GitHub release for the version and the
`latest-next-beta` manifest. A line that isn't a beta is also published to foundryvtt.com (the `foundry`
environment's `FOUNDRY_API_TOKEN`).
