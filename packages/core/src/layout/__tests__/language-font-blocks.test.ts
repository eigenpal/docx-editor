import { expect, test } from 'bun:test';
import { classifyFontSlot, mayHoldEastAsianText } from '../../store/package/font-slot-classes.ts';
import { TreeDocumentStore } from '../../store/store/tree-store.ts';
import type { OoxmlElement } from '../../store/package/ooxml-tree.ts';
import { readOoxmlPart } from '../../store/package/ooxml-tree.ts';
import { bodyOf, buildPackage } from '../../store/__tests__/clipboard-fragment-fixtures.ts';
import { createEastAsianLanguageFontScanner } from '../east-asian-font-families.ts';
import { omitsLanguageFaces } from '../language-font-blocks.ts';
import type { ThemeFonts } from '../run-style.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const theme: ThemeFonts = {
  major: 'Heading Face',
  minor: 'Body Face',
  majorEastAsia: 'Heading East',
  minorEastAsia: 'Body East',
};
/** A supplemental font turns the shortcut off, because these documents have no w:docDefaults. */
const fullScan: ThemeFonts = { ...theme, minorSupplemental: { Zzzz: 'Unused Face' } };

function styles(content = ''): OoxmlElement {
  const read = readOoxmlPart(`<w:styles xmlns:w="${W}">${content}</w:styles>`, {
    name: '/word/styles.xml',
    contentType: 'application/xml',
  });
  if (!read.ok) throw new Error('invalid styles');
  return read.part.root;
}

const run = (text: string, fonts = '') =>
  `<w:r>${fonts ? `<w:rPr><w:rFonts ${fonts}/></w:rPr>` : ''}<w:t>${text}</w:t></w:r>`;
const p = (content: string) => `<w:p>${content}</w:p>`;
const table = (...cells: string[]) =>
  `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid>${cells
    .map((cell) => `<w:tr><w:tc><w:tcPr/>${cell}</w:tc></w:tr>`)
    .join('')}</w:tbl>`;
const EAST = 'w:ascii="Latin" w:hAnsi="Latin" w:eastAsia="East"';

const blocks: Record<string, string> = {
  plain: p(run('text “quoted” – é', 'w:ascii="Latin" w:eastAsia="East"')),
  han: p(run('漢字', EAST)),
  'supplementary han': p(run('𠀀', EAST)),
  hinted: p(run('“a”', `${EAST} w:hint="eastAsia"`)),
  'theme slot': p(run('text', 'w:asciiTheme="minorEastAsia" w:hAnsiTheme="majorEastAsia"')),
  'field result': p(
    `<w:fldSimple w:instr="SYMBOL 9744 \\f East">${run('a', EAST)}</w:fldSimple>${run('b', EAST)}`
  ),
  symbol: p('<w:r><w:sym w:font="East" w:char="6F22"/></w:r>'),
  'plain table': table(p(run('a', EAST)), p(run('b', EAST))),
  'table with one East Asian row': table(p(run('a', EAST)), p(run('漢', EAST)), p(run('b'))),
  control: `<w:sdt><w:sdtContent>${p(run('ア', EAST))}</w:sdtContent></w:sdt>`,
  'plain control': `<w:sdt><w:sdtContent>${p(run('a', EAST))}</w:sdtContent></w:sdt>`,
};

test('the reader pattern covers each character that takes the East Asian slot', () => {
  for (let codePoint = 0; codePoint <= 0x10ffff; codePoint++) {
    if (codePoint >= 0xd800 && codePoint <= 0xdfff) continue;
    if (classifyFontSlot(codePoint)?.slot === 'eastAsia')
      if (!mayHoldEastAsianText(String.fromCodePoint(codePoint)))
        throw new Error(`missed U+${codePoint.toString(16)}`);
  }
  expect(mayHoldEastAsianText('text “quoted” – é … ☐ Ω я 😀')).toBe(false);
});

test('a scan that skips blocks finds the faces of a full scan', () => {
  for (const [name, body] of Object.entries(blocks)) {
    const { root } = buildPackage(body).parts.get('/word/document.xml')!;
    for (const stylesRoot of [
      null,
      styles(),
      styles(
        '<w:style w:type="paragraph" w:default="1" w:styleId="N"><w:rPr><w:rFonts w:hint="eastAsia" w:eastAsia="Style East"/></w:rPr></w:style>'
      ),
    ])
      for (const read of [root, structuredClone(root)]) {
        const found = createEastAsianLanguageFontScanner()([read], stylesRoot, theme);
        const all = createEastAsianLanguageFontScanner()([read], stylesRoot, fullScan);
        expect({ name, found }).toEqual({ name, found: all });
      }
  }
});

test('names the blocks that need no scan, before and after an edit', () => {
  const plain = Object.keys(blocks).filter((name) =>
    omitsLanguageFaces(
      bodyOf(buildPackage(blocks[name]!).parts.get('/word/document.xml')!).children[0]!
    )
  );
  expect(plain).toEqual(['plain', 'plain table', 'plain control']);

  const pkg = buildPackage(table(...Array.from({ length: 4 }, () => p(run('a', EAST)))));
  const store = new TreeDocumentStore(pkg.parts.get(pkg.mainDocumentPart)!);
  const tableNow = () =>
    (store.part.root.children.find((child) => child.kind === 'body') as OoxmlElement).children[0]!;
  const paragraph = (tableNow() as OoxmlElement).children
    .filter((child) => child.kind === 'tableRow')
    .map((row) => row.children.find((child) => child.kind === 'tableCell') as OoxmlElement)[2]!
    .children.find((child) => child.kind === 'paragraph')!;
  const type = (text: string) => {
    store.transact((tx) =>
      tx.apply({ op: 'insertText', paragraphId: paragraph.id, offset: 0, text })
    );
    return tableNow();
  };
  expect(omitsLanguageFaces(type('b'))).toBe(true);
  expect(omitsLanguageFaces(type('漢'))).toBe(false);
});

test('lists a supplemental theme font only when the caller does not ask for declared fonts', () => {
  const { root } = buildPackage(p(run('a', 'w:ascii="Arabic Face"'))).parts.get(
    '/word/document.xml'
  )!;
  const supplemental: ThemeFonts = { ...theme, minorSupplemental: { Arab: 'Arabic Face' } };
  const defaults = styles(
    '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Latin" w:hAnsi="Latin"/></w:rPr></w:rPrDefault></w:docDefaults>'
  );
  let asks = false;
  const scan = createEastAsianLanguageFontScanner(undefined, () => asks);
  expect(scan([root], defaults, supplemental)).toEqual(['Arabic Face']);
  asks = true;
  expect(scan([root], defaults, supplemental)).toEqual([]);
  // A default face that nothing names has no declaration to ask for.
  expect(scan([root], styles(), supplemental)).toEqual(['Arabic Face']);
});
