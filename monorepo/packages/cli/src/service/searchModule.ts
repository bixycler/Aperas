// The search module: the one place that the text, vector and hybrid index will grow in. The service imports it dynamically, and only when the setting is not `off`, so a service started with `off` never evaluates this file.
// For now it only sets the flag that `searchAnswer` reports.
import { SEARCH_MODULE_FLAG } from './searchAnswer';

(globalThis as Record<symbol, unknown>)[SEARCH_MODULE_FLAG] = true;
export {};
