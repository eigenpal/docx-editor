// Tracked automation edits inside another author's pending table rows.
//
// A whole inserted or deleted table joins the review decision of the tracked paragraph mark
// before it (`review-table-boundaries.ts`). That decision is an insertion or a deletion, but it
// still owns its rows (w:trPr/w:ins or w:del, CT_TrackChange, ECMA-376 Part 1 §§17.13.5.17,
// 17.13.5.12), so another author's tracked edit inside them refuses, as it does for a table
// without the mark.

import { describe, expect, test } from 'bun:test';
import {
  docx,
  open,
  paragraphsOf,
  refusal,
  roots,
  savedMainXml,
  textAt,
} from './support/protocol.ts';
import type { AutomationHost } from '../protocol.ts';

const TRACK = {
  op: 'setChangeTrackingMode',
  mode: 'TrackMineOnly',
  author: 'Avery Chen',
} as const;
const STAMP = 'w:author="Tailspin Legal" w:date="2026-09-01T00:00:00Z"';
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;

function table(kind: 'ins' | 'del'): string {
  const text =
    kind === 'ins'
      ? `<w:ins w:id="12" ${STAMP}>${run('Cell')}</w:ins>`
      : `<w:del w:id="12" ${STAMP}><w:r><w:delText>Cell</w:delText></w:r></w:del>`;
  return (
    '<w:tbl><w:tblPr><w:tblW w:type="auto" w:w="0"/></w:tblPr><w:tblGrid><w:gridCol w:w="9360"/></w:tblGrid>' +
    `<w:tr><w:trPr><w:${kind} w:id="10" ${STAMP}/></w:trPr><w:tc><w:p><w:pPr><w:rPr><w:${kind} w:id="11" ${STAMP}/></w:rPr></w:pPr>${text}</w:p></w:tc></w:tr></w:tbl>`
  );
}

function body(kind: 'ins' | 'del', markBefore: boolean): Uint8Array {
  const mark = markBefore ? `<w:pPr><w:rPr><w:${kind} w:id="9" ${STAMP}/></w:rPr></w:pPr>` : '';
  return docx(`<w:p>${mark}${run('Before')}</w:p>${table(kind)}<w:p>${run('After')}</w:p>`);
}

function paragraphWith(host: AutomationHost, text: string) {
  const list = paragraphsOf(host, roots(host).body);
  const texts = host.execute({
    operations: list.map((target) => ({ op: 'getText' as const, target, projection: 'model' })),
  });
  const index = list.findIndex((_, at) => textAt(texts, at) === text);
  expect(index).toBeGreaterThanOrEqual(0);
  return list[index]!;
}

describe("another author's tracked edit inside pending table rows", () => {
  for (const kind of ['ins', 'del'] as const) {
    for (const markBefore of [false, true]) {
      test(`refuses in ${kind === 'ins' ? 'inserted' : 'deleted'} rows${markBefore ? ' joined with the mark before them' : ''}`, () => {
        const host = open(body(kind, markBefore));
        const before = savedMainXml(host);
        const response = host.execute({
          operations: [
            TRACK,
            {
              op: 'insertText',
              at: { paragraph: paragraphWith(host, 'Cell'), offset: 2 },
              text: 'NEW',
            },
          ],
        });
        expect(refusal(response)).toBe('unsupported-revision');
        expect(savedMainXml(host)).toBe(before);
      });
    }
  }

  // The joined decision is an insertion or a deletion, but its paragraph mark keeps the
  // mark's own rule (w:rPr/w:ins or w:del, ECMA-376 Part 1 §§17.13.5.20, 17.13.5.15).
  for (const kind of ['ins', 'del'] as const) {
    test(`refuses at another author's ${kind === 'ins' ? 'inserted' : 'deleted'} mark joined with the table`, () => {
      const host = open(body(kind, true));
      const before = savedMainXml(host);
      const response = host.execute({
        operations: [
          TRACK,
          {
            op: 'insertText',
            at: { paragraph: paragraphWith(host, 'Before'), offset: 6 },
            text: 'NEW',
          },
        ],
      });
      expect(refusal(response)).toBe('unsupported-revision');
      expect(savedMainXml(host)).toBe(before);
    });
  }
});
