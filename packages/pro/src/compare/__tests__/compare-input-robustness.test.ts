/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Untrusted inputs: a compare returns a redline or a typed refusal, never an exception, and a
// deleted or inserted trailing paragraph keeps each paragraph's text in its own paragraph.
import { describe, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { readOoxmlPackage, type OoxmlNode, type OoxmlPackage } from '@docx-editor.dev/core/store';
import {
  W_NS,
  buildDocx,
  type DocSpec,
} from '../../../../../scripts/compare-corpus/docx-builder.ts';
import { compareDocuments } from '../index.ts';
import { comparePackages } from '../compare-documents.ts';
import { elementChildren, isElement, type ElementNode } from '../xml-fragments.ts';

const DATE = new Date('2026-01-10T12:00:00Z');
const compare = (base: Uint8Array, revised: Uint8Array) =>
  compareDocuments(base, revised, { authorName: 'Test', date: DATE });

/** Text of each body paragraph after accepting or rejecting all, read paragraph by paragraph. */
function views(bytes: Uint8Array) {
  const read = readOoxmlPackage(bytes);
  if (!read.ok) throw new Error(read.reason);
  const root = read.package.parts.get(read.package.mainDocumentPart)!.root;
  const body = elementChildren(root).find((child) => child.localName === 'body')!;
  const accept: string[] = [];
  const reject: string[] = [];
  const text = (node: OoxmlNode, skip: string, into: string[], under = false): void => {
    if (!isElement(node)) {
      if (under) into.push(node.value);
      return;
    }
    if (node.localName === skip) return;
    const holds = node.localName === 't' || node.localName === 'delText';
    for (const child of node.children) text(child, skip, into, under || holds);
  };
  const paragraphs = (node: ElementNode): ElementNode[] =>
    elementChildren(node).flatMap((child) =>
      child.localName === 'p' ? [child] : paragraphs(child)
    );
  for (const p of paragraphs(body)) {
    const yes: string[] = [];
    const no: string[] = [];
    // Accept: text outside deletions (`w:delText` only ever sits in a deletion).
    text(p, 'del', yes);
    text(p, 'ins', no);
    if (yes.join('').trim()) accept.push(yes.join('').trim());
    if (no.join('').trim()) reject.push(no.join('').trim());
  }
  const xml = strFromU8(unzipSync(bytes)['word/document.xml']!);
  return { accept, reject, ins: /<w:ins\b/.test(xml), del: /<w:del\b/.test(xml) };
}

const FIRST = 'The first lamp is lit.';
const SECOND = 'The second lamp is lit.';
const para = (text: string, pPr = '', rPr = '', attrs = '') =>
  `<w:p${attrs}>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ''}<w:r>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ''}<w:t>${text}</w:t></w:r></w:p>`;

const manyAttributes = Array.from({ length: 2_000 }, (_, i) => ` a${i}="0"`).join('');
const styleCycle =
  '<w:style w:type="paragraph" w:styleId="CycleA"><w:name w:val="Cycle A"/><w:basedOn w:val="CycleB"/></w:style>' +
  '<w:style w:type="paragraph" w:styleId="CycleB"><w:name w:val="Cycle B"/><w:basedOn w:val="CycleC"/></w:style>' +
  '<w:style w:type="paragraph" w:styleId="CycleC"><w:name w:val="Cycle C"/><w:basedOn w:val="CycleA"/></w:style>';

/**
 * The original's first paragraph, then a second paragraph that the revised document lacks. The
 * revised document holds `second` (by default {@link SECOND}) and the first paragraph is `first`
 * (by default {@link FIRST}).
 */
const TRAILING: Record<string, DocSpec & { first?: string; second?: string }> = {
  plain: { body: para(FIRST) + para('Extra.') },
  'a run size at the integer limit': {
    body:
      para(FIRST) + para('Giant.', '', '<w:sz w:val="2147483647"/><w:szCs w:val="2147483647"/>'),
  },
  'a style inheritance cycle': {
    body: para(FIRST, '<w:pStyle w:val="CycleA"/>') + para('Listed.', '<w:pStyle w:val="CycleB"/>'),
    extraStyles: styleCycle,
  },
  'thousands of attributes on a paragraph': {
    body: para(FIRST) + para('Attributes.', '', '', manyAttributes),
  },
  'a changed word next to the paragraph': {
    body: para('The first.') + para('Extra.'),
    first: 'The first.',
    second: 'The second.',
  },
};

describe('a trailing paragraph only one document has', () => {
  for (const [name, { first = FIRST, second = SECOND, ...spec }] of Object.entries(TRAILING)) {
    test(`is deleted or inserted whole: ${name}`, () => {
      const longer = buildDocx(spec);
      const shorter = buildDocx({ body: para(second) });
      for (const [base, revised, original] of [
        [longer, shorter, 'longer'],
        [shorter, longer, 'shorter'],
      ] as const) {
        const result = compare(base, revised);
        if (!result.ok) throw new Error(result.message);
        const { accept, reject, ins, del } = views(result.bytes);
        const [kept, other] = original === 'longer' ? [accept, reject] : [reject, accept];
        // The one-paragraph side reads as one paragraph, its full stop included.
        expect(kept).toEqual([second]);
        expect(other[0]).toBe(first);
        expect(other.length).toBe(2);
        expect(ins && del).toBe(true);
        expect(result.revisionCount).toBeGreaterThan(0);
      }
    });
  }
});

/**
 * Paragraph texts of the main story after accepting or rejecting all. A deleted mark on accept,
 * or an inserted mark on reject, joins its paragraph to the next one.
 */
function paragraphTexts(bytes: Uint8Array, mode: 'accept' | 'reject'): string[] {
  const root = read(bytes).parts.get(read(bytes).mainDocumentPart)!.root;
  const skip = mode === 'accept' ? 'del' : 'ins';
  const out: string[] = [];
  let current = '';
  const visit = (node: OoxmlNode): void => {
    if (!isElement(node) || node.localName === skip) return;
    if (node.localName === 'pPr' || node.localName === 'rPr') return;
    if (node.localName === 't' || node.localName === 'delText') {
      for (const child of node.children) if (!isElement(child)) current += child.value;
      return;
    }
    node.children.forEach(visit);
    if (node.localName !== 'p') return;
    const pPr = elementChildren(node).find((child) => child.localName === 'pPr');
    const rPr = pPr && elementChildren(pPr).find((child) => child.localName === 'rPr');
    if (rPr && elementChildren(rPr).some((child) => child.localName === skip)) return;
    out.push(current);
    current = '';
  };
  visit(root);
  return out;
}

describe('a trailing paragraph next to a changed word', () => {
  const cell = (body: string) =>
    `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tc>${body}</w:tc></w:tr></w:tbl><w:p/>`;
  for (const [name, wrap] of [
    ['in the body', (body: string) => body],
    ['in a table cell', cell],
  ] as const) {
    test(`keeps the full stop and the whole paragraph: ${name}`, () => {
      const long = buildDocx({ body: wrap(para('The first.') + para('Extra.')) });
      const short = buildDocx({ body: wrap(para('The second.')) });
      const tail = name === 'in the body' ? [] : [''];
      for (const [base, revised] of [
        [long, short],
        [short, long],
      ] as const) {
        const result = compare(base, revised);
        if (!result.ok) throw new Error(result.message);
        const [longer, shorter] = [
          ['The first.', 'Extra.', ...tail],
          ['The second.', ...tail],
        ];
        expect(paragraphTexts(result.bytes, 'accept')).toEqual(base === long ? shorter : longer);
        expect(paragraphTexts(result.bytes, 'reject')).toEqual(base === long ? longer : shorter);
        const xml = strFromU8(unzipSync(result.bytes)['word/document.xml']!);
        const paragraphs = xml.match(/<w:p\b[\s\S]*?<\/w:p>/g)!;
        // The full stop stays equal text in the kept paragraph.
        expect(paragraphs[0]).toContain('<w:t>.</w:t>');
        // The other paragraph is inserted or deleted as a whole.
        expect(paragraphs[1]).toMatch(/<w:(ins|del)\b[^>]*><w:r><w:(t|delText)>Extra\.<\/w:\2>/);
      }
    });
  }
});

describe('a trailing paragraph whose text ends the paragraph before it', () => {
  // The equal text could pair with either paragraph; the change stays a whole paragraph.
  for (const [longer, kept] of [
    [['Regards, Jane Doe', 'Jane Doe'], 'Regards, Jane Doe'],
    [['Until the end of it', 'end of it'], 'Until the end of it'],
  ] as const) {
    test(`leaves the earlier paragraph whole: ${longer.join(' / ')}`, () => {
      const long = buildDocx({ body: longer.map((text) => para(text)).join('') });
      const short = buildDocx({ body: para(kept) });
      for (const [base, revised] of [
        [long, short],
        [short, long],
      ] as const) {
        const result = compare(base, revised);
        if (!result.ok) throw new Error(result.message);
        const xml = strFromU8(unzipSync(result.bytes)['word/document.xml']!);
        const first = /<w:p\b[\s\S]*?<\/w:p>/.exec(xml)![0];
        // The first paragraph holds no text change, only the second one changes.
        expect(first).not.toMatch(/<w:(?:ins|del)\b[^>]*>\s*<w:r\b/);
        const { accept, reject } = views(result.bytes);
        expect(base === long ? reject : accept).toEqual([...longer]);
        expect(base === long ? accept : reject).toEqual([kept]);
      }
    });
  }
});

const MC = 'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"';
const ZZ = 'xmlns:zz="urn:example:zz"';
const XSI = 'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"';

/** Prefixes named in attribute values and declared on an ancestor below the part root. */
const ANCESTOR_DECLARED: Record<string, string> = {
  'run properties': `<w:p ${ZZ}><w:r><w:rPr ${MC} mc:Ignorable="zz"><w:b/></w:rPr><w:t>one</w:t></w:r></w:p>`,
  'a custom XML type': `<w:p ${ZZ} ${XSI}><w:r><w:t>one</w:t></w:r><w:customXml w:element="a" xsi:type="zz:t"><w:r><w:t>x</w:t></w:r></w:customXml></w:p>`,
  'content control properties': `<w:sdt ${ZZ}><w:sdtPr ${MC} mc:Ignorable="zz"/><w:sdtContent><w:p><w:r><w:t>one</w:t></w:r></w:p></w:sdtContent></w:sdt>`,
  'table properties': `<w:tbl ${ZZ}><w:tblPr ${MC} mc:Ignorable="zz"/><w:tblGrid><w:gridCol w:w="100"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>one</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:p/>`,
  'an alternate content choice': `<w:p ${ZZ}><w:r><mc:AlternateContent ${MC}><mc:Choice Requires="zz"><w:t>one</w:t></mc:Choice><mc:Fallback><w:t>one</w:t></mc:Fallback></mc:AlternateContent></w:r></w:p>`,
};

describe('namespace prefixes declared below the part root', () => {
  for (const [name, body] of Object.entries(ANCESTOR_DECLARED)) {
    test(`compare without a refusal: ${name}`, () => {
      const a = buildDocx({ body });
      for (const other of [para('two'), body.replaceAll('one', 'two')]) {
        const b = buildDocx({ body: other });
        for (const [x, y] of [
          [a, b],
          [b, a],
        ] as const) {
          const result = compare(x, y);
          expect(result).toMatchObject({ ok: true, changed: true });
        }
      }
    });
  }
});

function read(bytes: Uint8Array): OoxmlPackage {
  const result = readOoxmlPackage(bytes);
  if (!result.ok) throw new Error(result.reason);
  return result.package;
}

/**
 * `pkg` with each `mc:Ignorable` value in one part (by default the main story) naming a prefix
 * that nothing declares. The reader refuses such a file, so only a caller-built package can
 * hold one.
 */
function withUndeclaredIgnorable(pkg: OoxmlPackage, name = pkg.mainDocumentPart): OoxmlPackage {
  const change = (node: OoxmlNode): OoxmlNode => {
    if (!isElement(node)) return node;
    return {
      ...node,
      children: node.children.map(change),
      attributes: node.attributes.map((attribute) =>
        attribute.localName === 'Ignorable' ? { ...attribute, value: 'undeclared' } : attribute
      ),
    } as unknown as OoxmlNode;
  };
  const part = pkg.parts.get(name)!;
  const parts = new Map(pkg.parts);
  parts.set(part.name, { ...part, root: change(part.root) } as typeof part);
  return { ...pkg, parts };
}

describe('a fragment the compare cannot write back as XML', () => {
  const body = `<w:p><w:r><w:rPr ${ZZ} ${MC} mc:Ignorable="zz"><w:b/></w:rPr><w:t>one</w:t></w:r></w:p>`;
  const broken = withUndeclaredIgnorable(read(buildDocx({ body })));
  const plain = read(buildDocx({ body: para('two') }));

  test('refuses with a typed result that names the document', () => {
    const asOriginal = comparePackages(broken, plain, { date: DATE });
    expect(asOriginal).toMatchObject({ ok: false, code: 'invalidOriginal' });
    if (!asOriginal.ok) expect(asOriginal.message).toContain('(undeclared-prefix)');
    expect(comparePackages(plain, broken, { date: DATE })).toMatchObject({
      ok: false,
      code: 'invalidRevised',
    });
  });

  test('names the document when the part is not a story', () => {
    // The styles part is written outside the story fragments: the refusal still names the side.
    const style = `<w:style w:type="character" w:styleId="Marked"><w:name w:val="Marked"/><w:rPr ${ZZ} ${MC} mc:Ignorable="zz"><w:b/></w:rPr></w:style>`;
    const styled = read(buildDocx({ body: para('one'), extraStyles: style }));
    const brokenStyles = withUndeclaredIgnorable(styled, '/word/styles.xml');
    for (const [base, revised, code] of [
      [brokenStyles, plain, 'invalidOriginal'],
      [plain, brokenStyles, 'invalidRevised'],
    ] as const) {
      const result = comparePackages(base, revised, { date: DATE });
      expect(result).toMatchObject({ ok: false, code });
      if (!result.ok) expect(result.message).toEndWith('(undeclared-prefix): /word/styles.xml.');
    }
  });

  test('a defect is not turned into a refusal', () => {
    expect(() => comparePackages(null as unknown as OoxmlPackage, plain)).toThrow(TypeError);
  });
});

describe('refusal messages', () => {
  test('a document that cannot be read states the cause', () => {
    const nested = '<w:sdt><w:sdtContent>'.repeat(300) + '</w:sdtContent></w:sdt>';
    const deep = buildDocx({
      body:
        nested.replace(/<\/w:sdtContent><\/w:sdt>$/, '') + '</w:sdtContent></w:sdt>'.repeat(300),
    });
    const plain = buildDocx({ body: para('one') });
    const result = compare(deep, plain);
    expect(result).toMatchObject({ ok: false, code: 'invalidOriginal' });
    if (!result.ok)
      expect(result.message).toBe(
        'The original document cannot be read: XML nesting exceeds the depth limit of 256 levels (too-deep): /word/document.xml.'
      );
    const header = new Uint8Array(512);
    header.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    const legacy = compare(plain, header);
    expect(legacy).toMatchObject({ ok: false, code: 'invalidRevised' });
    if (!legacy.ok)
      expect(legacy.message).toContain('compound file (CFB) in a legacy binary format');
  });

  test('a size refusal names the limit', () => {
    const many = buildDocx({ body: '<w:p/>'.repeat(100_001) });
    const result = compare(many, buildDocx({ body: para('one') }));
    expect(result).toMatchObject({ ok: false, code: 'tooLarge' });
    if (!result.ok) expect(result.message).toMatch(/hold \d+ blocks .*the limit is 100000\.$/);
  });
});

const tbl = (tblPr: string, trPr: string, tcPr: string) =>
  `<w:tbl><w:tblPr>${tblPr}</w:tblPr><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr>${trPr ? `<w:trPr>${trPr}</w:trPr>` : ''}<w:tc><w:tcPr>${tcPr}</w:tcPr><w:p><w:r><w:t>c</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:p/>`;

/** Pairs that differ only in properties: each redline holds only property-change records. */
const FORMATTING_ONLY: Record<string, [DocSpec, DocSpec]> = {
  'run properties (rPrChange)': [{ body: para('one') }, { body: para('one', '', '<w:b/>') }],
  'paragraph properties (pPrChange)': [
    { body: para('one') },
    { body: para('one', '<w:jc w:val="center"/>') },
  ],
  'paragraph mark properties (rPrChange)': [
    { body: para('one') },
    { body: para('one', '<w:rPr><w:i/></w:rPr>') },
  ],
  'section properties (sectPrChange)': [
    { body: para('one'), sectPr: '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr>' },
    {
      body: para('one'),
      sectPr: '<w:sectPr><w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/></w:sectPr>',
    },
  ],
  'table properties (tblPrChange)': [
    { body: tbl('', '', '') },
    { body: tbl('<w:jc w:val="center"/>', '', '') },
  ],
  'row properties (trPrChange)': [
    { body: tbl('', '', '') },
    { body: tbl('', '<w:trHeight w:val="500"/>', '') },
  ],
  'cell properties (tcPrChange)': [
    { body: tbl('', '', '') },
    { body: tbl('', '', '<w:shd w:val="clear" w:fill="FF0000"/>') },
  ],
};

describe('revisionCount', () => {
  for (const [name, [a, b]] of Object.entries(FORMATTING_ONLY)) {
    test(`counts formatting revisions: ${name}`, () => {
      for (const [x, y] of [
        [a, b],
        [b, a],
      ] as const) {
        const result = compare(buildDocx(x), buildDocx(y));
        if (!result.ok) throw new Error(result.message);
        const xml = strFromU8(unzipSync(result.bytes)['word/document.xml']!);
        expect(xml).toMatch(/<w:(?:rPr|pPr|sectPr|tblPr|trPr|tcPr)Change\b/);
        expect(xml).not.toMatch(/<w:(?:ins|del)\b/);
        expect(result.changed).toBe(true);
        expect(result.revisionCount).toBeGreaterThan(0);
      }
    });
  }

  test('is zero when the original only loses its own tracked changes', () => {
    const tracked = buildDocx({
      body: `<w:p><w:ins w:id="1" w:author="A" w:date="2026-01-01T00:00:00Z">${'<w:r><w:t>one</w:t></w:r>'}</w:ins></w:p>`,
    });
    const result = compare(tracked, buildDocx({ body: para('one') }));
    expect(result).toMatchObject({ ok: true, changed: true, revisionCount: 0 });
  });
});

void W_NS;
