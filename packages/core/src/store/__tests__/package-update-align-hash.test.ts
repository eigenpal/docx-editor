import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlNode } from '../index.ts';
import { contentHashKey, matchChildren } from '../package/package-update-align.ts';

// Alignment matches body children by a hash of their content. Identity attributes
// (`w14:paraId`, `w14:textId`, `w:rsid*`) never decide content: a processor may drop or
// remint them. ECMA-376 Part 1, §17.3.1.22 `w:p` (CT_P), whose `w:rsid*` attributes are
// ST_LongHexNumber.

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml';

function bodyChildren(paragraphs: string): readonly OoxmlNode[] {
  const result = readOoxmlPart(
    `<w:document xmlns:w="${W}" xmlns:w14="${W14}"><w:body>${paragraphs}</w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!result.ok) throw new Error(result.reason);
  return result.part.root.children[0]!.children;
}

const text = (value: string) => `<w:r><w:t>${value}</w:t></w:r>`;

describe('content hash', () => {
  test('ignores identity attributes before or after content attributes', () => {
    const [withIds, reordered, without, different] = bodyChildren(
      `<w:tbl><w:tr w14:paraId="1A2B3C4D" w:rsidR="00AA0001" w:rsidTr="00AA0002">${'<w:tc/>'}</w:tr></w:tbl>` +
        `<w:tbl><w:tr w:rsidTr="00BB0001" w14:paraId="5A2B3C4D">${'<w:tc/>'}</w:tr></w:tbl>` +
        `<w:tbl><w:tr>${'<w:tc/>'}</w:tr></w:tbl>` +
        `<w:tbl><w:tr><w:tc/><w:tc/></w:tr></w:tbl>`
    );
    expect(contentHashKey(withIds!)).toBe(contentHashKey(without!));
    expect(contentHashKey(reordered!)).toBe(contentHashKey(without!));
    expect(contentHashKey(different!)).not.toBe(contentHashKey(without!));
  });

  test('keeps content attributes that follow an identity attribute', () => {
    const [first, second] = bodyChildren(
      `<w:p w14:paraId="1A2B3C4D"><w:bookmarkStart w:id="1" w:name="alpha"/></w:p>` +
        `<w:p w14:paraId="1A2B3C4D"><w:bookmarkStart w:id="1" w:name="beta"/></w:p>`
    );
    expect(contentHashKey(first!)).not.toBe(contentHashKey(second!));
  });

  test('hashes a content attribute the same with or without an identity attribute before it', () => {
    const [withId, without, other] = bodyChildren(
      `<w:p w14:paraId="1A2B3C4D" w:extra="a">${text('Alpha')}</w:p>` +
        `<w:p w:extra="a">${text('Alpha')}</w:p>` +
        `<w:p w14:paraId="1A2B3C4D" w:extra="b">${text('Alpha')}</w:p>`
    );
    expect(contentHashKey(withId!)).toBe(contentHashKey(without!));
    expect(contentHashKey(other!)).not.toBe(contentHashKey(without!));
  });
});

describe('matchChildren content hashes', () => {
  test('pairs paragraphs whose identity attributes changed, wherever they stand', () => {
    const previous = bodyChildren(
      `<w:p w14:paraId="1A2B3C4D" w:rsidR="00AA0001">${text('Alpha')}</w:p>` +
        `<w:p w:rsidR="00AA0001" w14:paraId="2A2B3C4D" w14:textId="2A2B3C4D">${text('Beta')}</w:p>` +
        `<w:p>${text('Gamma')}</w:p>`
    );
    const next = bodyChildren(
      `<w:p w14:paraId="7A2B3C4D">${text('Gamma')}</w:p>` +
        `<w:p w:rsidRDefault="00BB0002">${text('Beta')}</w:p>` +
        `<w:p w14:paraId="5A2B3C4D" w:rsidR="00CC0003">${text('Alpha')}</w:p>`
    );
    // Each paragraph's content occurs once on each side, so each pairs by content alone: the
    // longest ordered run keeps one of the three, whatever the attribute order.
    const pairs = matchChildren(previous, next);
    expect(pairs).toHaveLength(1);
    const [from, to] = pairs[0]!;
    expect(from + to).toBe(2);
  });

  test('pairs reminted paragraphs in order and leaves an edited one to its id', () => {
    const previous = bodyChildren(
      `<w:p w14:paraId="1A2B3C4D">${text('Alpha')}</w:p>` +
        `<w:p w14:paraId="2A2B3C4D">${text('Beta')}</w:p>` +
        `<w:p w14:paraId="3A2B3C4D">${text('Gamma')}</w:p>`
    );
    const next = bodyChildren(
      `<w:p w14:paraId="6A2B3C4D" w:rsidR="00AA0001">${text('Alpha')}</w:p>` +
        `<w:p w14:paraId="2A2B3C4D">${text('Beta, revised')}</w:p>` +
        `<w:p w:rsidP="00AA0001" w14:paraId="7A2B3C4D">${text('Gamma')}</w:p>`
    );
    expect(matchChildren(previous, next)).toEqual([
      [0, 0],
      [1, 1],
      [2, 2],
    ]);
  });

  test('does not pair paragraphs that differ in a content attribute or in text', () => {
    const previous = bodyChildren(
      `<w:p><w:pPr><w:jc w:val="left"/></w:pPr>${text('Alpha')}</w:p><w:p>${text('Beta')}</w:p>`
    );
    const next = bodyChildren(
      `<w:p>${text('Beta!')}</w:p><w:p><w:pPr><w:jc w:val="right"/></w:pPr>${text('Alpha')}</w:p>`
    );
    // No content matches, so nothing anchors; the gap pairs by position only where compatible.
    const pairs = matchChildren(previous, next);
    for (const [from, to] of pairs) expect(from).toBe(to);
  });
});
