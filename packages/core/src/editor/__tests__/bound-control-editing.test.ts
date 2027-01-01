import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

// Editing a two-way bound content control (`w:dataBinding`, ECMA-376 Part 1, §17.5.2.6).
//
// A bound plain text (`w:text`, §17.5.2.44), check box, date (§17.5.2.7), combo box (§17.5.2.5)
// or drop-down list (§17.5.2.15) control takes edits. The transaction writes the control's
// value back to the store node the binding resolves to, and every other control bound to that
// node shows the new value. A binding that does not resolve is not connected: the edit changes
// the control only. A bound rich text control stays read-only.

import { afterEach, describe, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { nodeIndexTestRecorder } from '../../store/package/ooxml-edit.ts';
import { readXml, type XmlNode } from '../../store/package/xml-reader.ts';
import { createDocxEditor } from '../docx-editor.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const STORE_ID = '{11111111-2222-3333-4444-555555555555}';
const NS = 'urn:example:form';
const MAPPINGS = `xmlns:ns0='${NS}'`;

/** The store the controls bind to. `Field-1` is in no namespace, as form templates write it. */
const STORE =
  `<ns0:form xmlns:ns0="${NS}">` +
  '<ns0:name>Ann</ns0:name><ns0:city/><ns0:agreed>false</ns0:agreed>' +
  '<ns0:hearing/><ns0:court/><ns0:group><ns0:deep/></ns0:group>' +
  '<Field-1 Kind="ShortText" xmlns=""/>' +
  '</ns0:form>';

const run = (text: string, style = '') =>
  `<w:r>${style ? `<w:rPr><w:rStyle w:val="${style}"/></w:rPr>` : ''}<w:t xml:space="preserve">${text}</w:t></w:r>`;

function binding(xpath: string, storeId = STORE_ID): string {
  return `<w:dataBinding w:prefixMappings="${MAPPINGS}" w:xpath="${xpath}" w:storeItemID="${storeId}"/>`;
}

/** An inline control between two runs, in its own paragraph. */
function inline(label: string, properties: string, text: string): string {
  return (
    `<w:p>${run(`${label}: `)}<w:sdt><w:sdtPr><w:tag w:val="${label}"/>${properties}</w:sdtPr>` +
    `<w:sdtContent>${run(text)}</w:sdtContent></w:sdt>${run(' end')}</w:p>`
  );
}

function docx(body: string, store = STORE): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '<Override PartName="/customXml/itemProps1.xml" ContentType="application/vnd.openxmlformats-officedocument.customXmlProperties+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OFFICE}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId2" Type="${OFFICE}/customXml" Target="../customXml/item1.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:w14="${W14}"><w:body>${body}<w:sectPr/></w:body></w:document>`
    ),
    'customXml/item1.xml': strToU8(store),
    'customXml/itemProps1.xml': strToU8(
      `<ds:datastoreItem ds:itemID="${STORE_ID}" xmlns:ds="http://schemas.openxmlformats.org/officeDocument/2006/customXml"><ds:schemaRefs/></ds:datastoreItem>`
    ),
    'customXml/_rels/item1.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OFFICE}/customXmlProps" Target="itemProps1.xml"/></Relationships>`
    ),
  });
}

const opened: (() => void)[] = [];
afterEach(() => {
  for (const close of opened.splice(0)) close();
});

function mount(bytes: Uint8Array) {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({ container, fonts: [] });
  editor.load(bytes);
  opened.push(() => {
    editor.destroy();
    container.remove();
  });
  return editor;
}

type Editor = ReturnType<typeof mount>;

function lines(editor: Editor): string[] {
  return editor.surface!.session.bodyText().split('\n');
}

/** Put the caret in the paragraph that starts with `prefix`, at `offset`. */
function caretAt(editor: Editor, prefix: string, offset: number): void {
  const surface = editor.surface!;
  const index = lines(editor).findIndex((line) => line.startsWith(prefix));
  expect(index).toBeGreaterThanOrEqual(0);
  const point = { paragraphId: surface.session.paragraphIds()[index]!, offset };
  surface.setSelection({ anchor: point, head: point });
}

/** Select from `from` to `to` in the paragraph that starts with `prefix`. */
function selectIn(editor: Editor, prefix: string, from: number, to: number): void {
  const surface = editor.surface!;
  const index = lines(editor).findIndex((line) => line.startsWith(prefix));
  const paragraphId = surface.session.paragraphIds()[index]!;
  surface.setSelection({
    anchor: { paragraphId, offset: from },
    head: { paragraphId, offset: to },
  });
}

/** The store part as the live package holds it. */
function liveStore(editor: Editor): string {
  const pkg = editor.surface!.session.currentPackage();
  const part = pkg.parts.get('/customXml/item1.xml')!;
  return JSON.stringify(part.root);
}

async function saved(
  editor: Editor
): Promise<{ store: string; document: string; bytes: Uint8Array }> {
  const bytes = new Uint8Array(await editor.save());
  const files = unzipSync(bytes);
  const storeName = Object.keys(files).find((name) => {
    if (!/^customXml\/item\d+\.xml$/.test(name)) return false;
    return strFromU8(files[name]!).includes(NS);
  })!;
  return {
    store: strFromU8(files[storeName]!),
    document: strFromU8(files['word/document.xml']!),
    bytes,
  };
}

function type(editor: Editor, text: string) {
  return editor.exec({ type: 'insertText', text });
}

describe('typing into a bound plain text control', () => {
  test('is allowed, and the typed value is written to the store node', async () => {
    const editor = mount(
      docx(inline('City', `${binding('/ns0:form[1]/ns0:city[1]')}<w:text/>`, 'Paris'))
    );
    // "City: Paris end": the control holds offsets 6 to 11.
    caretAt(editor, 'City', 11);
    expect(editor.snapshot().writeLock).toBeNull();
    // The open pass showed the empty store value, so the control is empty.
    expect(lines(editor)[0]).toBe('City:  end');
    caretAt(editor, 'City', 6);
    expect(type(editor, 'Lyon').ok).toBe(true);
    expect(lines(editor)[0]).toBe('City: Lyon end');
    const out = await saved(editor);
    expect(out.store).toContain('<ns0:city>Lyon</ns0:city>');
    // The rest of the store stays as the file wrote it.
    expect(out.store).toContain('<ns0:name>Ann</ns0:name>');
    expect(out.document).toContain('w:dataBinding');
  });

  test('a keystroke that writes the store node publishes a local change, not a global one', () => {
    const editor = mount(docx(inline('Name', `${binding('/ns0:form/ns0:name')}<w:text/>`, 'Ann')));
    caretAt(editor, 'Name', 9);
    const impacts: string[] = [];
    const stop = editor.surface!.session.subscribe((change) => impacts.push(change.impact));
    type(editor, 'e');
    stop();
    expect(liveStore(editor)).toContain('Anne');
    expect(impacts).toEqual(['text-local']);
  });

  test('replaces the placeholder, then writes the value', async () => {
    // A placeholder the file wrote over a store the pass cannot read stays on open, and the
    // first input replaces it. (A readable empty value opens empty, or with the glossary prompt.)
    const missing = binding('/ns0:form/ns0:court', '{99999999-0000-0000-0000-000000000000}');
    const editor = mount(
      docx(inline('Name', `<w:showingPlcHdr/>${missing}<w:text/>`, 'Click to enter'))
    );
    expect(lines(editor)[0]).toBe('Name: Click to enter end');
    caretAt(editor, 'Name', 8);
    expect(editor.snapshot().writeLock).toBeNull();
    expect(type(editor, 'Leeds').ok).toBe(true);
    expect(lines(editor)[0]).toBe('Name: Leeds end');
    expect((await saved(editor)).document).not.toContain('showingPlcHdr');
  });

  test('a form template shape: a cell control, a // path to an element in no namespace', async () => {
    // The shape a form template writes: a cell-level control, `w:text w:multiLine="1"`, a
    // placeholder made of a zero-width space, and `//Field-1` with prefix mappings that the
    // path does not use. The element is in no namespace, so the unprefixed name matches it.
    const cell =
      '<w:tbl><w:tblPr><w:tblW w:w="6000" w:type="dxa"/></w:tblPr>' +
      '<w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid><w:tr>' +
      `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr><w:p>${run('Claim no')}</w:p></w:tc>` +
      `<w:sdt><w:sdtPr><w:alias w:val="Claim"/><w:showingPlcHdr/>${binding('//Field-1')}` +
      '<w:text w:multiLine="1"/></w:sdtPr><w:sdtContent>' +
      `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr><w:p>${run('\u200b', 'PlaceholderText')}</w:p></w:tc>` +
      '</w:sdtContent></w:sdt></w:tr></w:tbl><w:p/>';
    const editor = mount(docx(cell));
    // The store value is empty, so the cell keeps the placeholder it already shows.
    const index = lines(editor).indexOf('Claim no') + 1;
    expect(lines(editor)[index]).toBe('\u200b');
    const paragraphId = editor.surface!.session.paragraphIds()[index]!;
    editor.surface!.setSelection({
      anchor: { paragraphId, offset: 0 },
      head: { paragraphId, offset: 0 },
    });
    expect(editor.snapshot().writeLock).toBeNull();
    expect(type(editor, 'Q123').ok).toBe(true);
    expect(lines(editor)[index]).toBe('Q123');
    const out = await saved(editor);
    expect(out.store).toMatch(/<Field-1 [^>]*Kind="ShortText"[^>]*>Q123<\/Field-1>/);
  });

  test('a // path finds a nested node', async () => {
    const store = STORE.replace('<ns0:deep/>', '<ns0:deep>in</ns0:deep>');
    const editor = mount(docx(inline('Deep', `${binding('//ns0:deep')}<w:text/>`, 'x'), store));
    expect(lines(editor)[0]).toBe('Deep: in end');
    caretAt(editor, 'Deep', 8);
    expect(type(editor, 'ner').ok).toBe(true);
    expect((await saved(editor)).store).toContain('<ns0:deep>inner</ns0:deep>');
  });

  test('another control bound to the same node shows the new value', async () => {
    const editor = mount(
      docx(
        inline('First', `${binding('/ns0:form/ns0:name')}<w:text/>`, 'Ann') +
          inline('Again', `${binding('/ns0:form/ns0:name')}<w:text/>`, 'Ann')
      )
    );
    caretAt(editor, 'First', 10);
    expect(type(editor, 'e').ok).toBe(true);
    expect(lines(editor)).toEqual(['First: Anne end', 'Again: Anne end']);
    expect((await saved(editor)).store).toContain('<ns0:name>Anne</ns0:name>');
  });

  test('undo restores the control and the store in one step, and redo writes both again', () => {
    const editor = mount(docx(inline('Name', `${binding('/ns0:form/ns0:name')}<w:text/>`, 'Ann')));
    const before = liveStore(editor);
    caretAt(editor, 'Name', 9);
    expect(type(editor, 'ie').ok).toBe(true);
    const after = liveStore(editor);
    expect(after).toContain('Annie');
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(lines(editor)[0]).toBe('Name: Ann end');
    expect(liveStore(editor)).toBe(before);
    expect(editor.exec({ type: 'redo' }).ok).toBe(true);
    expect(lines(editor)[0]).toBe('Name: Annie end');
    expect(liveStore(editor)).toBe(after);
  });

  test('deleting the whole value writes an empty value', async () => {
    const editor = mount(docx(inline('Name', `${binding('/ns0:form/ns0:name')}<w:text/>`, 'Ann')));
    selectIn(editor, 'Name', 6, 9);
    expect(editor.exec({ type: 'deleteText' }).ok).toBe(true);
    const out = await saved(editor);
    expect(out.store).toMatch(/<ns0:name\/>|<ns0:name><\/ns0:name>/);
  });

  test('bold on the value keeps the store value as text', async () => {
    const editor = mount(docx(inline('Name', `${binding('/ns0:form/ns0:name')}<w:text/>`, 'Ann')));
    selectIn(editor, 'Name', 6, 9);
    expect(editor.exec({ type: 'toggleMark', mark: 'bold' }).ok).toBe(true);
    const out = await saved(editor);
    expect(out.store).toContain('<ns0:name>Ann</ns0:name>');
    expect(out.document).toMatch(/<w:b\/>/);
  });

  test('the saved file reopens with the typed value', async () => {
    const editor = mount(docx(inline('City', `${binding('/ns0:form/ns0:city')}<w:text/>`, '')));
    caretAt(editor, 'City', 6);
    type(editor, 'York');
    const reopened = mount((await saved(editor)).bytes);
    expect(lines(reopened)[0]).toBe('City: York end');
  });
});

describe('Backspace and Delete on a bound control', () => {
  // A binding links the control to a store node (`w:dataBinding`, §17.5.2.6). It does not lock
  // the control: a press removes a bound control as it removes any other, and undo restores it.
  const missing = binding('/ns0:form/ns0:name', '{99999999-0000-0000-0000-000000000000}');
  const prompt = (type: string) =>
    docx(inline('Name', `<w:showingPlcHdr/>${missing}${type}`, 'Enter name'));

  for (const [label, type] of [
    ['plain text', '<w:text/>'],
    ['rich text', '<w:richText/>'],
  ] as const) {
    for (const press of ['deleteBackward', 'deleteForward'] as const) {
      test(`${press} on the selected prompt of a bound ${label} control removes it`, () => {
        const editor = mount(prompt(type));
        selectIn(editor, 'Name', 6, 16);
        editor.surface![press]();
        expect(lines(editor)[0]).toBe('Name:  end');
        editor.surface!.undo();
        expect(lines(editor)[0]).toBe('Name: Enter name end');
        const xml = JSON.stringify(
          editor.surface!.session.currentPackage().parts.get('/word/document.xml')!.root
        );
        expect(xml).toContain('dataBinding');
      });
    }
  }

  test('emptying a typed value writes an empty value; the next press removes the control', async () => {
    const editor = mount(docx(inline('Name', `${binding('/ns0:form/ns0:name')}<w:text/>`, 'Ann')));
    caretAt(editor, 'Name', 9);
    for (let count = 0; count < 3; count += 1) editor.surface!.deleteBackward();
    expect(lines(editor)[0]).toBe('Name: Click here to enter text. end');
    expect((await saved(editor)).store).toMatch(/<ns0:name\/>|<ns0:name><\/ns0:name>/);
    editor.surface!.deleteBackward();
    expect(lines(editor)[0]).toBe('Name:  end');
    expect((await saved(editor)).document).not.toContain('w:dataBinding');
  });

  test('Backspace at the start of a value and Delete at its end change nothing', () => {
    const editor = mount(docx(inline('Name', `${binding('/ns0:form/ns0:name')}<w:text/>`, 'Ann')));
    caretAt(editor, 'Name', 6);
    editor.surface!.deleteBackward();
    caretAt(editor, 'Name', 9);
    editor.surface!.deleteForward();
    expect(lines(editor)[0]).toBe('Name: Ann end');
  });
});

describe('Delete past an emptied inline control', () => {
  test('Delete from the start empties the value, and the next Delete removes the control', () => {
    const editor = mount(docx(inline('Dated', `${binding('/ns0:form/ns0:name')}<w:text/>`, 'Ann')));
    caretAt(editor, 'Dated', 7);
    for (let count = 0; count < 3; count += 1) editor.surface!.deleteForward();
    expect(lines(editor)[0]).toBe('Dated: Click here to enter text. end');
    editor.surface!.deleteForward();
    expect(lines(editor)[0]).toBe('Dated:  end');
    editor.surface!.deleteForward();
    expect(lines(editor)[0]).toBe('Dated: end');
  });
});

describe('a value at a paragraph edge', () => {
  const sdt = (text: string) =>
    `<w:sdt><w:sdtPr><w:tag w:val="Dated"/>${binding('/ns0:form/ns0:name')}<w:text/></w:sdtPr>` +
    `<w:sdtContent>${run(text)}</w:sdtContent></w:sdt>`;

  test('Delete at the end of a value that ends the paragraph does not join the next one', () => {
    const editor = mount(
      docx(`<w:p>${run('Dated: ')}${sdt('Ann')}</w:p><w:p>${run('Next')}</w:p>`)
    );
    caretAt(editor, 'Dated', 10);
    editor.surface!.deleteForward();
    expect(lines(editor)).toEqual(['Dated: Ann', 'Next']);
  });

  test('Backspace at the start of a value that starts the paragraph does not join it up', () => {
    const editor = mount(
      docx(`<w:p>${run('Before')}</w:p><w:p>${sdt('Ann')}${run(' after')}</w:p>`)
    );
    caretAt(editor, 'Ann', 0);
    editor.surface!.deleteBackward();
    expect(lines(editor)).toEqual(['Before', 'Ann after']);
  });
});

describe('Enter in a plain text control', () => {
  function pressEnter(shiftKey = false): void {
    const pages = document.querySelector('.docx-pages')!;
    pages.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', shiftKey, bubbles: true, cancelable: true })
    );
  }

  test('a multi-line control takes a line break, and the store keeps it as a line feed', async () => {
    const editor = mount(
      docx(inline('City', `${binding('/ns0:form/ns0:city')}<w:text w:multiLine="1"/>`, 'x'))
    );
    caretAt(editor, 'City', 6);
    type(editor, 'Leeds');
    pressEnter();
    type(editor, 'West');
    expect(editor.surface!.session.paragraphIds()).toHaveLength(1);
    const out = await saved(editor);
    expect(out.store).toContain('<ns0:city>Leeds\nWest</ns0:city>');
    // The break and the text after it stay inside the control's content.
    expect(out.document).toMatch(
      /<w:sdtContent>.*Leeds<\/w:t>.*<w:br\/>.*West<\/w:t>.*<\/w:sdtContent>/
    );
  });

  test('Enter right after queued typing over a selected prompt breaks the line in the cell', async () => {
    const cell =
      '<w:tbl><w:tblPr><w:tblW w:w="6000" w:type="dxa"/></w:tblPr>' +
      '<w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid><w:tr>' +
      `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr><w:p>${run('Address')}</w:p></w:tc>` +
      `<w:sdt><w:sdtPr><w:showingPlcHdr/>${binding('//Field-1')}<w:text w:multiLine="1"/></w:sdtPr>` +
      `<w:sdtContent><w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr><w:p>${run('\u200b')}</w:p></w:tc>` +
      '</w:sdtContent></w:sdt></w:tr></w:tbl><w:p/>';
    const editor = mount(docx(cell));
    const index = lines(editor).indexOf('Address') + 1;
    const before = editor.surface!.session.paragraphIds().length;
    selectIn(editor, '\u200b', 0, 1);
    // Keys typed quickly wait in the input queue until the next edit flushes them.
    for (const letter of '1 Main') editor.surface!.enqueueType(letter);
    pressEnter();
    for (const letter of 'Leeds') editor.surface!.enqueueType(letter);
    editor.surface!.flushPendingInput();
    // The text reads the line break as a new line; the paragraph stays one.
    expect(lines(editor).slice(index, index + 2)).toEqual(['1 Main', 'Leeds']);
    expect(editor.surface!.session.paragraphIds()).toHaveLength(before);
    expect((await saved(editor)).store).toMatch(/<Field-1 [^>]*>1 Main\nLeeds<\/Field-1>/);
  });

  test('Shift+Enter at the end of a multi-line control keeps the break inside it', async () => {
    const editor = mount(
      docx(inline('Name', `${binding('/ns0:form/ns0:name')}<w:text w:multiLine="1"/>`, 'Ann'))
    );
    caretAt(editor, 'Name', 9);
    pressEnter(true);
    type(editor, 'West');
    const out = await saved(editor);
    expect(out.store).toContain('<ns0:name>Ann\nWest</ns0:name>');
    expect(out.document).toMatch(/<w:br\/>.*West<\/w:t>.*<\/w:sdtContent>/);
  });

  test('a single-line control takes no break from Enter, and a line break from Shift+Enter', async () => {
    const editor = mount(docx(inline('City', `${binding('/ns0:form/ns0:city')}<w:text/>`, 'x')));
    caretAt(editor, 'City', 6);
    type(editor, 'Leeds');
    pressEnter();
    expect(lines(editor)).toEqual(['City: Leeds end']);
    pressEnter(true);
    type(editor, '!');
    expect(editor.surface!.session.paragraphIds()).toHaveLength(1);
    const out = await saved(editor);
    expect(out.store).toContain('<ns0:city>Leeds\n!</ns0:city>');
    expect(out.document).toMatch(/Leeds<\/w:t>.*<w:br\/>.*!<\/w:t>.*<\/w:sdtContent>/);
  });

  test('outside a control, Enter still splits the paragraph', () => {
    const editor = mount(docx(inline('City', `${binding('/ns0:form/ns0:city')}<w:text/>`, 'x')));
    caretAt(editor, 'City', 2);
    pressEnter();
    expect(editor.surface!.session.paragraphIds()).toHaveLength(2);
  });
});

describe('a binding that does not resolve', () => {
  test('a missing store: the edit changes the control only and keeps the binding', async () => {
    const missing = binding('/ns0:form/ns0:name', '{99999999-0000-0000-0000-000000000000}');
    const editor = mount(docx(inline('Name', `${missing}<w:text/>`, 'Cached')));
    expect(lines(editor)[0]).toBe('Name: Cached end');
    caretAt(editor, 'Name', 12);
    expect(editor.snapshot().writeLock).toBeNull();
    expect(type(editor, '!').ok).toBe(true);
    const out = await saved(editor);
    expect(out.document).toContain('Cached!');
    expect(out.document).toContain('{99999999-0000-0000-0000-000000000000}');
    expect(out.store).toContain('<ns0:name>Ann</ns0:name>');
  });

  test('an unprefixed name for a namespaced node does not match', async () => {
    const editor = mount(docx(inline('Name', `${binding('//name')}<w:text/>`, 'Cached')));
    caretAt(editor, 'Name', 12);
    expect(type(editor, '!').ok).toBe(true);
    const out = await saved(editor);
    expect(out.document).toContain('Cached!');
    expect(out.store).toContain('<ns0:name>Ann</ns0:name>');
  });
});

describe('a bound rich text control stays read-only', () => {
  test('typing is refused with the data-bound lock', () => {
    const editor = mount(
      docx(inline('Rich', `${binding('/ns0:form/ns0:name')}<w:richText/>`, 'Ann'))
    );
    caretAt(editor, 'Rich', 7);
    expect(editor.snapshot().writeLock?.code).toBe('dataBound');
    expect(type(editor, 'x').ok).toBe(false);
  });
});

describe('value controls write their stored form', () => {
  const checkbox =
    '<w14:checkbox><w14:checked w14:val="0"/>' +
    '<w14:checkedState w14:val="2612" w14:font="MS Gothic"/>' +
    '<w14:uncheckedState w14:val="2610" w14:font="MS Gothic"/></w14:checkbox>';

  function controlId(editor: Editor, tag: string): string {
    const part = editor.surface!.session.currentPackage().parts.get('/word/document.xml')!;
    const found: string[] = [];
    const walk = (node: { id: string; kind: string; children?: readonly unknown[] }): void => {
      if (node.kind === 'contentControl' && JSON.stringify(node).includes(`"value":"${tag}"`))
        found.push(node.id);
      for (const child of (node.children ?? []) as (typeof node)[]) walk(child);
    };
    walk(part.root as never);
    return found[0]!;
  }

  test('a check box stores true and false', async () => {
    const editor = mount(
      docx(inline('Agree', `${binding('/ns0:form/ns0:agreed')}${checkbox}`, '☐'))
    );
    const id = controlId(editor, 'Agree');
    const applied = editor.surface!.session.applyTreeOps([
      { op: 'setContentControlValue', controlId: id, value: { kind: 'checkbox', checked: true } },
    ]);
    expect(applied.committed).toBe(true);
    expect((await saved(editor)).store).toContain('<ns0:agreed>true</ns0:agreed>');
  });

  test('a date stores the form w:storeMappedDataAs names', async () => {
    const date = (mode: string) =>
      `<w:date><w:dateFormat w:val="d MMMM yyyy"/><w:lid w:val="en-GB"/>` +
      `<w:storeMappedDataAs w:val="${mode}"/><w:calendar w:val="gregorian"/></w:date>`;
    const editor = mount(
      docx(
        inline('Hearing', `${binding('/ns0:form/ns0:hearing')}${date('date')}`, '') +
          inline('Court', `${binding('/ns0:form/ns0:court')}${date('text')}`, '')
      )
    );
    for (const tag of ['Hearing', 'Court']) {
      const applied = editor.surface!.session.applyTreeOps([
        {
          op: 'setContentControlValue',
          controlId: controlId(editor, tag),
          value: { kind: 'date', iso: '2026-12-09' },
        },
      ]);
      expect(applied.committed).toBe(true);
    }
    const out = await saved(editor);
    expect(out.store).toContain('<ns0:hearing>2026-12-09</ns0:hearing>');
    expect(out.store).toContain('<ns0:court>9 December 2026</ns0:court>');
  });

  describe('a dateTime store (w:storeMappedDataAs, §17.5.2.40)', () => {
    // A stored value can be the local midnight of the day as a UTC instant: 15 March at UTC+1
    // is the evening before. The control's w:fullDate (§17.5.2.7) keeps the chosen day.
    const dateTime = (fullDate: string) =>
      `<w:date w:fullDate="${fullDate}"><w:dateFormat w:val="dd/MM/yyyy"/><w:lid w:val="en-GB"/>` +
      '<w:storeMappedDataAs w:val="dateTime"/><w:calendar w:val="gregorian"/></w:date>';
    const open = (stored: string, fullDate: string, shown: string) =>
      mount(
        docx(
          inline('Hearing', `${binding('/ns0:form/ns0:hearing')}${dateTime(fullDate)}`, shown),
          STORE.replace('<ns0:hearing/>', `<ns0:hearing>${stored}</ns0:hearing>`)
        )
      );
    const setDay = (editor: Editor, iso: string) =>
      editor.surface!.session.applyTreeOps([
        {
          op: 'setContentControlValue',
          controlId: controlId(editor, 'Hearing'),
          value: { kind: 'date', iso },
        },
      ]);

    test('opens on the w:fullDate day, and a new day keeps the zone offset', async () => {
      const editor = open('2026-03-14T23:00:00Z', '2026-03-15T00:00:00Z', '15/03/2026');
      expect(lines(editor)[0]).toBe('Hearing: 15/03/2026 end');
      expect((await saved(editor)).store).toContain(
        '<ns0:hearing>2026-03-14T23:00:00Z</ns0:hearing>'
      );
      expect(setDay(editor, '2026-03-20').committed).toBe(true);
      expect(lines(editor)[0]).toBe('Hearing: 20/03/2026 end');
      expect((await saved(editor)).store).toContain(
        '<ns0:hearing>2026-03-19T23:00:00Z</ns0:hearing>'
      );
    });

    test('a zone west of UTC keeps its offset too', async () => {
      const editor = open('2026-03-15T05:00:00Z', '2026-03-15T00:00:00Z', '15/03/2026');
      expect(lines(editor)[0]).toBe('Hearing: 15/03/2026 end');
      expect(setDay(editor, '2026-04-01').committed).toBe(true);
      expect((await saved(editor)).store).toContain(
        '<ns0:hearing>2026-04-01T05:00:00Z</ns0:hearing>'
      );
    });

    test('a stored instant that is no local midnight of that day shows its own day', () => {
      const editor = open('2026-03-10T09:30:00Z', '2026-03-15T00:00:00Z', '15/03/2026');
      expect(lines(editor)[0]).toBe('Hearing: 10/03/2026 end');
    });

    test('with no earlier value, the day is stored at UTC midnight', async () => {
      const editor = open('', '2026-03-15T00:00:00Z', '15/03/2026');
      expect(setDay(editor, '2026-12-09').committed).toBe(true);
      expect((await saved(editor)).store).toContain(
        '<ns0:hearing>2026-12-09T00:00:00Z</ns0:hearing>'
      );
    });
  });

  test('a drop-down list stores the item value, not its display text', async () => {
    const list =
      '<w:dropDownList><w:listItem w:displayText="North Office" w:value="LDS"/>' +
      '<w:listItem w:displayText="South Office" w:value="YRK"/></w:dropDownList>';
    const editor = mount(docx(inline('Venue', `${binding('/ns0:form/ns0:court')}${list}`, '')));
    const applied = editor.surface!.session.applyTreeOps([
      {
        op: 'setContentControlValue',
        controlId: controlId(editor, 'Venue'),
        value: { kind: 'listItem', value: 'YRK' },
      },
    ]);
    expect(applied.committed).toBe(true);
    expect(lines(editor)[0]).toBe('Venue: South Office end');
    expect((await saved(editor)).store).toContain('<ns0:court>YRK</ns0:court>');
  });
});

describe('typing away from a bound control in a long document', () => {
  for (const size of [48, 384]) {
    test(`builds no node index after opening ${size} paragraphs`, async () => {
      const text = Array.from({ length: size }, (_, at) => `<w:p>${run(`Line ${at}.`)}</w:p>`);
      const controls = [
        inline('Name', `${binding('/ns0:form/ns0:name')}<w:text/>`, 'Ann'),
        inline('City', `${binding('/ns0:form/ns0:city')}<w:text/>`, ''),
      ];
      text.splice(size / 2, 0, ...controls);
      const recorder = nodeIndexTestRecorder();
      recorder.reset();
      const editor = mount(docx(text.join('')));
      // The ids name each parent, so opening indexes only what it reads.
      expect(recorder.completeBuilds).toBe(0);
      const opened = lines(editor);
      const store = liveStore(editor);
      /** Index builds and visits of `act`. */
      const work = (act: () => void) => {
        recorder.reset();
        act();
        return [recorder.completeBuilds, recorder.completeVisits];
      };
      const none = [0, 0];

      // The first key and each later key, near the start and near the end.
      for (const line of ['Line 1.', `Line ${size - 2}.`]) {
        caretAt(editor, line, line.length);
        for (const key of ['a', 'b', 'c']) expect(work(() => type(editor, key))).toEqual(none);
      }
      caretAt(editor, 'Line 3.', 4);
      expect(work(() => editor.exec({ type: 'splitParagraph' }))).toEqual(none);
      expect(work(() => type(editor, 'd'))).toEqual(none);
      const edited = lines(editor);
      expect(edited).toHaveLength(opened.length + 1);
      expect(edited).toContain('Line 1.abc');
      expect(edited).toContain(`Line ${size - 2}.abc`);
      expect(liveStore(editor)).toBe(store);

      let undone = 0;
      while (editor.snapshot().canUndo) {
        expect(work(() => editor.exec({ type: 'undo' }))).toEqual(none);
        undone += 1;
      }
      expect(lines(editor)).toEqual(opened);
      while (undone-- > 0) expect(work(() => editor.exec({ type: 'redo' }))).toEqual(none);
      expect(lines(editor)).toEqual(edited);

      // The first write indexes the store part. The document's own index is never built again.
      caretAt(editor, 'Name', 9);
      expect(work(() => type(editor, 'e'))[1]).toBeLessThan(30);
      expect(work(() => type(editor, 't'))).toEqual(none);
      expect(lines(editor)).toContain('Name: Annet end');

      // The saved file holds the typed value in the control and in the store, and so does a
      // second save after more typing in the reopened file.
      const textIn = (node: XmlNode): string =>
        node.type === 'text' ? node.value : node.children.map(textIn).join('');
      const controlsIn = (node: XmlNode): string[] => {
        if (node.type === 'text') return [];
        return node.name === 'w:sdtContent' ? [textIn(node)] : node.children.flatMap(controlsIn);
      };
      const shown = (document: string) => {
        const read = readXml(document);
        if (!read.ok) throw new Error(`The saved document does not parse: ${read.reason}`);
        return read.nodes.flatMap(controlsIn);
      };
      const out = await saved(editor);
      expect(out.store).toContain('<ns0:name>Annet</ns0:name>');
      expect(shown(out.document)).toEqual(['Annet', '']);
      const reopened = mount(out.bytes);
      expect(lines(reopened)).toEqual(lines(editor));
      caretAt(reopened, 'Line 1.', 7);
      expect(work(() => type(reopened, 'z'))).toEqual(none);
      caretAt(reopened, 'Name', 11);
      expect(type(reopened, 'te').ok).toBe(true);
      const again = await saved(reopened);
      expect(again.store).toContain('<ns0:name>Annette</ns0:name>');
      expect(shown(again.document)).toEqual(['Annette', '']);
      expect(again.document).toContain('Line 1.zabc');
    });
  }
});
