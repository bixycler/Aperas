// Preload for the scratch service only: NODE_OPTIONS="--require <this>"; writes memory samples to $PROBE_OUT every 1 s while the process is the service.
if ((process.argv.includes('--__service') || /service[\\/]service\.ts$/.test(process.argv[1] || '')) && process.env.PROBE_OUT) { // the built copy (--__service) or the source (service.ts under tsx)
  const fs = require('fs'); const v8 = require('v8');
  const limit = Math.round(v8.getHeapStatistics().heap_size_limit / 1048576);
  fs.appendFileSync(process.env.PROBE_OUT, JSON.stringify({ t: Date.now(), start: true, heapLimitMb: limit, argv: process.execArgv }) + '\n');
  setInterval(() => { const m = process.memoryUsage(); const h = v8.getHeapStatistics();
    fs.appendFileSync(process.env.PROBE_OUT, JSON.stringify({ t: Date.now(), rss: Math.round(m.rss / 1048576), heapUsed: Math.round(m.heapUsed / 1048576), heapTotal: Math.round(m.heapTotal / 1048576), ext: Math.round(m.external / 1048576), ab: Math.round(m.arrayBuffers / 1048576), peakMalloc: Math.round(h.peak_malloced_memory / 1048576) }) + '\n'); }, 1000).unref();
}
