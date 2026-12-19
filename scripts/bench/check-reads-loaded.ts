// Loaded after the bunfig.toml preloads in each check process. Bun loads a file even
// when -t selects none of its tests. In a beforeEach hook Bun.main names the running
// test file, so a match in another file cannot stand in for that file.
import { afterAll, beforeEach } from 'bun:test';
import { writeFileSync } from 'node:fs';

const out = process.env.CHECK_READS_LOADED;
if (out) {
  const ran = new Set<string>();
  beforeEach(() => {
    ran.add(Bun.main);
  });
  afterAll(() => {
    const loaded = process.env.CHECK_READS_WATCH ? Object.keys(require.cache) : [];
    writeFileSync(out, JSON.stringify({ ran: [...ran], loaded }));
  });
}
