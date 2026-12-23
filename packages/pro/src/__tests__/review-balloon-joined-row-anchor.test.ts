/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A decision that joins text with whole tracked table rows (#2944) is an insertion or a
// deletion, and its painted row is still its balloon anchor (React; the Vue twin is
// review-balloon-joined-row-anchor-vue.test.ts). The page paints
// a tracked row (w:trPr/w:ins, ECMA-376 Part 1 §17.13.5.17) as `.docx-table-row--revision`.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { expect, test } from 'bun:test';
import { findPaintedRevisionElement as find } from '../react/review-balloon-anchor.ts';

type Item = Parameters<typeof find>[1];

const ADDRESS = { id: '10', author: 'Ann', date: '2026-01-02T03:04:00Z' };

function item(structuralChanges?: readonly string[]): Item {
  return {
    kind: 'revision',
    revisionKind: 'insert',
    item: {
      kind: 'revision',
      addresses: [ADDRESS],
      ...(structuralChanges ? { structuralChanges } : {}),
    },
  } as unknown as Item;
}

function paintedRow(): HTMLElement {
  const scroller = document.createElement('div');
  const row = document.createElement('div');
  row.className = 'docx-table-row docx-table-row--revision';
  row.dataset.revisionId = ADDRESS.id;
  row.dataset.reviewAuthor = ADDRESS.author;
  row.dataset.revisionDate = ADDRESS.date;
  scroller.append(row);
  return scroller;
}

test('React: a joined insertion anchors on its painted row', () => {
  const scroller = paintedRow();
  expect(find(scroller, item(['rowInsert']))).toBe(scroller.firstElementChild as HTMLElement);
});

test('React: a plain insertion does not anchor on a row', () => {
  expect(find(paintedRow(), item())).toBeNull();
});
