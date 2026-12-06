// `localFonts`: how the editor uses fonts installed on the reader's computer (tier 3 of the
// font order in `local-fonts.ts`). These pin down, on a fake platform where Garamond is installed:
//
// - `'detect'` (the default) draws and measures the installed face, and the notice stays quiet.
// - `'off'` never names the installed family to the browser, in paint or in the canvas
//   measurer, and the notice lists it, because it renders in its fallback face.
// - `'off'` never changes tier 1 (a font file the app supplies) or tier 2 (a substitute).

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { sha256FontBytes } from '../../layout/index.ts';
import { fontFamilyStack } from '../../layout/glyph-fallback-aliases.ts';
import {
  stackWithoutFamily,
  usesInstalledFamilies,
  withoutInstalledFamilies,
} from '../../layout/installed-font-policy.ts';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { localFontsModeOf } from '../local-fonts.ts';
import { docx } from './paginated-surface-fixtures.ts';

const regularBytes = new Uint8Array(
  readFileSync(new URL('../../layout/__tests__/fixtures/fonts/DejaVuSans.ttf', import.meta.url))
);

let installed: readonly string[] = ['Garamond'];
/** Every font shorthand the fake canvas measured with. */
const measuredFonts: string[] = [];
const originalGetContext = HTMLCanvasElement.prototype.getContext;

beforeAll(() => {
  (HTMLCanvasElement.prototype as { getContext: unknown }).getContext = function getContext(
    kind: string
  ) {
    if (kind !== '2d') return null;
    let font = '';
    return {
      set font(value: string) {
        font = value;
        measuredFonts.push(value);
      },
      get font() {
        return font;
      },
      measureText(text: string) {
        const resolved = installed.some((family) => font.includes(`"${family}"`));
        return { width: text.length * (resolved ? 7 : 10) };
      },
    };
  };
});

afterAll(() => {
  (HTMLCanvasElement.prototype as { getContext: unknown }).getContext = originalGetContext;
});

const runIn = (family: string, text: string) =>
  `<w:p><w:r><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;

async function settled(editor: DocxEditorInstance): Promise<readonly string[]> {
  for (let tick = 0; tick < 200 && editor.fontMeasurement().resolving; tick += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  return editor.snapshot().fontSubstitutions ?? [];
}

/** The `font-family` of every painted text element that names a family. */
function paintedFamilies(container: HTMLElement): string[] {
  return [...container.querySelectorAll<HTMLElement>('[data-paragraph-id] *, [data-start]')]
    .map((element) => element.style.fontFamily)
    .filter((family) => family.length > 0);
}

function mount(localFonts: unknown, extra: Parameters<typeof createDocxEditor>[0] = {}) {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    document: docx(runIn('Garamond', 'body text')),
    ...(localFonts === undefined ? {} : { localFonts: localFonts as 'off' }),
    ...extra,
  });
  return {
    editor,
    container,
    [Symbol.dispose]() {
      editor.destroy();
      container.remove();
    },
  };
}

describe('localFonts', () => {
  test("'detect' is the default: the installed face draws, and no notice", async () => {
    installed = ['Garamond'];
    using mounted = mount(undefined);
    expect(await settled(mounted.editor)).toEqual([]);
    const families = paintedFamilies(mounted.container);
    expect(families.length).toBeGreaterThan(0);
    expect(families.some((family) => family.includes('Garamond'))).toBe(true);
  });

  test("'detect' still lists a family the computer does not have", async () => {
    installed = [];
    using mounted = mount('detect');
    expect(await settled(mounted.editor)).toEqual(['Garamond']);
  });

  test("'off' lists an installed family and never names it to the browser", async () => {
    installed = ['Garamond'];
    measuredFonts.length = 0;
    using mounted = mount('off');
    expect(await settled(mounted.editor)).toEqual(['Garamond']);
    const families = paintedFamilies(mounted.container);
    expect(families.length).toBeGreaterThan(0);
    expect(families.some((family) => /garamond/i.test(family))).toBe(false);
    // The canvas measurer builds its stack from the same lookup as paint.
    const runFonts = measuredFonts.filter((font) => /\d+(\.\d+)?px /.test(font));
    expect(runFonts.length).toBeGreaterThan(0);
    expect(runFonts.some((font) => /garamond/i.test(font))).toBe(false);
  });

  test("'off' keeps an installed family out of the font list", async () => {
    installed = ['Garamond'];
    using detect = mount('detect');
    using off = mount('off');
    await settled(detect.editor);
    await settled(off.editor);
    // The document declares it in both; only the probe answer differs.
    expect(off.editor.getDocumentFonts()).toContain('Garamond');
    expect(detect.editor.snapshot().fontSubstitutions ?? []).toEqual([]);
    expect(off.editor.snapshot().fontSubstitutions ?? []).toEqual(['Garamond']);
  });

  test("'off' never changes tier 1: an app font file still lays the family out", async () => {
    installed = ['Garamond'];
    using mounted = mount('off', {
      fonts: {
        sources: [
          {
            request: { family: 'Garamond', weight: 400, style: 'normal' },
            id: 'app-garamond',
            bytes: regularBytes,
            hash: sha256FontBytes(regularBytes),
            faceIndex: 0,
          },
        ],
      },
    });
    expect(await settled(mounted.editor)).toEqual([]);
    expect(mounted.editor.fontMeasurement().measurer).toBe('shaped');
    // The registered face leads the stack; the declared family does not follow it.
    const families = paintedFamilies(mounted.container);
    expect(families.length).toBeGreaterThan(0);
    expect(families.some((family) => /garamond/i.test(family))).toBe(false);
  });

  test("'off' never changes tier 2: a substitute keeps the family off the notice", async () => {
    installed = ['Garamond'];
    using mounted = mount('off', {
      fonts: {
        sources: [
          {
            request: { family: 'DejaVu Sans', weight: 400, style: 'normal' },
            id: 'app-dejavu',
            bytes: regularBytes,
            hash: sha256FontBytes(regularBytes),
            faceIndex: 0,
          },
        ],
        substitutions: [
          {
            from: { family: 'Garamond', weight: 400, style: 'normal' },
            to: { family: 'DejaVu Sans', weight: 400, style: 'normal' },
          },
        ],
      },
    });
    expect(await settled(mounted.editor)).toEqual([]);
    expect(mounted.editor.fontMeasurement().measurer).toBe('shaped');
  });

  test('an unsupported value keeps the default and warns once', () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(localFontsModeOf(undefined)).toBe('detect');
      expect(localFontsModeOf('off')).toBe('off');
      expect(localFontsModeOf('detect')).toBe('detect');
      expect(warn).not.toHaveBeenCalled();
      expect(localFontsModeOf('none')).toBe('detect');
      expect(localFontsModeOf(false)).toBe('detect');
      expect(warn).toHaveBeenCalledTimes(2);
    } finally {
      warn.mockRestore();
    }
  });
});

describe('installed-font stack policy', () => {
  const stack = 'Calibri, Carlito, Helvetica, Arial, sans-serif';

  test('an unmarked lookup names the declared family', () => {
    const lookup = (_family: string): string | undefined => undefined;
    expect(usesInstalledFamilies(lookup)).toBe(true);
    expect(usesInstalledFamilies(undefined)).toBe(true);
    expect(fontFamilyStack(lookup, null, 'Garamond', stack)).toBe(`"Garamond", ${stack}`);
  });

  test('a marked lookup leaves the declared family out, with or without an alias', () => {
    const lookup = withoutInstalledFamilies((_family: string): string | undefined => undefined);
    expect(usesInstalledFamilies(lookup)).toBe(false);
    expect(fontFamilyStack(lookup, null, 'Garamond', stack)).toBe(stack);
    expect(fontFamilyStack(lookup, 'docx-face-1', 'Garamond', stack)).toBe(
      `"docx-face-1", ${stack}`
    );
    // A family of the fallback stack itself does not come back through it.
    expect(fontFamilyStack(lookup, null, 'calibri', stack)).toBe(
      'Carlito, Helvetica, Arial, sans-serif'
    );
  });

  test('a stack never ends empty', () => {
    expect(stackWithoutFamily('"Garamond"', 'Garamond')).toBe('sans-serif');
    expect(stackWithoutFamily('"Times New Roman", serif', 'times new roman')).toBe('serif');
  });
});
