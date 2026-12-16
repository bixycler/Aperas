/**
 * `kg:check-links` — standing link integrity checking sweep (`issues/linking.md` Shared Fix Direction)
 * Compares live block text against stored `.links` in the store.
 */

import { ensureServiceRunning, request } from './service/serviceClient';
import { wantsHelp, printHelp } from './kgHelp';
import { checkLinksOutput, printLines } from './service/cliLines';
import type { LinkIntegrityReport, RepairLinkIntegrityResult } from '@aperas/core/shell/linkIntegrity';

export async function main(): Promise<void> {
  const rawArgs = process.argv.slice(2);
  if (wantsHelp(rawArgs)) {
    printHelp({
      description: 'Run a drift-style link integrity check comparing live block text against stored .links in the store, and listing stored links whose target names no node.',
      usage: 'aperas check-links [--repair|--fix] [--verbose] [--json] [--reload] [--full]',
      flags: [
        { name: '--repair, --fix', description: 'Automatically re-resolve and flush missing links for affected artifacts. Never changes a stored link whose target names no node.' },
        { name: '--verbose', description: 'Print full discrepancy details per node.' },
        { name: '--json', description: 'Output result as JSON.' },
        { name: '--full', description: 'Ignore the stored link status and sweep every graph, as a start with no status file does; the report is the same as the status gives.' },
        { name: '--reload', description: 'Reload the store from disk first before running the check.' },
      ],
    });
    return;
  }

  const repair = rawArgs.includes('--repair') || rawArgs.includes('--fix');
  const verbose = rawArgs.includes('--verbose');
  const asJson = rawArgs.includes('--json');
  const reload = rawArgs.includes('--reload');
  const full = rawArgs.includes('--full');

  await ensureServiceRunning();

  // A repair flushes unconditionally, not gated behind its own flag: the help text above promises "re-resolve and flush", and a one-shot corrective sweep should be flushable in the same call.
  const req = repair ? { op: 'checkLinks' as const, repair: true, reload, flush: true, full } : { op: 'checkLinks' as const, repair: false, reload, flush: false, full };
  const result = await request<LinkIntegrityReport | RepairLinkIntegrityResult>(req);
  printLines(checkLinksOutput(repair, result, { json: asJson, verbose }));
}

if (process.argv[1]?.endsWith('kgCheckLinks.ts')) {
  main().catch((err) => {
    console.error('[ApeironNgn check-links] Failed:', err.message || err);
    process.exit(1);
  });
}
