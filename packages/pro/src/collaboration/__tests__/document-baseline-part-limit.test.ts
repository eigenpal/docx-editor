/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A seed document is read with the room's shared-state part and relationship limits, so a
// document over them is refused while it is read, before any part is refreshed or normalized.

import { describe, expect, test } from 'bun:test';
import { manyHeadersPackage } from '../../../../core/src/store/__tests__/many-headers-package.fixture.ts';
import { readOoxmlPackage } from '@docx-editor.dev/core/store';
import { openBaselinePackage } from '../document-bootstrap.ts';
import { DEFAULT_DOCUMENT_LIMITS } from '../document/limits.ts';
import { createCollaborationState } from '../server-document.ts';
import { CollaborationSchemaError } from '../errors.ts';

function seedCode(run: () => unknown): string | null {
  try {
    run();
    return null;
  } catch (error) {
    if (error instanceof CollaborationSchemaError) return error.code;
    throw error;
  }
}

describe('seed document part count', () => {
  // The main document part and two relationships parts come with the headers.
  const AT_LIMIT = DEFAULT_DOCUMENT_LIMITS.maxParts - 3;

  test('a seed at the shared-state part limit reads', () => {
    expect(openBaselinePackage(manyHeadersPackage(AT_LIMIT)).parts.size).toBe(
      DEFAULT_DOCUMENT_LIMITS.maxParts
    );
  });

  test('a seed over the part limit is refused with too-many-parts while it is read', () => {
    const bytes = manyHeadersPackage(AT_LIMIT + 1);
    // The editor's own reader opens it: the document opens without collaboration.
    expect(readOoxmlPackage(bytes).ok).toBe(true);
    expect(seedCode(() => openBaselinePackage(bytes))).toBe('too-many-parts');
  });

  test('a seed over the relationship limit is refused with too-many-relationships', () => {
    const bytes = manyHeadersPackage(1, DEFAULT_DOCUMENT_LIMITS.maxRelationships);
    expect(readOoxmlPackage(bytes).ok).toBe(true);
    expect(seedCode(() => openBaselinePackage(bytes))).toBe('too-many-relationships');
  });

  test('createCollaborationState reports the same code', async () => {
    const bytes = manyHeadersPackage(AT_LIMIT + 1);
    await expect(createCollaborationState(bytes, { documentId: 'parts' })).rejects.toMatchObject({
      code: 'too-many-parts',
    });
    const state = await createCollaborationState(manyHeadersPackage(40), { documentId: 'ok' });
    expect(state.byteLength).toBeGreaterThan(0);
  });

  test('a seed with thousands of parts is refused quickly', () => {
    const bytes = manyHeadersPackage(9_000);
    const started = performance.now();
    expect(seedCode(() => openBaselinePackage(bytes))).toBe('too-many-parts');
    // The read stops at the 513th part; no refresh or normalization of 9,000 parts runs.
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});
