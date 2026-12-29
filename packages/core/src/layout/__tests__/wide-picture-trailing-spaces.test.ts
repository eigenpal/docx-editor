// The U+0020 spaces (`w:t`, CT_Text, ECMA-376 Part 1 §17.3.3.31) that end a paragraph directly
// after an inline picture (`wp:inline`, CT_Inline, §20.4.2.8, in `w:drawing`, CT_Drawing,
// §17.3.3.9) stay on the picture's line, also when the picture is wider than the line. In
// compatibility mode 14 they start a new line there (`wide-picture-wrapped-line.test.ts`).

import { describe, expect, test } from 'bun:test';
import { WML_NAMESPACE_URI, type OoxmlPart } from '../../store/package/ooxml-tree.ts';
import {
  caretAt,
  createFixedMeasurer,
  createLayoutSession,
  createParagraphLayoutCache,
  layoutSemanticDocument,
  type SemanticLayoutOptions,
} from '../index.ts';
import type { PendingLine } from '../pending-line.ts';
import { paragraphFragmentsOf } from '../semantic-records.ts';
import { layoutContext, load } from './anchored-drawing-test-fixtures.ts';

const DML = 'http://schemas.openxmlformats.org/drawingml/2006';
const EMU = 12_700;
// A 468pt column and 6pt characters.
const measurer = createFixedMeasurer(6, 14);
const geometry = { width: 612, height: 792, margin: { top: 72, right: 72, bottom: 72, left: 72 } };

function picture(width: number, height = 0.75): string {
  const size = `cx="${Math.round(width * EMU)}" cy="${Math.round(height * EMU)}"`;
  return (
    '<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">' +
    `<wp:extent ${size}/><wp:docPr id="1" name="d"/><a:graphic><a:graphicData uri="${DML}/picture">` +
    '<pic:pic><pic:nvPicPr><pic:cNvPr id="1" name=""/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill>' +
    '<a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm>' +
    `<a:ext ${size}/></a:xfrm><a:prstGeom prst="rect"/></pic:spPr></pic:pic></a:graphicData>` +
    '</a:graphic></wp:inline></w:drawing></w:r>'
  );
}
const text = (value: string) => `<w:r><w:t xml:space="preserve">${value}</w:t></w:r>`;
const paragraph = (content: string, properties = '') =>
  `<w:p><w:pPr>${properties}</w:pPr>${content}</w:p>`;

const part = (body: string): OoxmlPart =>
  load(
    `<w:document xmlns:w="${WML_NAMESPACE_URI}" xmlns:wp="${DML}/wordprocessingDrawing"` +
      ` xmlns:a="${DML}/main" xmlns:pic="${DML}/picture" xmlns:v="urn:schemas-microsoft-com:vml"` +
      ' xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      `<w:body>${body}</w:body></w:document>`
  );
const lay = (source: OoxmlPart, options: Partial<SemanticLayoutOptions> = {}) =>
  layoutSemanticDocument(source, 1, {
    measurer,
    geometry,
    compatibilityMode: 15,
    inlineDrawingLayout: layoutContext(source),
    ...options,
  });

/** The first paragraph's lines, as text and pictures, its height, and the next paragraph's top. */
function first(content: string, properties = '', compatibilityMode = 15) {
  const source = part(paragraph(content, properties) + paragraph(text('Next')));
  const [block, next] = paragraphFragmentsOf(lay(source, { compatibilityMode }).pages[0]!);
  return {
    lines: block!.lines.map(
      (line) => '#'.repeat(line.drawings?.length ?? 0) + line.spans.map((s) => s.text).join('')
    ),
    height: block!.lines.reduce((sum, line) => sum + line.box.height, 0),
    nextTop: next!.box.y,
    pictureX: block!.lines.flatMap((line) => line.drawings ?? [])[0]?.x,
  };
}

const WIDTHS = [390, 460, 465, 466, 467, 468, 469, 482, 513.75];

describe('spaces that end the paragraph of an inline picture', () => {
  for (const mode of [14, 15])
    for (const width of WIDTHS)
      test(`mode ${mode}: lines after a ${width}pt picture`, () => {
        const wraps = mode === 14 && width > 468;
        if (wraps) {
          for (const spaces of [' ', '     '])
            expect(first(picture(width) + text(spaces), '', mode).lines).toEqual(['#', spaces]);
          return;
        }
        const narrow = first(picture(100) + text(' '), '', mode);
        for (const spaces of [' ', '     ']) {
          const result = first(picture(width) + text(spaces), '', mode);
          expect(result).toEqual({ ...narrow, lines: [`#${spaces}`] });
        }
      });

  const properties: readonly (readonly [string, string])[] = [
    ['centered', '<w:jc w:val="center"/>'],
    ['right aligned', '<w:jc w:val="right"/>'],
    ['justified', '<w:jc w:val="both"/>'],
    ['with a right indent', '<w:ind w:right="720"/>'],
    ['with minimum spacing', '<w:spacing w:line="240" w:lineRule="atLeast"/>'],
    ['with exact spacing', '<w:spacing w:line="240" w:lineRule="exact"/>'],
  ];
  for (const [name, pPr] of properties)
    test(`a paragraph ${name}`, () => {
      for (const mode of [14, 15]) {
        const result = first(picture(513.75) + text('  '), pPr, mode);
        expect(result.lines).toEqual(mode === 14 ? ['#', '  '] : ['#  ']);
        // The spaces do not move the picture.
        expect(result.pictureX).toBe(first(picture(513.75), pPr, mode).pictureX);
      }
    });

  test('a tall picture, and spaces in several runs', () => {
    const bare = first(picture(513.75, 40));
    expect(first(picture(513.75, 40) + text(' ')).lines).toEqual(['# ']);
    expect(first(picture(513.75, 40) + text(' ')).height).toBeGreaterThanOrEqual(bare.height);
    expect(first(picture(513.75) + text(' ') + text('  ') + text(' ')).lines).toEqual(['#    ']);
  });

  test('a picture that a space moves to the next line keeps the spaces after it', () => {
    expect(first(text(' ') + picture(513.75) + text(' ')).lines).toEqual([' ', '# ']);
  });
});

describe('content that still starts a new line after a wide picture', () => {
  const vml =
    '<w:r><w:pict><v:rect style="width:500pt;height:10pt" fillcolor="black"/></w:pict></w:r>';
  const cases: readonly (readonly [string, string, readonly string[]])[] = [
    ['text', picture(482) + text('x'), ['#', 'x']],
    ['text and a space', picture(482) + text('x '), ['#', 'x ']],
    ['a space and text', picture(482) + text(' x'), ['#', ' x']],
    ['a no-break space', picture(482) + text('\u00a0'), ['#', '\u00a0']],
    ['a no-break space and a space', picture(482) + text('\u00a0 '), ['#', '\u00a0 ']],
    ['a space and a no-break space', picture(482) + text(' \u00a0'), ['#', ' \u00a0']],
    ['an ideographic space', picture(482) + text('\u3000'), ['#', '\u3000']],
    ['a space and a picture', picture(482) + text(' ') + picture(20), ['#', ' #']],
    ['a space after a legacy shape', vml + text(' '), ['#', ' ']],
  ];
  for (const [name, content, lines] of cases)
    test(name, () => {
      for (const mode of [14, 15])
        expect(first(content, '', mode).lines.map((line) => [...line].sort().join(''))).toEqual(
          lines.map((line) => [...line].sort().join(''))
        );
    });
});

test('each caret position beside the hanging spaces is on the picture line', () => {
  const layout = lay(part(paragraph(picture(513.75) + text('   ')) + paragraph(text('Next'))));
  const [block] = paragraphFragmentsOf(layout.pages[0]!);
  const [line] = block!.lines;
  expect([line!.range.start, line!.range.end]).toEqual([0, 4]);
  expect(
    line!.spans
      .map(({ range }) => [range.start, range.end])
      .flat()
      .at(-1)
  ).toBe(4);
  const carets = [0, 1, 2, 3, 4].map((offset) =>
    caretAt(layout, { paragraphId: block!.paragraphId, offset })!
  );
  for (const caret of carets) {
    expect(caret.y).toBeGreaterThanOrEqual(line!.box.y);
    expect(caret.y).toBeLessThan(line!.box.y + line!.box.height);
  }
  expect(carets[0]!.x).toBe(0);
  expect(carets.slice(1).every((caret) => Math.abs(caret.x - 513.75) < 0.1)).toBe(true);
});

test('an incremental pass matches a cold pass as spaces and text come and go', () => {
  const session = createLayoutSession();
  const cache = createParagraphLayoutCache<readonly PendingLine[]>();
  const counts: number[] = [];
  for (const suffix of ['', ' ', '  ', '  a', ' ', '\u00a0', '']) {
    const source = part(
      paragraph(picture(513.75) + (suffix ? text(suffix) : '')) + paragraph(text('Next'))
    );
    const warm = paragraphFragmentsOf(lay(source, { session, cache }).pages[0]!);
    expect(warm).toEqual(paragraphFragmentsOf(lay(source).pages[0]!));
    counts.push(warm[0]!.lines.length);
  }
  expect(counts).toEqual([1, 1, 1, 2, 1, 2, 1]);
});
