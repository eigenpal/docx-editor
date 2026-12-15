import { expect, test } from 'bun:test';
import { readOoxmlPart, serializeOoxmlPart } from '../index.ts';
import { ADA, apply } from './tracked-edit-fixture.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const bold = '<w:rPr><w:b/></w:rPr>';
const tail = '<w:t>Tail</w:t>';
const link = `<w:hyperlink w:anchor="x"><w:r>${bold}${tail}</w:r></w:hyperlink>`;

for (const kind of ['footnote', 'endnote'] as const) {
  const style = kind === 'footnote' ? 'FootnoteReference' : 'EndnoteReference';
  const face = `<w:rPr><w:rStyle w:val="${style}"/><w:vertAlign w:val="superscript"/></w:rPr>`;
  const mark = `<w:r>${face}<w:${kind}Ref/></w:r>`;
  for (const [name, content, expected, remaining] of [
    ['number only', mark, '', ''],
    ['shared run', mark.replace('</w:r>', tail + '</w:r>'), '', `<w:r>${face}${tail}</w:r>`],
    ['before a link', mark + link, '', link],
    ['empty bold text', mark + `<w:r>${bold}<w:t/></w:r>`, bold, ''],
    ['properties only', mark + `<w:r>${bold}</w:r>`, bold, ''],
    ['empty run then bold text', mark + `<w:r/><w:r>${bold}${tail}</w:r>`, bold, tail],
    [
      'bookmark before text',
      mark +
        `<w:bookmarkStart w:id="1" w:name="x"/><w:r>${bold}${tail}</w:r><w:bookmarkEnd w:id="1"/>`,
      bold,
      tail,
    ],
    [
      'tracked text',
      mark + `<w:ins w:id="2" w:author="Other"><w:r>${bold}${tail}</w:r></w:ins>`,
      bold,
      tail,
    ],
    ['empty properties', mark + `<w:r><w:rPr/></w:r><w:r>${bold}${tail}</w:r>`, bold, tail],
    [
      'positional tab',
      mark +
        `<w:r><w:rPr><w:i/></w:rPr><w:ptab w:alignment="right" w:relativeTo="margin" w:leader="dot"/></w:r><w:r>${bold}${tail}</w:r>`,
      bold,
      tail,
    ],
    [
      'proofing marker',
      mark +
        `<w:proofErr w:type="spellStart"/><w:r>${bold}${tail}</w:r><w:proofErr w:type="spellEnd"/>`,
      bold,
      tail,
    ],
    ['bold text', mark + `<w:r>${bold}${tail}</w:r>`, bold, tail],
  ] as const) {
    for (const tracked of [false, true]) {
      test(`${kind} ${name}, ${tracked ? 'tracked' : 'plain'} typing after the number`, () => {
        const before = readOoxmlPart(
          `<w:${kind}s xmlns:w="${W}"><w:${kind} w:id="1"><w:p>${content}</w:p></w:${kind}></w:${kind}s>`,
          {
            name: `/word/${kind}s.xml`,
            contentType: `application/vnd.openxmlformats-officedocument.wordprocessingml.${kind}s+xml`,
          }
        );
        if (!before.ok) throw Error(before.reason);
        const note = before.part.root.children[0];
        if (note?.kind !== 'note') throw Error('missing note');
        const after = apply(before.part, {
          op: 'insertText',
          paragraphId: note.children[0]!.id,
          offset: 1,
          text: 'Again',
          ...(tracked ? { revision: ADA } : {}),
        });
        const xml = serializeOoxmlPart(after);
        expect(xml).toContain(mark);
        const typed = `<w:r>${expected}<w:t>Again</w:t></w:r>`;
        expect(xml).toContain(typed);
        if (remaining) expect(xml.indexOf(remaining)).toBeGreaterThan(xml.indexOf(typed));
        if (tracked) expect(xml).toContain(typed + '</w:ins>');
      });
    }
  }
}
