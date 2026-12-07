// The families behind a `font.missing` diagnostic. The diagnostic carries only its code, so a
// host reads the family names from `snapshot().fontSubstitutions` when the diagnostic arrives.
// These tests check that read in a browser-like editor (a canvas probes installed fonts) and in
// a headless one (no canvas), and that no list of installed fonts comes out.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import type { EditorDiagnostic } from '../../contracts/diagnostics.ts';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { resetFontSetupWarningForTests } from '../font-setup-warning.ts';
import { createLocalFonts } from '../local-fonts.ts';
import { docx } from './paginated-surface-fixtures.ts';

// `w:rFonts` (`CT_Fonts`, Part 1, 17.3.2.26) names the family of each run.
const runIn = (family: string, text: string) =>
  `<w:p><w:r><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;

const originalGetContext = HTMLCanvasElement.prototype.getContext;

/** A canvas whose measurement changes only for a family in `installed`. */
function stubCanvas(installed: readonly string[]): void {
  (HTMLCanvasElement.prototype as { getContext: unknown }).getContext = function getContext(
    kind: string
  ) {
    if (kind !== '2d') return null;
    let font = '';
    return {
      set font(value: string) {
        font = value;
      },
      get font() {
        return font;
      },
      measureText: (text: string) => ({
        width: text.length * (installed.some((family) => font.includes(`"${family}"`)) ? 7 : 10),
      }),
    };
  };
}

const warn = spyOn(console, 'warn').mockImplementation(() => {});
afterEach(() => {
  (HTMLCanvasElement.prototype as { getContext: unknown }).getContext = originalGetContext;
  resetFontSetupWarningForTests();
  warn.mockClear();
});

async function settle(editor: DocxEditorInstance): Promise<void> {
  for (let tick = 0; tick < 200; tick += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (!editor.fontMeasurement().resolving && tick > 5) return;
  }
}

/**
 * Open `body`, and record each `font.missing` diagnostic with the families that
 * `snapshot().fontSubstitutions` reports inside the listener.
 */
async function missingFamilies(
  body: string,
  localFonts?: 'off' | 'detect'
): Promise<{ events: EditorDiagnostic[]; families: (readonly string[])[] }> {
  const events: EditorDiagnostic[] = [];
  const families: (readonly string[])[] = [];
  const editor = createDocxEditor({
    container: document.createElement('div'),
    document: docx(body),
    ...(localFonts ? { localFonts } : {}),
  });
  const off = editor.on('diagnostic', (event) => {
    if (event.kind !== 'font.failed' || event.code !== 'font.missing') return;
    events.push(event);
    families.push(editor.snapshot().fontSubstitutions ?? []);
  });
  try {
    await settle(editor);
    return { events, families };
  } finally {
    off();
    editor.destroy();
  }
}

describe('families behind font.missing', () => {
  test('a headless editor reports the families in the snapshot when the diagnostic fires', async () => {
    const { events, families } = await missingFamilies(
      runIn('Aptos', 'one') + runIn('Georgia', 'two') + runIn('Aptos', 'three')
    );
    expect(events).toHaveLength(1);
    expect(families).toEqual([['Aptos', 'Georgia']]);
  });

  test('without a canvas, only a name that the probe never tests counts as installed', () => {
    const detect = createLocalFonts('detect', () => document.createElement('div'));
    expect(detect.noticeInstalled('Aptos')).toBe(false);
    expect(detect.noticeInstalled('Odd#Name')).toBe(true);
    // `installed` keeps its own answer: with no evidence, a family is not missing.
    expect(detect.installed('Aptos')).toBe(true);
    expect(createLocalFonts('off', () => null).noticeInstalled('Odd#Name')).toBe(false);
  });

  test('a headless editor with localFonts off reports the families too', async () => {
    const { families } = await missingFamilies(runIn('Aptos', 'one'), 'off');
    expect(families).toEqual([['Aptos']]);
  });

  test('a browser editor reports the missing family and not the installed ones', async () => {
    // `Georgia` is installed and named by the document. `Private Face` is installed and is not
    // in the document: nothing may report it.
    stubCanvas(['Georgia', 'Private Face']);
    const { events, families } = await missingFamilies(
      runIn('Aptos', 'one') + runIn('Georgia', 'two'),
      'detect'
    );
    expect(events).toHaveLength(1);
    expect(families).toEqual([['Aptos']]);
    const payload = JSON.stringify(events);
    for (const name of ['Aptos', 'Georgia', 'Private Face']) expect(payload).not.toContain(name);
  });

  test('a detached browser editor keeps the installed families out', async () => {
    stubCanvas(['Georgia']);
    const editor = createDocxEditor({
      container: document.createElement('div'),
      document: docx(runIn('Aptos', 'one') + runIn('Georgia', 'two')),
      localFonts: 'detect',
    });
    try {
      await settle(editor);
      expect(editor.snapshot().fontSubstitutions).toEqual(['Aptos']);
      editor.detach();
      editor.exec({ type: 'insertText', text: 'x' });
      expect(editor.snapshot().fontSubstitutions ?? []).not.toContain('Georgia');
      editor.attach(document.createElement('div'));
      await settle(editor);
      expect(editor.snapshot().fontSubstitutions).toEqual(['Aptos']);
    } finally {
      editor.destroy();
    }
  });

  test('the diagnostic carries only its code, never a family name', async () => {
    const { events } = await missingFamilies(runIn('Aptos', 'one'));
    expect(Object.keys(events[0]!).sort()).toEqual([
      'code',
      'editorSessionId',
      'kind',
      'schemaVersion',
      'time',
    ]);
  });
});
