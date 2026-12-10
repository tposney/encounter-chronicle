import { MODULE_ID } from "./settings.js";
import { field, str } from "./util.js";
import { KNOWLEDGE_ID, ensurePack, pack } from "./history.js";
import { narrowAC } from "./acRange.js";
import type { MidiCue, MidiServicesApi, RecordEvent, Knowledge, EventsQuery, KnowledgeQuery, CombatRecordProvider, KindRecord } from "./types.js";

/*
 * Combat record: Encounter Chronicle as midi-next's combatRecord provider, for the hub's "since my last turn" and its
 * knowledge card. Ported from midi's own recorder (midi-qol plugins/combatRecorder.ts, which midi keeps as a fallback at
 * a lower priority); it uses only midi's public API (services, reveals, tokenFor), midi's hooks and Foundry's.
 *
 * Records just what midi's hub reads:
 * - events of the current combats, in memory on every client (each sees every cue: `midi-qol.cue` where the use runs,
 *   `midi-qol.cueReceived` elsewhere), from the cues' per-target outcomes and effects created and deleted; a token's
 *   turn ending marks "since my last turn";
 * - knowledge per creature kind (its base actor's name), learned in combat: an AC range from hits and misses (not
 *   natural 20s or 1s), saves seen, resistances, immunities and vulnerabilities from damage rolled against applied,
 *   uses seen. Kept across sessions in one entry of the history compendium (only the kinds that changed are written,
 *   by the active GM); every client records too and takes the GM's writes. Adopted once from the world settings it
 *   was kept in before (this module's, midi's own recorder's).
 * Answers are for the asking user: an unseen creature is "someone unseen", an AC range only where hits and misses are
 * shown to them.
 */

/** Where the knowledge was kept before (world settings), adopted once: this module's, then midi's own recorder's */
const OLD_SETTINGS = [`${MODULE_ID}.knowledge`, "midi-qol.combatRecorderKnowledge"];
/** midi's economy markers: not effects a creature gains */
const MARKERS = new Set(["dnd5ereaction000", "dnd5ebonusaction", "dnd5eturn0000000"]);
const HEALING = new Set(["healing", "temphp"]);

interface Stored extends RecordEvent { seq: number, combat: string, subject: string }

export function registerCombatRecord(api: MidiServicesApi) {
  let seq = 0;
  const events: Stored[] = [];
  const turnEnded = new Map<string, number>();
  let kinds: Record<string, KindRecord> = {};
  const seen = new Set<string>();

  // Read once from the history compendium; the active GM writes the kinds that changed, the others follow its updates
  void loadKnowledge().then(stored => { kinds = { ...stored, ...kinds }; });
  Hooks.on("updateJournalEntry", (doc: JournalEntry.Implementation) => {
    if (doc.id !== KNOWLEDGE_ID || doc.pack !== pack()?.collection || game.users?.activeGM?.isSelf) return;
    kinds = byName(doc.getFlag(MODULE_ID, "knowledge"));
  });
  // A short wait gathers a use's changes into one write
  const save = foundry.utils.debounce(() => {
    if (game.users?.activeGM?.isSelf) void saveKnowledge(kinds);
  }, 2000);

  const combatOf = (tokenUuid: string | undefined) => tokenUuid
    ? game.combats?.find(c => c.started && c.combatants.some(x => x.token?.uuid === tokenUuid)) ?? undefined : undefined;
  const actorOf = (uuid: string | undefined) => {
    const doc: unknown = uuid ? fromUuidSync(uuid, { strict: false }) : null;
    return doc instanceof TokenDocument ? doc.actor ?? undefined : undefined;
  };
  const nameOf = (uuid: string | undefined) => str(field(uuid ? fromUuidSync(uuid, { strict: false }) : null, "name"));
  const kindName = (actor: Actor.Implementation | undefined) => {
    if (!actor) return undefined;
    const base = actor.isToken ? game.actors?.get(actor.id ?? "") : actor;
    return base?.name ?? actor.name ?? undefined;
  };
  // Learned in combat only (a creature in a started combat): the combat record, not every use in the world
  const kindOf = (actor: Actor.Implementation | undefined) => {
    const token = actor ? api.tokenFor(actor) : undefined;
    if (!combatOf(token?.uuid ?? undefined)) return undefined;
    const name = kindName(actor);
    if (!name) return undefined;
    return kinds[name] ??= { name, saves: {}, resists: [], immune: [], vulnerable: [], uses: [] };
  };
  const add = (list: string[], value: string) => { if (!list.includes(value)) list.push(value); };
  const push = (subject: string, event: Omit<RecordEvent, "round" | "turn">, combat: Combat.Implementation) => {
    events.push({ ...event, seq: ++seq, combat: combat.id ?? "", subject, round: combat.round ?? 0, turn: combat.turn ?? 0 });
  };

  function onCue(cue: MidiCue) {
    const source = cue.source ? { uuid: cue.source, name: nameOf(cue.source) ?? "" } : undefined;
    const item = cue.itemName ?? nameOf(cue.item);
    const once = (part: string) => {
      const key = `${cue.useId ?? ""}|${part}`;
      if (!cue.useId || seen.has(key)) return false;
      seen.add(key);
      return true;
    };
    let learned = false;
    if (cue.cue === "use.start" && item) {
      const kind = kindOf(actorOf(cue.source));
      if (kind && !kind.uses.includes(item)) { kind.uses.push(item); learned = true; }
    }
    const attack = cue.cue.startsWith("attack.") && cue.cue !== "attack.roll" && once("attack");
    // A use's saves once (its save.failed and save.succeeded cues carry every target), an automation's save in it apart
    const saves = cue.cue.startsWith("save.") && once(cue.part ? `saves:${cue.part}` : "saves");
    const damage = (cue.cue === "damage.applied" || cue.cue === "heal.applied") && once(cue.cue);
    for (const outcome of (attack || saves || damage) ? cue.outcomes : []) {
      const combat = combatOf(outcome.target);
      const kind = kindOf(actorOf(outcome.target));
      if (attack && outcome.attack) {
        const a = outcome.attack;
        if (combat) push(outcome.target, { kind: "attacked", source, item, outcome: a.critical ? "critical" : a.hit ? "hit" : "miss" }, combat);
        if (kind && a.total !== undefined && !a.critical && !a.fumble) {
          narrowAC(kind, a.hit, a.total);
          learned = true;
        }
      }
      if (saves && outcome.save) {
        const s = outcome.save;
        if (combat) push(outcome.target, { kind: "saved", source, item, outcome: s.success ? "success" : "failure" }, combat);
        if (kind && s.ability) {
          const entry = kind.saves[s.ability] ??= { seen: 0, succeeded: 0 };
          entry.seen += 1;
          if (s.success) entry.succeeded += 1;
          learned = true;
        }
      }
      if (damage && outcome.damage) {
        const d = outcome.damage;
        // Hit points this viewer may not learn are left out of their cue (hpState): no event for them
        const amount = d.hp === undefined ? 0 : d.hp + (d.temp ?? 0);
        const top = Object.entries(d.applied).sort((x, y) => y[1] - x[1])[0]?.[0];
        if (combat && amount > 0) push(outcome.target, { kind: "damaged", source, item, amount, damageType: top }, combat);
        if (combat && (d.healed ?? 0) > 0) push(outcome.target, { kind: "healed", source, item, amount: d.healed }, combat);
        // What the damage shows of the creature, when no save changed it
        if (kind && !outcome.save?.success) for (const [type, rolled] of Object.entries(d.rolled)) {
          if (rolled <= 0 || HEALING.has(type)) continue;
          const applied = d.applied[type] ?? 0;
          if (applied === 0) add(kind.immune, type);
          else if (applied * 2 <= rolled) add(kind.resists, type);
          else if (applied >= rolled * 2) add(kind.vulnerable, type);
          learned = true;
        }
      }
    }
    if (learned) save();
  }

  function onEffect(effect: ActiveEffect.Implementation, kind: "effectGained" | "effectEnded") {
    const actor = effect.parent;
    if (!(actor instanceof Actor) || MARKERS.has(effect.id ?? "")) return;
    const token = api.tokenFor(actor);
    const combat = combatOf(token?.uuid ?? undefined);
    if (!token?.uuid || !combat) return;
    const origin: unknown = typeof effect.origin === "string" ? fromUuidSync(effect.origin, { strict: false }) : null;
    const owner = field(origin, "actor");
    const from = origin instanceof Actor ? origin : owner instanceof Actor ? owner : undefined;
    push(token.uuid, { kind, effect: effect.name ?? "", source: from && from !== actor ? { uuid: from.uuid ?? undefined, name: from.name ?? "" } : undefined }, combat);
  }

  /** The source as the asking user may know it */
  const visible = (source: RecordEvent["source"]): RecordEvent["source"] => {
    if (!source?.uuid) return source;
    const doc = fromUuidSync(source.uuid);
    const object = doc instanceof TokenDocument ? doc.object : doc instanceof Actor ? api.tokenFor(doc)?.object : undefined;
    return object && !object.visible ? { name: game.i18n.localize("EC.record.someone") } : source;
  };

  const provider: CombatRecordProvider = {
    events({ subject, since, kinds: wanted }: EventsQuery): RecordEvent[] {
      const combat = combatOf(subject);
      if (!combat) return [];
      const inRange = (e: Stored) => since === "lastTurn" ? e.seq > (turnEnded.get(subject) ?? 0)
        : e.round > since.round || (e.round === since.round && e.turn >= since.turn);
      return events.filter(e => e.subject === subject && e.combat === combat.id && (!wanted || wanted.includes(e.kind)) && inRange(e))
        .map(({ seq: _seq, combat: _combat, subject: _subject, ...event }) => ({ ...event, source: visible(event.source) }));
    },
    knowledge({ subject, viewer }: KnowledgeQuery): Knowledge | undefined {
      const actor = actorOf(subject);
      const name = kindName(actor);
      const kind = name ? kinds[name] : undefined;
      if (!kind) return undefined;
      const hits = viewer.isGM || api.reveals({ subject: "hitResult", user: viewer, target: actor });
      // A range kept from before narrowAC restarted contradicted ones: not shown
      const contradicted = Number.isFinite(kind.atLeast) && Number.isFinite(kind.atMost) && kind.atLeast! > kind.atMost!;
      const ac = hits && !contradicted && (kind.atLeast !== undefined || kind.atMost !== undefined)
        ? { ...(Number.isFinite(kind.atLeast) ? { atLeast: kind.atLeast } : {}), ...(Number.isFinite(kind.atMost) ? { atMost: kind.atMost } : {}) } : undefined;
      return {
        name: kind.name,
        ...(ac ? { ac } : {}),
        saves: Object.entries(kind.saves).map(([ability, s]) => ({ ability, ...s })),
        ...(viewer.isGM || api.reveals({ subject: "resistances", user: viewer, target: actor })
          ? { resists: [...kind.resists], immune: [...kind.immune], vulnerable: [...kind.vulnerable] }
          : { resists: [], immune: [], vulnerable: [] }),
        uses: [...kind.uses]
      };
    }
  };

  api.services.register("combatRecord", MODULE_ID, provider, { label: "Encounter Chronicle", priority: 10 });
  Hooks.on("midi-qol.cue", onCue);
  Hooks.on("midi-qol.cueReceived", onCue);
  Hooks.on("createActiveEffect", (effect: ActiveEffect.Implementation) => onEffect(effect, "effectGained"));
  Hooks.on("deleteActiveEffect", (effect: ActiveEffect.Implementation) => onEffect(effect, "effectEnded"));
  Hooks.on("combatTurnChange", (combat: Combat.Implementation, prior: { combatantId?: string | null }) => {
    const token = prior?.combatantId ? combat.combatants.get(prior.combatantId)?.token : undefined;
    if (token?.uuid) turnEnded.set(token.uuid, seq);
  });
  Hooks.on("deleteCombat", (combat: Combat.Implementation) => {
    for (let i = events.length - 1; i >= 0; i--) if (events[i].combat === combat.id) events.splice(i, 1);
    for (const c of combat.combatants) if (c.token?.uuid) turnEnded.delete(c.token.uuid);
  });
}

/** The stored knowledge is keyed by a slug of the kind's name (a name may hold dots); in memory by the name */
const slug = (name: string) => name.slugify({ strict: true }) || "kind";
const byName = (stored: Record<string, KindRecord> | undefined) => Object.fromEntries(Object.values(stored ?? {}).map(k => [k.name, foundry.utils.deepClone(k)]));
/** What was last written, per slug: only kinds that differ are written again */
const written = new Map<string, string>();

async function knowledgeDoc(create: boolean): Promise<JournalEntry.Implementation | null> {
  const p = create ? await ensurePack() : pack();
  if (!p) return null;
  const doc = p.index.has(KNOWLEDGE_ID) ? await p.getDocument(KNOWLEDGE_ID) : null;
  if (doc || !create) return doc ?? null;
  return (await JournalEntry.create({ _id: KNOWLEDGE_ID, name: game.i18n.localize("EC.record.knowledgeEntry"), flags: { [MODULE_ID]: { knowledge: {} } } }, { pack: p.collection, keepId: true })) ?? null;
}

/** The stored knowledge, by name; the first time (no entry yet) the active GM adopts what the old settings held */
async function loadKnowledge(): Promise<Record<string, KindRecord>> {
  const doc = await knowledgeDoc(false);
  if (doc) {
    const stored = doc.getFlag(MODULE_ID, "knowledge") ?? {};
    for (const [key, kind] of Object.entries(stored)) written.set(key, JSON.stringify(kind));
    return byName(stored);
  }
  if (!game.users?.activeGM?.isSelf) return {};
  const adopted = oldKnowledge();
  await saveKnowledge(adopted);
  return adopted;
}

/** Write the kinds that changed since the last write (GM only) */
async function saveKnowledge(kinds: Record<string, KindRecord>): Promise<void> {
  const changed: Record<string, KindRecord> = {};
  for (const kind of Object.values(kinds)) {
    const key = slug(kind.name), json = JSON.stringify(kind);
    if (written.get(key) !== json) { changed[key] = kind; written.set(key, json); }
  }
  const doc = await knowledgeDoc(true);
  if (doc && Object.keys(changed).length) await doc.update({ flags: { [MODULE_ID]: { knowledge: changed } } });
}

/** The knowledge an old world setting holds (raw: neither is registered any more) */
function oldKnowledge(): Record<string, KindRecord> {
  const world = game.settings.storage.get("world") as unknown as { getSetting(key: string): { value?: unknown } | undefined } | undefined;
  for (const key of OLD_SETTINGS) {
    let stored: unknown = world?.getSetting(key)?.value;
    if (typeof stored === "string") { try { stored = JSON.parse(stored); } catch { stored = undefined; } }
    if (stored && typeof stored === "object" && Object.keys(stored).length) return byName(stored as Record<string, KindRecord>);
  }
  return {};
}
