// Whether a text is in the stored form of its references already (planning/core.md, the write profile, item 4), known from the occurrences its parse found and without a parse of its own. Kept apart from `linkConvert.ts`, whose text
// is part of the recorded migration steps (`shell/migrate/steps.ts`): this changes no conversion, it only says when none is needed.
const ID_PREFIX = 'aperas://id/';

/** A stored reference `[label](aperas://id/<ID>)` read at an offset: a label with no bracket, escape, backtick, angle bracket, emphasis mark, ampersand or bar, and no space at either end, so that the label as typed is the text between the brackets. */
const STORED_LINK_RE = /\[([^\s\[\]\\`<>*_~&|](?:[^\[\]\\`<>*_~&|]*[^\s\[\]\\`<>*_~&|])?)\]\(aperas:\/\/id\/([A-Za-z]+:[0-9A-Za-z]+)\)/y;

/**
 * Whether `text` is in the stored form already, from the link occurrences its parse found (`occurrences`, with the offsets in the text): every `aperas://id/` the text holds is one of those occurrences, and each of them is written
 * `[label](aperas://id/<ID>)` with a plain label, so that `convertLinks` would give the text back as it is and leave nothing as written. A text that is not sure to be so (an autolink, an id as plain text, a legacy code, a label with markup,
 * an occurrence of another form) answers `false`, and goes through `convertLinks`.
 */
export function isStoredForm(text: string, occurrences: ReadonlyArray<{ code: string; position: number }> | undefined): boolean {
  if (occurrences === undefined || occurrences.length === 0 || text.includes('[[')) return false;
  let ids = 0;
  for (let at = text.indexOf(ID_PREFIX); at !== -1; at = text.indexOf(ID_PREFIX, at + 1)) ids++;
  if (ids !== occurrences.length) return false;
  for (const occurrence of occurrences) {
    if (!occurrence.code.startsWith(ID_PREFIX) || !Number.isInteger(occurrence.position) || occurrence.position < 0) return false;
    STORED_LINK_RE.lastIndex = occurrence.position;
    const match = STORED_LINK_RE.exec(text);
    if (match === null || match[2] !== occurrence.code.slice(ID_PREFIX.length)) return false;
  }
  return true;
}
