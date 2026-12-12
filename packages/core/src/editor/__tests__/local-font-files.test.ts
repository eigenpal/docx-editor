// `localFonts: 'read'` over a fake window: when the editor calls `queryLocalFonts()`, which
// files it takes, and what it does on each permission state. The real-browser result (Chromium
// resolves without a user gesture once the permission is granted) is pinned in the design notes;
// these cases cover both that and the stricter behavior that the specification describes.

import { describe, expect, spyOn, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { sha256FontBytes } from '../../layout/index.ts';
import {
  createLocalFontFiles,
  LOCAL_FONT_TOTAL_BYTES,
  type LocalFontWindow,
} from '../local-font-files.ts';
import { inspectLocalFace } from '../local-font-tables.ts';
import { createLocalFonts } from '../local-fonts.ts';

const fixture = (name: string) =>
  new Uint8Array(
    readFileSync(new URL(`../../layout/__tests__/fixtures/fonts/${name}`, import.meta.url))
  );
const REGULAR = fixture('DejaVuSans.ttf');
const BOLD = fixture('DejaVuSans-Bold.ttf');

/** `bytes` with one table renamed, for example to `fvar` (a variable font). */
function renameTable(bytes: Uint8Array, from: string, to: string): Uint8Array {
  const copy = bytes.slice();
  const view = new DataView(copy.buffer);
  const count = view.getUint16(4);
  for (let index = 0; index < count; index += 1) {
    const record = 12 + index * 16;
    if (String.fromCharCode(...copy.subarray(record, record + 4)) !== from) continue;
    copy.set(
      [...to].map((char) => char.charCodeAt(0)),
      record
    );
  }
  return copy;
}

/** `bytes` with its `OS/2` weight class set to `weight`. */
function withWeightClass(bytes: Uint8Array, weight: number): Uint8Array {
  const copy = bytes.slice();
  const view = new DataView(copy.buffer);
  for (let index = 0; index < view.getUint16(4); index += 1) {
    const record = 12 + index * 16;
    if (String.fromCharCode(...copy.subarray(record, record + 4)) !== 'OS/2') continue;
    view.setUint16(view.getUint32(record + 8) + 4, weight);
  }
  return copy;
}

/** A one-face collection (`ttcf`) around `bytes`. */
function collectionOf(bytes: Uint8Array): Uint8Array {
  const out = new Uint8Array(16 + bytes.length);
  const view = new DataView(out.buffer);
  out.set([0x74, 0x74, 0x63, 0x66]);
  view.setUint32(4, 0x00010000);
  view.setUint32(8, 1);
  view.setUint32(12, 16);
  out.set(bytes, 16);
  const count = view.getUint16(16 + 4);
  for (let index = 0; index < count; index += 1) {
    const record = 16 + 12 + index * 16;
    view.setUint32(record + 8, view.getUint32(record + 8) + 16);
  }
  return out;
}

interface FakeFace {
  family: string;
  fullName?: string;
  postscriptName: string;
  bytes: Uint8Array;
  /** Called when the editor holds the file's bytes. */
  onRead?: () => void;
}

/** A fake window. `state` is the permission state; `activation` makes the API ask for one. */
function fakeWindow(
  options: {
    state?: 'granted' | 'prompt' | 'denied';
    faces?: FakeFace[];
    api?: boolean;
    policy?: boolean;
    activation?: boolean;
  } = {}
) {
  let state = options.state ?? 'granted';
  let activationRequired = options.activation ?? false;
  const calls: string[] = [];
  const permissionListeners = new Set<() => void>();
  const documentListeners = new Map<string, Set<(event: Event) => void>>();
  const status = {
    get state() {
      return state;
    },
    addEventListener: (_type: 'change', listener: () => void) => permissionListeners.add(listener),
    removeEventListener: (_type: 'change', listener: () => void) =>
      permissionListeners.delete(listener),
  };
  const error = (name: string) => Object.assign(new Error(name), { name });
  const win: LocalFontWindow = {
    isSecureContext: true,
    ...(options.api === false
      ? {}
      : {
          queryLocalFonts: async () => {
            calls.push('queryLocalFonts');
            if (options.policy === false) throw error('SecurityError');
            if (activationRequired) throw error('SecurityError');
            if (state === 'denied') return [];
            if (state !== 'granted') throw error('SecurityError');
            return (options.faces ?? []).map((face) => ({
              family: face.family,
              fullName: face.fullName ?? face.family,
              postscriptName: face.postscriptName,
              blob: async () => {
                const blob = new Blob([face.bytes]);
                return {
                  size: blob.size,
                  arrayBuffer: () => (face.onRead?.(), blob.arrayBuffer()),
                } as Blob;
              },
            }));
          },
        }),
    navigator: {
      permissions: {
        query: async ({ name }) => {
          calls.push(`query:${name}`);
          return status;
        },
      },
    },
    document: {
      ...(options.policy === false
        ? { permissionsPolicy: { allowsFeature: () => false } }
        : { permissionsPolicy: { allowsFeature: () => true } }),
      addEventListener: (type, listener) => {
        const set = documentListeners.get(type) ?? new Set();
        set.add(listener);
        documentListeners.set(type, set);
      },
      removeEventListener: (type, listener) => documentListeners.get(type)?.delete(listener),
    },
  };
  return {
    win,
    calls,
    setState(next: 'granted' | 'prompt' | 'denied') {
      state = next;
      for (const listener of [...permissionListeners]) listener();
    },
    stopRequiringActivation() {
      activationRequired = false;
    },
    dispatch(type: string, isTrusted = true) {
      for (const listener of [...(documentListeners.get(type) ?? [])]) {
        listener({ isTrusted } as Event);
      }
    },
    listening: (type: string) => documentListeners.get(type)?.size ?? 0,
  };
}

const garamond: FakeFace[] = [
  { family: 'Garamond', postscriptName: 'DejaVuSans', bytes: REGULAR },
  { family: 'Garamond', postscriptName: 'DejaVuSans-Bold', bytes: BOLD },
  { family: 'Other Family', postscriptName: 'DejaVuSans', bytes: REGULAR },
];

async function settle(): Promise<void> {
  for (let tick = 0; tick < 20; tick += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

function files(
  win: LocalFontWindow | null,
  extra: { maxFontBytes?: number; enabled?: boolean } = {}
) {
  let changes = 0;
  let accessChanges = 0;
  const reader = createLocalFontFiles({
    enabled: extra.enabled ?? true,
    hostWindow: () => win,
    maxFontBytes: extra.maxFontBytes ?? 16 * 1024 * 1024,
    changed: () => {
      changes += 1;
    },
    accessChanged: () => {
      accessChanges += 1;
    },
  });
  return { reader, changes: () => changes, accessChanges: () => accessChanges };
}

describe('local font files', () => {
  test('without the API, the editor never calls it', async () => {
    const fake = fakeWindow({ api: false });
    const { reader } = files(fake.win);
    reader.consider(['Garamond']);
    await settle();
    expect(await reader.access()).toBe('unsupported');
    expect(reader.sources()).toEqual([]);
    expect(fake.calls).not.toContain('queryLocalFonts');
  });

  test('a Permissions Policy block reads nothing and warns once', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const fake = fakeWindow({ policy: false, faces: garamond });
      const { reader } = files(fake.win);
      reader.consider(['Garamond']);
      await settle();
      expect(await reader.access()).toBe('blocked');
      expect(reader.sources()).toEqual([]);
      expect(fake.calls).not.toContain('queryLocalFonts');
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  test("'prompt' never calls the API, so no prompt can appear", async () => {
    const fake = fakeWindow({ state: 'prompt', faces: garamond });
    const { reader } = files(fake.win);
    reader.consider(['Garamond']);
    await settle();
    expect(await reader.access()).toBe('prompt');
    expect(fake.calls).not.toContain('queryLocalFonts');
    expect(reader.sources()).toEqual([]);
  });

  test("'denied' never calls the API", async () => {
    const fake = fakeWindow({ state: 'denied', faces: garamond });
    const { reader } = files(fake.win);
    reader.consider(['Garamond']);
    await settle();
    expect(await reader.access()).toBe('denied');
    expect(fake.calls).not.toContain('queryLocalFonts');
  });

  test("'granted' reads the wanted family only, with weights from the font tables", async () => {
    const fake = fakeWindow({ faces: garamond });
    const { reader, changes } = files(fake.win);
    reader.consider(['Garamond']);
    await settle();
    expect(fake.calls.filter((call) => call === 'queryLocalFonts')).toHaveLength(1);
    expect(changes()).toBe(1);
    const sources = reader.sources();
    expect(sources.map((source) => [source.request.family, source.request.weight])).toEqual([
      ['Garamond', 400],
      ['Garamond', 700],
    ]);
    for (const source of sources) {
      expect(source.id).toBe(`local-font:${source.hash}`);
      expect(source.hash).toBe(sha256FontBytes(source.bytes));
      expect(reader.isLocal(source)).toBe(true);
    }
    // The same family again reads nothing.
    reader.consider(['Garamond']);
    await settle();
    expect(fake.calls.filter((call) => call === 'queryLocalFonts')).toHaveLength(1);
  });

  test('a family of one black face reads that face as its regular face', async () => {
    const black = withWeightClass(BOLD, 900);
    expect(inspectLocalFace(black, 'DejaVuSans-Bold')?.weight).toBe(900);
    const fake = fakeWindow({
      faces: [{ family: 'Heavy Sans', postscriptName: 'DejaVuSans-Bold', bytes: black }],
    });
    const { reader } = files(fake.win);
    reader.consider(['Heavy Sans']);
    await settle();
    expect(
      reader.sources().map((source) => [source.request.family, source.request.weight])
    ).toEqual([['Heavy Sans', 400]]);
  });

  test("'granted' that still asks for activation retries on the next trusted event", async () => {
    const fake = fakeWindow({ faces: garamond, activation: true });
    const { reader } = files(fake.win);
    reader.consider(['Garamond']);
    await settle();
    expect(reader.sources()).toEqual([]);
    expect(fake.listening('pointerdown')).toBe(1);
    // An untrusted (scripted) event does not count.
    fake.dispatch('pointerdown', false);
    await settle();
    expect(fake.calls.filter((call) => call === 'queryLocalFonts')).toHaveLength(1);
    fake.stopRequiringActivation();
    fake.dispatch('keydown');
    await settle();
    expect(fake.listening('pointerdown')).toBe(0);
    expect(fake.listening('keydown')).toBe(0);
    expect(reader.sources()).toHaveLength(2);
  });

  test('a grant while the editor is open starts the read; a revoke drops the faces', async () => {
    const fake = fakeWindow({ state: 'prompt', faces: garamond });
    const { reader, changes } = files(fake.win);
    reader.consider(['Garamond']);
    await settle();
    expect(reader.sources()).toEqual([]);
    fake.setState('granted');
    await settle();
    expect(reader.sources()).toHaveLength(2);
    expect(changes()).toBe(1);
    fake.setState('prompt');
    await settle();
    expect(reader.sources()).toEqual([]);
    expect(changes()).toBe(2);
    // A new grant reads the families again.
    fake.setState('granted');
    await settle();
    expect(reader.sources()).toHaveLength(2);
  });

  test('a revoke while a file is read admits nothing from that read', async () => {
    let revoke = () => {};
    const faces = [
      { family: 'Garamond', postscriptName: 'DejaVuSans', bytes: REGULAR, onRead: () => revoke() },
    ];
    const fake = fakeWindow({ faces });
    revoke = () => fake.setState('prompt');
    const { reader, changes } = files(fake.win);
    reader.consider(['Garamond']);
    await settle();
    expect(fake.calls).toContain('queryLocalFonts');
    expect(reader.sources()).toEqual([]);
    expect(changes()).toBe(0);
  });

  test("a mode other than 'read' answers 'disabled' and calls nothing", async () => {
    const fake = fakeWindow({ faces: garamond });
    const { reader } = files(fake.win, { enabled: false });
    reader.consider(['Garamond']);
    await settle();
    expect(await reader.access()).toBe('disabled');
    expect(fake.calls).toEqual([]);
  });

  test('variable, collection, over-limit, and malformed files stay on canvas measurement', async () => {
    const cases: [string, FakeFace, { maxFontBytes?: number }][] = [
      [
        'variable',
        {
          family: 'Garamond',
          postscriptName: 'DejaVuSans',
          bytes: renameTable(REGULAR, 'kern', 'fvar'),
        },
        {},
      ],
      [
        'AAT substitutions only (morx, no GSUB)',
        {
          family: 'Garamond',
          postscriptName: 'DejaVuSans',
          bytes: renameTable(REGULAR, 'GSUB', 'morx'),
        },
        {},
      ],
      [
        'AAT positioning only (kerx, no GPOS)',
        {
          family: 'Garamond',
          postscriptName: 'DejaVuSans',
          bytes: renameTable(REGULAR, 'GPOS', 'kerx'),
        },
        {},
      ],
      [
        'collection without the named face',
        { family: 'Garamond', postscriptName: 'NotInFile', bytes: collectionOf(REGULAR) },
        {},
      ],
      [
        'over the limit',
        { family: 'Garamond', postscriptName: 'DejaVuSans', bytes: REGULAR },
        { maxFontBytes: 1024 },
      ],
      [
        'malformed',
        { family: 'Garamond', postscriptName: 'DejaVuSans', bytes: new Uint8Array(64).fill(7) },
        {},
      ],
    ];
    for (const [label, face, limits] of cases) {
      const fake = fakeWindow({ faces: [face] });
      const { reader, changes } = files(fake.win, limits);
      reader.consider(['Garamond']);
      await settle();
      expect({ label, sources: reader.sources().length, changes: changes() }).toEqual({
        label,
        sources: 0,
        changes: 0,
      });
    }
  });

  test('a collection resolves the face that the PostScript name names', () => {
    expect(inspectLocalFace(collectionOf(REGULAR), 'DejaVuSans')).toEqual({
      faceIndex: 0,
      weight: 400,
      italic: false,
    });
    expect(inspectLocalFace(collectionOf(REGULAR), 'DejaVuSans-Bold')).toBeNull();
    expect(inspectLocalFace(BOLD, 'ignored for a single face')?.weight).toBe(700);
  });

  test('the window is resolved at use time, so a moved editor reads in its new window', async () => {
    const first = fakeWindow({ state: 'prompt', faces: garamond });
    const second = fakeWindow({ faces: garamond });
    let current: LocalFontWindow = first.win;
    const reader = createLocalFontFiles({
      enabled: true,
      hostWindow: () => current,
      maxFontBytes: 16 * 1024 * 1024,
      changed: () => {},
    });
    reader.consider(['Garamond']);
    await settle();
    expect(first.calls).not.toContain('queryLocalFonts');
    current = second.win;
    expect(await reader.access()).toBe('granted');
    reader.consider(['Other Family']);
    await settle();
    expect(second.calls).toContain('queryLocalFonts');
    expect(reader.sources().map((source) => source.request.family)).toContain('Garamond');
  });

  test('the editor reads in the window its container belongs to, such as an iframe', async () => {
    const top = fakeWindow({ faces: garamond });
    const frame = fakeWindow({ faces: garamond });
    // An element of another window: its document's `defaultView` is that window. No canvas, so
    // every family counts as installed.
    const elementIn = (win: LocalFontWindow) =>
      ({
        nodeType: 1,
        ownerDocument: { defaultView: win, createElement: () => ({}) },
      }) as unknown as HTMLElement;
    let container = elementIn(frame.win);
    let changes = 0;
    const local = createLocalFonts('read', () => container, { changed: () => (changes += 1) });
    local.consider(['Garamond'], () => false);
    await settle();
    expect(frame.calls).toContain('queryLocalFonts');
    expect(top.calls).toEqual([]);
    expect(local.sources()).toHaveLength(2);
    expect(changes).toBe(1);
    // Moved to the top window: the state and later reads come from there.
    container = elementIn(top.win);
    local.forget();
    expect(await local.access()).toBe('granted');
    expect(top.calls).toContain('query:local-fonts');
    local.dispose();
    expect(local.sources()).toEqual([]);
  });

  test('a granted read that still fails after the one retry stops calling the API', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      // A cross-origin frame without `allow`, in a browser with no policy API: the state says
      // granted, and each call fails.
      const fake = fakeWindow({ faces: garamond, activation: true });
      const { reader } = files(fake.win);
      reader.consider(['Garamond']);
      await settle();
      expect(fake.listening('pointerdown')).toBe(1);
      fake.dispatch('pointerdown');
      await settle();
      expect(fake.calls.filter((call) => call === 'queryLocalFonts')).toHaveLength(2);
      // No second retry, and later families do not call the API again.
      expect(fake.listening('pointerdown')).toBe(0);
      expect(fake.listening('keydown')).toBe(0);
      reader.consider(['Other Family']);
      await settle();
      fake.dispatch('keydown');
      await settle();
      expect(fake.calls.filter((call) => call === 'queryLocalFonts')).toHaveLength(2);
      expect(warn).toHaveBeenCalledTimes(1);
      // The browser reported no policy, so the warning does not blame one.
      expect(String(warn.mock.calls[0]?.[0])).not.toContain('Permissions Policy');
      expect(String(warn.mock.calls[0]?.[0])).toContain('canvas measurement');
    } finally {
      warn.mockRestore();
    }
  });

  test('the files held before the faces are picked count against the total', async () => {
    // Twelve valid 3 MB candidates of one family: 36 MB, over the 32 MB total.
    const size = 3 * 1024 * 1024;
    const padded = new Uint8Array(size);
    padded.set(REGULAR);
    let held = 0;
    const faces = Array.from({ length: 12 }, () => ({
      family: 'Garamond',
      postscriptName: 'DejaVuSans',
      bytes: padded,
      onRead: () => (held += 1),
    }));
    const fake = fakeWindow({ faces });
    const { reader } = files(fake.win);
    reader.consider(['Garamond']);
    await settle();
    expect(held).toBe(Math.floor(LOCAL_FONT_TOTAL_BYTES / size));
    expect(reader.sources()).toHaveLength(1);
  });

  test('a family offered during a read is read after it', async () => {
    let offer = () => {};
    const faces = [
      // The second family arrives while the first family's file is being read.
      { family: 'Garamond', postscriptName: 'DejaVuSans', bytes: REGULAR, onRead: () => offer() },
      { family: 'Other Family', postscriptName: 'DejaVuSans', bytes: REGULAR },
    ];
    const fake = fakeWindow({ faces });
    const { reader } = files(fake.win);
    offer = () => reader.consider(['Other Family']);
    reader.consider(['Garamond']);
    await settle();
    expect(reader.sources().map((source) => source.request.family)).toContain('Other Family');
  });

  test('reset forgets the faces and the families, and a read in flight admits nothing', async () => {
    const fake = fakeWindow({ faces: garamond });
    const { reader, changes } = files(fake.win);
    reader.consider(['Garamond']);
    expect(reader.reset()).toBe(false);
    await settle();
    expect(reader.sources()).toEqual([]);
    expect(changes()).toBe(0);
    reader.consider(['Garamond']);
    await settle();
    expect(reader.sources()).toHaveLength(2);
    expect(reader.reset()).toBe(true);
    expect(reader.sources()).toEqual([]);
    // The family is read again for the next document.
    reader.consider(['Garamond']);
    await settle();
    expect(reader.sources()).toHaveLength(2);
    expect(fake.calls.filter((call) => call === 'queryLocalFonts')).toHaveLength(2);
  });

  test('a reset while a file is read admits nothing from that read', async () => {
    let reset = () => false;
    const faces = [
      {
        family: 'Garamond',
        postscriptName: 'DejaVuSans',
        bytes: REGULAR,
        onRead: () => void reset(),
      },
    ];
    const fake = fakeWindow({ faces });
    const { reader, changes } = files(fake.win);
    reset = () => reader.reset();
    reader.consider(['Garamond']);
    await settle();
    expect(fake.calls).toContain('queryLocalFonts');
    expect(reader.sources()).toEqual([]);
    expect(changes()).toBe(0);
  });

  test('after a move, the permission of the new window applies to the read faces', async () => {
    const frame = fakeWindow({ faces: garamond });
    const top = fakeWindow({ state: 'prompt', faces: garamond });
    const elementIn = (win: LocalFontWindow) =>
      ({
        nodeType: 1,
        ownerDocument: { defaultView: win, createElement: () => ({}) },
      }) as unknown as HTMLElement;
    let container: HTMLElement | null = elementIn(frame.win);
    const dropped: boolean[] = [];
    const local = createLocalFonts('read', () => container, {
      changed: (wasDropped) => dropped.push(wasDropped),
    });
    local.consider(['Garamond'], () => false);
    await settle();
    expect(local.sources()).toHaveLength(2);
    // The new window has no grant: the faces go, and its permission is watched.
    container = elementIn(top.win);
    local.forget();
    await settle();
    expect(local.sources()).toEqual([]);
    expect(dropped).toEqual([false, true]);
    top.setState('granted');
    await settle();
    expect(local.sources()).toHaveLength(2);
    // Detached, it answers for the last window it was in.
    container = null;
    local.forget();
    expect(await local.access()).toBe('granted');
    local.dispose();
  });

  test("setMode: leaving 'read' drops the faces, and only 'read' reads", async () => {
    const fake = fakeWindow({ faces: garamond });
    const element = {
      nodeType: 1,
      ownerDocument: { defaultView: fake.win, createElement: () => ({}) },
    } as unknown as HTMLElement;
    const local = createLocalFonts('detect', () => element);
    local.consider(['Garamond'], () => false);
    await settle();
    expect(fake.calls).toEqual([]);
    expect(local.setMode('read')).toBe(false);
    local.consider(['Garamond'], () => false);
    await settle();
    expect(local.sources()).toHaveLength(2);
    expect(local.setMode('off')).toBe(true);
    expect(local.sources()).toEqual([]);
    expect(await local.access()).toBe('disabled');
    local.dispose();
  });

  test('access() before the first attach waits for it, and the wait is bounded', async () => {
    const fake = fakeWindow({ state: 'prompt', faces: garamond });
    let win: LocalFontWindow | null = null;
    const reader = createLocalFontFiles({
      enabled: true,
      hostWindow: () => win,
      maxFontBytes: 16 * 1024 * 1024,
      changed: () => {},
    });
    // A host can ask before the attach, as a Vue watcher with the default flush does.
    const early = reader.access();
    await settle();
    win = fake.win;
    reader.resume(); // the first attach
    expect(await early).toBe('prompt');
    // An editor that is never attached settles with 'unsupported'.
    const headless = createLocalFontFiles({
      enabled: true,
      hostWindow: () => null,
      maxFontBytes: 16 * 1024 * 1024,
      attachWaitMs: 5,
      changed: () => {},
    });
    expect(await headless.access()).toBe('unsupported');
    // A dispose ends the wait at once.
    const disposed = createLocalFontFiles({
      enabled: true,
      hostWindow: () => null,
      maxFontBytes: 16 * 1024 * 1024,
      changed: () => {},
    });
    const pending = disposed.access();
    disposed.dispose();
    expect(await pending).toBe('unsupported');
  });

  test('a detach before the retry event keeps the one retry for the next attach', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const fake = fakeWindow({ faces: garamond, activation: true });
      const { reader } = files(fake.win);
      reader.consider(['Garamond']);
      await settle();
      expect(fake.listening('pointerdown')).toBe(1);
      reader.detach();
      expect(fake.listening('pointerdown')).toBe(0);
      // Attached to the same window again: the read fails the same way, and the retry is armed.
      reader.resume();
      await settle();
      expect(fake.listening('pointerdown')).toBe(1);
      expect(warn).not.toHaveBeenCalled();
      fake.stopRequiringActivation();
      fake.dispatch('keydown');
      await settle();
      expect(reader.sources()).toHaveLength(2);
    } finally {
      warn.mockRestore();
    }
  });
});

describe('asking for font access', () => {
  /** `fake`, where a query in the `'prompt'` state shows the prompt and the reader answers. */
  function prompting(fake: ReturnType<typeof fakeWindow>, answer: 'granted' | 'denied') {
    const query = fake.win.queryLocalFonts!;
    let prompts = 0;
    const win: LocalFontWindow = {
      ...fake.win,
      queryLocalFonts: async () => {
        // Only the `'prompt'` state shows a prompt; a granted query just lists the fonts.
        if (
          (await fake.win.navigator.permissions!.query({ name: 'local-fonts' })).state === 'prompt'
        ) {
          prompts += 1;
          fake.setState(answer);
        }
        return query();
      },
    };
    return { win, prompts: () => prompts };
  }

  test('a grant from the request reads the offered families at once', async () => {
    const fake = fakeWindow({ state: 'prompt', faces: garamond });
    const asked = prompting(fake, 'granted');
    const { reader, changes, accessChanges } = files(asked.win);
    reader.consider(['Garamond']);
    await settle();
    expect(reader.knownAccess()).toBe('prompt');
    expect(await reader.request()).toBe('granted');
    await settle();
    expect(asked.prompts()).toBe(1);
    expect(reader.knownAccess()).toBe('granted');
    expect(reader.sources().map((face) => face.request.family)).toEqual(['Garamond', 'Garamond']);
    expect(changes()).toBe(1);
    expect(accessChanges()).toBe(2);
  });

  test('a denial reads nothing, and the state says so', async () => {
    const fake = fakeWindow({ state: 'prompt', faces: garamond });
    const asked = prompting(fake, 'denied');
    const { reader } = files(asked.win);
    reader.consider(['Garamond']);
    await settle();
    expect(await reader.request()).toBe('denied');
    await settle();
    expect(reader.knownAccess()).toBe('denied');
    expect(reader.sources()).toEqual([]);
  });

  test('one request at a time: a second click joins the first', async () => {
    const fake = fakeWindow({ state: 'prompt', faces: garamond });
    const asked = prompting(fake, 'granted');
    const { reader } = files(asked.win);
    const [first, second] = [reader.request(), reader.request()];
    expect(second).toBe(first);
    expect(await first).toBe('granted');
    expect(asked.prompts()).toBe(1);
  });

  test('no prompt where it cannot show, or outside the read mode', async () => {
    const none = fakeWindow({ api: false });
    expect(await files(none.win).reader.request()).toBe('unsupported');
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const blocked = fakeWindow({ policy: false, state: 'prompt' });
      expect(await files(blocked.win).reader.request()).toBe('blocked');
      expect(blocked.calls).not.toContain('queryLocalFonts');
    } finally {
      warn.mockRestore();
    }
    const off = fakeWindow({ state: 'prompt' });
    const disabled = files(off.win, { enabled: false }).reader;
    expect(await disabled.request()).toBe('disabled');
    expect(disabled.knownAccess()).toBe('disabled');
    expect(off.calls).toEqual([]);
    expect(await files(null).reader.request()).toBe('unsupported');
  });

  test('an attach learns the state, so a notice can offer the button before any read', async () => {
    const fake = fakeWindow({ state: 'prompt', faces: garamond });
    const { reader, accessChanges } = files(fake.win);
    expect(reader.knownAccess()).toBeUndefined();
    reader.resume();
    await settle();
    expect(reader.knownAccess()).toBe('prompt');
    expect(accessChanges()).toBe(1);
    expect(fake.calls).not.toContain('queryLocalFonts');
    // A grant made elsewhere, such as in the site settings, arrives through the watch.
    fake.setState('granted');
    await settle();
    expect(reader.knownAccess()).toBe('granted');
  });

  test('an answer that arrives after a move to another window does not overwrite the state', async () => {
    const first = fakeWindow({ state: 'prompt', faces: garamond });
    const asked = prompting(first, 'granted');
    const second = fakeWindow({ state: 'prompt', faces: garamond });
    let current: LocalFontWindow = asked.win;
    const reader = createLocalFontFiles({
      enabled: true,
      hostWindow: () => current,
      maxFontBytes: 16 * 1024 * 1024,
      changed: () => {},
    });
    reader.resume();
    await settle();
    expect(reader.knownAccess()).toBe('prompt');
    const pending = reader.request();
    // The editor moves while the prompt is open.
    reader.detach();
    current = second.win;
    expect(await pending).toBe('granted');
    expect(reader.knownAccess()).toBe('prompt');
    reader.resume();
    await settle();
    expect(reader.knownAccess()).toBe('prompt');
    expect(reader.sources()).toEqual([]);
  });

  test('leaving the read mode forgets the state, and a return learns it again', async () => {
    const fake = fakeWindow({ state: 'prompt', faces: garamond });
    let reads = true;
    const reader = createLocalFontFiles({
      enabled: () => reads,
      hostWindow: () => fake.win,
      maxFontBytes: 16 * 1024 * 1024,
      changed: () => {},
    });
    reader.resume();
    await settle();
    expect(reader.knownAccess()).toBe('prompt');
    reads = false;
    reader.reset();
    expect(reader.knownAccess()).toBe('disabled');
    fake.setState('granted');
    reads = true;
    // No stale 'prompt' shows a button before the state is known again.
    expect(reader.knownAccess()).toBeUndefined();
    reader.resume();
    await settle();
    expect(reader.knownAccess()).toBe('granted');
  });

  test('a destroy while the prompt is open answers disabled and keeps no state', async () => {
    const fake = fakeWindow({ state: 'prompt', faces: garamond });
    const asked = prompting(fake, 'granted');
    const { reader, changes } = files(asked.win);
    reader.consider(['Garamond']);
    await settle();
    const pending = reader.request();
    reader.dispose();
    expect(await pending).toBe('disabled');
    await settle();
    expect(reader.sources()).toEqual([]);
    expect(changes()).toBe(0);
  });

  test('a new document keeps watching the permission of the same window', async () => {
    const fake = fakeWindow({ state: 'prompt', faces: garamond });
    const { reader } = files(fake.win);
    reader.resume();
    reader.reset(); // in the same tick: the answer of the first query is dropped
    await settle();
    expect(reader.knownAccess()).toBe('prompt');
    reader.reset();
    await settle();
    // A grant made elsewhere still reaches the state with no family to read.
    fake.setState('granted');
    await settle();
    expect(reader.knownAccess()).toBe('granted');
  });

  test('after a move while the prompt is open, a click in the new window asks there', async () => {
    let answerFirst: (() => void) | undefined;
    const first = fakeWindow({ state: 'prompt' });
    const held: LocalFontWindow = {
      ...first.win,
      queryLocalFonts: () =>
        new Promise((resolve) => {
          answerFirst = () => resolve([]);
        }),
    };
    const second = fakeWindow({ state: 'prompt', faces: garamond });
    const asked = prompting(second, 'granted');
    let current: LocalFontWindow = held;
    const reader = createLocalFontFiles({
      enabled: true,
      hostWindow: () => current,
      maxFontBytes: 16 * 1024 * 1024,
      changed: () => {},
    });
    const stale = reader.request();
    reader.detach();
    current = asked.win;
    const fresh = reader.request();
    expect(fresh).not.toBe(stale);
    expect(await fresh).toBe('granted');
    expect(asked.prompts()).toBe(1);
    answerFirst!();
    await stale;
    expect(reader.knownAccess()).toBe('granted');
  });

  test('a new document while the prompt is open still reports the grant', async () => {
    let answer: (() => void) | undefined;
    const fake = fakeWindow({ state: 'prompt', faces: garamond });
    const held: LocalFontWindow = {
      ...fake.win,
      queryLocalFonts: () =>
        new Promise((resolve) => {
          answer = () => {
            fake.setState('granted');
            resolve([]);
          };
        }),
    };
    const { reader } = files(held);
    reader.resume();
    await settle();
    const pending = reader.request();
    reader.reset(); // a new document opens
    await settle();
    answer!();
    expect(await pending).toBe('granted');
    await settle();
    // The watch of the new document reports the grant.
    expect(reader.knownAccess()).toBe('granted');
  });
});
