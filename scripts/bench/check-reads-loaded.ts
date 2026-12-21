// This module loads after the `bunfig.toml` preloads. The runner loads each test file
// even when `-t` selects none of its tests. In `beforeEach`, `Bun.main` names the active
// test file. Record each file separately so one match cannot hide a file with no matching tests.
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
