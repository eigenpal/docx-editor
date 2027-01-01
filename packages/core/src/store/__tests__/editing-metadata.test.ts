import { expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import {
  writeOoxmlPackage,
  writeOoxmlPackageKeepingRevisionIds,
} from '../package/ooxml-package.ts';
import { changedProofState } from '../package/proof-state.ts';
import { withPart } from '../package/ooxml-package.ts';
import { type OoxmlElement, type OoxmlNode, serializeOoxmlPart } from '../package/ooxml-tree.ts';
import { TreePackageStore, type StoryScope } from '../store/tree-package-store.ts';
import type { TreeDocOp } from '../store/tree-ops.ts';
import { W, loadPackage, paragraphIdsUnder } from './clipboard-fragment-fixtures.ts';
import { doc, para, text } from './clipboard-round-trip-fixture.ts';

const body: StoryScope = { kind: 'body' };
const type = 'application/vnd.openxmlformats-officedocument.wordprocessingml.';
const ids = 'w:rsidR="000A1234" w:rsidRPr="00112233" w:rsidDel="00CAFE00"';
const run = '<w:r xmlns:q="urn:example" q:tag="original" ' + ids + '><w:t>Cherry</w:t></w:r>';
const clean = '<w:proofState w:spelling="clean" w:grammar="clean"/>';

function open(content: string, settings: string = clean, numbering = '', styles = '') {
  const pkg = doc({
    body: content + '<w:sectPr><w:headerReference w:type="default" r:id="rIdHeader"/></w:sectPr>',
    rels: [
      ['rIdSettings', 'settings', 'preferences.xml'],
      ['rIdHeader', 'header', 'header1.xml'],
      ['rIdLists', 'numbering', 'lists.xml'],
      ['rIdStyles', 'styles', 'styles.xml'],
    ],
    types: {
      '/word/preferences.xml': type + 'settings+xml',
      '/word/header1.xml': type + 'header+xml',
      '/word/lists.xml': type + 'numbering+xml',
      '/word/styles.xml': type + 'styles+xml',
    },
    files: {
      'word/preferences.xml': '<w:settings xmlns:w="' + W + '">' + settings + '</w:settings>',
      'word/header1.xml': '<w:hdr xmlns:w="' + W + '">' + para(text('Heading')) + '</w:hdr>',
      'word/styles.xml': '<w:styles xmlns:w="' + W + '">' + styles + '</w:styles>',
      'word/lists.xml': '<w:numbering xmlns:w="' + W + '">' + numbering + '</w:numbering>',
    },
  });
  return new TreePackageStore(pkg, pkg.parts.get(pkg.mainDocumentPart)!);
}

function edit(store: TreePackageStore, make: (id: string) => TreeDocOp, scope = body) {
  const id = paragraphIdsUnder(store.partFor(scope)!.root)[0]!;
  const result = store.transact(scope, (ctx) => {
    ctx.apply(make(id));
  });
  if (!result.ok) throw new Error(result.reason);
  return result.change;
}

function xml(store: TreePackageStore, part = 'preferences', replica = false) {
  const write = replica ? writeOoxmlPackageKeepingRevisionIds : writeOoxmlPackage;
  const bytes = write(store.currentPackage());
  const name = 'word/' + part + '.xml';
  expect(loadPackage(bytes).parts.has('/' + name)).toBe(true);
  return strFromU8(unzipSync(bytes)[name]!);
}

const bold = (paragraphId: string): TreeDocOp => ({
  op: 'setRunProperties',
  paragraphId,
  start: 1,
  end: 4,
  properties: [{ localName: 'b' }],
});
const typeText = (paragraphId: string): TreeDocOp => ({
  op: 'insertText',
  paragraphId,
  offset: 1,
  text: 'i',
});

test('partial formatting carries editing sessions on each fragment and the extension only once', () => {
  const store = open(para(run));
  expect(xml(store)).toContain('w:grammar="clean"');
  edit(store, bold);
  const saved = xml(store, 'document');
  expect(saved.match(/<w:r[ >]/g)).toHaveLength(3);
  for (const id of ids.split(' ')) expect(saved.split(id)).toHaveLength(4);
  expect(saved.match(/q:tag="original"/g)).toHaveLength(1);
  expect(saved).toContain('<w:b/>');
  expect(xml(store)).not.toContain('dirty');
  expect(store.undo()).not.toBeNull();
  expect(xml(store, 'document').match(/<w:r[ >]/g)).toHaveLength(1);
  expect(store.redo()).not.toBeNull();
  expect(xml(store, 'document')).toBe(saved);
});

for (const many of [false, true]) {
  test(
    'paragraph splits keep each source session and invalidate completed checks, many=' + many,
    () => {
      const store = open(para(run));
      edit(store, (paragraphId) =>
        many
          ? { op: 'splitParagraphMany', paragraphId, offsets: [1, 4] }
          : { op: 'splitParagraph', paragraphId, offset: 1 }
      );
      const saved = xml(store, 'document');
      for (const id of ids.split(' ')) expect(saved.split(id)).toHaveLength(many ? 4 : 3);
      expect(saved.match(/q:tag="original"/g)).toHaveLength(1);
      expect(xml(store).match(/="dirty"/g)).toHaveLength(2);
      expect(store.undo()).not.toBeNull();
      expect(xml(store).match(/="clean"/g)).toHaveLength(2);
    }
  );
}

test('prefixed run attributes keep their local binding across a split at a tab', () => {
  const store = open(
    para('<q:r xmlns:q="' + W + '" q:rsidR="12345678"><q:t>A</q:t><q:tab/><q:t>BCD</q:t></q:r>')
  );
  edit(store, bold);
  const saved = xml(store, 'document');
  expect(saved.match(/:rsidR="12345678"/g)).toHaveLength(3);
  expect(xml(store)).not.toContain('dirty');
});

test('typing changes only completed proofing flags, in the same undo unit', () => {
  const store = open(
    para(run),
    '<w:proofState xmlns:q="urn:example" w:grammar="clean" q:spelling="clean"/>'
  );
  const before = xml(store);
  edit(store, typeText);
  expect(xml(store)).toBe(before.replace('w:grammar="clean"', 'w:grammar="dirty"'));
  expect(store.undo()).not.toBeNull();
  expect(xml(store)).toBe(before);
  expect(store.redo()).not.toBeNull();
  expect(xml(store)).toContain('w:grammar="dirty"');
  expect(xml(store, 'document')).toContain('Ciherry');
});

test('proofing follows header edits, skips rejected edits and leaves missing flags absent', () => {
  const store = open(para(text('Body')));
  const result = store.transact(body, (ctx) => {
    ctx.apply(typeText(paragraphIdsUnder(store.partFor(body)!.root)[0]!));
    ctx.apply(typeText('missing'));
  });
  expect(result.ok).toBe(false);
  expect(xml(store)).not.toContain('dirty');
  edit(store, typeText, { kind: 'headerFooter', rId: 'rIdHeader' });
  expect(xml(store).match(/="dirty"/g)).toHaveLength(2);
  expect(store.undo()).not.toBeNull();
  expect(xml(store)).not.toContain('dirty');
  const missing = open(para(text('Body')), '<w:hideSpellingErrors/>');
  edit(missing, typeText);
  expect(xml(missing)).not.toContain('proofState');
  expect(xml(missing, 'document')).not.toContain('rsid');
});

const base =
  '<w:abstractNum w:abstractNumId="2"><w:lvl w:ilvl="0" w:tentative="false"/>' +
  '<w:lvl w:ilvl="1" w:tentative="true"/><w:lvl w:ilvl="2" w:tentative="on"/></w:abstractNum>';
const number = (override: string) =>
  base +
  '<w:num w:numId="3"><w:abstractNumId w:val="2"/>' +
  '<w:lvlOverride w:ilvl="1">' +
  override +
  '</w:lvlOverride></w:num>';
const item = '<w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="3"/></w:numPr></w:pPr>';

test('start overrides still use the base level, including inside a table', () => {
  const store = open(
    '<w:tbl><w:tr><w:tc>' + para(item + text('One')) + '</w:tc></w:tr></w:tbl>',
    '',
    number('<w:startOverride w:val="5"/>')
  );
  const saved = xml(store, 'lists');
  expect(saved).not.toContain('w:tentative="true"');
  expect(saved).toContain('w:tentative="on"');
  expect(saved).toContain('w:tentative="false"');
  expect(saved).toContain('w:startOverride');
  expect(xml(store, 'lists', true)).toContain('w:tentative="true"');
});

test('only the referenced override loses its tentative flag, and undo restores it', () => {
  const store = open(para(text('One')), '', number('<w:lvl w:ilvl="1" w:tentative="1"/>'));
  const part = store.currentPackage().parts.get('/word/lists.xml')!;
  const before = xml(store, 'lists');
  edit(store, (paragraphId) => ({ op: 'setListNumbering', paragraphId, numId: '3', level: 1 }));
  expect(xml(store, 'lists')).toBe(before.replace(' w:tentative="1"', ''));
  expect(serializeOoxmlPart(part)).toContain('w:tentative="1"');
  expect(store.undo()).not.toBeNull();
  expect(xml(store, 'lists')).toBe(before);
});

test('non-tentative overrides, historical properties and malformed numbers do not consume the base', () => {
  for (const [props, override] of [
    [item, '<w:lvl w:ilvl="1"/>'],
    ['<w:pPr><w:pPrChange w:id="0" w:author="A">' + item + '</w:pPrChange></w:pPr>', ''],
    [item.replace('w:val="3"', 'w:val="3x"'), ''],
    [item.replace('w:val="1"', 'w:val="123456789012345678901234567890"'), ''],
  ] as const) {
    const store = open(para(props + text('One')), '', number(override));
    expect(xml(store, 'lists')).toContain('w:tentative="true"');
  }
});

const revision = { author: 'Reviewer', date: '2026-04-04T10:00:00Z' };

test('a tracked insertion keeps both source sessions and gives the new run no old identifiers', () => {
  const store = open(para(run));
  edit(store, (paragraphId) => ({ op: 'insertText', paragraphId, offset: 2, text: 'A', revision }));
  const saved = xml(store, 'document');
  for (const id of ids.split(' ')) expect(saved.split(id)).toHaveLength(3);
  expect(saved).toMatch(/<w:ins [^>]+><w:r><w:t>A<\/w:t><\/w:r><\/w:ins>/);
  expect(xml(store)).not.toContain('clean');
  expect(store.undo()).not.toBeNull();
  expect(xml(store)).not.toContain('dirty');
  expect(store.redo()).not.toBeNull();
  expect(xml(store, 'document')).toBe(saved);
});

test('tracked deletion keeps all source fragments and does not combine distinct session identifiers', () => {
  const store = open(
    para(run + '<w:r w:rsidR="000A1235"><w:t xml:space="preserve"> trees</w:t></w:r>')
  );
  edit(store, (paragraphId) => ({ op: 'deleteText', paragraphId, start: 2, end: 9, revision }));
  const saved = xml(store, 'document');
  expect(saved.match(/w:rsidR="000A1234"/g)).toHaveLength(2);
  expect(saved.match(/w:rsidR="000A1235"/g)).toHaveLength(2);
  expect(saved).toContain('<w:delText>erry</w:delText>');
  expect(saved).toContain('> tr</w:delText>');
  expect(xml(store)).not.toContain('clean');
});

test('list level and id inherit independently through the paragraph style chain', () => {
  const levels = number('').replace('w:tentative="false"', 'w:tentative="1"');
  const styles =
    '<w:style w:type="paragraph" w:styleId="First"><w:pPr><w:numPr><w:numId w:val="3"/></w:numPr></w:pPr></w:style>' +
    '<w:style w:type="paragraph" w:styleId="Second"><w:basedOn w:val="First"/><w:pPr><w:numPr><w:ilvl w:val="1"/></w:numPr></w:pPr></w:style>' +
    '<w:style w:type="paragraph" w:styleId="Off"><w:basedOn w:val="Second"/><w:pPr><w:numPr><w:numId w:val="0"/></w:numPr></w:pPr></w:style>';
  for (const [name, direct, used] of [
    ['First', '<w:ilvl w:val="1"/>', true],
    ['Second', '', true],
    ['Off', '<w:numId w:val="3"/>', true],
    ['Off', '', false],
    ['Second', '<w:numId w:val="0"/>', false],
  ] as const) {
    const props =
      '<w:pPr><w:pStyle w:val="' + name + '"/><w:numPr>' + direct + '</w:numPr></w:pPr>';
    const store = open(para(props + text('A')), '', levels, styles);
    const saved = xml(store, 'lists');
    expect(saved).toContain('w:tentative="1"');
    expect(saved.includes('w:tentative="true"')).toBe(!used);
    expect(saved).toContain('w:tentative="on"');
  }
});

test('an unrelated XML item with a document root cannot consume a list level or affect proofing', () => {
  const store = open(para(text('Plain')), clean, number(''));
  const external = open(para(item + text('One'))).partFor(body)!;
  const pkg = store.currentPackage();
  const part = { ...external, name: '/customXml/item1.xml', contentType: 'application/xml' };
  const withData = withPart(pkg, part);
  expect(changedProofState(pkg, withData, new Set([part.name]))).toBeNull();
  const archive = unzipSync(writeOoxmlPackage(withData));
  expect(strFromU8(archive['word/lists.xml']!)).toContain('w:tentative="true"');
});

test('proofing a paragraph split does not read shared paragraphs on either side', () => {
  const pkg = open(para(text('First')) + para(text('Last'))).currentPackage();
  const main = pkg.parts.get(pkg.mainDocumentPart)!;
  const content = main.root.children.find((n): n is OoxmlElement => n.kind === 'body')!;
  const paragraph = content.children.find((n) => n.kind === 'paragraph')!;
  if (paragraph.kind !== 'paragraph') throw new Error('missing paragraph');
  let visits = 0;
  const shared = Array.from({ length: 2000 }, (_, i) => ({
    ...paragraph,
    id: 'stable-' + i,
    get children() {
      visits++;
      return paragraph.children;
    },
  }));
  function version(insert: readonly OoxmlNode[]) {
    const children = [...shared.slice(0, 1000), ...insert, ...shared.slice(1000)];
    const root = { ...main.root, children: [{ ...content, children }] } as OoxmlElement;
    return withPart(pkg, { ...main, root });
  }
  const before = version([paragraph]);
  const after = version([paragraph, { ...paragraph, id: 'split' }]);
  expect(changedProofState(before, after, new Set([main.name]))).not.toBeNull();
  expect(visits).toBe(0);
});

test('deleting the start of your insertion keeps the attributes on the remaining text', () => {
  const store = open(para('<w:ins w:id="1" w:author="Reviewer">' + run + '</w:ins>'));
  edit(store, (paragraphId) => ({ op: 'deleteText', paragraphId, start: 0, end: 2, revision }));
  const saved = xml(store, 'document');
  expect(saved).toContain('<w:t>erry</w:t>');
  expect(saved).not.toContain('w:delText');
  expect(saved).toContain('q:tag="original"');
  for (const id of ids.split(' ')) expect(saved.split(id)).toHaveLength(2);
});

test('saving uses the last default paragraph style or the named base if none is marked', () => {
  const levels = number('').replace('w:tentative="false"', 'w:tentative="1"');
  const styles =
    '<w:style w:type="paragraph" w:styleId="First" w:default="true"><w:pPr><w:numPr><w:ilvl w:val="0"/></w:numPr></w:pPr></w:style>' +
    '<w:style w:type="paragraph" w:styleId="Second" w:default="true"><w:name w:val="Normal"/><w:pPr><w:numPr><w:ilvl w:val="1"/></w:numPr></w:pPr></w:style>';
  const content = para(item.replace('<w:ilvl w:val="1"/>', '') + text('One'));
  for (const definitions of [styles, styles.replaceAll(' w:default="true"', '')]) {
    const saved = xml(open(content, '', levels, definitions), 'lists');
    expect(saved).toContain('w:tentative="1"');
    expect(saved).not.toContain('w:tentative="true"');
    expect(saved).toContain('w:tentative="on"');
  }
});

test('links to numbering and paragraph styles follow the current style root without following cycles', () => {
  const levels =
    '<w:abstractNum w:abstractNumId="0"><w:numStyleLink w:val="List"/></w:abstractNum>' +
    number('') +
    '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>';
  const content = para(item.replace('w:val="3"', 'w:val="1"') + text('One'));
  const pkg = open(content, '', levels).currentPackage();
  for (const type of ['paragraph', 'numbering']) {
    for (const id of ['3', '1', '7', '0', '3']) {
      const styles =
        '<w:style w:type="' +
        type +
        '" w:styleId="Base"><w:pPr><w:numPr><w:numId w:val="' +
        id +
        '"/></w:numPr></w:pPr></w:style>' +
        '<w:style w:type="' +
        type +
        '" w:styleId="List"><w:basedOn w:val="Base"/></w:style>';
      const part = open(content, '', levels, styles)
        .currentPackage()
        .parts.get('/word/styles.xml')!;
      const archive = unzipSync(writeOoxmlPackage(withPart(pkg, part)));
      const saved = strFromU8(archive['word/lists.xml']!);
      expect(saved.includes('w:tentative="true"')).toBe(id !== '3');
      expect(saved).toContain('w:tentative="on"');
    }
  }
});

test('a default style in the glossary cannot consume a main document list level', () => {
  const pkg = doc({
    body: para(text('Plain')),
    types: {
      '/word/lists.xml': type + 'numbering+xml',
      '/word/glossary/styles.xml': type + 'styles+xml',
    },
    rels: [['lists', 'numbering', 'lists.xml']],
    files: {
      'word/lists.xml': '<w:numbering xmlns:w="' + W + '">' + number('') + '</w:numbering>',
      'word/glossary/styles.xml':
        '<w:styles xmlns:w="' +
        W +
        '"><w:style w:type="paragraph" w:default="true" w:styleId="Base">' +
        item +
        '</w:style></w:styles>',
    },
  });
  const archive = unzipSync(writeOoxmlPackage(pkg));
  expect(strFromU8(archive['word/lists.xml']!)).toContain('w:tentative="true"');
});
