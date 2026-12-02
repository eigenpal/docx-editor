import { describe, expect, test } from 'bun:test';
import { unzipSync, strFromU8, strToU8, zipSync } from 'fflate';
import {
  readOoxmlPackage,
  writeOoxmlPackage,
  type OoxmlPackage,
} from '../../store/package/ooxml-package.ts';
import {
  createAutomationList,
  formatAutomationListLevel,
  validAutomationListFormat,
  automationListLevelExists,
} from '../list-authoring.ts';
import { docx } from './support/protocol.ts';
import { buildNumberingIndex, resolveNumberingLevel } from '../../layout/numbering-index.ts';

function initial(): OoxmlPackage {
  const read = readOoxmlPackage(docx('<w:p><w:r><w:t>Preserve me</w:t></w:r></w:p>'));
  if (!read.ok) throw new Error('fixture');
  return read.package;
}
function xml(pkg: OoxmlPackage): string {
  return strFromU8(unzipSync(writeOoxmlPackage(pkg))['word/numbering.xml']!);
}
function reopened(pkg: OoxmlPackage): OoxmlPackage {
  const read = readOoxmlPackage(writeOoxmlPackage(pkg));
  if (!read.ok) throw new Error('reopen');
  return read.package;
}

describe('list instance authoring', () => {
  test('new list counters stay independent and format edits do not alter their shared template', () => {
    const first = createAutomationList(initial())!;
    const second = createAutomationList(first.pkg)!;
    expect(first.numId).not.toBe(second.numId);
    const before = xml(second.pkg);
    const changed = formatAutomationListLevel(second.pkg, first.numId, 0, {
      numbering: 'Arabic',
      startingNumber: 7,
      textIndent: 36,
      bulletNumberPictureIndent: -18,
    })!;
    expect(changed).not.toBeNull();
    const saved = xml(reopened(changed));
    expect(saved).toContain('<w:start w:val="7"');
    expect(saved).toContain('<w:numFmt w:val="decimal"');
    expect(saved).toContain('<w:ind w:hanging="360" w:left="720"');
    const abstract = (text: string) => text.match(/<w:abstractNum\b[\s\S]*?<\/w:abstractNum>/g);
    expect(abstract(saved)).toEqual(abstract(before));
    const instance = (text: string, id: string) =>
      text.match(new RegExp(`<w:num w:numId="${id}">[\\s\\S]*?</w:num>`))?.[0];
    expect(instance(saved, second.numId)).toEqual(instance(before, second.numId));
  });

  test('custom bullets escape XML and later numbering preserves prior indent and starting number', () => {
    const list = createAutomationList(initial())!;
    const bullet = formatAutomationListLevel(list.pkg, list.numId, 1, {
      bullet: 'Custom',
      charCode: 38,
      fontName: 'A & B',
      textIndent: 72,
      bulletNumberPictureIndent: -12,
      startingNumber: 3,
    })!;
    expect(xml(reopened(bullet))).toContain('w:val="&amp;"');
    expect(xml(bullet)).toContain('w:ascii="A &amp; B"');
    const number = formatAutomationListLevel(bullet, list.numId, 1, {
      numbering: 'LowerLetter',
      formatString: ['(', 0, '.', 1, ')'],
    })!;
    expect(xml(reopened(number))).toContain('w:val="(%1.%2)"');
    expect(xml(number)).toContain('<w:start w:val="3"');
    expect(xml(number)).toContain('w:hanging="240" w:left="1440"');
  });

  test('invalid formats refuse without changing input package', () => {
    const list = createAutomationList(initial())!;
    const before = xml(list.pkg);
    expect(formatAutomationListLevel(list.pkg, list.numId, 9, { numbering: 'Arabic' })).toBeNull();
    expect(
      formatAutomationListLevel(list.pkg, list.numId, 0, { bullet: 'Custom', charCode: 0 })
    ).toBeNull();
    expect(
      formatAutomationListLevel(list.pkg, list.numId, 0, { numbering: 'Arabic', formatString: [1] })
    ).toBeNull();
    expect(validAutomationListFormat(0, { startingNumber: NaN })).toBe(false);
    expect(validAutomationListFormat(0, { textIndent: Infinity })).toBe(false);
    expect(xml(list.pkg)).toBe(before);
  });
});

test('new lists complete incomplete imported templates through private instance levels', () => {
  const initialList = createAutomationList(initial())!;
  const files = unzipSync(writeOoxmlPackage(initialList.pkg));
  files['word/numbering.xml'] = strToU8(
    strFromU8(files['word/numbering.xml']!).replace(/<w:lvl w:ilvl="[1-8]">[\s\S]*?<\/w:lvl>/g, '')
  );
  const imported = readOoxmlPackage(zipSync(files));
  if (!imported.ok) throw new Error('import fixture');
  expect(automationListLevelExists(imported.package, initialList.numId, 1)).toBe(false);
  const created = createAutomationList(imported.package)!;
  const saved = reopened(created.pkg);
  for (let level = 0; level < 9; level++)
    expect(automationListLevelExists(saved, created.numId, level)).toBe(true);
  expect(automationListLevelExists(saved, initialList.numId, 1)).toBe(false);
});

const CUSTOM_FORMAT_LEVELS = [
  ['after', ''],
  ['before', '<w:numFmt w:val="decimal"/>'],
] as const;

test('a numbering edit drops the custom format of a direct custom level', () => {
  const list = createAutomationList(initial())!;
  const files = unzipSync(writeOoxmlPackage(list.pkg));
  files['word/numbering.xml'] = strToU8(
    strFromU8(files['word/numbering.xml']!).replace(
      /(<w:lvl w:ilvl="0">[\s\S]*?)<w:numFmt w:val="bullet"\/>/,
      '$1<w:numFmt w:val="custom" w:format="001, 002, 003, ..."/>'
    )
  );
  const imported = readOoxmlPackage(zipSync(files));
  if (!imported.ok) throw new Error('import fixture');
  const edited = formatAutomationListLevel(imported.package, list.numId, 0, {
    numbering: 'UpperRoman',
  })!;
  const replacement = xml(reopened(edited)).match(
    /<w:lvlOverride w:ilvl="0">[\s\S]*?<\/w:lvlOverride>/
  )![0];
  expect(replacement).toContain('<w:numFmt w:val="upperRoman"/>');
  expect(replacement).not.toContain('w:format');
});

test.each(CUSTOM_FORMAT_LEVELS)(
  'a numbering edit replaces the custom format that a level reads from mc:AlternateContent (direct format %s it)',
  (_, direct) => {
    const list = createAutomationList(initial())!;
    const files = unzipSync(writeOoxmlPackage(list.pkg));
    const MC = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
    const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml';
    files['word/numbering.xml'] = strToU8(
      strFromU8(files['word/numbering.xml']!)
        .replace('<w:numbering ', `<w:numbering xmlns:mc="${MC}" xmlns:w14="${W14}" `)
        .replace(
          /(<w:lvl w:ilvl="0">[\s\S]*?)<w:numFmt w:val="bullet"\/>/,
          `$1${direct}<mc:AlternateContent><mc:Choice Requires="w14"><w:numFmt w:val="custom" w:format="001, 002, 003, ..."/></mc:Choice><mc:Fallback><w:numFmt w:val="decimal"/></mc:Fallback></mc:AlternateContent>`
        )
    );
    const imported = readOoxmlPackage(zipSync(files));
    if (!imported.ok) throw new Error('import fixture');
    const levelOf = (pkg: OoxmlPackage) => {
      const index = buildNumberingIndex(pkg.parts.get('/word/numbering.xml')!.root);
      return resolveNumberingLevel(index, list.numId, 0)!.level;
    };
    expect(levelOf(imported.package)).toMatchObject({
      numFmt: 'custom',
      format: '001, 002, 003, ...',
    });
    const edited = formatAutomationListLevel(imported.package, list.numId, 0, {
      numbering: 'UpperRoman',
    })!;
    const saved = reopened(edited);
    expect(levelOf(saved).numFmt).toBe('upperRoman');
    // The edit writes the list's own replacement level, which holds one plain format.
    const replacement = xml(saved).match(/<w:lvlOverride w:ilvl="0">[\s\S]*?<\/w:lvlOverride>/)![0];
    expect(replacement).not.toContain('mc:AlternateContent');
    expect(replacement.match(/<w:numFmt /g)).toEqual(['<w:numFmt ']);
  }
);
