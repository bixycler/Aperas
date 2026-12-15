/**
 * The `settings` operation of the HTTP API v1 (design/packaging.md, "The interface of v1", Settings): `POST /v1/projects/<projectId>/settings`, one operation that reads and changes the options of the project,
 * answered by the handler itself (`httpApi.ts`) because the CLI has no verb for it. An empty body reads every key with its value, its source (`api`, `environment`, `config` or `default`) and whether it can be set.
 * `{set: {key: value}, unset: [keys]}` changes values: each is checked by the reader the config uses (`settingProblem`, `graphConfig.ts`), all are checked before one is written, and the file
 * `aperas.settings.json` is written once, atomically. A change applies at the next start or `reload`, and the answer says so with `applied: false, takesEffect: "start or reload"`. A secret is never returned.
 */
import { dirname } from 'node:path';
import {
  DEFAULT_THREAD_SIZE_CAP, EMBEDDING_REFUSAL, SETTABLE_KEYS, isReadableSettableKey, resolveProjectConfig, resolveServiceSettings, settingProblem, writeApiSettings,
  type ReadableSettableKey, type SettingSource,
} from '@aperas/core/graphConfig';
import { ApiError } from './httpApi';

/** One key of the answer. A secret has no `value` and says only whether it is set. */
export interface SettingEntry {
  value?: unknown;
  via: SettingSource<unknown>['via'];
  /** The variable, the file or the built-in default the value came from. */
  source: string;
  /** Whether the API can set it. */
  settable: boolean;
  secret?: true;
  isSet?: boolean;
  note?: string;
}

export interface SettingsResult {
  settings: Record<string, SettingEntry>;
  /** What a reader passed over, naming the file (a damaged `aperas.settings.json`); absent when nothing was. */
  warnings?: string[];
  /** The keys a change set and unset; present when the request was a change. */
  changed?: { set: string[]; unset: string[] };
  /** Present with `changed`: the running service holds the values it started with (or last reloaded) until a restart or `reload`. */
  applied?: false;
  takesEffect?: 'start or reload';
}

const SETTABLE: ReadonlySet<string> = new Set(SETTABLE_KEYS);

/** Every key of the project's options as the service resolves them now, in the order the design lists them. */
export function readSettings(configPath: string): Record<string, SettingEntry> {
  const dir = dirname(configPath);
  const s = resolveServiceSettings(dir);
  const entry = (setting: SettingSource<unknown>, settable: boolean): SettingEntry => ({ value: setting.value, via: setting.via, source: setting.source, settable });
  const config = resolveProjectConfig(dir);
  return {
    search: entry(s.search, true),
    embedding: { value: null, via: 'default', source: 'no reader of the value exists yet', settable: true, note: 'listed as settable; a set is refused until a reader exists' },
    perfLog: entry(s.perfLog, true),
    tombstoneGraceSeconds: entry(s.tombstoneGraceSeconds, true),
    httpPort: entry(s.httpPort, false),
    httpBind: entry(s.httpBind, false),
    httpSecret: { via: s.httpSecret.via, source: s.httpSecret.source, settable: false, secret: true, isSet: s.httpSecret.value !== undefined },
    httpBodyLimitMb: entry(s.httpBodyLimitMb, false),
    httpBodyWaitSeconds: entry(s.httpBodyWaitSeconds, false),
    httpQueueWaitSeconds: entry(s.httpQueueWaitSeconds, false),
    heapMb: entry(s.heapMb, false),
    runtimeDir: entry(s.runtimeDir, false),
    threadSizeCap: config.threadSizeCap !== undefined
      ? { value: config.threadSizeCap, via: 'config', source: config.configPath, settable: false }
      : { value: DEFAULT_THREAD_SIZE_CAP, via: 'default', source: `the built-in ${DEFAULT_THREAD_SIZE_CAP}`, settable: false },
  };
}

/** `{warnings}` when the file of the API is damaged and was passed over, else nothing. */
function warningsOf(configPath: string): { warnings?: string[] } {
  const { warnings } = resolveServiceSettings(dirname(configPath));
  return warnings.length === 0 ? {} : { warnings };
}

/** The `{set, unset}` of a body, or a 400 that says what is wrong with it. */
function changeOf(body: Record<string, unknown>): { set: Record<string, unknown>; unset: string[] } {
  for (const key of Object.keys(body)) if (key !== 'set' && key !== 'unset') throw new ApiError(400, 'bad_request', `settings has no field "${key}"; its fields are "set" and "unset".`);
  const set = body.set ?? {};
  if (typeof set !== 'object' || set === null || Array.isArray(set)) throw new ApiError(400, 'bad_request', 'The field "set" of settings must be an object of key and value.');
  const unset = body.unset ?? [];
  if (!Array.isArray(unset) || !unset.every((k) => typeof k === 'string')) throw new ApiError(400, 'bad_request', 'The field "unset" of settings must be a list of keys.');
  return { set: set as Record<string, unknown>, unset: unset as string[] };
}

/** Reads the settings (an empty body or no change), or changes them: every key and value is checked first, so that a refused request writes nothing. */
export function settingsRequest(configPath: string, body: Record<string, unknown>): SettingsResult {
  const { set, unset } = changeOf(body);
  const setKeys = Object.keys(set);
  if (setKeys.length === 0 && unset.length === 0) return { settings: readSettings(configPath), ...warningsOf(configPath) };
  const allowed = SETTABLE_KEYS.map((k) => `"${k}"`).join(', ');
  const check = (key: string): void => {
    if (!SETTABLE.has(key)) {
      const known = Object.keys(readSettings(configPath));
      throw new ApiError(400, 'bad_request', known.includes(key)
        ? `The setting "${key}" is config-only: it is set in aperas.config.json and not through the API. The settable keys are ${allowed}.`
        : `There is no setting "${key}". The settable keys are ${allowed}.`);
    }
  };
  for (const key of [...setKeys, ...unset]) check(key);
  for (const key of unset) if (key in set) throw new ApiError(400, 'bad_request', `The key "${key}" is both set and unset in one request.`);
  const values: Partial<Record<ReadableSettableKey, unknown>> = {};
  for (const key of setKeys) {
    if (!isReadableSettableKey(key)) throw new ApiError(422, 'refused', EMBEDDING_REFUSAL);
    const problem = settingProblem(key, set[key]);
    if (problem !== undefined) throw new ApiError(400, 'bad_request', `"${key}" ${problem}.`);
    values[key] = set[key];
  }
  writeApiSettings(configPath, values, unset.filter(isReadableSettableKey));
  return { settings: readSettings(configPath), ...warningsOf(configPath), changed: { set: setKeys, unset }, applied: false, takesEffect: 'start or reload' };
}
