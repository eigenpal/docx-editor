// The developer warning for text that has no exact font file (`font-setup-warning.ts`).

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { sha256FontBytes } from '../../layout/index.ts';
import { defineFontResolver } from '../../layout/font-resolver.ts';
import { composeFontConfiguration } from '../../layout/font-composition.ts';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import {
  FONT_SETUP_GUIDE_URL,
  PACKAGED_FAMILY_COUNT,
  configuredFontsOf,
  createFontSetupWarning,
  fontSetupMessage,
  fontsChoiceOf,
  fontGapsOf,
  packagedFontsOnly,
  resetFontSetupWarningForTests,
  type FontSetupMessage,
  type FontSetupReport,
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

// A canvas, so text without a font file uses browser measurement here. This computer has
// Georgia installed: a stack that names it measures wider than the generic face alone.
const originalGetContext = HTMLCanvasElement.prototype.getContext;
beforeAll(() => {
  (HTMLCanvasElement.prototype as { getContext: unknown }).getContext = function getContext(
    kind: string
  ) {
    if (kind !== '2d') return null;
    const context = {
      font: '',
      measureText: (text: string) => ({
        width: text.length * (context.font.includes('"Georgia"') ? 11 : 10),
      }),
    };
    return context;
  };
});
afterAll(() => {
  (HTMLCanvasElement.prototype as { getContext: unknown }).getContext = originalGetContext;
});

let warn = spyOn(console, 'warn').mockImplementation(() => {});
let error = spyOn(console, 'error').mockImplementation(() => {});
afterEach(() => {
  warn.mockRestore();
  error.mockRestore();
  warn = spyOn(console, 'warn').mockImplementation(() => {});
  error = spyOn(console, 'error').mockImplementation(() => {});
  resetFontSetupWarningForTests();
});
afterAll(() => {
  warn.mockRestore();
  error.mockRestore();
});

/** The font setup messages so far at one level. Each call passes the text after `%s`. */
const messagesOf = (spy: typeof warn): string[] =>
  spy.mock.calls
    .map((call) => String(call[1] ?? call[0]))
    .filter((message) => message.includes(FONT_SETUP_GUIDE_URL));
const setupWarnings = (): string[] => messagesOf(warn);
const setupErrors = (): string[] => messagesOf(error);

async function settle(editor: DocxEditorInstance): Promise<void> {
  for (let tick = 0; tick < 200; tick += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (!editor.fontMeasurement().resolving && tick > 5) return;
  }
}

const state = (patch: Partial<FontSetupState>): FontSetupState => ({
  families: ['Aptos', 'Georgia'],
  installed: [],
  choice: 'configured',
  packagedOnly: false,
  canvas: true,
  ...patch,
});

describe('font setup message', () => {
  test('without a fonts option: an error that names the fix and the explicit opt-out', () => {
    expect(fontSetupMessage(state({ choice: 'omitted' }))).toEqual({
      level: 'error',
      text:
        '[docx-editor] The editor has no fonts option, and no font file for: Aptos, Georgia. ' +
        'Text in these fonts uses a fallback font, so line and page breaks differ from the ' +
        'original. Pass fonts with packagedFonts() and googleFonts() from @docx-editor.dev/fonts, ' +
        'or your own font files. ' +
        `To use no font files on purpose, pass fonts: []. ${FONT_SETUP_GUIDE_URL}`,
    });
  });

  test('links to the guide on the site that serves it without a redirect', () => {
    expect(FONT_SETUP_GUIDE_URL).toBe(
      'https://www.docx-editor.dev/docs/2.x/guides/fonts#recommended-setup'
    );
  });

  test('a configured host gets a warning, and no source it can already have', () => {
    const message = fontSetupMessage(state({}));
    expect(message.level).toBe('warn');
    expect(message.text).toContain('from the original. Add font files for these families: ');
    expect(message.text).not.toContain('googleFonts()');
  });

  test('says that the installed fonts of this computer measure the text', () => {
    const message = fontSetupMessage(state({ installed: ['Aptos', 'Georgia'] }));
    expect(message.text).toContain(
      'No font file for: Aptos, Georgia. The browser measures them with the fonts installed ' +
        'on this computer, so line and page breaks can differ from one reader to the next.'
    );
  });

  test('names the installed families of a mixed set', () => {
    const message = fontSetupMessage(state({ installed: ['Georgia'] }));
    expect(message.text).toContain(
      'uses a fallback font, so line and page breaks differ from the original. This computer ' +
        'supplies Georgia, so line and page breaks can differ from one reader to the next.'
    );
  });

  test('says that layout is approximate where no canvas measures text', () => {
    expect(fontSetupMessage(state({ canvas: false })).text).toContain(
      'uses fallback metrics, so page numbers, line counts, and page fits are approximate.'
    );
  });

  test('counts the families past the first two of a long list', () => {
    const message = fontSetupMessage(
      state({ families: ['Aptos', 'Georgia', 'Verdana', 'Garamond', 'Tahoma'] })
    );
    expect(message.text).toContain('No font file for: Aptos, Georgia (+3 more).');
  });

  test('says how few families packaged fonts cover', () => {
    expect(PACKAGED_FAMILY_COUNT).toBe(7);
    expect(fontSetupMessage(state({ packagedOnly: true })).text).toContain(
      'from the original. packagedFonts() covers only 7 families. Add googleFonts() or your ' +
        'own font files: '
    );
  });

  test('prints a file-derived name without control characters, bounded', () => {
    const message = fontSetupMessage(state({ families: [`Evil\n${'x'.repeat(100)}`] }));
    expect(message.text).not.toContain('\n');
    expect(message.text).toContain(`Evil${'x'.repeat(60)}…`);
  });
});

describe('fonts option', () => {
  test('an empty list chooses no font files; other values configure or omit', () => {
    expect(fontsChoiceOf(undefined)).toBe('omitted');
    expect(fontsChoiceOf([])).toBe('none');
    expect(fontsChoiceOf({ sources: [] })).toBe('configured');
    expect(configuredFontsOf([] as const)).toBeUndefined();
    const fragment = { sources: [] };
    expect(configuredFontsOf(fragment)).toBe(fragment);
    expect(error).not.toHaveBeenCalled();
  });

  test('a list with entries is refused with an error that names the fix, once', () => {
    expect(fontsChoiceOf([{ sources: [] }])).toBe('invalid');
    expect(fontsChoiceOf([{ sources: [] }])).toBe('invalid');
    expect(error).toHaveBeenCalledTimes(1);
    expect(configuredFontsOf([{ sources: [] }] as unknown as readonly [])).toBeUndefined();
    expect(String(error.mock.calls[0]?.[0])).toContain(
      '[docx-editor] fonts: the editor ignores this list. Pass [] to use no font files, or ' +
        'merge font sources into one value: useFonts(packagedFonts(), googleFonts())'
    );
  });
});

describe('font gaps', () => {
  const all = ['Aptos', 'Georgia', 'Arial', 'Bad"Name'];
  // A list as `detectFontSubstitutions` gives it: Arial resolves through its metric twin.
  const families = (resolves: (family: string) => boolean) =>
    all.filter(
      (family) => !resolves(family) && !(family === 'Arial' && resolves('Liberation Sans'))
    );
  const installed = (family: string) =>
    family === 'Georgia' || family === 'Liberation Sans' || family === 'Bad"Name';

  test('an installed family is installed; a twin-resolved family is in neither list', () => {
    expect(fontGapsOf(families, installed)).toEqual({
      families: ['Aptos', 'Georgia', 'Bad"Name'],
      installed: ['Georgia'],
      missing: ['Aptos'],
    });
  });

  test('without installed fonts, every family is missing; no family gives one constant', () => {
    expect(fontGapsOf(families, () => false)).toEqual({
      families: all,
      installed: [],
      missing: all,
    });
    const none = fontGapsOf(() => [], installed);
    expect(none).toEqual({ families: [], installed: [], missing: [] });
    expect(fontGapsOf(() => [], installed)).toBe(none);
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

describe('font setup check', () => {
  const checker = (
    read: () => FontSetupState | null,
    handled = false
  ): { check: () => void; printed: FontSetupMessage[]; reports: FontSetupReport[] } => {
    const printed: FontSetupMessage[] = [];
    const reports: FontSetupReport[] = [];
    const check = createFontSetupWarning({
      read,
      report: (code) => reports.push(code),
      handled: () => handled,
      print: (message) => printed.push(message),
    });
    return { check, printed, reports };
  };

  test('reports a set once, and again only for a family it has not reported', () => {
    let families = ['Aptos'];
    const { check, printed, reports } = checker(() => state({ families }));
    check();
    check();
    families = [];
    check();
    families = ['aptos'];
    check();
    expect(printed).toHaveLength(1);
    families = ['Aptos', 'Georgia'];
    check();
    expect(printed).toHaveLength(2);
    expect(reports).toEqual(['missingFont', 'missingFont']);
  });

  test('reports font.installed for the families the computer supplies', () => {
    const { check, reports } = checker(() =>
      state({ families: ['Aptos', 'Georgia'], installed: ['Georgia'] })
    );
    check();
    check();
    expect(reports).toEqual(['missingFont', 'installedFont']);
  });

  test('reports the diagnostic and stays quiet when the host handles it', () => {
    const { check, printed, reports } = checker(() => state({ families: ['Aptos'] }), true);
    check();
    expect(reports).toEqual(['missingFont']);
    expect(printed).toEqual([]);
  });

  test('fonts: [] reports the diagnostic and keeps the console quiet', () => {
    const { check, printed, reports } = checker(() =>
      state({ families: ['Aptos'], choice: 'none' })
    );
    check();
    expect(reports).toEqual(['missingFont']);
    expect(printed).toEqual([]);
  });

  test('prints one warning where no canvas measures text: layout is approximate', () => {
    const { check, printed } = checker(() =>
      state({ families: ['Aptos'], choice: 'omitted', canvas: false })
    );
    check();
    check();
    expect(printed).toHaveLength(1);
    // A warning, so that a strict test run that fails on console errors keeps working.
    expect(printed[0]?.level).toBe('warn');
    expect(printed[0]?.text).toContain('approximate');
  });

  test('a refused list printed its own error, so the check stays quiet', () => {
    const { check, printed, reports } = checker(() =>
      state({ families: ['Aptos'], choice: 'invalid' })
    );
    check();
    expect(reports).toEqual(['missingFont']);
    expect(printed).toEqual([]);
  });

  test('a second editor reports its diagnostic and does not print again', () => {
    const printed: FontSetupMessage[] = [];
    let reports = 0;
    const editorCheck = (families: readonly string[]) =>
      createFontSetupWarning({
        read: () => state({ families, choice: 'omitted' }),
        report: () => (reports += 1),
        handled: () => false,
        print: (message) => printed.push(message),
      });
    editorCheck(['Aptos'])();
    editorCheck(['aptos'])();
    expect(reports).toBe(2);
    expect(printed).toHaveLength(1);
    editorCheck(['Aptos', 'Georgia'])();
    expect(printed).toHaveLength(2);
  });

  test('keeps a bounded memory of file-derived family names', () => {
    let families: string[] = [];
    const { check, reports } = checker(() => state({ families, canvas: false }));
    families = Array.from({ length: 2000 }, (_, index) => `Family ${index}`);
    check();
    // A family past the bound is not remembered, and it does not make the report repeat.
    check();
    families = ['Family 1999', 'Another family'];
    check();
    expect(reports).toHaveLength(1);
  });

  test('names a missing fonts option before any text renders, once per page', () => {
    const first = checker(() => state({ families: [], choice: 'omitted' }));
    first.check();
    first.check();
    checker(() => state({ families: [], choice: 'omitted' })).check();
    expect(first.printed).toHaveLength(1);
    expect(first.printed[0]?.level).toBe('error');
    expect(first.printed[0]?.text).toStartWith('[docx-editor] The editor has no fonts option. ');
    expect(first.reports).toEqual([]);
    // A configured editor hears nothing. A listener does not hide a missing option.
    resetFontSetupWarningForTests();
    const configured = checker(() => state({ families: [] }));
    configured.check();
    expect(configured.printed).toEqual([]);
    const handled = checker(() => state({ families: [], choice: 'omitted' }), true);
    handled.check();
    expect(handled.printed).toHaveLength(1);
  });

  test('a listener does not hide a missing fonts option once text renders', () => {
    const { check, printed, reports } = checker(
      () => state({ families: ['Aptos'], choice: 'omitted' }),
      true
    );
    check();
    expect(reports).toEqual(['missingFont']);
    expect(printed.map((message) => message.level)).toEqual(['error']);
  });

  test('does nothing before fonts settle', () => {
    const { check, printed, reports } = checker(() => null);
    check();
    expect(printed).toEqual([]);
    expect(reports).toEqual([]);
  });
});

describe('font setup warning in the editor', () => {
  test('a document with no fonts option prints one error, with its families', async () => {
    const editor = createDocxEditor({
      container: document.createElement('div'),
      document: docx(runIn('Aptos', 'one') + runIn('Georgia', 'two')),
    });
    try {
      await settle(editor);
      expect(setupWarnings()).toEqual([]);
      const errors = setupErrors();
      expect(errors).toHaveLength(1);
      expect(errors[0]).toStartWith(
        '[docx-editor] The editor has no fonts option, and no font file for: Aptos, Georgia. '
      );
      expect(errors[0]).toContain('This computer supplies Georgia');
      expect(errors[0]).toContain('To use no font files on purpose, pass fonts: [].');
      // A message with a format directive in a family name prints as text.
      expect(error.mock.calls[0]?.[0]).toBe('%s');
      expect(editor.snapshot().fontSubstitutions).toEqual(['Aptos']);
      expect(editor.snapshot().installedFontFamilies).toEqual(['Georgia']);
    } finally {
      editor.destroy();
    }
  });

  test('fonts that load no face are a configuration: one font error and a warning', async () => {
    // What `useDocxSource` passes when every eager origin fails.
    const errors: string[] = [];
    const editor = createDocxEditor({
      container: document.createElement('div'),
      document: docx(runIn('Aptos', 'one')),
      fonts: composeFontConfiguration({ sources: [] }),
      onFontError: (fontError) => errors.push(fontError.code),
    });
    try {
      await settle(editor);
      expect(editor.fontMeasurement().measurer).toBe('fixed');
      expect(errors).toEqual(['missing']);
      expect(setupErrors()).toEqual([]);
      expect(setupWarnings()).toEqual([
        expect.stringContaining('[docx-editor] No font file for: Aptos.'),
      ]);
    } finally {
      editor.destroy();
    }
  });

  test('fonts: [] keeps the console quiet and still reports both diagnostics', async () => {
    const editor = createDocxEditor({
      container: document.createElement('div'),
      document: docx(runIn('Aptos', 'one') + runIn('Georgia', 'two')),
      fonts: [],
    });
    const codes: string[] = [];
    const off = editor.on('diagnostic', (event) => {
      if (event.kind === 'font.failed') codes.push(event.code);
    });
    try {
      await settle(editor);
      expect(setupWarnings()).toEqual([]);
      expect(setupErrors()).toEqual([]);
      expect(codes).toEqual(['font.missing', 'font.installed']);
    } finally {
      off();
      editor.destroy();
    }
  });

  test('fonts: [] without a listener prints nothing, and setFonts can switch it', async () => {
    const editor = createDocxEditor({
      container: document.createElement('div'),
      document: docx(runIn('Aptos', 'one')),
      fonts: [],
    });
    try {
      await settle(editor);
      expect([...setupWarnings(), ...setupErrors()]).toEqual([]);
      await editor.setFonts(undefined);
      editor.exec({ type: 'insertText', text: 'a' });
      await settle(editor);
      // The family was reported already, so removing the choice does not print again.
      expect(setupErrors()).toEqual([]);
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
      fonts: { sources: [face('DejaVu Sans')] },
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
