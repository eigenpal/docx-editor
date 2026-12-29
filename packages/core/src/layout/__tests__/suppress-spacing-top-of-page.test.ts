// `w:suppressSpacingAtTopOfPage` (CT_OnOff, ECMA-376 Part 4, 14.8.3.41): the first body line on
// a page ignores the minimum of an at-least line height (`w:spacing` `w:lineRule`, CT_Spacing,
// Part 1, 17.3.1.33). The line keeps its natural height and baseline, and the lines below rise.
// Where the option applies, it replaces `w:suppressTopSpacing` (CT_OnOff, Part 4, 14.8.3.43).

import { describe, expect, test } from 'bun:test';
import {
  DEFAULT_DRAWING_PROJECTION_LIMITS,
  indexInlineDrawingProjectionsInPart,
  projectDrawing,
} from '../../store/package/drawing-projection.ts';
import { readOoxmlPart } from '../../store/package/ooxml-tree.ts';
import { createParagraphLayoutCache } from '../layout-cache.ts';
import { buildNumberingIndex } from '../numbering-index.ts';
import { applyLineSpacing, type ParagraphLineSpacing } from '../paragraph-style.ts';
import type { PendingLine } from '../pending-line.ts';
import {
  createFixedMeasurer,
  createLayoutSession,
  layoutSemanticDocument,
} from '../semantic-layout.ts';
import { linesOf } from '../semantic-records.ts';
import { buildStyleCascadeTable } from '../style-cascade.ts';
import { pageTopLine } from '../suppress-top-spacing.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const MINIMUM = '<w:suppressSpacingAtTopOfPage/>';
const TOP = '<w:suppressTopSpacing/>';
const LEGACY = [undefined, 11, 12, 14];

// 11pt text has a natural 14pt line with its baseline at 11.2pt.
const measurer = createFixedMeasurer(6, 14);
const NATURAL = { height: 14, baseline: 11.2 };

function part(xml: string, name: string) {
  const parsed = readOoxmlPart(xml, { name, contentType: 'app/xml' });
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.part;
}

const cascade = (option: string, mode: number | undefined = 14) =>
  buildStyleCascadeTable(
    null,
    undefined,
    part(
      `<w:settings xmlns:w="${W}"><w:compat>${option}${
        mode === undefined
          ? ''
          : `<w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="${mode}"/>`
      }</w:compat></w:settings>`,
      '/word/settings.xml'
    ).root
  );

const size = (halfPoints: number) => `<w:rPr><w:sz w:val="${halfPoints}"/></w:rPr>`;
/** A paragraph whose line height `line` is in twentieths of a point (240ths for `auto`). */
const paragraph = (content: string, line = 480, rule = 'atLeast', pPr = '', halfPoints = 22) =>
  `<w:p><w:pPr>${pPr}<w:spacing w:before="0" w:after="0" w:line="${line}" w:lineRule="${rule}"/>` +
  `${size(halfPoints)}</w:pPr>${content && `<w:r>${size(halfPoints)}${content}</w:r>`}</w:p>`;
const text = (value: string) => `<w:t>${value}</w:t>`;
const HARD_BREAK = '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
const documentOf = (body: string) =>
  part(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`, '/word/document.xml');

function pagesOf(body: string, option: string, mode?: number) {
  const layout = layoutSemanticDocument(documentOf(body), 1, {
    measurer,
    styleCascade: cascade(option, mode),
  });
  return layout.pages.map((page) =>
    page.fragments.flatMap((fragment) =>
      fragment.kind === 'paragraph'
        ? fragment.lines.map((line) => ({
            top: line.box.y,
            // Clear floating-point residue from the lift.
            height: Number(line.box.height.toFixed(6)),
            baseline: Number(line.baseline.toFixed(6)),
          }))
        : []
    )
  );
}

describe('suppressSpacingAtTopOfPage', () => {
  test('the first at-least line keeps its natural box and the lines below rise', () => {
    const body = ['One', 'Two', 'Three'].map((value) => paragraph(text(value))).join('');
    for (const mode of LEGACY) {
      const [off] = pagesOf(body, '', mode);
      const [on] = pagesOf(body, MINIMUM, mode);
      expect(off!.map((line) => line.top)).toEqual([0, 24, 48]);
      expect(on![0]!.height).toBeCloseTo(NATURAL.height, 6);
      expect(on![0]!.baseline).toBeCloseTo(NATURAL.baseline, 6);
      // The second and third lines keep their minimum height and their own baseline.
      for (const index of [1, 2]) {
        expect(off![index]!.top - on![index]!.top).toBeCloseTo(24 - NATURAL.height, 6);
        expect(on![index]!.height).toBe(24);
        expect(on![index]!.baseline).toBe(off![index]!.baseline);
      }
    }
  });

  test('only the first line of a paragraph with more lines changes', () => {
    const [on] = pagesOf(paragraph(`${text('One')}<w:br/>${text('Two')}`), MINIMUM);
    expect(on!.map((line) => line.height)).toEqual([14, 24]);
    expect(on![1]!.top).toBeCloseTo(14, 6);
  });

  test('mode 15 and an option turned off keep the minimum', () => {
    const body = paragraph(text('One')) + paragraph(text('Two'));
    expect(pagesOf(body, MINIMUM, 15)).toEqual(pagesOf(body, '', 15));
    expect(pagesOf(body, '<w:suppressSpacingAtTopOfPage w:val="0"/>')).toEqual(pagesOf(body, ''));
  });

  test('a line that is taller than its minimum does not change', () => {
    // 12pt of minimum under 14pt text, and 24pt of minimum under 22pt text (28pt lines).
    for (const first of [
      paragraph(text('One'), 240),
      paragraph(text('One'), 480, 'atLeast', '', 44),
    ]) {
      const body = first + paragraph(text('Two'));
      expect(pagesOf(body, MINIMUM)).toEqual(pagesOf(body, ''));
    }
  });

  test('exact and automatic line heights do not change', () => {
    for (const rule of ['exact', 'auto']) {
      const body = paragraph(text('One'), 480, rule) + paragraph(text('Two'), 480, rule);
      expect(pagesOf(body, MINIMUM)).toEqual(pagesOf(body, ''));
    }
  });

  test('the option replaces suppressTopSpacing in legacy modes, and mode 15 ignores it', () => {
    for (const rule of ['atLeast', 'exact', 'auto']) {
      const body = paragraph(text('One'), 480, rule) + paragraph(text('Two'), 480, rule);
      for (const mode of LEGACY)
        for (const both of [MINIMUM + TOP, TOP + MINIMUM])
          expect(pagesOf(body, both, mode)).toEqual(pagesOf(body, MINIMUM, mode));
      expect(pagesOf(body, MINIMUM + TOP, 15)).toEqual(pagesOf(body, TOP, 15));
      if (rule !== 'auto')
        expect(pagesOf(body, TOP, 14)).not.toEqual(pagesOf(body, MINIMUM + TOP, 14));
    }
  });

  test('a blank first line keeps its natural height', () => {
    const [on] = pagesOf(paragraph('') + paragraph(text('Two')), MINIMUM);
    expect(on![0]!.height).toBeCloseTo(NATURAL.height, 6);
    expect(on![1]!.top).toBeCloseTo(NATURAL.height, 6);
  });

  test('each page start applies the option, however the page starts', () => {
    const next = paragraph(text('Two')) + paragraph(text('Three'));
    const starts = [
      HARD_BREAK + next,
      paragraph(text('Two'), 480, 'atLeast', '<w:pageBreakBefore/>') + paragraph(text('Three')),
      // 30 lines of 24pt overflow the default page.
      Array.from({ length: 30 }, () => paragraph(text('Fill'))).join(''),
    ];
    for (const rest of starts) {
      const pages = pagesOf(paragraph(text('One')) + rest, MINIMUM);
      expect(pages).toHaveLength(2);
      for (const page of pages) {
        expect(page[0]).toEqual({ top: 0, ...NATURAL });
        if (page[1] && page[1].height === 24) expect(page[1].top).toBeCloseTo(14, 6);
      }
    }
  });

  test('warm layouts with a shared cache match cold layouts for each option', () => {
    const document = documentOf(
      paragraph(text('One')) + paragraph(text('Two')) + HARD_BREAK + paragraph(text('Three'))
    );
    const session = createLayoutSession();
    const cache = createParagraphLayoutCache();
    const cascades = ['', MINIMUM, TOP, MINIMUM + TOP].map((option) => cascade(option));
    const boxes = (layout: ReturnType<typeof layoutSemanticDocument>) =>
      linesOf(layout).map((line) => [line.box.y, line.box.height, line.baseline]);
    for (let round = 0; round < 2; round++)
      for (const styleCascade of cascades) {
        const cold = layoutSemanticDocument(document, 1, { measurer, styleCascade });
        const options = { measurer, styleCascade, session, cache };
        const warm = layoutSemanticDocument(document, 1, options);
        expect(boxes(warm)).toEqual(boxes(cold));
        // Nothing changed, so the next pass returns the same pages.
        expect(layoutSemanticDocument(document, 1, options).pages[0]).toBe(warm.pages[0]!);
      }
  });

  test('text effects, list markers, and inline pictures keep their natural line', () => {
    const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml';
    const shadow =
      '<w14:shadow w14:blurRad="50800" w14:dist="0" w14:dir="0" w14:sx="100000" w14:sy="100000" w14:kx="0" w14:ky="0" w14:algn="tl"><w14:srgbClr w14:val="000000"/></w14:shadow>';
    const cx = 254000;
    const picture =
      `<w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wp:extent cx="${cx}" cy="${cx}"/><wp:docPr id="1" name="p"/>` +
      '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
      '<pic:nvPicPr><pic:cNvPr id="1" name=""/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:embed="rId1"/></pic:blipFill>' +
      `<pic:spPr><a:xfrm><a:ext cx="${cx}" cy="${cx}"/></a:xfrm><a:prstGeom prst="rect"/></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>`;
    const numbering = part(
      `<w:numbering xmlns:w="${W}"><w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:start w:val="1"/>` +
        '<w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:lvlJc w:val="left"/><w:rPr><w:sz w:val="32"/></w:rPr>' +
        '</w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num></w:numbering>',
      '/word/numbering.xml'
    );
    const cases = [
      { run: `<w:r><w:rPr><w:sz w:val="22"/>${shadow}</w:rPr>${text('One')}</w:r>`, pPr: '' },
      {
        run: `<w:r>${size(22)}${text('One')}</w:r>`,
        pPr: '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>',
      },
      { run: `<w:r>${size(22)}${text('One')}${picture}</w:r>`, pPr: '' },
    ];
    const first = ({ run, pPr }: (typeof cases)[number], line: number, rule: string) => {
      const document = part(
        `<w:document xmlns:w="${W}" xmlns:w14="${W14}"><w:body><w:p><w:pPr>${pPr}` +
          `<w:spacing w:before="0" w:after="0" w:line="${line}" w:lineRule="${rule}"/></w:pPr>${run}</w:p></w:body></w:document>`,
        '/word/document.xml'
      );
      const atoms = indexInlineDrawingProjectionsInPart(document);
      const record = linesOf(
        layoutSemanticDocument(document, 1, {
          measurer,
          styleCascade: cascade(MINIMUM),
          numberingIndex: buildNumberingIndex(numbering.root),
          inlineDrawingLayout: {
            ownerPartName: '/word/document.xml',
            projectionForAtom: (id) => atoms.get(id) ?? null,
            project: (node) =>
              atoms.get(node.id) ??
              projectDrawing(node, {
                ownerPartName: '/word/document.xml',
                limits: DEFAULT_DRAWING_PROJECTION_LIMITS,
              }),
            resourceOf: () => ({ kind: 'pending' }) as never,
          },
        })
      )[0]!;
      const drawing = record.drawings?.[0];
      return {
        height: record.box.height,
        baseline: record.baseline,
        leading: record.leading ?? 0,
        drawing: drawing?.y ?? 0,
        paint: drawing?.paintBounds.y ?? 0,
        drawings: record.drawings?.length ?? 0,
      };
    };
    cases.forEach((content, index) => {
      const single = first(content, 240, 'auto');
      const top = first(content, 1200, 'atLeast');
      expect(single.height).toBeGreaterThan(NATURAL.height);
      expect(single.drawings).toBe(index === 2 ? 1 : 0);
      for (const key of Object.keys(single) as (keyof typeof single)[])
        expect(top[key]).toBeCloseTo(single[key], 6);
    });
  });

  test('a line on a document grid returns to its snapped height', () => {
    const section = '<w:sectPr><w:docGrid w:type="lines" w:linePitch="360"/></w:sectPr>';
    const [auto] = pagesOf(paragraph(text('One'), 240, 'auto') + section, '');
    const [off] = pagesOf(paragraph(text('One'), 800) + section, '');
    const [on] = pagesOf(paragraph(text('One'), 800) + section, MINIMUM);
    expect(off![0]!.height).toBeGreaterThan(auto![0]!.height);
    expect(on![0]!.height).toBeCloseTo(auto![0]!.height, 6);
    expect(on![0]!.baseline).toBeCloseTo(auto![0]!.baseline, 6);
  });
});

describe('a broken line without its minimum', () => {
  const AT_LEAST: ParagraphLineSpacing = { rule: 'atLeast', value: 24 };
  /** A 14pt line that `spacing` made 24pt tall, with `extra` fields on top. */
  function broken(extra: Partial<PendingLine> = {}): PendingLine {
    const spaced = applyLineSpacing(AT_LEAST, 14, 11.2);
    return {
      spans: [],
      start: 0,
      end: 0,
      width: 0,
      drawings: [],
      height: spaced.height,
      baseline: spaced.baseline,
      leading: spaced.baseline - 11.2,
      minimumRise: spaced.baseline - 11.2,
      ...extra,
    } as unknown as PendingLine;
  }
  const on = { suppressSpacingAtTopOfPage: true } as const;

  test('keeps the broken line, and returns the same object each time', () => {
    const line = Object.freeze(broken());
    const top = pageTopLine(line, AT_LEAST, on, true);
    expect(top).toMatchObject({ height: 14, leading: 0 });
    expect(top.baseline).toBeCloseTo(11.2, 6);
    expect(line.height).toBe(24);
    expect(pageTopLine(line, AT_LEAST, on, true)).toBe(top);
    expect(pageTopLine(top, AT_LEAST, on, true)).toBe(top);
    expect(pageTopLine(top, AT_LEAST, on, false)).toBe(line);
  });

  test('documents with different options can share one broken line', () => {
    const line = broken();
    const other = { suppressTopSpacing: true } as const;
    const natural = pageTopLine(line, AT_LEAST, on, true);
    const lifted = pageTopLine(natural, AT_LEAST, other, true);
    expect(lifted.height).toBeCloseTo(24 - (24 - 9.6), 6);
    expect(pageTopLine(lifted, AT_LEAST, on, true)).toBe(natural);
    expect(pageTopLine(lifted, AT_LEAST, undefined, true)).toBe(line);
  });

  test('keeps the room of a text effect and moves the character fill with the text', () => {
    // 3pt of effect room above the text is not part of the minimum.
    const line = broken({
      leading: 13,
      characterFillBand: { top: 10, height: 14 },
    } as unknown as Partial<PendingLine>);
    const top = pageTopLine(line, AT_LEAST, on, true);
    expect(top.leading).toBeCloseTo(3, 6);
    expect(top.characterFillBand!.top).toBeCloseTo(0, 6);
    expect(line.characterFillBand!.top).toBe(10);
  });
});
