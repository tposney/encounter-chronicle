// The campaign chronicle journal: recap and narrative pages are appended to one journal entry,
// named by the journalName setting and created on demand. GM-only (document creation).

import { settings } from "./settings.js";

/** Append a page to the chronicle journal. Returns the page uuid, or null if nothing was written. */
export async function appendChronicleJournalPage(title: string, html: string): Promise<string | null> {
  const name = settings.journalName || "Campaign Chronicle";
  let entry = game.journal?.getName(name);
  if (!entry) entry = await JournalEntry.create({ name });
  if (!entry) return null;
  const [page] = await entry.createEmbeddedDocuments("JournalEntryPage", [{
    name: title, type: "text",
    text: { content: html, format: CONST.JOURNAL_ENTRY_PAGE_FORMATS.HTML }
  }]);
  return page?.uuid ?? null;
}
