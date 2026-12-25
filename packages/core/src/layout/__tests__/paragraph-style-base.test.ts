// ECMA-376 Part 1, 17.7.2 (Style Hierarchy): defaults, then the paragraph style, then direct
// formatting. Body paragraphs of one style reuse that style's folded levels; each paragraph's
// own `w:pPr` (`CT_PPr`, 17.3.1.26), `w:tabs` (`CT_Tabs`, 17.3.1.38) and `w:pBdr` (`CT_PBdr`,
// 17.3.1.24) still apply on top.
import { describe, expect, test } from 'bun:test';
import { neighbourParagraphStyle } from '../contextual-paragraph-spacing.ts';
import { listWalkPrelude, paragraphListPrelude } from '../list-paragraph-prelude.ts';
import { readOoxmlPart, type OoxmlElement } from '@docx-editor.dev/core/store';
import { createFixedMeasurer } from '../fixed-measurer.ts';
import { paragraphMarkStyles } from '../paragraph-mark-styles.ts';
import {
  cascadeBodyParagraph,
  cascadeParagraphTiers,
  paragraphStyleBase,
} from '../paragraph-style-base.ts';
import { cascadedParagraphBorders } from '../paragraph-style.ts';
import { cascadedTabStops, tabStopsFingerprint } from '../paragraph-tabs.ts';
import {
  buildStyleCascadeTable,
  cascadeParagraphFormatting,
  resolveParagraphLayoutInputs,
} from '../style-cascade.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

const STYLES =
  `<w:docDefaults><w:rPrDefault><w:rPr><w:b/><w:sz w:val="22"/></w:rPr></w:rPrDefault>` +
  `<w:pPrDefault><w:pPr><w:spacing w:after="160"/></w:pPr></w:pPrDefault></w:docDefaults>` +
  `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/>` +
  `<w:pPr><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs></w:pPr></w:style>` +
  `<w:style w:type="paragraph" w:styleId="Boxed"><w:name w:val="Boxed"/>` +
  `<w:basedOn w:val="Normal"/><w:pPr><w:pBdr><w:top w:val="single" w:sz="4" w:space="1"/>` +
  `<w:bottom w:val="single" w:sz="4" w:space="1"/></w:pBdr><w:ind w:left="720"/></w:pPr>` +
  `<w:rPr><w:b/><w:i/></w:rPr></w:style>` +
  `<w:style w:type="character" w:styleId="Mark"><w:name w:val="Mark"/>` +
  `<w:rPr><w:sz w:val="40"/></w:rPr></w:style>`;

function styles(extra = ''): ReturnType<typeof buildStyleCascadeTable> {
  const result = readOoxmlPart(`<w:styles xmlns:w="${W}">${STYLES}${extra}</w:styles>`, {
    name: '/word/styles.xml',
    contentType: 'app/xml',
  });
  if (!result.ok) throw new Error(result.reason);
  return buildStyleCascadeTable(result.part.root);
}

function paragraphs(body: string): OoxmlElement[] {
  const result = readOoxmlPart(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`, {
    name: '/word/document.xml',
    contentType: 'app/xml',
  });
  if (!result.ok) throw new Error(result.reason);
  return result.part.root.children[0]!.children as OoxmlElement[];
}

describe('paragraph style levels shared by body paragraphs', () => {
  test('paragraphs of one style share its folded levels, per cascade table', () => {
    const table = styles();
    const [a, b, plain] = paragraphs(
      `<w:p><w:pPr><w:pStyle w:val="Boxed"/></w:pPr><w:r><w:t>a</w:t></w:r></w:p>` +
        `<w:p><w:pPr><w:pStyle w:val="Boxed"/><w:jc w:val="center"/></w:pPr></w:p>` +
        `<w:p><w:r><w:t>c</w:t></w:r></w:p>`
    );
    const first = resolveParagraphLayoutInputs(a!, 400, table);
    const second = resolveParagraphLayoutInputs(b!, 400, table);
    const normal = resolveParagraphLayoutInputs(plain!, 400, table);
    expect(second.inheritedRunProperties).toBe(first.inheritedRunProperties);
    expect(second.tabStops).toBe(first.tabStops);
    expect(second.borders).toBe(first.borders);
    expect(normal.inheritedRunProperties).not.toBe(first.inheritedRunProperties);
    expect(first.styleId).toBe('Boxed');
    expect(normal.styleId).toBe('Normal');
    // The direct `w:jc` still applies on top of the shared levels.
    expect(second.alignment).toBe('center');
    expect(first.alignment).not.toBe('center');
    // A new table, as after a styles edit, never reads the old table's levels.
    const rebuilt = resolveParagraphLayoutInputs(a!, 400, styles());
    expect(rebuilt.inheritedRunProperties).not.toBe(first.inheritedRunProperties);
    expect(rebuilt.inheritedRunProperties).toEqual(first.inheritedRunProperties);
  });

  test('direct tabs, borders and mark properties fold over the shared levels', () => {
    const table = styles();
    const [tabs, border, mark] = paragraphs(
      `<w:p><w:pPr><w:pStyle w:val="Boxed"/><w:tabs><w:tab w:val="clear" w:pos="720"/>` +
        `<w:tab w:val="right" w:pos="4000"/></w:tabs></w:pPr></w:p>` +
        `<w:p><w:pPr><w:pStyle w:val="Boxed"/><w:pBdr><w:top w:val="nil"/></w:pBdr></w:pPr></w:p>` +
        `<w:p><w:pPr><w:pStyle w:val="Boxed"/><w:rPr><w:rStyle w:val="Mark"/></w:rPr></w:pPr></w:p>`
    );
    for (const paragraph of [tabs!, border!, mark!]) {
      const inputs = resolveParagraphLayoutInputs(paragraph, 400, table);
      const pPr = paragraph.children[0];
      const nodes = cascadeParagraphFormatting(table, pPr).paragraphPropertyNodes;
      expect(nodes.at(-1)).toBe(pPr!);
      expect(inputs.tabStops).toEqual(cascadedTabStops(nodes));
      expect(inputs.tabStopsCacheToken).toBe(tabStopsFingerprint(cascadedTabStops(nodes)));
      expect(inputs.borders).toEqual(cascadedParagraphBorders(nodes));
    }
    const tabbed = resolveParagraphLayoutInputs(tabs!, 400, table);
    expect(tabbed.tabStops.stops.map((stop) => [stop.positionPt, stop.alignment])).toEqual([
      [200, 'right'],
    ]);
    const unboxed = resolveParagraphLayoutInputs(border!, 400, table);
    expect(unboxed.borders.top).toBeUndefined();
    expect(unboxed.borders.bottom).toBeDefined();
    const marked = resolveParagraphLayoutInputs(mark!, 400, table);
    expect(marked.markRunProperties).not.toBe(marked.inheritedRunProperties);
    expect(
      marked.markRunProperties.some((p) => p.localName === 'sz' && p.attributes?.val === '40')
    ).toBe(true);
  });

  test('a numbering removal still resets the style indent', () => {
    const table = styles();
    const [removed, kept] = paragraphs(
      `<w:p><w:pPr><w:pStyle w:val="Boxed"/><w:numPr><w:numId w:val="0"/></w:numPr></w:pPr></w:p>` +
        `<w:p><w:pPr><w:pStyle w:val="Boxed"/></w:pPr></w:p>`
    );
    expect(resolveParagraphLayoutInputs(removed!, 400, table).indent.left).toBe(0);
    expect(resolveParagraphLayoutInputs(kept!, 400, table).indent.left).toBe(36);
  });
});

// The paragraph mark's w:rPr (CT_ParaRPr, ECMA-376 Part 1 §17.3.1.29)
// can inherit w:vertAlign (CT_VerticalAlignRun, §17.3.2.42). Its line
// height depends on whether compatibility changed the inherited run list.
for (const alignment of ['subscript', 'superscript'] as const) {
  test('disabling ligatures keeps the inherited ' + alignment + ' mark metrics', () => {
    const stylesXml =
      `<w:styles xmlns:w="${W}" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml">` +
      '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:rPr>' +
      `<w:sz w:val="40"/><w:vertAlign w:val="${alignment}"/><w14:ligatures w14:val="standard"/>` +
      '</w:rPr></w:style></w:styles>';
    const part = readOoxmlPart(stylesXml, { name: '/word/styles.xml', contentType: 'app/xml' });
    if (!part.ok) throw new Error(part.reason);
    const table = {
      ...buildStyleCascadeTable(part.part.root),
      disableOptionalLigatures: true as const,
    };
    const [paragraph] = paragraphs('<w:p><w:r><w:t>x</w:t></w:r></w:p>');
    const measurer = createFixedMeasurer();
    const inputs = resolveParagraphLayoutInputs(paragraph!, 400, table);
    const mark = paragraphMarkStyles(
      inputs.markRunProperties,
      inputs.inheritedRunProperties,
      undefined,
      measurer,
      true
    );
    expect(mark.lineStart.verticalAlign).toBe(alignment);
    expect(mark.cascade.verticalAlign).toBe(alignment);
    expect(measurer.lineMetrics(mark.lineStart).height).toBeLessThan(20);
    const { disableOptionalLigatures, ...enabledTable } = table;
    expect(disableOptionalLigatures).toBe(true);
    const enabled = resolveParagraphLayoutInputs(paragraph!, 400, enabledTable);
    expect(enabled.markRunProperties).toBe(enabled.inheritedRunProperties);
  });
}

test('unknown paragraph style IDs share the fallback without changing the requested ID', () => {
  // w:pStyle (CT_String, ECMA-376 Part 1 §17.3.1.27) can name an undefined style.
  const table = styles();
  const fallback = paragraphStyleBase(table, null);
  const unknown = Array.from({ length: 1024 }, (_, i) => 'Missing' + i);
  const shared = new Set(unknown.map((id) => paragraphStyleBase(table, id)));
  expect(shared.size).toBe(1);
  expect(shared.has(fallback)).toBe(true);
  const [a, b] = paragraphs(
    '<w:p><w:pPr><w:pStyle w:val="Missing1"/></w:pPr></w:p>' +
      '<w:p><w:pPr><w:pStyle w:val="Missing2"/></w:pPr></w:p>'
  );
  expect(resolveParagraphLayoutInputs(a!, 400, table).styleId).toBe('Normal');
  const noDefault = { ...table, defaultParagraphStyleId: null };
  const first = resolveParagraphLayoutInputs(a!, 400, noDefault);
  const second = resolveParagraphLayoutInputs(b!, 400, noDefault);
  expect(first.styleId).toBe('Missing1');
  expect(second.styleId).toBe('Missing2');
  expect(first.inheritedRunProperties).toBe(second.inheritedRunProperties);
});

test('direct formatting does not mutate shared style values', () => {
  const table = styles();
  const base = paragraphStyleBase(table, 'Boxed');
  const read = () => [
    base.runProperties,
    base.inheritedParagraphProperties,
    base.tabs(),
    base.borders(),
  ];
  const before = structuredClone(read());
  const [direct] = paragraphs(
    '<w:p><w:pPr><w:pStyle w:val="Boxed"/><w:rPr><w:b/></w:rPr><w:pBdr><w:top w:val="nil"/></w:pBdr>' +
      '<w:tabs><w:tab w:val="clear" w:pos="720"/></w:tabs></w:pPr></w:p>'
  );
  resolveParagraphLayoutInputs(direct!, 400, table);
  expect(read()).toEqual(before);
});

// A removal can occur on a style (w:style, CT_Style, ECMA-376 Part 1 §17.7.4.17)
// or on the paragraph. Compare every combination with the full cascade.
test('shared paragraph properties match all levels across numbering resets and direct formatting', () => {
  const remove = '<w:numPr><w:numId w:val="0"/></w:numPr>';
  const reset = (id: string, parent: string, props: string) =>
    `<w:style w:type="paragraph" w:styleId="${id}"><w:basedOn w:val="${parent}"/>` +
    `<w:pPr>${props}</w:pPr></w:style>`;
  const table = styles(
    reset('Reset', 'Boxed', remove) +
      reset('Reindent', 'Reset', '<w:ind w:left="360"/>') +
      reset('OwnIndent', 'Boxed', remove + '<w:ind w:left="480"/>') +
      reset('Restore', 'Reset', '<w:numPr><w:numId w:val="2"/></w:numPr>')
  );
  const ids = ['Normal', 'Boxed', 'Mark', 'Missing', 'Reset', 'Reindent', 'OwnIndent', 'Restore'];
  // w:ilvl alone (CT_DecimalNumber, §17.9.3) does not cancel a
  // style removal. Include a malformed w:numId without a value too.
  const numbers = [
    '',
    remove,
    '<w:numPr/>',
    '<w:numPr><w:ilvl w:val="1"/></w:numPr>',
    '<w:numPr><w:numId/></w:numPr>',
    '<w:numPr><w:numId w:val="2"/></w:numPr>',
  ];
  const indents = [
    '',
    '<w:ind w:left="240"/>',
    '<w:ind w:right="480"/>',
    '<w:ind w:firstLine="120"/>',
  ];
  const marks = [
    '',
    '<w:rPr/>',
    '<w:rPr><w:rStyle w:val="Mark"/></w:rPr>',
    '<w:rPr><w:b/></w:rPr>',
  ];
  const xml: string[] = [];
  for (const id of ids) {
    for (const number of numbers) {
      for (const indent of indents) {
        for (const mark of marks) {
          xml.push(`<w:p><w:pPr><w:pStyle w:val="${id}"/>${number}${indent}${mark}</w:pPr></w:p>`);
        }
      }
    }
  }
  const generated = paragraphs(xml.join(''));
  expect(generated).toHaveLength(768);
  // Every block of sixteen has one style and numbering state. Different
  // direct indents and marks leave the inherited properties unchanged.
  for (let i = 0; i < generated.length; i += 16) {
    const first = cascadeParagraphFormatting(table, generated[i]!.children[0]);
    const last = cascadeParagraphFormatting(table, generated[i + 15]!.children[0]);
    expect(first.inheritedParagraphProperties).toBe(last.inheritedParagraphProperties);
  }
  for (const paragraph of generated) {
    const direct = paragraph.children[0];
    const shared = cascadeBodyParagraph(table, direct)?.cascaded;
    const full = cascadeParagraphTiers(table, direct);
    expect(shared).toEqual(full);
    expect(shared!.runProperties === shared!.markRunProperties).toBe(
      full.runProperties === full.markRunProperties
    );
  }
});

test('spacing and list classification agree with the complete cascade', () => {
  const table = styles(
    '<w:style w:type="paragraph" w:styleId="Numbered"><w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr></w:style>' +
      '<w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Numbered"/></w:style>' +
      '<w:style w:type="paragraph" w:styleId="Title"><w:pPr><w:outlineLvl w:val="3"/></w:pPr></w:style>'
  );
  for (const properties of [
    '',
    '<w:pStyle w:val="Boxed"/>',
    '<w:pStyle w:val="Child"/>',
    '<w:pStyle w:val="Title"/>',
    '<w:pStyle w:val="Missing"/>',
    '<w:pStyle w:val="Mark"/>',
    '<w:pStyle w:val="Heading 2"/>',
    '<w:pStyle w:val="Numbered"/><w:numPr><w:numId w:val="0"/></w:numPr>',
    '<w:numPr><w:numId w:val="1"/></w:numPr>',
    '<w:outlineLvl w:val="2"/>',
    '<x:pStyle w:val="Numbered"/>',
    '<w:pStyle x:val="Numbered"/>',
    '<w:pStyle w:val="Boxed"/><w:pStyle w:val=""/>',
  ]) {
    const [p] = paragraphs(`<w:p xmlns:x="urn:extra"><w:pPr>${properties}</w:pPr></w:p>`);
    const walk = listWalkPrelude(p!, table);
    const full = paragraphListPrelude(p!, table);
    expect(walk?.numPr ?? null).toEqual(full.numPr);
    expect(walk?.outlineLevel ?? null).toEqual(full.outlineLevel);
    expect(neighbourParagraphStyle(p, table)).toBe(
      cascadeParagraphFormatting(table, p!.children[0]).styleId
    );
  }
  const plain = paragraphs('<w:p><w:pPr><w:jc w:val="center"/></w:pPr></w:p>')[0]!;
  expect(listWalkPrelude(plain, table)).toBeUndefined();
  const empty = buildStyleCascadeTable(null);
  expect(listWalkPrelude(plain, empty)).toBeUndefined();
  const [heading] = paragraphs('<w:p><w:pPr><w:pStyle w:val="Heading 3"/></w:pPr></w:p>');
  expect(listWalkPrelude(heading!, empty)?.outlineLevel).toBe(2);
});
