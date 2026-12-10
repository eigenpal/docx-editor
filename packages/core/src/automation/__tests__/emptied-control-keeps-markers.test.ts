// A tracked or direct deletion through the automation host keeps each bookmark half whose
// partner stays outside the content the deletion removes (`w:bookmarkStart` and
// `w:bookmarkEnd`, ECMA-376 Part 1, 17.13.6.2 and 17.13.6.1). The store owns the rule; this checks it through
// `replaceSpan` with change tracking on and off, and across save and reopen.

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
const sdt = (inner: string) => `<w:sdt><w:sdtPr/><w:sdtContent>${inner}</w:sdtContent></w:sdt>`;
const START = '<w:bookmarkStart w:id="1" w:name="mark"/>';
const END = '<w:bookmarkEnd w:id="1"/>';

for (const [name, paragraph, start, end, text] of [
  [
    'a bookmark start in a nested control',
    `<w:p>${run('ab')}${sdt(run('Outer ') + sdt(START + run('Inner')))}${run('cd')}${END}</w:p>`,
    2,
    13,
    'ab     cd',
  ],
  [
    // A tracked deletion strikes this control's content from inside, so accept keeps the
    // control and its prompt; a direct one removes the control.
    'a bookmark start in a control the deletion reaches past',
    `<w:p>${run('He')}${sdt(START + run('Control'))}${run(' Ta')}${END}${run('il')}</w:p>`,
    1,
    11,
    'H     ail',
  ],
] as const) {
  for (const tracked of [true, false]) {
    test(`${tracked ? 'accepting a tracked' : 'a direct'} deletion keeps ${name}`, () => {
      const host = open(docx(paragraph));
      const { body } = roots(host);
      const [id] = paragraphsOf(host, body);
      const deleted = host.execute({
        operations: [
          ...(tracked
            ? [{ op: 'setChangeTrackingMode', mode: 'TrackMineOnly', author: 'Agent' } as const]
            : []),
          {
            op: 'replaceSpan',
            span: {
              start: { paragraph: id!, offset: start },
              end: { paragraph: id!, offset: end },
            },
            text: '',
          },
        ],
      });
      expect(deleted.ok).toBe(true);
      if (tracked)
        expect(host.execute({ operations: [{ op: 'acceptAllRevisions', body }] }).ok).toBe(true);
      const saved = savedMainXml(host);
      expect(saved.match(/<w:bookmarkStart /g)).toHaveLength(1);
      expect(saved.match(/<w:bookmarkEnd /g)).toHaveLength(1);
      if (tracked) expect(storyText(host, body)).toBe(text);
      const reopened = reopen(host);
      expect(savedMainXml(reopened.host)).toBe(saved);
    });
  }
}
