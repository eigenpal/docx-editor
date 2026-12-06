// The developer warning for text that has no exact font file (`font-setup-warning.ts`).

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { sha256FontBytes } from '../../layout/index.ts';
import { defineFontResolver } from '../../layout/font-resolver.ts';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import {
  FONT_SETUP_GUIDE_URL,
  PACKAGED_FAMILY_COUNT,
  createFontSetupWarning,
  fontSetupWarningMessage,
  packagedFontsOnly,
  resetFontSetupWarningForTests,
  type FontSetupState,
} from '../font-setup-warning.ts';
import { docx } from './paginated-surface-fixtures.ts';

const bytes = new Uint8Array(
  readFileSync(new URL('../../layout/__tests__/fixtures/fonts/DejaVuSans.ttf', import.meta.url))
);
const face = (family: string, id = family) => ({
  request: { family, weight: 400, style: 'normal' as const },
  id,
  bytes,
  hash: sha256FontBytes(bytes),
  faceIndex: 0,
});

const runIn = (family: string, text: string) =>
  `<w:p><w:r><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}" w:eastAsia="${family}" w:cs="${family}"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;

// A canvas, so text without a font file uses browser measurement here.
const originalGetContext = HTMLCanvasElement.prototype.getContext;
beforeAll(() => {
  (HTMLCanvasElement.prototype as { getContext: unknown }).getContext = function getContext(
    kind: string
  ) {
    if (kind !== '2d') return null;
    return { font: '', measureText: (text: string) => ({ width: text.length * 10 }) };
  };
});
afterAll(() => {
  (HTMLCanvasElement.prototype as { getContext: unknown }).getContext = originalGetContext;
});

let warn = spyOn(console, 'warn').mockImplementation(() => {});
afterEach(() => {
  warn.mockRestore();
  warn = spyOn(console, 'warn').mockImplementation(() => {});
  resetFontSetupWarningForTests();
});
afterAll(() => warn.mockRestore());

/** The font setup warnings so far. Each call passes the message after a `%s` format. */
const setupWarnings = (): string[] =>
  warn.mock.calls
    .map((call) => String(call[1] ?? call[0]))
    .filter((message) => message.includes(FONT_SETUP_GUIDE_URL));

async function settle(editor: DocxEditorInstance): Promise<void> {
  for (let tick = 0; tick < 200; tick += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (!editor.fontMeasurement().resolving && tick > 5) return;
  }
}

describe('font setup warning message', () => {
  const state = (patch: Partial<FontSetupState>): FontSetupState => ({
    families: ['Aptos', 'Georgia'],
    substituted: new Set(),
    configured: true,
    packagedOnly: false,
    canvas: true,
    ...patch,
  });

  test('names the families, the effect, and the fix', () => {
    expect(fontSetupWarningMessage(state({ configured: false }))).toBe(
      '[docx-editor] No font file for: Aptos, Georgia. Text in these fonts uses browser ' +
        'measurement, so line and page breaks can differ from the original. Add ' +
        `packagedFonts() and googleFonts(), or your own font files: ${FONT_SETUP_GUIDE_URL}`
    );
  });

  test('links to the guide on the site that serves it without a redirect', () => {
    expect(FONT_SETUP_GUIDE_URL).toBe(
      'https://www.docx-editor.dev/docs/2.x/guides/fonts#recommended-setup'
    );
  });

  test('does not tell a host with other sources to add a source it can already have', () => {
    // The host can have `googleFonts()` already: a family outside its catalog needs files.
    const message = fontSetupWarningMessage(state({}));
    expect(message).toContain('from the original. Add font files for these families: ');
    expect(message).not.toContain('googleFonts()');
  });

  test('counts the families past the first two of a long list', () => {
    const message = fontSetupWarningMessage(
      state({ families: ['Aptos', 'Georgia', 'Verdana', 'Garamond', 'Tahoma'] })
    );
    expect(message).toContain('No font file for: Aptos, Georgia (+3 more).');
  });

  test('says how few families packaged fonts cover', () => {
    expect(PACKAGED_FAMILY_COUNT).toBe(7);
    expect(fontSetupWarningMessage(state({ packagedOnly: true }))).toContain(
      'from the original. packagedFonts() covers only 7 families. Add googleFonts() or your ' +
        'own font files: '
    );
  });

  test('names a fallback font for the families that one serves', () => {
    expect(fontSetupWarningMessage(state({ substituted: new Set(['georgia']) }))).toContain(
      'uses a fallback font or browser measurement,'
    );
    expect(
      fontSetupWarningMessage(state({ substituted: new Set(['aptos', 'georgia']) }))
    ).toContain('uses a fallback font,');
  });

  test('prints a file-derived name without control characters, bounded', () => {
    const message = fontSetupWarningMessage(state({ families: [`Evil\n${'x'.repeat(100)}`] }));
    expect(message).not.toContain('\n');
    expect(message).toContain(`Evil${'x'.repeat(60)}…`);
  });
});

describe('packaged font detection', () => {
  test('a packaged set is packaged only; any other family is not', () => {
    expect(packagedFontsOnly(undefined)).toBe(false);
    expect(packagedFontsOnly({ sources: [] })).toBe(false);
    expect(
      packagedFontsOnly({
        supportedFamilies: ['Calibri', 'Helvetica', 'Segoe UI'],
        sources: [face('Carlito'), face('Liberation Sans'), face('Noto Sans Math')],
      })
    ).toBe(true);
    expect(packagedFontsOnly({ supportedFamilies: ['Calibri', 'Aptos'], sources: [] })).toBe(false);
    expect(packagedFontsOnly({ sources: [face('Carlito'), face('Acme Sans')] })).toBe(false);
  });
});

describe('font setup warning check', () => {
  test('reports a set once, and again only for a family it has not reported', () => {
    let families = ['Aptos'];
    const warned: string[] = [];
    let reports = 0;
    const check = createFontSetupWarning({
      read: () => ({
        families,
        substituted: new Set(),
        configured: true,
        packagedOnly: false,
        canvas: true,
      }),
      report: () => (reports += 1),
      handled: () => false,
      warn: (message) => warned.push(message),
    });
    check();
    check();
    families = [];
    check();
    families = ['aptos'];
    check();
    expect(warned).toHaveLength(1);
    families = ['Aptos', 'Georgia'];
    check();
    expect(warned).toHaveLength(2);
    expect(reports).toBe(2);
  });

  test('reports the diagnostic and stays quiet when the host handles it', () => {
    const warned: string[] = [];
    let reports = 0;
    const check = createFontSetupWarning({
      read: () => ({
        families: ['Aptos'],
        substituted: new Set(),
        configured: true,
        packagedOnly: false,
        canvas: true,
      }),
      report: () => (reports += 1),
      handled: () => true,
      warn: (message) => warned.push(message),
    });
    check();
    expect(reports).toBe(1);
    expect(warned).toEqual([]);
  });

  test('reports the diagnostic and stays quiet where no canvas measures text', () => {
    const warned: string[] = [];
    let reports = 0;
    const check = createFontSetupWarning({
      read: () => ({
        families: ['Aptos'],
        substituted: new Set(),
        configured: false,
        packagedOnly: false,
        canvas: false,
      }),
      report: () => (reports += 1),
      handled: () => false,
      warn: (message) => warned.push(message),
    });
    check();
    expect(reports).toBe(1);
    expect(warned).toEqual([]);
  });

  test('a second editor on the page reports its diagnostic and does not warn again', () => {
    const warned: string[] = [];
    let reports = 0;
    const editorCheck = (families: readonly string[]) =>
      createFontSetupWarning({
        read: () => ({
          families,
          substituted: new Set(),
          configured: false,
          packagedOnly: false,
          canvas: true,
        }),
        report: () => (reports += 1),
        handled: () => false,
        warn: (message) => warned.push(message),
      });
    editorCheck(['Aptos'])();
    editorCheck(['aptos'])();
    expect(reports).toBe(2);
    expect(warned).toHaveLength(1);
    editorCheck(['Aptos', 'Georgia'])();
    expect(warned).toHaveLength(2);
  });

  test('keeps a bounded memory of file-derived family names', () => {
    let families: string[] = [];
    let reports = 0;
    const check = createFontSetupWarning({
      read: () => ({
        families,
        substituted: new Set(),
        configured: false,
        packagedOnly: false,
        canvas: false,
      }),
      report: () => (reports += 1),
      handled: () => false,
    });
    families = Array.from({ length: 2000 }, (_, index) => `Family ${index}`);
    check();
    // A family past the bound is not remembered, and it does not make the report repeat.
    check();
    families = ['Family 1999', 'Another family'];
    check();
    expect(reports).toBe(1);
  });

  test('does nothing before fonts settle', () => {
    const warned: string[] = [];
    createFontSetupWarning({
      read: () => null,
      report: () => {},
      handled: () => false,
      warn: (message) => warned.push(message),
    })();
    expect(warned).toEqual([]);
  });
});

describe('font setup warning in the editor', () => {
  test('a document with no font source warns once, with its families', async () => {
    const editor = createDocxEditor({
      container: document.createElement('div'),
      document: docx(runIn('Aptos', 'one') + runIn('Georgia', 'two')),
    });
    try {
      await settle(editor);
      const warnings = setupWarnings();
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toStartWith('[docx-editor] No font file for: Aptos, Georgia. ');
      expect(warnings[0]).toContain('uses browser measurement');
      expect(warnings[0]).toContain('Add packagedFonts() and googleFonts(), or your own');
      // A message with a format directive in a family name prints as text.
      expect(warn.mock.calls[0]?.[0]).toBe('%s');
    } finally {
      editor.destroy();
    }
  });

  test('edits and font requests do not repeat the warning', async () => {
    const resolver = defineFontResolver(async () => ({ sources: [face('DejaVu Sans')] }));
    const editor = createDocxEditor({
      container: document.createElement('div'),
      document: docx(runIn('Aptos', 'one') + runIn('DejaVu Sans', 'two')),
      fonts: resolver,
    });
    try {
      await settle(editor);
      expect(setupWarnings()).toHaveLength(1);
      expect(setupWarnings()[0]).toStartWith('[docx-editor] No font file for: Aptos.');
      for (const text of ['a', 'b', 'c']) {
        editor.exec({ type: 'insertText', text });
        await settle(editor);
      }
      expect(editor.exec({ type: 'toggleMark', mark: 'bold' }).ok).toBe(true);
      editor.exec({ type: 'insertText', text: 'bold' });
      await settle(editor);
      await editor.setFonts(resolver);
      await settle(editor);
      expect(setupWarnings()).toHaveLength(1);
    } finally {
      editor.destroy();
    }
  });

  test('packaged faces alone add the coverage clause', async () => {
    const editor = createDocxEditor({
      container: document.createElement('div'),
      document: docx(runIn('Aptos', 'one')),
      fonts: { supportedFamilies: ['Calibri'], sources: [face('Carlito')] },
    });
    try {
      await settle(editor);
      expect(setupWarnings()).toEqual([
        expect.stringContaining('packagedFonts() covers only 7 families. Add googleFonts()'),
      ]);
    } finally {
      editor.destroy();
    }
  });

  test('no warning when every family has a font file', async () => {
    const editor = createDocxEditor({
      container: document.createElement('div'),
      document: docx(runIn('DejaVu Sans', 'one')),
      fonts: {
        sources: [face('DejaVu Sans')],
        defaultFont: { family: 'DejaVu Sans', sizeHalfPoints: 22 },
      },
    });
    try {
      await settle(editor);
      expect(setupWarnings()).toEqual([]);
    } finally {
      editor.destroy();
    }
  });

  test('a host that listens for diagnostics gets font.missing and no console warning', async () => {
    const editor = createDocxEditor({
      container: document.createElement('div'),
      document: docx(runIn('Aptos', 'one')),
    });
    const diagnostics: unknown[] = [];
    const off = editor.on('diagnostic', (event) => diagnostics.push(event));
    try {
      await settle(editor);
      expect(setupWarnings()).toEqual([]);
      expect(diagnostics).toContainEqual(
        expect.objectContaining({ kind: 'font.failed', code: 'font.missing' })
      );
    } finally {
      off();
      editor.destroy();
    }
  });
});
