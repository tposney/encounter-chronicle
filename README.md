# Encounter Chronicle

Observes the midi-qol / dnd5e automation event stream and posts a **combat recap** with awards
(MVP, biggest hit, killing blows, luck) when combat ends. Observe-only — it never intercepts or
alters a roll.

- **System:** dnd5e 5.2+ (verified on 5.3 and 6.0)
- **Required:** socketlib
- **Recommended:** midi-qol (rich per-roll data via the `midi-qol.RollComplete` hook)
- **Foundry:** v13–v14

## Status — Phase 5 (Saves, Conditions & More Awards)

Recap chat card on combat end, a persistent browsable history of past encounters, per-character
lifetime career stats, a live ticker, and a broad award set including saves and conditions
(see `EncounterChronicle-design-2026-06-18.md` for the full design and roadmap).

What works:
- Captures one rich event per resolved midi workflow (`midi-qol.RollComplete`); kills attributed to
  the workflow's actor from `damageList`, with overkill capped to HP actually removed.
- Captures genuine out-of-band damage/healing (`dnd5e.applyDamage`), skipping midi's own workflow damage.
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

Buildless ESM — Foundry loads `scripts/*.mjs` directly; no toolchain required.

Tests: `node --test tests/*.test.mjs` runs the award-engine unit tests (no Foundry needed). The design doc
describes the eventual TypeScript + esbuild migration once the module grows (persistence, apps).

## Layout

```
scripts/chronicle.mjs        entry: hook wiring + event routing + API
scripts/capture.mjs          event builders (workflow / kills / applyDamage)
scripts/aggregator.mjs        GM-side encounter state, dedup, recap, history persist, journal
scripts/summarize.mjs         pure award engine (events -> summary)
scripts/history.mjs           history ring buffer (world-setting CRUD)
scripts/journal.mjs           campaign chronicle journal (shared page append)
scripts/ticker.mjs            live-ticker state and broadcast
scripts/career.mjs            per-actor lifetime stats (actor-flag CRUD)
scripts/ai.mjs                AI narrative (provider dispatch + journal write)
scripts/ChronicleBrowser.mjs  ApplicationV2 history browser
scripts/CareerSheet.mjs       ApplicationV2 career leaderboard
scripts/settings.mjs          settings
templates/recap-card.hbs templates/chronicle-browser.hbs templates/career-sheet.hbs
styles/ lang/
```
