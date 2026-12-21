// Differential checks for `normalizeParagraphIdentity` (para-id.ts) against the previous
// algorithm in `para-id-reference.ts`: a full scan, a full rebuild walk, and a full
// validation of the result. The production function now rebuilds only the changed spine,
// validates a parsed part as a delta, and reuses results for the same immutable part. The
// output must stay the same: the same ids, the same bytes, and the same fallback.
//
// Generated input only. ECMA-376 Part 1: w:p (CT_P, §17.3.1.22), w:tbl (CT_Tbl,
// §17.4.37), w:ins (CT_RunTrackChange, §17.13.5.18), w:del (CT_RunTrackChange,
// §17.13.5.14), block-level w:customXml (CT_CustomXmlBlock, §17.5.1.6), w:hdr (CT_HdrFtr,
// §17.10.4), w:ftr (CT_HdrFtr, §17.10.3), w:footnotes (CT_Footnotes, §17.11.15). Text box
// paragraphs sit in w:pict (CT_Picture, ECMA-376 Part 4 §14.3.2.2). `w14:paraId` is an
// MS-DOCX extension; ECMA-376 does not define it.

import { describe, expect, test } from 'bun:test';
import {
  readOoxmlPart,
  serializeOoxmlPart,
  validateOoxmlPart,
  type OoxmlElement,
  type OoxmlPart,
} from '../package/ooxml-tree.ts';
import { isValidParaId, normalizeParagraphIdentity } from '../package/para-id.ts';
import {
  freezeElement,
  MC,
  random,
  referenceIsValidParaId,
  referenceNormalize,
  W,
  W14,
} from './para-id-reference.ts';

const ROOTS = [
  ['document', '<w:body>', '</w:body>'],
  ['hdr', '', ''],
  ['ftr', '', ''],
  ['footnotes', '<w:footnote w:id="1">', '</w:footnote>'],
] as const;

/** One generated part: ids missing, duplicate, invalid, lowercase or shadowed, in any story. */
function generatedXml(seed: number): string {
  const next = random(seed);
  const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!;
  const pool = ['00000A12', '00000a12', '7FFFFFFF', '00000001', '1234ABCD'];
  const [root, open, close] = pick(ROOTS);
  const rootW14 = pick([
    ` xmlns:w14="${W14}"`,
    '',
    ` xmlns:wx="${W14}"`,
    ` xmlns:w14="${W14}" xmlns:mc="${MC}" mc:Ignorable="w14"`,
    ` xmlns:mc="${MC}" mc:Ignorable=""`,
  ]);
  // Without a root binding for `w14`, each id declares the prefix where it is used.
  const local = rootW14.startsWith(` xmlns:w14=`) ? '' : ` xmlns:w14="${W14}"`;
  const idAttribute = (): string => {
    const roll = next();
    if (roll < 0.3) return '';
    if (roll < 0.55) return `${local} w14:paraId="${pick(pool)}" w14:textId="77777777"`;
    if (roll < 0.65)
      return `${local} w14:paraId="${pick(['00000000', '80000000', 'FFFFFFFF', '123', 'XYZ12345'])}"`;
    if (roll < 0.75) return ` xmlns:w14="${W14}" w14:paraId="${pick(pool)}"`;
    return `${local} w14:paraId="${(1 + Math.floor(next() * 0x7ffffffe)).toString(16).toUpperCase().padStart(8, '0')}"`;
  };
  const run = (depth: number): string => {
    const roll = next();
    if (depth < 2 && roll < 0.12)
      return `<w:r><w:pict><w:txbxContent>${paragraph(depth + 1)}${paragraph(depth + 1)}</w:txbxContent></w:pict></w:r>`;
    if (roll < 0.35)
      return `<w:ins w:id="${Math.floor(next() * 99)}" w:author="A"><w:r><w:t>in</w:t></w:r></w:ins>`;
    if (roll < 0.5)
      return `<w:del w:id="${Math.floor(next() * 99)}" w:author="B"><w:r><w:delText>out</w:delText></w:r></w:del>`;
    return '<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">text </w:t></w:r>';
  };
  const paragraph = (depth: number): string => {
    let runs = '';
    const count = Math.floor(next() * 4);
    for (let index = 0; index < count; index += 1) runs += run(depth);
    // A rebinding of the w14 prefix on a wrapper shadows the root binding below it.
    const shadow = next() < 0.04 ? ' xmlns:w14="urn:example:other"' : '';
    if (shadow) return `<w:customXml${shadow} w:element="x"><w:p>${runs}</w:p></w:customXml>`;
    return `<w:p${idAttribute()}><w:pPr><w:jc w:val="left"/></w:pPr>${runs}</w:p>`;
  };
  const block = (): string => {
    if (next() < 0.2) {
      let rows = '';
      for (let row = 0; row < 2; row += 1)
        rows += `<w:tr><w:tc>${paragraph(0)}</w:tc><w:tc>${paragraph(0)}</w:tc></w:tr>`;
      return `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="100"/><w:gridCol w:w="100"/></w:tblGrid>${rows}</w:tbl>`;
    }
    return paragraph(0);
  };
  let blocks = '';
  const count = Math.floor(next() * 12);
  for (let index = 0; index < count; index += 1) blocks += block();
  return `<w:${root} xmlns:w="${W}"${rootW14}>${open}${blocks}${close}</w:${root}>`;
}

function parse(xml: string, name = '/word/document.xml'): OoxmlPart {
  const result = readOoxmlPart(xml, { name, contentType: 'application/xml' });
  if (!result.ok) throw new Error(`${result.reason}: ${xml}`);
  return result.part;
}

/** What one normalization did, so the generated cases can prove that they reach each branch. */
interface Outcome {
  readonly unchanged: boolean;
  readonly rootBinding: boolean;
  readonly aliasPrefix: boolean;
  readonly ignorable: boolean;
}

function expectSameNormalization(xml: string): Outcome {
  // Two separate parses: each function sees an input that nothing else normalized.
  const referenceInput = parse(xml);
  const expected = referenceNormalize(referenceInput);
  const input = parse(xml);
  const actual = normalizeParagraphIdentity(input);
  // Unchanged input stays the same object, so a saved file keeps its bytes.
  expect(actual === input).toBe(expected === referenceInput);
  expect(serializeOoxmlPart(actual)).toBe(serializeOoxmlPart(expected));
  expect(validateOoxmlPart(actual).ok).toBe(true);
  // A second call returns the same object, and the result is its own normalization.
  expect(normalizeParagraphIdentity(input)).toBe(actual);
  expect(normalizeParagraphIdentity(actual)).toBe(actual);
  expect(serializeOoxmlPart(referenceNormalize(actual))).toBe(serializeOoxmlPart(actual));
  const bindings = actual.root.namespaceBindings.filter((binding) => binding.namespaceUri === W14);
  const ignorable = actual.root.attributes.find((attribute) => attribute.localName === 'Ignorable');
  return {
    unchanged: actual === input,
    rootBinding: actual.root.namespaceBindings.length > input.root.namespaceBindings.length,
    aliasPrefix: bindings.some((binding) => binding.prefix !== 'w14' && binding.prefix !== 'wx'),
    ignorable:
      ignorable !== undefined &&
      ignorable.value !==
        input.root.attributes.find((attribute) => attribute.localName === 'Ignorable')?.value,
  };
}

describe('normalizeParagraphIdentity matches the full-walk reference', () => {
  test('isValidParaId accepts exactly what the pattern and range check accept', () => {
    const next = random(7);
    const alphabet = '0123456789abcdefABCDEFgG \n-+x';
    const samples = ['', '00000000', '00000001', '7fffffff', '80000000', 'FFFFFFFF', '0000000g'];
    for (let index = 0; index < 20000; index += 1) {
      const length = 6 + Math.floor(next() * 4);
      let value = '';
      for (let char = 0; char < length; char += 1)
        value += alphabet[Math.floor(next() * (next() < 0.9 ? 22 : alphabet.length))];
      samples.push(value);
    }
    for (const value of samples) expect(isValidParaId(value)).toBe(referenceIsValidParaId(value));
  });

  test('generated parts in every story produce the same ids and bytes', () => {
    const counts = { unchanged: 0, minted: 0, rootBinding: 0, aliasPrefix: 0, ignorable: 0 };
    for (let seed = 1; seed <= 400; seed += 1) {
      const outcome = expectSameNormalization(generatedXml(seed));
      if (outcome.unchanged) counts.unchanged += 1;
      else counts.minted += 1;
      if (outcome.rootBinding) counts.rootBinding += 1;
      if (outcome.aliasPrefix) counts.aliasPrefix += 1;
      if (outcome.ignorable) counts.ignorable += 1;
    }
    // Each branch of the function runs on some generated part.
    for (const count of Object.values(counts)) expect(count).toBeGreaterThan(0);
  });

  test('a long generated document with tracked runs and table cells', () => {
    let body = '';
    for (let index = 0; index < 300; index += 1)
      body +=
        index % 7 === 0
          ? `<w:p xmlns:w14="${W14}" w14:paraId="00000A12"><w:ins w:id="${index}" w:author="A"><w:r><w:t>i</w:t></w:r></w:ins></w:p>`
          : `<w:p><w:r><w:t>p</w:t></w:r><w:del w:id="${index}" w:author="B"><w:r><w:delText>d</w:delText></w:r></w:del></w:p>`;
    body += `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="100"/></w:tblGrid>${'<w:tr><w:tc><w:p/></w:tc></w:tr>'.repeat(64)}</w:tbl><w:p/>`;
    expectSameNormalization(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`);
    expectSameNormalization(
      `<w:document xmlns:w="${W}" xmlns:w14="${W14}"><w:body>${body}</w:body></w:document>`
    );
  });

  test('an invalid part that no reader built still falls back to the input', () => {
    // A copied root has no read facts, so the full validation still runs. A paragraph
    // with an empty id fails it, so the function returns the input unchanged.
    const parsed = parse(`<w:document xmlns:w="${W}"><w:body><w:p/><w:p/></w:body></w:document>`);
    const body = parsed.root.children[0] as OoxmlElement;
    const broken = freezeElement({
      ...body,
      children: [{ ...(body.children[0] as OoxmlElement), id: '' }, body.children[1]!],
    } as OoxmlElement);
    const part = Object.freeze({
      ...parsed,
      root: freezeElement({ ...parsed.root, children: [broken] } as OoxmlElement),
    });
    expect(referenceNormalize(part)).toBe(part);
    expect(normalizeParagraphIdentity(part)).toBe(part);
  });

  test('an unfrozen part is not reused, so a later change to it is seen', () => {
    const parsed = parse(`<w:document xmlns:w="${W}"><w:body><w:p/></w:body></w:document>`);
    const part = { ...parsed, root: { ...parsed.root } } as OoxmlPart;
    const first = normalizeParagraphIdentity(part);
    (part as { root: OoxmlElement }).root = parse(
      `<w:document xmlns:w="${W}"><w:body><w:p/><w:p/></w:body></w:document>`
    ).root;
    const second = normalizeParagraphIdentity(part);
    expect(second).not.toBe(first);
    expect(serializeOoxmlPart(second)).toBe(serializeOoxmlPart(referenceNormalize(part)));
  });

  test('a frozen part over a mutable descendant is not reused', () => {
    // Only the top of this part is frozen. A later change below the root must be seen,
    // so only a reader tree, frozen to its last node, can key a reused result.
    const parsed = parse(`<w:document xmlns:w="${W}"><w:body><w:p/></w:body></w:document>`);
    const body = parsed.root.children[0] as OoxmlElement;
    const children = [...body.children];
    const part = Object.freeze({
      ...parsed,
      root: Object.freeze({ ...parsed.root, children: [{ ...body, children }] }),
    }) as OoxmlPart;
    const first = normalizeParagraphIdentity(part);
    children.push(body.children[0]!);
    const second = normalizeParagraphIdentity(part);
    expect(second).not.toBe(first);
    expect(serializeOoxmlPart(second)).toBe(serializeOoxmlPart(referenceNormalize(part)));
  });

  test('the rebuild keeps every subtree without a minted paragraph by reference', () => {
    const part = parse(
      `<w:document xmlns:w="${W}" xmlns:w14="${W14}"><w:body>` +
        '<w:p w14:paraId="00000001"><w:r><w:t>a</w:t></w:r></w:p>' +
        '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="1"/></w:tblGrid>' +
        '<w:tr><w:tc><w:p w14:paraId="00000002"/></w:tc></w:tr>' +
        '<w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl>' +
        '<w:p w14:paraId="00000003"/></w:body></w:document>'
    );
    const next = normalizeParagraphIdentity(part);
    const before = part.root.children[0] as OoxmlElement;
    const after = next.root.children[0] as OoxmlElement;
    expect(after).not.toBe(before);
    expect(after.children[0]).toBe(before.children[0]);
    expect(after.children[2]).toBe(before.children[2]);
    const table = after.children[1] as OoxmlElement;
    const sourceTable = before.children[1] as OoxmlElement;
    expect(table.children[0]).toBe(sourceTable.children[0]);
    expect(table.children[1]).toBe(sourceTable.children[1]);
    expect(table.children[2]).toBe(sourceTable.children[2]);
    expect(table.children[3]).not.toBe(sourceTable.children[3]);
  });
});
