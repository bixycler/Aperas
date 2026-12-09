"""The path of an artifact or a folder in a mirror, from its documents (Python 3, standard library only).

A document of the older form stores its `path`; one of the new form stores none, and its path is derived from the parent chain: a folder marked `root` is `.`, and any other artifact or folder is
its parent's path with its own title after it (the title of an artifact is its file name; a child of the root has just its title). `paths_of` gives the stored path where there is one and
the derived path otherwise, so that a snapshot made by either form is read the same way. A document whose chain does not reach a root has no entry.
"""


def paths_of(docs):
    """-> {id: path} for the artifacts and folders in `docs` (a list of documents, or an iterable of documents of several files)."""
    by_id = {d["@id"]: d for d in docs}
    out = {}

    def path_of(i, seen=()):
        if i in out:
            return out[i]
        d = by_id.get(i)
        if d is None or d.get("@type") not in ("ArtifactNode", "FolderNode") or i in seen:
            return None
        if isinstance(d.get("path"), str):
            out[i] = d["path"]
        elif d.get("root") is True:
            out[i] = "."
        else:
            above = path_of(d.get("parent"), seen + (i,)) if d.get("parent") else None
            if above is None or not isinstance(d.get("title"), str):
                return None
            out[i] = d["title"] if above == "." else above + "/" + d["title"]
        return out[i]

    for i in by_id:
        path_of(i)
    return out
