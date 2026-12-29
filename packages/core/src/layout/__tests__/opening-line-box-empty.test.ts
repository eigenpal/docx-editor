// An empty opening paragraph on the line where a lone `w:numPicBullet` (`CT_NumPicBullet`,
// ECMA-376 Part 1 §17.9.20) reserves a box. With automatic single spacing (`w:spacing`,
// `CT_Spacing`, §17.3.1.33), the line is the taller of the box and the line of the inherited run
// style (§17.7.2). The size on the paragraph mark (`w:rPr`, `CT_ParaRPr`, §17.3.1.29) has no effect.

import { describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { openHeadlessDocument } from '@docx-editor.dev/core/store';
import { applyTreeOp, type TreeDocOp } from '../../store/store/tree-ops.ts';
import { createDocumentStyleDependencies } from '../document-style-deps.ts';
import { createParagraphLayoutCache } from '../layout-cache.ts';
import { createLayoutSession } from '../layout-session.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { paragraphFragmentsOf, type SemanticLayout } from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006';
const TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const NAMESPACES =
  `xmlns:w="${W}" xmlns:r="${R}" xmlns:v="urn:schemas-microsoft-com:vml" ` +
  'xmlns:o="urn:schemas-microsoft-com:office:office"';

// A single line is 1.15 times its font size, as in Liberation Sans. Its baseline is 0.8 of the
// line down.
const measurer = createFixedMeasurer(5.5, 12.65);
const lineOf = (fontSize: number) => fontSize * 1.15;

interface ParagraphOptions {
  /** The font size of the paragraph mark, in points. */
  readonly mark?: number;
  readonly spacing?: string;
  readonly style?: string;
  readonly numbered?: boolean;
}
function p(content: string, { mark, spacing, style, numbered }: ParagraphOptions = {}): string {
  const properties = [
    style ? `<w:pStyle w:val="${style}"/>` : '',
    numbered ? '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>' : '',
    spacing ?? '',
    mark === undefined ? '' : `<w:rPr><w:sz w:val="${mark * 2}"/></w:rPr>`,
  ].join('');
  return `<w:p><w:pPr>${properties}</w:pPr>${content}</w:p>`;
}
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const SECOND = p(run('Second'));

interface Source {
  readonly body: string;
  /** The font size of the default paragraph style, in points. */
  readonly styleSize?: number;
  /** Put the default size in `w:docDefaults` instead of the paragraph style. */
  readonly sizeInDefaults?: boolean;
  /** The side of the picture definition, in points. Without one, no definition exists. */
  readonly box?: number;
  /** The list level names the definition. */
  readonly pictureLevel?: boolean;
}

function open({ body, styleSize = 14, sizeInDefaults, box, pictureLevel }: Source) {
  const size = `<w:rPr><w:sz w:val="${styleSize * 2}"/></w:rPr>`;
  const picture =
    box === undefined
      ? ''
      : '<w:numPicBullet w:numPicBulletId="0"><w:pict>' +
        '<v:shapetype id="_x0000_t75" coordsize="21600,21600" o:spt="75" filled="f" stroked="f"/>' +
        `<v:shape id="_x0000_i1026" type="#_x0000_t75" style="width:${box}pt;height:${box}pt" ` +
        'o:bullet="t"><v:imagedata r:id="rId1" o:title=""/></v:shape></w:pict></w:numPicBullet>';
  const level = pictureLevel ? '<w:lvlPicBulletId w:val="0"/>' : '';
  const relationships = (...records: readonly (readonly [string, string])[]) =>
    strToU8(
      `<Relationships xmlns="${PACKAGE}/relationships">` +
        records
          .map(
            ([type, target], index) =>
              `<Relationship Id="rId${index + 1}" Type="${R}/${type}" Target="${target}"/>`
          )
          .join('') +
        '</Relationships>'
    );
  const opened = openHeadlessDocument(
    zipSync({
      '[Content_Types].xml': strToU8(
        `<Types xmlns="${PACKAGE}/content-types">` +
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
          '<Default Extension="png" ContentType="image/png"/>' +
          `<Override PartName="/word/document.xml" ContentType="${TYPE}.document.main+xml"/>` +
          `<Override PartName="/word/styles.xml" ContentType="${TYPE}.styles+xml"/>` +
          `<Override PartName="/word/numbering.xml" ContentType="${TYPE}.numbering+xml"/>` +
          `<Override PartName="/word/settings.xml" ContentType="${TYPE}.settings+xml"/>` +
          '</Types>'
      ),
      '_rels/.rels': relationships(['officeDocument', 'word/document.xml']),
      'word/_rels/document.xml.rels': relationships(
        ['styles', 'styles.xml'],
        ['numbering', 'numbering.xml'],
        ['settings', 'settings.xml']
      ),
      'word/_rels/numbering.xml.rels': relationships(['image', 'media/a.png']),
      'word/media/a.png': new Uint8Array([1, 2, 3]),
      'word/document.xml': strToU8(
        `<w:document ${NAMESPACES}><w:body>${body}<w:sectPr/></w:body></w:document>`
      ),
      'word/styles.xml': strToU8(
        `<w:styles ${NAMESPACES}><w:docDefaults>` +
          `<w:rPrDefault>${sizeInDefaults ? size : '<w:rPr/>'}</w:rPrDefault>` +
          '<w:pPrDefault><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr>' +
          '</w:pPrDefault></w:docDefaults>' +
          '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/>' +
          `${sizeInDefaults ? '' : size}</w:style>` +
          '<w:style w:type="paragraph" w:styleId="Large"><w:name w:val="Large"/>' +
          '<w:basedOn w:val="Normal"/><w:rPr><w:sz w:val="40"/></w:rPr></w:style></w:styles>'
      ),
      'word/numbering.xml': strToU8(
        `<w:numbering ${NAMESPACES}>${picture}<w:abstractNum w:abstractNumId="0">` +
          `<w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/><w:lvlText w:val="-"/>${level}` +
          '<w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum>' +
          '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>'
      ),
      'word/settings.xml': strToU8(
        `<w:settings ${NAMESPACES}><w:compat><w:compatSetting w:name="compatibilityMode" ` +
          'w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>'
      ),
    })
  );
  if (!opened.ok) throw new Error(opened.reason);
  const styles = createDocumentStyleDependencies(opened.view);
  return {
    part: opened.view.part(),
    options: {
      measurer,
      styleCascade: styles.styleCascade(),
      numberingIndex: styles.numberingIndex(),
      compatibilityMode: styles.compatibilityMode?.(),
    },
  };
}

function linesOf(layout: SemanticLayout) {
  return layout.pages.flatMap((page) =>
    paragraphFragmentsOf(page).flatMap((fragment) =>
      fragment.lines.map((line) => ({
        marked: fragment.marker !== undefined,
        x: line.contentX,
        y: line.box.y,
        height: line.box.height,
        baseline: line.baseline,
      }))
    )
  );
}

function lines(source: Source) {
  const { part, options } = open(source);
  return linesOf(layoutSemanticDocument(part, 1, options));
}

/** The first line's height, which must also be the distance to the next line. */
function openingAdvance(source: Source): number {
  const [first, second] = lines(source);
  expect(second!.y - first!.y).toBeCloseTo(first!.height, 6);
  return first!.height;
}

describe('an empty opening paragraph beside the reserved box', () => {
  // Advances of the opening line, with a 10pt paragraph mark.
  const WORD = [
    { box: 10, advances: { 8: 10, 14: 16.1, 17: 19.55 } },
    { box: 13, advances: { 8: 13, 14: 16.1, 17: 19.55 } },
    { box: 17, advances: { 8: 17, 14: 17, 17: 19.55 } },
  ];

  test('takes the taller of the box and the paragraph style line', () => {
    const body = p('', { mark: 10 }) + SECOND;
    for (const { box, advances } of WORD) {
      for (const [styleSize, advance] of Object.entries(advances)) {
        const source = { body, box, styleSize: Number(styleSize) };
        expect(openingAdvance(source)).toBeCloseTo(advance, 6);
        expect(openingAdvance({ ...source, sizeInDefaults: true })).toBeCloseTo(advance, 6);
      }
    }
  });

  test('keeps its height when the size of its mark changes', () => {
    for (const mark of [undefined, 8, 9, 10, 11, 12, 30]) {
      const source = { body: p('', { mark }) + SECOND, box: 13, styleSize: 12 };
      expect(openingAdvance(source)).toBeCloseTo(lineOf(12), 6);
    }
  });

  test('reads the paragraph style that it names', () => {
    const source = { body: p('', { mark: 10, style: 'Large' }) + SECOND, box: 13 };
    expect(openingAdvance(source)).toBeCloseTo(lineOf(20), 6);
  });

  test('keeps the start of the line after the box', () => {
    const [first, second] = lines({ body: p('', { mark: 10 }) + SECOND, box: 17 });
    expect(first!.x - second!.x).toBeCloseTo(17, 6);
  });
});

describe('other lines', () => {
  test('later empty paragraphs follow their own marks', () => {
    const body = [10, 8, 12, 20].map((mark) => p('', { mark })).join('');
    const [first, ...later] = lines({ body, box: 17 });
    expect(first!.height).toBeCloseTo(17, 6);
    [8, 12, 20].forEach((mark, index) => expect(later[index]!.height).toBeCloseTo(lineOf(mark), 6));
  });

  test('the mark sizes an empty opening line without a definition', () => {
    for (const mark of [8, 10, 20])
      expect(openingAdvance({ body: p('', { mark }) + SECOND })).toBeCloseTo(lineOf(mark), 6);
  });

  /** The box stands on the baseline: it raises the baseline and the line by the same amount. */
  function expectBaselineFloor(body: string, box: number) {
    const [first] = lines({ body, box });
    const [plain] = lines({ body });
    const rise = box - plain!.baseline;
    expect(rise).toBeGreaterThan(0);
    expect(first!.baseline).toBeCloseTo(box, 6);
    expect(first!.height).toBeCloseTo(plain!.height + rise, 6);
  }

  test('text, a space, and a line break keep their descent below the box', () => {
    for (const content of [run('First'), run(' '), '<w:r><w:br/></w:r>'])
      expectBaselineFloor(p(content, { mark: 10 }) + SECOND, 17);
  });

  test('multiple and minimum spacing keep the descent below the box', () => {
    for (const spacing of [
      '<w:spacing w:line="276" w:lineRule="auto"/>',
      '<w:spacing w:line="240" w:lineRule="atLeast"/>',
    ])
      expectBaselineFloor(p('', { mark: 10, spacing }) + SECOND, 17);
  });

  test('exact spacing keeps its height', () => {
    const spacing = '<w:spacing w:line="200" w:lineRule="exact"/>';
    const body = p('', { mark: 10, spacing }) + SECOND;
    expect(openingAdvance({ body, box: 17 })).toBeCloseTo(10, 6);
  });

  test('an assigned picture marker keeps the descent of the paragraph mark', () => {
    const body = p('', { mark: 10, numbered: true }) + SECOND;
    const [first] = lines({ body, box: 17, pictureLevel: true });
    expect(first!.marked).toBe(true);
    expect(first!.baseline).toBeGreaterThan(lineOf(10) * 0.8);
    expect(first!.height - first!.baseline).toBeCloseTo(lineOf(10) * 0.2, 6);
  });
});

test('typing, deletion, and mark changes lay out like a new session', () => {
  const source = open({ body: p('', { mark: 10 }) + p('', { mark: 10 }) + SECOND, box: 17 });
  const { options } = source;
  let { part } = source;
  let revision = 0;
  const session = createLayoutSession();
  const cache = createParagraphLayoutCache();
  const check = () => {
    revision += 1;
    const live = layoutSemanticDocument(part, revision, { ...options, session, cache });
    expect(live.pages).toEqual(layoutSemanticDocument(part, revision, options).pages);
    return linesOf(live);
  };
  const apply = (op: TreeDocOp) => {
    const result = applyTreeOp(part, op);
    if (!result.ok) throw new Error(result.reason);
    part = result.part;
  };
  const paragraphId = (at: number) => {
    const story = part.root.children[0]!;
    if (story.kind === 'textValue') throw new Error('Missing body');
    return story.children[at]!.id;
  };
  const markSize = (at: number, halfPoints: string) =>
    apply({
      op: 'setParagraphMarkProperties',
      paragraphId: paragraphId(at),
      properties: [{ localName: 'sz', attributes: { val: halfPoints } }],
    });
  const expectEmptyOpening = (nextMark: number) => {
    const [first, second, third] = check();
    expect(first!.height).toBeCloseTo(17, 6);
    expect(second!.y - first!.y).toBeCloseTo(17, 6);
    expect(third!.y - second!.y).toBeCloseTo(lineOf(nextMark), 6);
  };

  expectEmptyOpening(10);
  apply({ op: 'insertText', paragraphId: paragraphId(0), offset: 0, text: 'Text' });
  const [typed] = check();
  expect(typed!.baseline).toBeCloseTo(17, 6);
  expect(typed!.height).toBeGreaterThan(17);
  apply({ op: 'deleteText', paragraphId: paragraphId(0), start: 0, end: 4 });
  expectEmptyOpening(10);
  markSize(0, '60');
  expectEmptyOpening(10);
  markSize(1, '40');
  expectEmptyOpening(20);
});
