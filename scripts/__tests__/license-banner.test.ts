// The EigenPal Pro License header goes on every script in `dist/`, except a chunk of third-party
// data, such as a hyphenation pattern module, which keeps only its own license notice.
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { addLicenseHeaders, THIRD_PARTY_MARKER } from '../license-banner.mjs';

test('third-party data chunks get no Pro header, other scripts get one', async () => {
  const root = mkdtempSync(join(tmpdir(), 'license-banner-'));
  try {
    mkdirSync(join(root, 'dist'));
    writeFileSync(
      join(root, 'license-header.txt'),
      'Copyright (c) 2026 Eigenpal, Inc. All rights reserved.\n' +
        'Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.\n'
    );
    writeFileSync(join(root, 'dist', 'index.js'), 'export const a = 1;\n');
    const data = `var e={patterns:"a1b"};export{e as default};\n/*! MIT. ${THIRD_PARTY_MARKER} */\n`;
    writeFileSync(join(root, 'dist', 'de-ABC.js'), data);
    await addLicenseHeaders(pathToFileURL(join(root, 'tsup.config.ts')).href)();
    expect(readFileSync(join(root, 'dist', 'index.js'), 'utf8')).toContain('Eigenpal, Inc.');
    expect(readFileSync(join(root, 'dist', 'de-ABC.js'), 'utf8')).toBe(data);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
