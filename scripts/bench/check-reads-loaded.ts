// This module loads after the `bunfig.toml` preloads. The runner loads each test file
// even when `-t` selects none of its tests. In `beforeEach`, `Bun.main` names the active
// test file. Record each file separately so one match cannot hide a file with no matching tests.
import { plugin } from 'bun';
import { afterAll, beforeEach } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';

/**
 * Record what this process uses: the content of each module as it loads, and each registered
 * test that the registry check finds. A saved file can change before the process ends, so the
 * runner cannot learn this from the file. Modules that load before this one are not recorded.
 */
function recordSources() {
  const sources: Record<string, string> = {};
  plugin({
    name: 'check-reads-sources',
    setup(build) {
      const filter = /^(?!.*[\\/]node_modules[\\/]).*\.[cm]?[jt]sx?$/;
      build.onLoad({ filter }, ({ path, loader }) => {
        const bytes = readFileSync(path);
        // The same fingerprints as in `check-reads-run.ts`.
        sources[path] = Bun.hash(bytes).toString(36);
        return { contents: bytes.toString(), loader };
      });
    },
  });
  Object.assign(globalThis, { checkReadsFound: (path: string) => (sources[path] = 'present') });
  return sources;
}

const out = process.env.CHECK_READS_LOADED;
if (out) {
  const sources = process.env.CHECK_READS_SOURCES ? recordSources() : undefined;
  const ran = new Set<string>();
  beforeEach(() => {
    ran.add(Bun.main);
  });
  afterAll(() => {
    const loaded = process.env.CHECK_READS_WATCH ? Object.keys(require.cache) : [];
    writeFileSync(out, JSON.stringify({ ran: [...ran], loaded, sources }));
  });
}
