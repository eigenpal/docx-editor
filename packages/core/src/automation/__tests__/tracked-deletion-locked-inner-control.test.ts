// Accepting a tracked deletion across a paragraph mark keeps a control locked against removal
// that sits inside a control the deletion empties (`w:lock`, ECMA-376 Part 1, 17.5.2.23). The
// store owns the rule; this checks it through the automation host, where it was reported.

import { expect, test } from 'bun:test';
import {
  docx,
  open,
  paragraphsOf,
  reopen,
  roots,
  savedMainXml,
  storyText,
} from './support/protocol.ts';

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const sdt = (inner: string, lock?: string) =>
  `<w:sdt><w:sdtPr>${lock ? `<w:lock w:val="${lock}"/>` : ''}</w:sdtPr>` +
  `<w:sdtContent>${inner}</w:sdtContent></w:sdt>`;

test('accepting a range across a paragraph mark keeps the locked inner control', () => {
  const host = open(
    docx(
      `<w:p>${run('Head')}</w:p><w:p>${sdt(run('Outer ') + sdt(run('Inner'), 'sdtLocked'))}${run(' Tail')}</w:p>`
    )
  );
  const { body } = roots(host);
  const paragraphs = paragraphsOf(host, body);
  const struck = host.execute({
    operations: [
      { op: 'setChangeTrackingMode', mode: 'TrackMineOnly', author: 'Agent' },
      {
        op: 'replaceSpan',
        span: {
          start: { paragraph: paragraphs[0]!, offset: 2 },
          end: { paragraph: paragraphs[1]!, offset: 13 },
        },
        text: '',
      },
    ],
  });
  expect(struck.ok).toBe(true);
  expect(host.execute({ operations: [{ op: 'acceptAllRevisions', body }] }).ok).toBe(true);
  const saved = savedMainXml(host);
  expect(saved).toContain('<w:lock w:val="sdtLocked"/>');
  expect(saved.match(/<w:sdt>/g)).toHaveLength(2);
  expect(storyText(host, body)).toBe('He     ail');
  // The kept control survives save and reopen.
  const reopened = reopen(host);
  expect(savedMainXml(reopened.host)).toBe(saved);
  expect(storyText(reopened.host, reopened.body)).toBe('He     ail');
});
