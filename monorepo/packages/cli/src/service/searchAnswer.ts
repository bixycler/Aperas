// What the `search` operation answers while no index exists (the search option, planning/packaging.md "Search option"). This file holds the answer's shape and the flag of the search module and imports
// nothing else, so the always-loaded code can read both without loading a search module.
import type { SearchMode } from '@aperas/core/graphConfig';

/** The key of the flag that `searchModule.ts` sets when it evaluates: the answer reports it, and a service started with `off` must report false. */
export const SEARCH_MODULE_FLAG = Symbol.for('aperas.searchModuleLoaded');

export const searchModuleLoaded = (): boolean => (globalThis as Record<symbol, unknown>)[SEARCH_MODULE_FLAG] === true;

/** The answer of `search`: the setting the running service holds, whether any index exists, and a marked-up field (`notBuilt`) that says why `hits` is empty. */
export interface SearchAnswer {
  /** The value the running service holds. */
  search: SearchMode;
  /** Whether an index is built; false until a later step adds one. */
  indexBuilt: boolean;
  /** Whether the search module has been evaluated in this process; false with `off`. */
  moduleLoaded: boolean;
  /** Always empty while no index exists. */
  hits: never[];
  /** Why there is nothing to answer. */
  notBuilt: string;
}

export function searchAnswer(search: SearchMode): SearchAnswer {
  return {
    search,
    indexBuilt: false,
    moduleLoaded: searchModuleLoaded(),
    hits: [],
    notBuilt: search === 'off' ? 'search is off in this project; no index is built (set "search" to text, vector or hybrid)' : `search is ${search}, but no index is built yet`,
  };
}
