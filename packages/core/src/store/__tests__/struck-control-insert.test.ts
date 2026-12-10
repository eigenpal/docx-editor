// A tracked deletion that strikes an inline content control whole: `w:del` > `w:sdt`.
//
// Every run in the control is deleted content, so its text is `w:delText` (ECMA-376 Part 1,
// 17.3.3.7). The control has no live place for new text. A write that names it as the owner,
// or sets its value, is refused; a plain insert at its edges lands beside the deletion, and a
// struck prompt is never replaced by typing.

import { describe, expect, test } from 'bun:test';
import {
  bodyStoryRoot,
  contentControlsIn,
  readOoxmlPart,
  serializeOoxmlPart,
  storyParagraphs,
  type OoxmlPart,
} from '../index.ts';
import { applyTreeOp } from '../store/tree-op-apply.ts';
import type { TreeDocOp, TreeOpRejection } from '../store/tree-op-types.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const DEL = '<w:del w:id="7" w:author="Carol" w:date="2026-03-26T11:00:00Z">';

function parseDoc(bodyInner: string): OoxmlPart {
  const result = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body>${bodyInner}</w:body></w:document>`,
    {
      name: '/word/document.xml',
      contentType:
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
    }
  );
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

/** "Head " [5,14) control "ClaXYZuse" " tail", with `inner` as the control's content. */
function paragraph(control: string): string {
  return (
    '<w:p><w:r><w:t xml:space="preserve">Head </w:t></w:r>' +
    control +
    '<w:r><w:t xml:space="preserve"> tail</w:t></w:r></w:p>'
  );
}

const sdt = (content: string, properties = '') =>
  `<w:sdt><w:sdtPr><w:id w:val="9"/>${properties}</w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`;

const STRUCK = parseDoc(
  paragraph(DEL + sdt('<w:r><w:delText>ClaXYZuse</w:delText></w:r>') + '</w:del>')
);
const STRUCK_PROMPT = parseDoc(
  paragraph(
    DEL +
      sdt(
        '<w:r><w:rPr><w:rStyle w:val="PlaceholderText"/></w:rPr><w:delText>ClaXYZuse</w:delText></w:r>',
        '<w:showingPlcHdr/>'
      ) +
      '</w:del>'
  )
);
const INNER = parseDoc(paragraph(sdt(DEL + '<w:r><w:delText>ClaXYZuse</w:delText></w:r></w:del>')));

function ids(part: OoxmlPart) {
  const body = bodyStoryRoot(part)!;
  return {
    paragraphId: storyParagraphs(body)[0]!.id,
    controlId: contentControlsIn(part.root)[0]!.node.id,
  };
}

function apply(part: OoxmlPart, op: TreeDocOp): string {
  const result = applyTreeOp(part, op);
  if (!result.ok) throw new Error(`refused: ${result.reason}`);
  return serializeOoxmlPart(result.part);
}

function refusal(part: OoxmlPart, op: TreeDocOp): TreeOpRejection | null {
  const result = applyTreeOp(part, op);
  return result.ok ? null : result.reason;
}

/** The deletion's own content, from the serialized part. */
function deletionOf(xml: string): string {
  return /<w:del\b[^>]*>(.*?)<\/w:del>/.exec(xml)?.[1] ?? '';
}

const REVISION = { author: 'Bob', date: '2026-03-27T10:00:00Z' };

describe('writes into a control that a tracked deletion strikes whole', () => {
  for (const tracked of [false, true]) {
    const revision = tracked ? { revision: REVISION } : {};
    test(`${tracked ? 'tracked' : 'plain'} insert naming the struck control is refused`, () => {
      const { paragraphId, controlId } = ids(STRUCK);
      for (const offset of [5, 8, 14]) {
        expect(
          refusal(STRUCK, {
            op: 'insertText',
            paragraphId,
            offset,
            text: 'W',
            inside: controlId,
            ...revision,
          })
        ).toBe('deleted-content-control');
      }
    });

    test(`${tracked ? 'tracked' : 'plain'} value write into the struck control is refused`, () => {
      const { controlId } = ids(STRUCK);
      expect(
        refusal(STRUCK, { op: 'setContentControlValue', controlId, value: 'W', ...revision })
      ).toBe('deleted-content-control');
    });

    test(`${tracked ? 'tracked' : 'plain'} insert at the struck control's edges lands beside the deletion`, () => {
      const { paragraphId } = ids(STRUCK);
      for (const offset of [5, 14]) {
        const xml = apply(STRUCK, {
          op: 'insertText',
          paragraphId,
          offset,
          text: 'W',
          ...revision,
        });
        expect(deletionOf(xml)).toContain('<w:delText>ClaXYZuse</w:delText>');
        expect(deletionOf(xml)).not.toMatch(/<w:t[ >]|<w:ins\b/);
        expect(xml).toMatch(offset === 5 ? />W<\/w:t>.*<w:del\b/ : /<\/w:del>.*>W/);
      }
    });

    test(`${tracked ? 'tracked' : 'plain'} insert beside a struck prompt keeps the prompt`, () => {
      const { paragraphId } = ids(STRUCK_PROMPT);
      const xml = apply(STRUCK_PROMPT, {
        op: 'insertText',
        paragraphId,
        offset: 14,
        text: 'W',
        ...revision,
      });
      expect(xml).toContain('<w:showingPlcHdr/>');
      expect(deletionOf(xml)).toContain('<w:delText>ClaXYZuse</w:delText>');
      expect(deletionOf(xml)).not.toMatch(/<w:t[ >]|<w:ins\b/);
    });
  }

  test('a deletion inside a live control still takes text named into the control', () => {
    const { paragraphId, controlId } = ids(INNER);
    const xml = apply(INNER, {
      op: 'insertText',
      paragraphId,
      offset: 14,
      text: 'W',
      inside: controlId,
    });
    expect(xml).toMatch(
      /<w:sdtContent><w:del\b.*<\/w:del><w:r><w:t>W<\/w:t><\/w:r><\/w:sdtContent>/
    );
  });

  test('a move source and a struck outer control strike an inner control whole too', () => {
    const moved = parseDoc(
      paragraph(
        '<w:moveFrom w:id="7" w:author="Carol" w:date="2026-03-26T11:00:00Z">' +
          sdt('<w:r><w:delText>ClaXYZuse</w:delText></w:r>') +
          '</w:moveFrom>'
      )
    );
    const nested = parseDoc(
      paragraph(DEL + sdt(sdt('<w:r><w:delText>ClaXYZuse</w:delText></w:r>')) + '</w:del>')
    );
    for (const part of [moved, nested]) {
      const { paragraphId } = ids(part);
      for (const control of contentControlsIn(part.root)) {
        expect(
          refusal(part, {
            op: 'insertText',
            paragraphId,
            offset: 11,
            text: 'W',
            inside: control.node.id,
          })
        ).toBe('deleted-content-control');
      }
    }
  });

  test('plain typing beside a struck temporary control keeps the control', () => {
    const temporary = parseDoc(
      paragraph(
        DEL + sdt('<w:r><w:delText>ClaXYZuse</w:delText></w:r>', '<w:temporary/>') + '</w:del>'
      )
    );
    const { paragraphId } = ids(temporary);
    for (const offset of [8, 14]) {
      const xml = apply(temporary, { op: 'insertText', paragraphId, offset, text: 'W' });
      expect(deletionOf(xml)).toMatch(
        /^<w:sdt>.*<w:temporary\/>.*<w:delText>ClaXYZuse<\/w:delText>.*<\/w:sdt>$/
      );
      expect(xml).toMatch(/<\/w:del>.*>W/);
    }
  });

  test("text beside a struck control does not take the control's run formatting", () => {
    const styled = parseDoc(
      paragraph(
        DEL +
          sdt(
            '<w:r><w:rPr><w:rStyle w:val="PlaceholderText"/><w:b/></w:rPr><w:delText>ClaXYZuse</w:delText></w:r>',
            '<w:showingPlcHdr/>'
          ) +
          '</w:del>'
      )
    );
    const { paragraphId } = ids(styled);
    // An interior offset, as a composition commits it.
    const xml = apply(styled, { op: 'insertText', paragraphId, offset: 11, text: 'W' });
    expect(xml).toMatch(/<\/w:del><w:r><w:t>W<\/w:t><\/w:r>/);
    expectStyledStruckOnly(xml);
  });
});

function expectStyledStruckOnly(xml: string): void {
  expect(deletionOf(xml)).toContain('<w:delText>ClaXYZuse</w:delText>');
  expect(deletionOf(xml)).not.toMatch(/<w:t[ >]|<w:ins\b/);
}
