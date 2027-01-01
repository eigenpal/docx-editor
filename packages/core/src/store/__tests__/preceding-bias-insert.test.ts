// `insertText` with `bias: 'preceding'`: the text joins the run that ends at the offset.
//
// The default rule puts text typed at the end of a hyperlink (`w:hyperlink`, `CT_Hyperlink`,
// ECMA-376 Part 1 §17.16.22) after the link. The editor names this bias for the letters
// that continue a keystroke that landed inside the link, so they stay with that letter.

import { describe, expect, test } from 'bun:test';
import {
  readOoxmlPart,
  serializeOoxmlPart,
  type OoxmlNode,
  type OoxmlPart,
} from '../package/ooxml-tree.ts';
import { applyTreeOp, validateTreeOp, type TreeDocOp } from '../store/tree-ops.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

function load(body: string): OoxmlPart {
  const result = readOoxmlPart(
    `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${body}</w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

function firstParagraphId(part: OoxmlPart): string {
  let found = '';
  const walk = (node: OoxmlNode): void => {
    if (node.kind === 'textValue' || found) return;
    if (node.kind === 'paragraph') found = node.id;
    else node.children.forEach(walk);
  };
  walk(part.root);
  return found;
}

function insert(part: OoxmlPart, offset: number, extra: Partial<TreeDocOp> = {}): OoxmlPart {
  const op = {
    op: 'insertText',
    paragraphId: firstParagraphId(part),
    offset,
    text: 'X',
    ...extra,
  } as TreeDocOp;
  expect(validateTreeOp(part, op)).toBeNull();
  const result = applyTreeOp(part, op);
  if (!result.ok) throw new Error(`${result.reason}: ${result.detail ?? ''}`);
  return result.part;
}

const body = (part: OoxmlPart) =>
  serializeOoxmlPart(part)
    .replace(/^.*<w:body>|<\/w:body>.*$/gs, '')
    .replace(/ xml:space="preserve"/g, '');

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const LINK = `<w:p>${run('see ')}<w:hyperlink r:id="rId1">${run('link')}</w:hyperlink>${run(' after')}</w:p>`;
const REVISION = 'w:author="Ada" w:date="2026-12-01T10:00:00Z"';

describe("bias: 'preceding'", () => {
  test('joins the last run of a hyperlink at its end', () => {
    const typed = insert(load(LINK), 8, { bias: 'preceding' });
    expect(body(typed)).toContain(
      '<w:hyperlink r:id="rId1"><w:r><w:t>linkX</w:t></w:r></w:hyperlink>'
    );
  });

  test('without it, text at the end of the link still goes after the link', () => {
    expect(body(insert(load(LINK), 8))).toContain('<w:t>X after</w:t>');
  });

  test('joins the link at the end of the paragraph', () => {
    const part = load(
      `<w:p>${run('see ')}<w:hyperlink r:id="rId1">${run('link')}</w:hyperlink></w:p>`
    );
    expect(body(insert(part, 8, { bias: 'preceding' }))).toContain(
      '<w:t>linkX</w:t></w:r></w:hyperlink>'
    );
  });

  test("a tracked insertion extends the author's own insertion inside the link", () => {
    const part = load(
      `<w:p><w:hyperlink r:id="rId1">${run('see ')}<w:ins w:id="1" ${REVISION}>${run('t')}</w:ins>` +
        `</w:hyperlink>${run(' after')}</w:p>`
    );
    const typed = insert(part, 5, {
      bias: 'preceding',
      revision: { author: 'Ada', date: '2026-12-01T10:00:00Z' },
    });
    expect(body(typed)).toMatch(
      /<w:hyperlink[^>]*><w:r><w:t>see <\/w:t><\/w:r><w:ins [^>]*><w:r><w:t>tX<\/w:t>/
    );
    expect(body(typed).match(/<w:ins /g)).toHaveLength(1);
  });

  test('a tracked insertion after plain link text gets its own insertion inside the link', () => {
    const typed = insert(load(LINK), 8, {
      bias: 'preceding',
      revision: { author: 'Ada', date: '2026-12-01T10:00:00Z' },
    });
    expect(body(typed)).toMatch(
      /<w:t>link<\/w:t><\/w:r><w:ins [^>]*><w:r><w:t>X<\/w:t><\/w:r><\/w:ins><\/w:hyperlink>/
    );
  });

  test('reads as the default rule after an atomic field', () => {
    // An atomic field (`w:fldChar`, §17.16.18) is one unit, so no text run ends at its end.
    const part = load(
      `<w:p>${run('a ')}<w:r><w:fldChar w:fldCharType="begin"/></w:r>` +
        `<w:r><w:instrText> MERGEFIELD x </w:instrText></w:r>` +
        `<w:r><w:fldChar w:fldCharType="separate"/></w:r>${run('value')}` +
        `<w:r><w:fldChar w:fldCharType="end"/></w:r>${run(' b')}</w:p>`
    );
    expect(body(insert(part, 3, { bias: 'preceding' }))).toBe(body(insert(part, 3)));
  });

  test('reads as the default rule when struck text ends at the offset', () => {
    const part = load(
      `<w:p>${run('see ')}<w:hyperlink r:id="rId1"><w:del w:id="1" ${REVISION}><w:r><w:delText>link</w:delText></w:r></w:del>` +
        `</w:hyperlink>${run(' after')}</w:p>`
    );
    const plain = body(insert(part, 8));
    expect(body(insert(part, 8, { bias: 'preceding' }))).toBe(plain);
  });

  test('reads as the default rule when nothing ends at the offset', () => {
    const part = load(`<w:p>${run('after')}</w:p>`);
    expect(body(insert(part, 0, { bias: 'preceding' }))).toBe(body(insert(part, 0)));
  });

  test('never enters a content-locked control', () => {
    // A link that ends a content-locked control (`w:lock`, §17.5.2.23): typing cannot enter the
    // control, so the text goes beside it, as without the bias.
    const part = load(
      `<w:p>${run('a ')}<w:sdt><w:sdtPr><w:lock w:val="contentLocked"/></w:sdtPr><w:sdtContent>` +
        `<w:hyperlink r:id="rId1">${run('link')}</w:hyperlink></w:sdtContent></w:sdt>${run(' b')}</w:p>`
    );
    const typed = body(insert(part, 6, { bias: 'preceding' }));
    expect(typed).toBe(body(insert(part, 6)));
    expect(typed).toContain('<w:t>link</w:t>');
  });

  test('an unknown bias is refused', () => {
    const part = load(LINK);
    const op = {
      op: 'insertText',
      paragraphId: firstParagraphId(part),
      offset: 8,
      text: 'X',
      bias: 'after',
    };
    expect(validateTreeOp(part, op as unknown as TreeDocOp)).toBe('invalidArgs');
  });
});

describe('a side of a placeholder', () => {
  // `w:showingPlcHdr` (ECMA-376 Part 1 §17.5.2.39): text in the control replaces the placeholder.
  const control = (text: string) =>
    `<w:sdt><w:sdtPr><w:showingPlcHdr/><w:text/></w:sdtPr><w:sdtContent>${run(text)}</w:sdtContent></w:sdt>`;
  const shape = (part: OoxmlPart) =>
    body(part)
      .replaceAll('<w:sdt>', '[')
      .replaceAll('</w:sdt>', ']')
      .replaceAll('<w:showingPlcHdr/>', 'prompt:')
      .match(/\[|\]|prompt:|(?<=<w:t>)[^<]*/g)!
      .join('');

  test("'preceding' at its start joins the run before it", () => {
    const part = load(`<w:p>${run('ab')}${control('One')}</w:p>`);
    expect(shape(insert(part, 2, { bias: 'preceding' }))).toBe('abX[prompt:One]');
    expect(shape(insert(part, 2))).toBe('ab[X]');
  });

  test("'preceding' with no run before it still goes in the control", () => {
    expect(shape(insert(load(`<w:p>${control('One')}</w:p>`), 0, { bias: 'preceding' }))).toBe(
      '[X]'
    );
  });

  test("'left' between two placeholders keeps both", () => {
    const part = load(`<w:p>${control('One')}${control('Two')}</w:p>`);
    expect(shape(insert(part, 3, { bias: 'left' }))).toBe('[prompt:One]X[prompt:Two]');
  });
});
