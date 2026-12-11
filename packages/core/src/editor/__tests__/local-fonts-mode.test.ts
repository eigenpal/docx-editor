// `localFonts`: how the editor uses fonts installed on the reader's computer (tier 3 of the
// font order in `local-fonts.ts`). These pin down, on a fake platform where Garamond is installed:
//
// - `'detect'` (the default) draws and measures the installed face, and the notice stays quiet.
// - `'off'` never names the installed family to the browser, in paint or in the canvas
//   measurer, and the notice lists it, because it renders in its fallback face.
// - `'off'` never changes tier 1 (a font file the app supplies) or tier 2 (a substitute).
// - `'read'` reads the installed file when the permission is already granted, so HarfBuzz
//   measures the family; `'detect'` never calls the Local Font Access API.
// - Font diagnostics (telemetry) carry a code only, never a family, a hash, or a face id.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from 'bun:test';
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

/** The Local Font Access members of the test window, with a call log. */
const queryCalls: string[] = [];
let permissionState: 'granted' | 'prompt' = 'granted';
const permissionListeners = new Set<() => void>();
/** Change the permission while the editor is open, as site settings do. */
function setPermission(state: 'granted' | 'prompt'): void {
  permissionState = state;
  for (const listener of [...permissionListeners]) listener();
}
function installLocalFontAccess(): void {
  Object.defineProperty(window, 'queryLocalFonts', {
    configurable: true,
    value: async () => {
      queryCalls.push('queryLocalFonts');
      if (permissionState !== 'granted')
        throw Object.assign(new Error('x'), { name: 'SecurityError' });
      return [
        {
          family: 'Garamond',
          fullName: 'Garamond',
          postscriptName: 'DejaVuSans',
          blob: async () => new Blob([regularBytes]),
        },
      ];
    },
  });
  Object.defineProperty(window.navigator, 'permissions', {
    configurable: true,
    value: {
      query: async () => ({
        get state() {
          return permissionState;
        },
        addEventListener: (_type: string, listener: () => void) =>
          permissionListeners.add(listener),
        removeEventListener: (_type: string, listener: () => void) =>
          permissionListeners.delete(listener),
      }),
    },
  });
}
afterEach(() => {
  delete (window as { queryLocalFonts?: unknown }).queryLocalFonts;
  delete (window.navigator as { permissions?: unknown }).permissions;
  queryCalls.length = 0;
  permissionState = 'granted';
  permissionListeners.clear();
});

/** Read the snapshot until font work settles: in `'read'` mode a snapshot offers families. */
async function settledRead(editor: DocxEditorInstance): Promise<readonly string[]> {
  for (let tick = 0; tick < 50; tick += 1) {
    editor.snapshot();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  return settled(editor);
}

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

/** A stack that names the installed family first. The test DOM drops the quotes. */
const LEADS_WITH_GARAMOND = /^"?Garamond"?,/;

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
    // The stack never names the declared family, with or without a registered alias.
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

describe("localFonts: 'read'", () => {
  test('a granted origin reads the installed file and measures it with HarfBuzz', async () => {
    installed = ['Garamond'];
    installLocalFontAccess();
    const fontErrors: unknown[] = [];
    const diagnostics: unknown[] = [];
    using mounted = mount('read', { onFontError: (error) => fontErrors.push(error) });
    mounted.editor.on('diagnostic', (diagnostic) => diagnostics.push(diagnostic));
    expect(mounted.editor.fontMeasurement().measurer).toBe('fixed');
    expect(await settledRead(mounted.editor)).toEqual([]);
    expect(queryCalls).toEqual(['queryLocalFonts']);
    expect(mounted.editor.fontMeasurement().measurer).toBe('shaped');
    expect(await mounted.editor.localFontAccess()).toBe('granted');
    // Paint registers the read file under a private alias where the DOM has `FontFace`; the
    // test DOM has none, so the stack keeps the installed name, which draws the same face.
    expect(fontErrors).toEqual([]);
    expect(diagnostics.filter((d) => (d as { kind: string }).kind === 'font.failed')).toEqual([]);
    // Nothing about the file reaches the snapshot.
    expect(JSON.stringify(mounted.editor.snapshot())).not.toContain('local-font');
  });

  test('a revoke drops the read faces and returns to canvas measurement', async () => {
    installed = ['Garamond'];
    installLocalFontAccess();
    using mounted = mount('read');
    expect(await settledRead(mounted.editor)).toEqual([]);
    expect(mounted.editor.fontMeasurement().measurer).toBe('shaped');
    setPermission('prompt');
    expect(await settledRead(mounted.editor)).toEqual([]);
    expect(mounted.editor.fontMeasurement().measurer).toBe('fixed');
    // The installed face still draws: the stack names it again.
    expect(paintedFamilies(mounted.container).some((f) => LEADS_WITH_GARAMOND.test(f))).toBe(true);
    // A new grant reads the file again.
    setPermission('granted');
    await settledRead(mounted.editor);
    expect(mounted.editor.fontMeasurement().measurer).toBe('shaped');
    expect(queryCalls).toEqual(['queryLocalFonts', 'queryLocalFonts']);
  });

  test("'prompt' reads nothing and never calls the API", async () => {
    installed = ['Garamond'];
    permissionState = 'prompt';
    installLocalFontAccess();
    using mounted = mount('read');
    expect(await settledRead(mounted.editor)).toEqual([]);
    expect(queryCalls).toEqual([]);
    expect(mounted.editor.fontMeasurement().measurer).toBe('fixed');
    expect(await mounted.editor.localFontAccess()).toBe('prompt');
  });

  test("'detect' never calls the API and answers 'disabled'", async () => {
    installed = ['Garamond'];
    installLocalFontAccess();
    using mounted = mount('detect');
    await settledRead(mounted.editor);
    expect(await mounted.editor.localFontAccess()).toBe('disabled');
    expect(queryCalls).toEqual([]);
  });

  test('font diagnostics carry a code only', async () => {
    installed = ['Garamond'];
    installLocalFontAccess();
    const broken = new Uint8Array(256).fill(1);
    const diagnostics: Record<string, unknown>[] = [];
    using mounted = mount('read', {
      document: docx(runIn('Garamond', 'body') + runIn('Broken Face', 'more')),
      fonts: {
        sources: [
          {
            request: { family: 'Broken Face', weight: 400, style: 'normal' },
            id: 'broken-face',
            bytes: broken,
            hash: sha256FontBytes(broken),
            faceIndex: 0,
          },
        ],
      },
      onFontError: () => {},
    });
    mounted.editor.on('diagnostic', (diagnostic) =>
      diagnostics.push(diagnostic as unknown as Record<string, unknown>)
    );
    await settledRead(mounted.editor);
    const fontFailures = diagnostics.filter((diagnostic) => diagnostic.kind === 'font.failed');
    expect(fontFailures.length).toBeGreaterThan(0);
    for (const diagnostic of fontFailures) {
      // The envelope (schema version, session id, time) and a stable code; no font data.
      expect(Object.keys(diagnostic).sort()).toEqual([
        'code',
        'editorSessionId',
        'kind',
        'schemaVersion',
        'time',
      ]);
      const text = JSON.stringify(diagnostic);
      for (const leak of ['Garamond', 'Broken Face', 'local-font', 'sha256', 'broken-face']) {
        expect(text).not.toContain(leak);
      }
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

/** Wait for `check` without reading `snapshot()`: the font pump alone must do the work. */
async function until(check: () => boolean, label: string): Promise<void> {
  for (let tick = 0; tick < 300; tick += 1) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error(`timed out: ${label}`);
}
const shaped = (editor: DocxEditorInstance) =>
  editor.fontMeasurement().measurer === 'shaped' && !editor.fontMeasurement().resolving;
const fixedSettled = (editor: DocxEditorInstance) =>
  editor.fontMeasurement().measurer === 'fixed' && !editor.fontMeasurement().resolving;

describe("localFonts: 'read' lifecycle", () => {
  test('the file read starts from the font pump, with no call to snapshot()', async () => {
    installed = ['Garamond'];
    installLocalFontAccess();
    using mounted = mount('read');
    await until(() => shaped(mounted.editor), 'shaped without snapshot()');
    expect(queryCalls).toEqual(['queryLocalFonts']);
  });

  test('a read face paints under its private alias, never under the family name', async () => {
    const registered: { family: string; bytes: ArrayBuffer }[] = [];
    class StubFontFace {
      constructor(
        readonly family: string,
        readonly bytes: ArrayBuffer
      ) {}
      load(): Promise<unknown> {
        return Promise.resolve(this);
      }
    }
    const fontSet = {
      add: (face: StubFontFace) => registered.push(face),
      delete: () => true,
    };
    (document as unknown as { fonts: unknown }).fonts = fontSet;
    (globalThis as unknown as { FontFace: unknown }).FontFace = StubFontFace;
    try {
      installed = ['Garamond'];
      installLocalFontAccess();
      using mounted = mount('read');
      await until(() => shaped(mounted.editor), 'shaped');
      await until(
        () => paintedFamilies(mounted.container).some((f) => !LEADS_WITH_GARAMOND.test(f)),
        'painted under the alias'
      );
      const alias = paintedFamilies(mounted.container)[0]!.split(',')[0]!.replace(/"/g, '').trim();
      expect(alias).not.toMatch(/garamond/i);
      const face = registered.find((entry) => entry.family === alias);
      expect(face).toBeDefined();
      expect(new Uint8Array(face!.bytes)).toEqual(regularBytes);
      // No face goes into the document's font set under the installed name.
      expect(registered.some((entry) => /garamond/i.test(entry.family))).toBe(false);
    } finally {
      delete (document as unknown as { fonts?: unknown }).fonts;
      delete (globalThis as unknown as { FontFace?: unknown }).FontFace;
    }
  });

  test('a new document forgets the faces and the families of the previous one', async () => {
    installed = ['Garamond'];
    installLocalFontAccess();
    using mounted = mount('read');
    await until(() => shaped(mounted.editor), 'first document shaped');
    // A missing family is looked up once, since the computer can have it under another name.
    // The list has no face for it, so the document stays on canvas measurement.
    mounted.editor.load(docx(runIn('Missing Face', 'second')));
    await until(() => fixedSettled(mounted.editor), 'second document on canvas measurement');
    await settledRead(mounted.editor);
    expect(mounted.editor.fontMeasurement().measurer).toBe('fixed');
    expect(queryCalls).toEqual(['queryLocalFonts', 'queryLocalFonts']);
    // The family comes back in a third document: it is read again for that document.
    mounted.editor.load(docx(runIn('Garamond', 'third')));
    await until(() => shaped(mounted.editor), 'third document shaped');
    expect(queryCalls).toEqual(['queryLocalFonts', 'queryLocalFonts', 'queryLocalFonts']);
  });

  test('a revoke keeps the app faces installed and drops only the read faces', async () => {
    installed = ['Garamond'];
    installLocalFontAccess();
    using mounted = mount('read', {
      document: docx(runIn('Garamond', 'body') + runIn('DejaVu Sans', 'more')),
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
      },
    });
    await until(() => shaped(mounted.editor) && queryCalls.length === 1, 'read');
    const measurers: string[] = [];
    mounted.editor.on('change', () => measurers.push(mounted.editor.fontMeasurement().measurer));
    setPermission('prompt');
    // No fall back to the canvas, not even for one frame.
    expect(mounted.editor.fontMeasurement().measurer).toBe('shaped');
    await settledRead(mounted.editor);
    expect(mounted.editor.fontMeasurement().measurer).toBe('shaped');
    expect(measurers).not.toContain('fixed');
  });
});

describe('setLocalFonts', () => {
  test('a live switch keeps the edits, the selection, and undo history', async () => {
    installed = ['Garamond'];
    using mounted = mount('detect');
    expect(await settled(mounted.editor)).toEqual([]);
    const editor = mounted.editor;
    const surface = editor.surface!;
    const session = surface.session;
    surface.type('A');
    surface.type('B');
    const text = session.bodyText();
    const selection = surface.state().selection;
    await editor.setLocalFonts('off');
    expect(editor.surface).toBe(surface);
    expect(surface.session).toBe(session);
    expect(session.bodyText()).toBe(text);
    expect(surface.state().selection).toEqual(selection);
    expect(editor.snapshot().canUndo).toBe(true);
    expect(await settled(editor)).toEqual(['Garamond']);
    expect(paintedFamilies(mounted.container).some((f) => /garamond/i.test(f))).toBe(false);
    await editor.setLocalFonts('detect');
    expect(await settled(editor)).toEqual([]);
    expect(paintedFamilies(mounted.container).some((f) => LEADS_WITH_GARAMOND.test(f))).toBe(true);
    surface.undo();
    expect(session.bodyText()).not.toBe(text);
    surface.redo();
    expect(session.bodyText()).toBe(text);
  });

  test("a switch to 'read' reads the files; leaving 'read' forgets them", async () => {
    installed = ['Garamond'];
    installLocalFontAccess();
    using mounted = mount('detect');
    await settled(mounted.editor);
    expect(queryCalls).toEqual([]);
    expect(await mounted.editor.localFontAccess()).toBe('disabled');
    await mounted.editor.setLocalFonts('read');
    await until(() => shaped(mounted.editor), 'shaped after the switch');
    expect(queryCalls).toEqual(['queryLocalFonts']);
    expect(await mounted.editor.localFontAccess()).toBe('granted');
    await mounted.editor.setLocalFonts('detect');
    await until(() => fixedSettled(mounted.editor), 'canvas measurement after leaving read');
    expect(await mounted.editor.localFontAccess()).toBe('disabled');
    // No permission watch is left: a later grant change reads nothing.
    setPermission('granted');
    await settledRead(mounted.editor);
    expect(queryCalls).toEqual(['queryLocalFonts']);
  });

  test('an unsupported value is refused and keeps the mode; a destroyed editor refuses', async () => {
    installed = ['Garamond'];
    using mounted = mount('off');
    expect(await settled(mounted.editor)).toEqual(['Garamond']);
    const refusal = mounted.editor.setLocalFonts('Read' as 'off');
    await expect(refusal).rejects.toMatchObject({ code: 'invalidArgs' });
    // Still 'off': the installed family stays on the notice.
    expect(await settled(mounted.editor)).toEqual(['Garamond']);
    mounted.editor.destroy();
    await expect(mounted.editor.setLocalFonts('off')).rejects.toMatchObject({ code: 'destroyed' });
  });

  test('a switch starts a new font generation: a resolution in flight installs nothing', async () => {
    installed = ['Garamond'];
    const asked: { signal?: AbortSignal; release: () => void }[] = [];
    const app = {
      request: { family: 'DejaVu Sans', weight: 400 as const, style: 'normal' as const },
      id: 'app-dejavu',
      bytes: regularBytes,
      hash: sha256FontBytes(regularBytes),
      faceIndex: 0,
    };
    using mounted = mount('detect', {
      document: docx(runIn('Garamond', 'body') + runIn('DejaVu Sans', 'more')),
      // The first two calls wait for the test; later calls (the fallback pass) answer at once.
      fonts: (request) =>
        new Promise((resolve) => {
          const release = () => resolve({ sources: [app] });
          asked.push({ signal: request.signal, release });
          if (asked.length > 2) release();
        }),
    });
    const editor = mounted.editor;
    await until(() => asked.length === 1, 'first resolution started');
    const switching = editor.setLocalFonts('off');
    // The first resolution is cancelled, and the second one already runs.
    expect(asked[0]!.signal?.aborted).toBe(true);
    expect(editor.fontMeasurement().resolving).toBe(true);
    await until(() => asked.length === 2, 'second resolution started');
    asked[0]!.release();
    for (let tick = 0; tick < 20; tick += 1) await new Promise((r) => setTimeout(r, 0));
    // The faces chosen under 'detect' never install.
    expect(editor.fontMeasurement()).toMatchObject({ measurer: 'fixed', resolving: true });
    asked[1]!.release();
    await switching;
    await until(() => shaped(editor), 'shaped after the switch');
  });

  test('a switch keeps the app faces installed: the pages lay out once', async () => {
    installed = ['Garamond'];
    using mounted = mount('detect', {
      document: docx(runIn('Garamond', 'body') + runIn('DejaVu Sans', 'more')),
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
      },
    });
    const editor = mounted.editor;
    await until(() => shaped(editor), 'shaped');
    for (const mode of ['off', 'detect'] as const) {
      const before = editor.fontMeasurement().producer;
      const seen: string[] = [];
      // A font install announces itself with `selectionChange`, not `change`.
      const off = editor.on('selectionChange', () => {
        const { measurer, producer } = editor.fontMeasurement();
        seen.push(measurer === 'shaped' ? (producer ?? 'shaped') : measurer);
      });
      const switching = editor.setLocalFonts(mode);
      // No fall back to the canvas, not even for one frame.
      expect(editor.fontMeasurement().measurer).toBe('shaped');
      await switching;
      await until(() => shaped(editor), `shaped after '${mode}'`);
      off();
      expect(seen).not.toContain('fixed');
      // One new measurement: the stacks of the new mode, with the same app face.
      const after = editor.fontMeasurement().producer;
      expect(after).not.toBe(before);
      expect(new Set(seen.filter((entry) => entry !== before))).toEqual(new Set([after!]));
    }
    expect(await settled(editor)).toEqual([]);
  });
});
