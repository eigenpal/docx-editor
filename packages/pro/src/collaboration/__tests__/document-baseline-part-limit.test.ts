/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A seed document with many header parts reads within the package reader's default limits,
// and the shared-state part limit still decides whether a room can hold it.

import { describe, expect, test } from 'bun:test';
import * as Y from 'yjs';
import { manyHeadersPackage } from '../../../../core/src/store/__tests__/many-headers-package.fixture.ts';
import { openBaselinePackage } from '../document-bootstrap.ts';
import { DEFAULT_DOCUMENT_LIMITS } from '../document/limits.ts';
import { DocumentRegistry, seedPackage } from '../document/index.ts';

describe('seed document part count', () => {
  test('the baseline reader admits 510 header parts', () => {
    expect(openBaselinePackage(manyHeadersPackage(510)).parts.size).toBe(513);
  });

  test('the shared-state part limit refuses a package over it with too-many-parts', async () => {
    const pkg = openBaselinePackage(manyHeadersPackage(DEFAULT_DOCUMENT_LIMITS.maxParts));
    const seeded = await seedPackage(new DocumentRegistry(new Y.Doc()), pkg);
    expect(seeded).toEqual({ ok: false, code: 'too-many-parts' });
  });

  test('a package within the shared-state part limit seeds', async () => {
    const pkg = openBaselinePackage(manyHeadersPackage(40));
    const seeded = await seedPackage(new DocumentRegistry(new Y.Doc()), pkg);
    expect(seeded.ok).toBe(true);
  });
});
