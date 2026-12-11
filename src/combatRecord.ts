import { MODULE_ID } from "./settings.js";
import { field, str } from "./util.js";
import type { MidiCue, MidiServicesApi, RecordEvent, EventsQuery, CombatRecordProvider } from "./types.js";

/*
 * Combat record: Encounter Chronicle as midi-next's combatRecord provider, for the hub's "since my last turn". Ported
 * from midi's own recorder (midi-qol plugins/combatRecorder.ts, which midi keeps as a fallback at a lower priority); it
 * uses only midi's public API (services, reveals, tokenFor), midi's hooks and Foundry's.
 *
 * Records the events of the current combats, in memory on every client (each sees every cue: `midi-qol.cue` where the
 * use runs, `midi-qol.cueReceived` elsewhere), from the cues' per-target outcomes and effects created and deleted; a
 * token's turn ending marks "since my last turn". Answers are for the asking user: an unseen creature is "someone
 * unseen". What is known about creatures is midi's own (its creature knowledge); this module's old store, the history
 * compendium's "Creature knowledge" entry, is no longer written or read.
 */

/** midi's economy markers: not effects a creature gains */
const MARKERS = new Set(["dnd5ereaction000", "dnd5ebonusaction", "dnd5eturn0000000"]);

interface Stored extends RecordEvent { seq: number, combat: string, subject: string }

export function registerCombatRecord(api: MidiServicesApi) {
  let seq = 0;
  const events: Stored[] = [];
  const turnEnded = new Map<string, number>();
  const seen = new Set<string>();

  const combatOf = (tokenUuid: string | undefined) => tokenUuid
    ? game.combats?.find(c => c.started && c.combatants.some(x => x.token?.uuid === tokenUuid)) ?? undefined : undefined;
  const nameOf = (uuid: string | undefined) => str(field(uuid ? fromUuidSync(uuid, { strict: false }) : null, "name"));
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
    const attack = cue.cue.startsWith("attack.") && cue.cue !== "attack.roll" && once("attack");
    // A use's saves once (its save.failed and save.succeeded cues carry every target), an automation's save in it apart
    const saves = cue.cue.startsWith("save.") && once(cue.part ? `saves:${cue.part}` : "saves");
    const damage = (cue.cue === "damage.applied" || cue.cue === "heal.applied") && once(cue.cue);
    for (const outcome of (attack || saves || damage) ? cue.outcomes : []) {
      const combat = combatOf(outcome.target);
      if (!combat) continue;
      if (attack && outcome.attack) {
        const a = outcome.attack;
        push(outcome.target, { kind: "attacked", source, item, outcome: a.critical ? "critical" : a.hit ? "hit" : "miss" }, combat);
      }
      if (saves && outcome.save) push(outcome.target, { kind: "saved", source, item, outcome: outcome.save.success ? "success" : "failure" }, combat);
      if (damage && outcome.damage) {
        const d = outcome.damage;
        // Hit points this viewer may not learn are left out of their cue (hpState): no event for them
        const amount = d.hp === undefined ? 0 : d.hp + (d.temp ?? 0);
        const top = Object.entries(d.applied).sort((x, y) => y[1] - x[1])[0]?.[0];
        if (amount > 0) push(outcome.target, { kind: "damaged", source, item, amount, damageType: top }, combat);
        if ((d.healed ?? 0) > 0) push(outcome.target, { kind: "healed", source, item, amount: d.healed }, combat);
      }
    }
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
