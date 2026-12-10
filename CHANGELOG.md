# Changelog

## [Unreleased]
* History: a single encounter is read on its own (a battle report, a narrative), not the whole history; old encounters are trimmed from the compendium index.
* The history entry is the one readable copy of a fight: AI narratives are kept on it (no separate journal page); with *Also list fights in a journal* the journal gets a link to it, and session recaps go there only then. Renaming awards redraws the history pages.
* Career figures go to the sidebar actor (an unlinked token's base actor), one row per character however many of its tokens fought.
* Creature knowledge (the combat record) is kept in the history compendium, written a creature at a time, instead of a world setting; adopted from the old setting.
* midi-next's combat record provider (the hub's "since my last turn" and knowledge card), ported from midi's own recorder; adopts the creature knowledge midi kept.
* For midi-next (midi-qol 14.20+, Foundry 14, dnd5e 6.1): uses come from midi's cues, damage outside a use, death and concentration saves and concentration ending from its world facts. No events are forwarded from players' clients any more: everything is recorded on the active GM. Saves record their natural die; damage by type is what was applied.
* TypeScript source (src/) bundled into dist/, which is the module folder Foundry loads.
* Battle report: a window opened for everyone (setting *Battle report*: off / GM / everyone) when combat ends: the outcome, the MVP, the awards as cards, the damage chart in player colours, the AI chronicle as it is written, the timeline. Opened again from a recap card or the history browser.
* New look for the recap card, history browser, career sheet and live ticker, in light and dark themes.
* New setting *Turn off model reasoning (OpenRouter)* (on by default): a custom endpoint at openrouter.ai is asked to answer without reasoning first, which is billed as output and could cut the narrative short.
* Recap card: the round-by-round timeline under Details (collapsed in chat, open in the journal).
* Journal recap: includes the timeline when no AI narrative will be generated.
* History compendium entries have a readable page: the full recap, then the narrative or, without one, the timeline. Foe names hidden when midi-qol hides them, since players can open the compendium.
* Timeline and AI brief: a concentration save and its end follow the attack that caused them; a save is listed before the kill it led to.
* Timeline: hits on targets already at 0 HP read "struck the fallen …"; healing names the item and the healed creature ("used Potion of Healing, regaining 9 hit points").
* New setting: track careers for player-owned characters (default) or all player characters, including GM-run ones.
* A recap whispered to the GM has a "Show to players" button that reposts it publicly, foe names hidden as usual.
* Encounter history is kept in a world compendium ("Encounter Chronicle History", one journal entry per encounter) instead of a world setting, so it is no longer sent to every client on load.
* Recap card is compact (difficulty, MVP, biggest hit, killing blows) with the rest under a Details dropdown; the browser and journal show it expanded.
* Broken concentration is credited to whoever damaged the caster (after a failed concentration save, or at 0 HP); new Spellbreaker award.
* midi-qol's concentration check no longer appears in the timeline as an item use and a save.
* A condition is counted only when newly inflicted: not when implied by another (Incapacitated from Unconscious), carried with it (Prone with Unconscious), or already present from another effect.
* Players can open the encounter history (read-only) from the career sheet; foe names are hidden when midi-qol's "Hide NPC names" is set, also in career rivals.
* Recap: encounter difficulty, portraits, damage chart, death saves, lost concentration, party resources spent; new Wild Swings (most misses) and Doomed (most failed saves) awards.
* Recap cards shown to players hide foes' names when midi-qol's "Hide NPC names" is set.
* Awards can be turned off or renamed (settings menu).
* Chronicle Browser: round-by-round timeline per encounter; export history as Markdown or CSV.
* Career: highlights (best hit, nemesis, favourite target, death saves, resources); CSV export.
* Narrate dialog: tone per request, GM note, estimated token count; scene name and linked journal text sent with the brief; optional fallback model.
* Session recap without AI lists highlights across the session's encounters.
* Captures death saves, concentration ending, reactions, spell slots and consumables.
* Fixed: rolls made outside combat were recorded, and after a GM reload could post a combat recap for them. Only events during a started combat are captured.
* Fixed: with more than one GM connected, every GM posted the recap, wrote history and added career stats. Only the active GM aggregates; other GMs forward events like players.
* Fixed: two combats running at once overwrote each other's encounter. Each started combat has its own encounter, and ending one combat closes only its own.
* Fixed: a player changing HP across 0 outside midi (manual edit) was not recorded as a down or a recovery.
* Fixed: the round count lagged one round behind (the live ticker showed round 1 during round 2), and rounds advanced by a player ending their turn were not counted. Rounds are now tracked from the combat update on the active GM.
* Fixed: damage outside midi (manual, region, macro) did not count toward damage taken, and lost the target's side for linked actors.
* Events forwarded to the GM over the socket are checked for shape and size before being recorded.
* A custom (OpenAI-compatible) AI endpoint no longer needs an API key to count as configured, so session recaps use it.
* AI requests time out after 2 minutes.
* Career stat reset buttons are shown only to the GM.
* An actor with several tokens in one fight (copies of a linked creature) gets a row per token; career stats still add up per actor.
* The in-progress encounter is snapshotted to the active GM's localStorage instead of a world setting, which was sent to every client every few seconds. It is cleared only once the encounter is saved to history. A snapshot left by 0.8.x is recovered once on upgrade.
* The minimum-rounds setting now only skips the chat recap; short fights are still kept in the history and career stats.
* Live ticker: updates at most twice a second, and players see only the party's rows (and the biggest hit only when a party member struck it), so hidden foes' names aren't revealed.
* The event list in a stored AI brief is capped, keeping long fights' history records a reasonable size.
* New setting: MVP weight for a save made (was fixed at 15).
* Default AI model is now `claude-sonnet-5`.
* Remaining English text in the recap card, browser and settings choices moved to the language file.
* Unit tests for the award engine: `node --test tests/*.test.mjs`.
* Recoveries (0 -> positive HP) are captured as `revive` events, and combat end snapshots every combatant's final HP and dead/unconscious status. A drop to 0 still counts as a kill; the closing state decides who actually stayed down.
* AI brief states who went down and got back up and who was standing at the end, and no longer reports recovered party members as casualties.
* AI system prompt: dropping to 0 is not dying, and the stated closing state may not be contradicted.

## [0.8.0] - Phase 8 (Narrative on Demand)
* Chronicle Browser: per-encounter button generates a narrative on demand; regenerating replaces the stored prose and rewrites its journal page in place.
* Encounter records keep the factual brief so narratives can be regenerated at full fidelity; older records fall back to a summary-only brief.
* AI brief states kill attribution, per-character totals and the enemy/party death split explicitly, and resolves kills to the acting actor rather than an effect's name.
* AI brief phrased as sentences rather than headed fields — headings were being echoed verbatim into the prose.
* AI system prompt gained accuracy rules — no transferring kills between characters, no guessed pronouns, 2-4 paragraphs.
* Narrative journal pages get paragraph spacing and a summary fact line instead of one unbroken block.
* Runs of identical events collapse in the AI brief (a ticking aura no longer emits dozens of duplicate lines).

## [0.7.0] - Phase 7 ("Previously On…")
* Session recap: weaves every encounter since the last session marker into one "Previously On…" narrative, posted to chat and the chronicle journal. Triggered from the Chronicle Browser button or `api.generateSessionRecap()`.
* Uses AI prose when a provider is configured (reusing the per-encounter narratives when present), otherwise a plain digest; falls back to the digest on AI error.
* `api.resetSessionMarker()` re-includes all stored encounters in the next recap.

## [0.6.0] - Phase 6 (AI Narrative)
* Optional AI battle-report: on combat end, the event log is turned into a prose recap and added to the chronicle journal (and shown in the browser). Opt-in, GM-only, billable.
* Providers: Anthropic (Claude, default `claude-sonnet-4-6`), local Ollama, or a custom OpenAI-compatible endpoint. API key is stored per-user (client scope), never synced to players.
* Settings: enable, provider, model, endpoint, API key, tone, and length. Generation is fire-and-forget and degrades gracefully to the stat card on error.

## [0.5.0] - Phase 5 (Saves, Conditions & More Awards)
* Saving throws captured per saver: new **Iron Will** (most saves made) and **Doomed** (most failed) awards; successful saves now count toward the MVP score; career tracks saves made/failed.
* Conditions captured during combat (status effects, attributed to the effect's origin when known): a **Conditions** line in the recap and a **Crowd Control** award; career tracks conditions inflicted. Only real dnd5e conditions count — action-economy markers (reaction / bonus action), cover, concentration, and flanking are ignored — and self-applied conditions don't count toward Crowd Control.
* New awards from existing data: **Damage Sponge** (most damage taken), **Medic** (most healing), **First Blood** (first kill), **Multikill** (2+ kills in one round), and a **top damage type** line.
* Party-flavor awards (MVP, luck, tank, healer, etc.) now prefer allied (disposition 1) actors, falling back to everyone only when disposition is unknown.
* Career sheet shows damage taken and saves columns.

## [0.4.0] - Phase 4 (Polish)
* Career stats reachable from a "Career Stats" header button on player-owned actor sheets (focused on that character).
* Out-of-band death capture: actors dropped to ≤0 HP during combat by something other than midi (manual HP edits, region/environment) are recorded as unattributed defeats, shown as "Name defeated" in the recap. midi-driven damage is still captured via the workflow (no double counting).
* Live combat ticker: an optional running-scoreboard panel during combat (setting: off / GM only / everyone). Players' tickers update over socketlib in "everyone" mode.
* CPR flavor: recap lines from a Chris's Premades–automated ability are tagged with a small badge.

## [0.3.0] - Phase 3 (Career Stats)
* Per-character lifetime career stats (player-owned actors only), stored on the actor as `flags.encounter-chronicle.career` so they travel with an exported character.
* Folded once per encounter at combat end (idempotent): encounters, rounds, damage, healing, kills, best single hit, nat-20/nat-1, hit/miss tally.
* New Career Stats window (ApplicationV2): party leaderboard sorted by damage, with per-character and reset-all actions. Opened from the settings menu, the Chronicle Browser footer, or `game.modules.get("encounter-chronicle").api.openCareer()`.

## [0.2.0] - Phase 2 (Persistence + Browser)
* Persist each closed encounter to a world-setting history ring buffer (capped by the new "Encounters to keep" setting, default 50).
* New Chronicle Browser (ApplicationV2): list past encounters, expand any row to its full recap, re-post to chat, delete one, or clear all. Opened from the module settings menu or `game.modules.get("encounter-chronicle").api.openBrowser()`.
* Optional journal output: when enabled, each recap is appended as a page to a configurable journal entry ("Campaign Chronicle" by default).
* History is now written even when recap visibility is set to "Do not post".
* Fixed: missed attacks were counted as damage and could be recorded as killing blows — midi populates a damageList entry's HP fields with the would-be damage even on a miss, so capture now ignores entries where `wasHit === false`.
* Configurable MVP scoring weights (damage / kill / healing) via settings.
* Polish: correct singular/plural for kill counts ("1 kill" vs "2 kills").

## [0.1.0] - Phase 1 (MVP)
* Initial scaffold. Observe-only combat chronicle.
* Capture per-roll events from `midi-qol.RollComplete`; out-of-band damage/healing from `dnd5e.applyDamage`; best-effort down/kill detection.
* GM-authoritative aggregation via socketlib; in-memory encounter (no persistence yet).
* Recap chat card on combat end with MVP, biggest hit, luckiest/unluckiest, killing blows, and party/enemy damage totals.
* Settings: enable, recap visibility (none/GM/everyone), minimum rounds for recap.
