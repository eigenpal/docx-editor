// A tracked `TrackMineOnly` deletion inside one paragraph over a whole inline content control,
// through the automation host.
//
// A control that holds one end of a range (`w:bookmarkStart`, ECMA-376 Part 1, 17.13.6.2) is
// struck from inside, so Accept keeps both ends. A control that holds a control locked against
// removal (`w:lock`, CT_Lock, 17.5.2.23) refuses the deletion, as an untracked deletion does.

import { describe, expect, test } from 'bun:test';
import {
  docx,
  open,
  paragraphTexts,
  paragraphsOf,
  reopen,
  roots,
  savedMainXml,
} from './support/protocol.ts';
import type { AutomationHandle, AutomationHost } from '../protocol.ts';
import type { AutomationOperation } from '../operations.ts';

const TRACK = { op: 'setChangeTrackingMode', mode: 'TrackMineOnly', author: 'Agent' } as const;
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
/** A `w:sdt` inside a `w:del`, with no `w:del` closed between them. */
const STRUCK_WHOLE = /<w:del [^>]*>(?:(?!<\/w:del>).)*<w:sdt>/;

// "He" [2,9) "Control" " Ta" [bookmarkEnd] "il"
const BOOKMARKED =
  `<w:p>${run('He')}<w:sdt><w:sdtPr/><w:sdtContent><w:bookmarkStart w:id="1" w:name="mark"/>` +
  `${run('Control')}</w:sdtContent></w:sdt>${run(' Ta')}<w:bookmarkEnd w:id="1"/>${run('il')}</w:p>`;
// "ab" [2,13) "Outer " "Inner" "cd"
const NESTED =
  `<w:p>${run('ab')}<w:sdt><w:sdtPr/><w:sdtContent>${run('Outer ')}` +
  `<w:sdt><w:sdtPr><w:lock w:val="sdtLocked"/></w:sdtPr><w:sdtContent>${run('Inner')}` +
  `</w:sdtContent></w:sdt></w:sdtContent></w:sdt>${run('cd')}</w:p>`;

function deleteRange(host: AutomationHost, body: AutomationHandle, start: number, end: number) {
  const [paragraph] = paragraphsOf(host, body);
  return host.execute({
    operations: [
      TRACK,
      {
        op: 'replaceSpan',
        span: {
          start: { paragraph: paragraph!, offset: start },
          end: { paragraph: paragraph!, offset: end },
        },
        text: '',
      },
    ],
  });
}

function decide(host: AutomationHost, body: AutomationHandle, accept: boolean) {
  const operation: AutomationOperation = accept
    ? { op: 'acceptAllRevisions', body }
    : { op: 'rejectAllRevisions', body };
  expect(host.execute({ operations: [operation] }).ok).toBe(true);
}

describe('a tracked deletion in one paragraph over a whole control', () => {
  test('a control that holds a bookmark start is struck from inside; accept keeps both ends', () => {
    const host = open(docx(BOOKMARKED));
    const { body } = roots(host);
    expect(deleteRange(host, body, 1, 11).ok).toBe(true);
    expect(savedMainXml(host)).not.toMatch(STRUCK_WHOLE);

    const accepted = reopen(host);
    decide(accepted.host, accepted.body, true);
    const xml = savedMainXml(reopen(accepted.host).host);
    expect(xml).toContain('<w:bookmarkStart w:id="1" w:name="mark"/>');
    expect(xml).toContain('<w:bookmarkEnd w:id="1"/>');

    const rejected = reopen(host);
    decide(rejected.host, rejected.body, false);
    expect(paragraphTexts(rejected.host, rejected.body)).toEqual(['HeControl Tail']);
    expect(savedMainXml(rejected.host)).not.toContain('<w:del ');
  });

  test('a control that holds an sdtLocked control refuses, and the document stays as it was', () => {
    const host = open(docx(NESTED));
    const { body } = roots(host);
    const before = savedMainXml(host);
    const response = deleteRange(host, body, 1, 14);
    expect(response.ok).toBe(false);
    const failed = response.results.find((result) => result.status === 'error');
    expect(failed?.status === 'error' && failed.error).toMatchObject({
      code: 'transaction-refused',
      detail: 'locked',
    });
    expect(savedMainXml(host)).toBe(before);
  });
});
