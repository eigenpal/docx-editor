// The Format > Hyphenation row and the Review > Language picker against the real engine.
//
// `layout.hyphenation` writes `w:autoHyphenation` (ECMA-376 Part 1, §17.15.1.10) in the settings
// part as one undo step, lays the document out again at once, and is disabled while no
// hyphenation provider is installed. `review.language` sets `w:lang/@w:val` (§17.3.2.20,
// `CT_Language`) on the selected runs, or arms it at a caret, and tracks it in suggesting mode.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { createFixedMeasurer } from '../../layout/index.ts';
import {
  hyphenationListenerCountForTest,
  hyphenationPatternsLoading,
  installHyphenationProvider,
} from '../../layout/hyphenation/hyphenation-languages.ts';
import { testHyphenationProvider } from '../../layout/__tests__/hyphenation-test-provider.ts';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { chromeMenuSlots, defaultChromeGroups } from '../chrome-controls.ts';
import {
  chromeSlotIsToggle,
  commandForSlotValue,
  runToolbarCommand,
  toolbarCommandState,
} from '../toolbar-commands.ts';
import { languageChoices, languageDisplayName, LANGUAGE_CHOICES } from '../language-chrome.ts';
import { stubReviewModule } from './review-test-module.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const MAIN = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const TEXT = 'Die Bundesverfassungsgerichtsentscheidung und die Donaudampfschifffahrt';

function document(settings: string, runs?: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Override PartName="/word/document.xml" ContentType="${MAIN}.document.main+xml"/>` +
        `<Override PartName="/word/settings.xml" ContentType="${MAIN}.settings+xml"/></Types>`
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId2" Type="${R}/settings" Target="settings.xml"/></Relationships>`
    ),
    'word/settings.xml': strToU8(`<w:settings xmlns:w="${W}">${settings}</w:settings>`),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body><w:p>` +
        (runs ??
          `<w:r><w:rPr><w:lang w:val="de-DE"/></w:rPr><w:t xml:space="preserve">${TEXT}</w:t></w:r>`) +
        '</w:p><w:sectPr><w:pgSz w:w="3000" w:h="9000"/>' +
        '<w:pgMar w:left="400" w:right="400" w:top="200" w:bottom="200"/></w:sectPr>' +
        '</w:body></w:document>'
    ),
  });
}

const editors: DocxEditorInstance[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  globalThis.document.body.replaceChildren();
});

function mount(bytes: Uint8Array, options: { author?: string } = {}): DocxEditorInstance {
  const container = globalThis.document.createElement('div');
  globalThis.document.body.append(container);
  const editor = createDocxEditor({
    container,
    document: bytes,
    measurer: createFixedMeasurer(6, 14),
    fonts: [],
    ...(options.author ? { author: options.author, modules: [stubReviewModule()] } : {}),
  });
  if (!editor.surface) throw new Error('surface failed to mount');
  editors.push(editor);
  return editor;
}

async function settled(): Promise<void> {
  for (let round = 0; round < 3; round++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await hyphenationPatternsLoading();
  }
}

const hyphenated = (editor: DocxEditorInstance) =>
  editor
    .surface!.layout()
    .pages.flatMap((page) =>
      page.fragments.flatMap((fragment) => (fragment.kind === 'paragraph' ? fragment.lines : []))
    )
    .some((line) =>
      line.spans
        .map((span) => span.text)
        .join('')
        .trimEnd()
        .endsWith('-')
    );

async function savedPart(editor: DocxEditorInstance, name: string): Promise<string> {
  return strFromU8(unzipSync(new Uint8Array(await editor.save()))[name]!);
}

function select(editor: DocxEditorInstance, start: number, end: number) {
  const paragraphId = editor.surface!.layout().pages[0]!.fragments[0]!.range.paragraphId;
  expect(
    editor.exec({
      type: 'setSelection',
      range: {
        anchor: { paragraphId, offset: start },
        head: { paragraphId, offset: end },
      },
    }).ok
  ).toBe(true);
}

describe('registry', () => {
  test('a destroyed editor leaves the shared hyphenation listeners', () => {
    const before = hyphenationListenerCountForTest();
    const editor = mount(document(''));
    expect(hyphenationListenerCountForTest()).toBeGreaterThan(before);
    editor.destroy();
    expect(hyphenationListenerCountForTest()).toBe(before);
  });

  test('both slots sit in the menus and stay out of the default toolbar', () => {
    const slots = chromeMenuSlots();
    expect(slots).toContain('layout.hyphenation');
    expect(slots).toContain('review.language');
    const bar = defaultChromeGroups().flatMap((group) =>
      group.controls.map((control) => `${group.id}.${control.id}`)
    );
    expect(bar).not.toContain('layout.hyphenation');
    expect(bar).not.toContain('review.language');
    expect(chromeSlotIsToggle('layout.hyphenation')).toBe(true);
    expect(commandForSlotValue('review.language', 'de-AT')).toEqual({
      type: 'setMarkAttr',
      mark: 'language',
      attr: 'val',
      value: 'de-AT',
    });
  });

  test('the picker lists the core languages, the current tag, and names them', () => {
    const rows = languageChoices('de-DE', 'en');
    expect(rows.map((row) => row.tag)).toEqual([...LANGUAGE_CHOICES]);
    expect(rows.find((row) => row.tag === 'de-DE')!.selected).toBe(true);
    expect(languageChoices('ga-IE', 'en').at(-1)!.tag).toBe('ga-IE');
    expect(languageChoices('<bad>', 'en')).toHaveLength(LANGUAGE_CHOICES.length);
    expect(languageDisplayName('de-AT', 'en')).toContain('German');
    expect(languageDisplayName('zz-not-a-tag-at-all-x', 'en')).toBeString();
  });
});

describe('without a hyphenation provider', () => {
  test('the Hyphenation row is disabled with the engine reason', () => {
    installHyphenationProvider(null);
    const editor = mount(document(''));
    const state = toolbarCommandState(editor, 'layout.hyphenation');
    expect(state.enabled).toBe(false);
    expect(state.active).toBe(false);
    expect(state.disabledReason).toContain('hyphenation module');
    expect(runToolbarCommand(editor, 'layout.hyphenation').ok).toBe(false);
    // The command itself is still honored: an agent may set the setting for other readers.
    expect(editor.can({ type: 'setAutoHyphenation', enabled: true }).ok).toBe(true);
  });

  test('installing a provider after mount publishes a new snapshot and enables the row', () => {
    installHyphenationProvider(null);
    const editor = mount(document(''));
    const before = editor.snapshot();
    installHyphenationProvider(testHyphenationProvider);
    try {
      expect(editor.snapshot()).not.toBe(before);
      expect(toolbarCommandState(editor, 'layout.hyphenation').enabled).toBe(true);
    } finally {
      installHyphenationProvider(null);
    }
  });
});

describe('with a hyphenation provider', () => {
  beforeAll(() => installHyphenationProvider(testHyphenationProvider));
  afterAll(() => installHyphenationProvider(null));

  test('the row turns the setting on and off as one undo step each, and relays out', async () => {
    const editor = mount(document('<w:defaultTabStop w:val="720"/><w:evenAndOddHeaders/>'));
    await settled();
    expect(hyphenated(editor)).toBe(false);
    expect(toolbarCommandState(editor, 'layout.hyphenation')).toMatchObject({
      enabled: true,
      active: false,
    });

    expect(runToolbarCommand(editor, 'layout.hyphenation')).toEqual({ ok: true, changed: true });
    expect(toolbarCommandState(editor, 'layout.hyphenation').active).toBe(true);
    await settled();
    expect(hyphenated(editor)).toBe(true);
    const on = await savedPart(editor, 'word/settings.xml');
    // In `CT_Settings` order: after `w:defaultTabStop`, before `w:evenAndOddHeaders`.
    expect(on).toMatch(
      /<w:defaultTabStop w:val="720"\/><w:autoHyphenation\/><w:evenAndOddHeaders\/>/
    );

    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(toolbarCommandState(editor, 'layout.hyphenation').active).toBe(false);
    await settled();
    expect(hyphenated(editor)).toBe(false);
    expect(editor.exec({ type: 'redo' }).ok).toBe(true);
    expect(toolbarCommandState(editor, 'layout.hyphenation').active).toBe(true);

    expect(runToolbarCommand(editor, 'layout.hyphenation')).toEqual({ ok: true, changed: true });
    await settled();
    expect(hyphenated(editor)).toBe(false);
    expect(await savedPart(editor, 'word/settings.xml')).not.toContain('autoHyphenation');
    // A write that changes nothing is no undo step.
    expect(editor.exec({ type: 'setAutoHyphenation', enabled: false })).toEqual({
      ok: true,
      changed: false,
    });
  });

  test('the setting survives save and reopen, and an explicit off value reads as off', async () => {
    const editor = mount(document('<w:autoHyphenation w:val="0"/>'));
    expect(toolbarCommandState(editor, 'layout.hyphenation').active).toBe(false);
    // Off is already the state: no write and no undo step.
    expect(editor.exec({ type: 'setAutoHyphenation', enabled: false })).toEqual({
      ok: true,
      changed: false,
    });
    expect(editor.can({ type: 'undo' }).ok).toBe(false);
    expect(editor.exec({ type: 'setAutoHyphenation', enabled: true })).toEqual({
      ok: true,
      changed: true,
    });
    const saved = new Uint8Array(await editor.save());
    expect(strFromU8(unzipSync(saved)['word/settings.xml']!)).toContain(
      '<w:autoHyphenation/></w:settings>'
    );
    const reopened = mount(saved);
    expect(toolbarCommandState(reopened, 'layout.hyphenation').active).toBe(true);
    await settled();
    expect(hyphenated(reopened)).toBe(true);
  });

  test('on in another form is written once in its plain form; a non-boolean is refused', async () => {
    const editor = mount(document('<w:autoHyphenation w:val="1"/><w:autoHyphenation/>'));
    expect(editor.exec({ type: 'setAutoHyphenation', enabled: true })).toEqual({
      ok: true,
      changed: true,
    });
    const settings = await savedPart(editor, 'word/settings.xml');
    expect(settings.match(/autoHyphenation/g)).toHaveLength(1);
    expect(settings).toContain('<w:autoHyphenation/>');
    expect(editor.exec({ type: 'setAutoHyphenation', enabled: true })).toEqual({
      ok: true,
      changed: false,
    });
    const refused = editor.exec({
      type: 'setAutoHyphenation',
      enabled: 'yes' as unknown as boolean,
    });
    expect(refused.ok === false && refused.code).toBe('invalidArgs');
  });

  test('suggesting mode writes the setting directly, never as a tracked change', async () => {
    const editor = mount(document(''), { author: 'Reviewer' });
    expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
    expect(runToolbarCommand(editor, 'layout.hyphenation').ok).toBe(true);
    expect(editor.getReviewItems?.() ?? []).toHaveLength(0);
    expect(await savedPart(editor, 'word/document.xml')).not.toContain('w:rPrChange');
  });

  test('a read-only protected document refuses the row', () => {
    const editor = mount(document('<w:documentProtection w:edit="readOnly" w:enforcement="1"/>'));
    expect(toolbarCommandState(editor, 'layout.hyphenation').enabled).toBe(false);
    expect(runToolbarCommand(editor, 'layout.hyphenation').ok).toBe(false);
  });
});

describe('review.language', () => {
  test('sets the language of a range and reads it back; a mixed range reads none', async () => {
    const editor = mount(
      document(
        '',
        '<w:r><w:rPr><w:lang w:val="en-US" w:eastAsia="ja-JP"/></w:rPr><w:t xml:space="preserve">Hello </w:t></w:r>' +
          '<w:r><w:rPr><w:lang w:val="de-DE"/></w:rPr><w:t>Welt</w:t></w:r>'
      )
    );
    select(editor, 0, 3);
    expect(toolbarCommandState(editor, 'review.language')).toMatchObject({
      enabled: true,
      value: 'en-US',
    });
    select(editor, 0, 10);
    expect(toolbarCommandState(editor, 'review.language').value).toBeUndefined();
    expect(editor.snapshot().formatting?.language).toBeUndefined();

    expect(runToolbarCommand(editor, 'review.language', 'fr-FR').ok).toBe(true);
    expect(toolbarCommandState(editor, 'review.language').value).toBe('fr-FR');
    const xml = await savedPart(editor, 'word/document.xml');
    // The write states `w:val` and keeps `w:eastAsia`. The whole paragraph is selected, so its
    // mark takes the language too, as it takes a font.
    expect(xml).toContain('w:eastAsia="ja-JP"');
    expect(xml.match(/<w:lang [^>]*w:val="fr-FR"/g)).toHaveLength(3);
    expect(xml).not.toContain('de-DE');
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(await savedPart(editor, 'word/document.xml')).toContain('w:val="de-DE"');
  });

  test('a malformed tag is refused before it reaches the document', () => {
    const editor = mount(document(''));
    select(editor, 0, 3);
    const result = runToolbarCommand(editor, 'review.language', 'not a tag');
    expect(result.ok).toBe(false);
  });

  test('at a caret between words the language arms for the next characters typed', async () => {
    const editor = mount(document('', '<w:r><w:t xml:space="preserve">one </w:t></w:r>'));
    select(editor, 4, 4);
    expect(runToolbarCommand(editor, 'review.language', 'sv-SE').ok).toBe(true);
    expect(toolbarCommandState(editor, 'review.language').value).toBe('sv-SE');
    expect(editor.exec({ type: 'insertText', text: 'två' }).ok).toBe(true);
    const xml = await savedPart(editor, 'word/document.xml');
    expect(xml).toMatch(/<w:lang w:val="sv-SE"\/><\/w:rPr><w:t>två<\/w:t>/);
  });

  test('suggesting mode records the change as a tracked formatting change', async () => {
    const editor = mount(document(''), { author: 'Reviewer' });
    expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
    select(editor, 0, 3);
    expect(runToolbarCommand(editor, 'review.language', 'de-AT').ok).toBe(true);
    const xml = await savedPart(editor, 'word/document.xml');
    expect(xml).toContain('w:val="de-AT"');
    expect(xml).toMatch(/<w:rPrChange [^>]*w:author="Reviewer"[^>]*>.*w:val="de-DE"/);
  });
});
