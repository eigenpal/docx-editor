// The `landing` read of a fragment paste: a removal and a paste elsewhere as one transaction.

import { describe, expect, test } from 'bun:test';
import { extractFragmentPackage } from '../store/clipboard-fragment-extract.ts';
import { paragraphTextOf } from '../store/paragraph-model-text.ts';
import type { TreePackageStore } from '../store/tree-package-store.ts';
import {
  bodyOf,
  buildPackage,
  fullBodyCoverage,
  openStore,
  paragraphIdsUnder,
} from './clipboard-fragment-fixtures.ts';

const paragraph = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;

function fragmentOf(text: string) {
  const source = buildPackage(paragraph(text));
  const extracted = extractFragmentPackage(source, {
    ...fullBodyCoverage(source),
    lastMarkCovered: false,
  });
  if (!extracted.ok) throw new Error('extract failed');
  return extracted.bytes;
}

function texts(store: TreePackageStore): string[] {
  const part = store.currentPackage().parts.get(store.currentPackage().mainDocumentPart)!;
  return paragraphIdsUnder(bodyOf(part)).map((id) => paragraphTextOf(part, id) ?? '');
}

describe('fragment paste landing', () => {
  test('lands where the story after the prior ops says, as one undo step', () => {
    const store = openStore(buildPackage(paragraph('one') + paragraph('two') + paragraph('three')));
    const part = store.currentPackage().parts.get(store.currentPackage().mainDocumentPart)!;
    const [first, second, third] = paragraphIdsUnder(bodyOf(part));
    const revision = store.packageRevision;
    let seen = '';
    const pasted = store.applyFragmentPaste(
      { kind: 'body' },
      {
        paragraphId: '',
        offset: 0,
        fragmentBytes: fragmentOf('XY'),
        lastMarkCovered: false,
        priorOps: [{ op: 'deleteText', paragraphId: second!, start: 0, end: 3 }],
        landing: (story) => {
          // The read sees the prior removal, and its ops apply before the fragment.
          seen = paragraphTextOf(story, second!) ?? '';
          return {
            ops: [{ op: 'joinParagraphs', firstId: first!, secondId: second! }],
            paragraphId: third!,
            offset: 2,
          };
        },
      }
    );
    expect(pasted.ok).toBe(true);
    expect(seen).toBe('');
    expect(texts(store)).toEqual(['one', 'thXYree']);
    expect(store.packageRevision).toBe(revision + 1);
    expect(store.undo()).not.toBeNull();
    expect(texts(store)).toEqual(['one', 'two', 'three']);
  });

  test('a landing that no longer applies refuses and changes nothing', () => {
    const store = openStore(buildPackage(paragraph('one') + paragraph('two')));
    const part = store.currentPackage().parts.get(store.currentPackage().mainDocumentPart)!;
    const [first] = paragraphIdsUnder(bodyOf(part));
    const revision = store.packageRevision;
    const pasted = store.applyFragmentPaste(
      { kind: 'body' },
      {
        paragraphId: '',
        offset: 0,
        fragmentBytes: fragmentOf('XY'),
        lastMarkCovered: false,
        priorOps: [{ op: 'deleteText', paragraphId: first!, start: 0, end: 3 }],
        landing: () => null,
      }
    );
    expect(pasted).toMatchObject({ ok: false, detail: 'fragment-landing:stale' });
    expect(store.packageRevision).toBe(revision);
    expect(texts(store)).toEqual(['one', 'two']);
  });
});
