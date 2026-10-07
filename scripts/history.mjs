// Persistent encounter history — one JournalEntry per encounter in a world compendium, the record in
// its flags. A compendium's documents are fetched only when asked for, unlike world settings and
// world documents, which every client receives on load. Holds the last N records; the oldest are
// deleted as new ones arrive. Only GMs write; players with observer access can read.

import { MODULE_ID, settings } from "./settings.mjs";

const PACK_LABEL = "Encounter Chronicle History";

let cache = null;   // records oldest-first, or null when not loaded
let pageRenderer = null;

/** Set by the aggregator: record -> HTML for the entry's readable page (avoids a circular import). */
export function setPageRenderer(fn) { pageRenderer = fn; }

async function pageData(record) {
  const content = pageRenderer ? await pageRenderer(record).catch(err => { console.error(`${MODULE_ID} | history page render failed`, err); return ""; }) : "";
  return { name: entryName(record), type: "text", text: { content } };
}

function pack() {
  const id = game.settings.get(MODULE_ID, "historyPack");
  return (id && game.packs.get(id)) || null;
}

/** The history compendium, created on first use (GM only). */
async function ensurePack() {
  const existing = pack();
  if (existing || !game.user?.isGM) return existing;
  const created = await foundry.documents.collections.CompendiumCollection.createCompendium({ label: PACK_LABEL, type: "JournalEntry" });
  await created.configure({ ownership: { PLAYER: "OBSERVER", TRUSTED: "OBSERVER", ASSISTANT: "OWNER" } });
  await game.settings.set(MODULE_ID, "historyPack", created.collection);
  return created;
}

const recordOf = (doc) => doc.getFlag(MODULE_ID, "record");

/** All stored records, oldest-first. Clones, so callers can't mutate the cache. */
export async function getHistory() {
  if (!cache) {
    const p = pack();
    const docs = p ? await p.getDocuments() : [];
    cache = docs.map(recordOf).filter(Boolean).sort((a, b) => (a.timestamp ?? 0) - (b.timestamp ?? 0));
  }
  return foundry.utils.deepClone(cache);
}

export async function getEntry(id) {
  return (await getHistory()).find(e => e.id === id) ?? null;
}

const entryName = (record) => {
  const when = record.timestamp ? new Date(record.timestamp).toLocaleString() : "";
  return `${record.sceneName || game.i18n.localize("EC.recap.encounter")}${when ? ` — ${when}` : ""}`;
};

/** Append a record and trim to the configured cap (GM only). */
export async function pushEncounter(record) {
  if (!game.user?.isGM) return;
  const p = await ensurePack();
  await JournalEntry.create({ _id: record.id, name: entryName(record), pages: [await pageData(record)], flags: { [MODULE_ID]: { record } } }, { pack: p.collection, keepId: true });
  const max = Math.max(1, Number(settings.historySize) || 50);
  const all = await getHistory();
  if (all.length > max) await JournalEntry.deleteDocuments(all.slice(0, all.length - max).map(r => r.id), { pack: p.collection });
}

/** Merge a patch into a stored record (e.g. attach a generated narrative). */
export async function updateEntry(id, patch) {
  if (!game.user?.isGM) return;
  const doc = await pack()?.getDocument(id);
  if (!doc) return;
  const record = { ...recordOf(doc), ...patch };
  await doc.update({ [`flags.${MODULE_ID}.record`]: record });
  const page = doc.pages.contents[0];
  if (page) await page.update({ "text.content": (await pageData(record)).text.content });
  else await doc.createEmbeddedDocuments("JournalEntryPage", [await pageData(record)]);
}

export async function removeEntry(id) {
  if (!game.user?.isGM) return;
  const p = pack();
  if (p?.index.has(id)) await JournalEntry.deleteDocuments([id], { pack: p.collection });
}

export async function clearHistory() {
  if (!game.user?.isGM) return;
  const p = pack();
  if (p) await JournalEntry.deleteDocuments([...p.index.keys()], { pack: p.collection });
}

// Any change to the history compendium, on any client, invalidates the cache.
for (const hook of ["createJournalEntry", "updateJournalEntry", "deleteJournalEntry"]) {
  Hooks.on(hook, (doc) => { if (doc.pack && doc.pack === pack()?.collection) cache = null; });
}
