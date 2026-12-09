// The id a link's destination names, for the webapp's inline links (design/linking.md: What the agents write and read).
// Two forms carry one: the stored form `aperas://id/<ID>`, and a `#id/<ID>` fragment (a link in a file as projected, `../design/a.md#id/<ID>`).
// A destination that names no id (a bare path, a `#<slug-path>`) gives null and renders inert.

const KIND = '(?:BlockNode|ArtifactNode|FolderNode)';
const STORED_RE = new RegExp(`^aperas://id/(${KIND}:[A-Za-z0-9]+)$`);
const FRAGMENT_RE = new RegExp(`#(?:.*/)?id/(${KIND}:[A-Za-z0-9]+)`);

export function linkTargetId(url: string): string | null {
  const stored = STORED_RE.exec(url);
  if (stored) return stored[1];
  const fragment = FRAGMENT_RE.exec(url);
  return fragment ? fragment[1] : null;
}
