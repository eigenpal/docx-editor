// `localFonts: 'read'`: read the files of installed fonts with the Local Font Access API, so that
// HarfBuzz measures a tier 3 family (`local-fonts.ts`) instead of the canvas.
//
// The editor never shows a permission prompt by itself. It reads when the browser has granted
// `local-fonts` to the origin, and it starts the read when a grant arrives. `request()` asks for
// the grant: the font notice calls it from the reader's click on its Allow button, because the
// browser shows its prompt only during a user activation.
//
// Privacy: the font list that `queryLocalFonts()` returns stays in this closure. It is filtered
// at once against the families the document renders in tier 3, and it is never returned,
// logged, stored, or sent anywhere. The bytes of an admitted face go only to the shaper and to
// paint under a private alias, like any other font source. They never enter the document, the
// collaboration transport, `snapshot()`, an `onFontError` payload, or telemetry. A file that
// cannot be used is not an error: the family stays on canvas measurement, with no notice.

import type { FontSource, LocalFontAccess } from '../contracts/editor-fonts.ts';
import { sha256FontBytes } from '../layout/font-resource.ts';
import { MAX_RESOLVER_FAMILIES } from './font-composition.ts';
import { inspectLocalFace, type LocalFaceTables } from './local-font-tables.ts';

export type { LocalFontAccess };

/** The part of `FontData` the editor reads. */
interface LocalFontData {
  readonly family: string;
  readonly fullName: string;
  readonly postscriptName: string;
  blob(): Promise<Blob>;
}

interface PermissionStatusLike {
  readonly state: string;
  addEventListener(type: 'change', listener: () => void): void;
  removeEventListener(type: 'change', listener: () => void): void;
}

/** The members of a window that Local Font Access uses. Not a DOM type: tests fake it. */
export interface LocalFontWindow {
  readonly isSecureContext?: boolean;
  readonly queryLocalFonts?: () => Promise<readonly LocalFontData[]>;
  readonly navigator: {
    readonly permissions?: { query(descriptor: { name: string }): Promise<PermissionStatusLike> };
  };
  readonly document: {
    readonly permissionsPolicy?: { allowsFeature(feature: string): boolean };
    readonly featurePolicy?: { allowsFeature(feature: string): boolean };
    addEventListener(type: string, listener: (event: Event) => void, capture: boolean): void;
    removeEventListener(type: string, listener: (event: Event) => void, capture: boolean): void;
  };
}

/** At most this many faces of one family: regular, bold, italic, bold italic. */
const FACES_PER_FAMILY = 4;
/** Files of one family read to find those faces. A family can install many weights. */
const CANDIDATES_PER_FAMILY = 12;
/** All local files the editor holds at once. */
export const LOCAL_FONT_TOTAL_BYTES = 32 * 1024 * 1024;

/** How long `access()` waits for the first attach before it answers `'unsupported'`. */
export const LOCAL_FONT_ATTACH_WAIT_MS = 5000;

const fold = (family: string) => family.trim().toLowerCase();

function policyBlocks(win: LocalFontWindow): boolean {
  const policy = win.document.permissionsPolicy ?? win.document.featurePolicy;
  try {
    return policy ? !policy.allowsFeature('local-fonts') : false;
  } catch {
    return false;
  }
}

/** The permission state, without a prompt. */
async function permissionOf(
  win: LocalFontWindow
): Promise<{ access: LocalFontAccess; status?: PermissionStatusLike }> {
  if (typeof win.queryLocalFonts !== 'function' || win.isSecureContext === false) {
    return { access: 'unsupported' };
  }
  // A cross-origin frame without `allow` can report `granted` for the top-level grant.
  if (policyBlocks(win)) return { access: 'blocked' };
  try {
    const status = await win.navigator.permissions?.query({ name: 'local-fonts' });
    if (!status) return { access: 'prompt' };
    const state = status.state;
    return {
      access: state === 'granted' || state === 'denied' ? state : 'prompt',
      status,
    };
  } catch {
    // `TypeError`: the browser does not know the permission name.
    return { access: 'unsupported' };
  }
}

/** The candidate faces for each wanted family, at most a few per family. */
function candidatesOf(
  list: readonly LocalFontData[],
  wanted: ReadonlyMap<string, string>
): Map<string, LocalFontData[]> {
  const byFamily = new Map<string, LocalFontData[]>();
  const add = (key: string, face: LocalFontData) => {
    const faces = byFamily.get(key) ?? [];
    if (faces.length < CANDIDATES_PER_FAMILY) faces.push(face);
    byFamily.set(key, faces);
  };
  for (const face of list) {
    const key = fold(String(face.family));
    if (wanted.has(key)) add(key, face);
  }
  // A face that names its family only in its full name ("Garamond Premier Pro").
  for (const face of list) {
    const key = fold(String(face.fullName));
    if (wanted.has(key) && !byFamily.has(key)) add(key, face);
  }
  return byFamily;
}

/** The closest face to each of the four slots, within 150 weight units; else the regular slot takes the nearest face. */
function pickSlots(faces: readonly (LocalFaceTables & { bytes: Uint8Array })[]) {
  const picked: { weight: 400 | 700; italic: boolean; face: (typeof faces)[number] }[] = [];
  for (const weight of [400, 700] as const) {
    for (const italic of [false, true]) {
      let best: (typeof faces)[number] | undefined;
      for (const face of faces) {
        if (face.italic !== italic || Math.abs(face.weight - weight) > 150) continue;
        if (!best || Math.abs(face.weight - weight) < Math.abs(best.weight - weight)) best = face;
      }
      if (best) picked.push({ weight, italic, face: best });
    }
  }
  // A family whose faces in one style are all far from both slots, such as a family of one
  // black or hairline face, still names that face its regular one: the face nearest 400 fills
  // the regular slot, so the family is not dropped.
  for (const italic of [false, true]) {
    if (picked.some((slot) => slot.italic === italic)) continue;
    let best: (typeof faces)[number] | undefined;
    for (const face of faces) {
      if (face.italic !== italic) continue;
      if (!best || Math.abs(face.weight - 400) < Math.abs(best.weight - 400)) best = face;
    }
    if (best) picked.push({ weight: 400, italic, face: best });
  }
  return picked.slice(0, FACES_PER_FAMILY);
}

/** The installed font files of one editor in `'read'` mode. */
export interface LocalFontFiles {
  /** The faces read so far, as font sources for the normal admission path. */
  sources(): readonly FontSource[];
  /** The read of installed files in flight, or null. */
  reading(): Promise<void> | null;
  /** Whether `source` is a local face. Its refusal is not reported to the host. */
  isLocal(source: { readonly id: string }): boolean;
  /**
   * Offer the families that render in tier 3 now. New ones are read when the permission is
   * already granted; otherwise they wait for a grant.
   */
  consider(families: readonly string[]): void;
  /**
   * The permission state. Never prompts. Before the first window is known, it waits for
   * `resume()` (the first attach) for a bounded time.
   */
  access(): Promise<LocalFontAccess>;
  /**
   * The last permission state seen, without a query: undefined until the first answer, and
   * `'disabled'` when the mode does not read files. `accessChanged` reports each change.
   */
  knownAccess(): LocalFontAccess | undefined;
  /**
   * Ask the reader for the grant. Call it from a click or a key press: the browser shows its
   * prompt only during a user activation, and the query starts before any await so that the
   * activation is still live. A grant starts the read of the offered families. Answers the
   * state after the prompt, without waiting for the read; `'disabled'` when the mode does not
   * read files or after `dispose()`.
   * One request at a time: a second call while the prompt is open joins the first.
   */
  request(): Promise<LocalFontAccess>;
  /** Stop listening; the faces stay until `dispose`. */
  detach(): void;
  /**
   * After an attach or a move to another window: watch the permission there again, and drop
   * the faces when that window has no grant.
   */
  resume(): void;
  /**
   * Forget the faces and the families of the previous document (a new document, or a mode
   * that no longer reads). Returns whether faces were dropped. It never calls `changed`.
   */
  reset(): boolean;
  dispose(): void;
}

export function createLocalFontFiles(options: {
  /** Whether the mode reads files now (`'read'`). The mode can change while the editor runs. */
  readonly enabled: boolean | (() => boolean);
  /** The window that the editor's container is in, at call time. */
  readonly hostWindow: () => LocalFontWindow | null;
  readonly maxFontBytes: number;
  /** How long `access()` waits for the first window. Defaults to 5 seconds. */
  readonly attachWaitMs?: number;
  /**
   * The faces changed: resolve the document's fonts again. `dropped` is true when faces went
   * (a revoke), so the installed measurement that holds them must go first.
   */
  readonly changed: (dropped: boolean) => void;
  /** The permission state that {@link LocalFontFiles.knownAccess} answers changed. */
  readonly accessChanged?: () => void;
}): LocalFontFiles {
  const enabled = () =>
    typeof options.enabled === 'function' ? options.enabled() : options.enabled;
  let faces: FontSource[] = [];
  /** Moves on each reset and drop, so that a stale read never admits its faces. */
  let generation = 0;
  /** Families offered, case-folded, with the document's spelling. */
  const wanted = new Map<string, string>();
  /** Families read with the permission granted: not read again until a revoke. */
  const settled = new Set<string>();
  let reading: Promise<void> | null = null;
  let requesting: Promise<LocalFontAccess> | null = null;
  /** The last permission state seen, for `knownAccess()`. */
  let known: LocalFontAccess | undefined;
  /**
   * Moves on each detach, reset, and dispose. A permission answer that arrives after a move to
   * another window, a mode switch, or a destroy belongs to a state that is gone: it is dropped.
   */
  let epoch = 0;
  /** Whether an answer for `win`, asked at `started`, still describes this editor. */
  const stillCurrent = (win: LocalFontWindow, started: number) =>
    !disposed && enabled() && started === epoch && options.hostWindow() === win;
  const note = (access: LocalFontAccess) => {
    if (known === access) return;
    known = access;
    options.accessChanged?.();
  };
  let disposed = false;
  let warnedBlocked = false;
  let watched: { status: PermissionStatusLike; listener: () => void } | null = null;
  /** The armed retry. `disarm(true)` means the retry was never used: a re-attach gets it. */
  let retry: ((unused: boolean) => void) | null = null;
  /** `access()` calls that wait for the first window. */
  const waiters = new Set<() => void>();
  const wake = () => {
    for (const waiter of [...waiters]) waiter();
  };
  /**
   * Windows where a granted read failed with `SecurityError` again after the one retry on a
   * trusted event. A policy that the browser cannot report blocks the API there, so the editor
   * stops calling it in that window.
   */
  const refusedIn = new WeakSet<LocalFontWindow>();
  const retriedIn = new WeakSet<LocalFontWindow>();

  const warnBlocked = () => {
    if (warnedBlocked) return;
    warnedBlocked = true;
    console.warn(
      '[docx-editor] localFonts: a Permissions Policy blocks local-fonts; installed fonts use ' +
        'canvas measurement. Add allow="local-fonts" to the iframe to read them.'
    );
  };
  /** The browser refused a granted read twice, for a reason that it does not report. */
  let warnedRefused = false;
  const warnRefused = () => {
    if (warnedRefused) return;
    warnedRefused = true;
    console.warn(
      '[docx-editor] localFonts: the browser refused to read installed fonts; they use canvas ' +
        'measurement.'
    );
  };

  const dropFaces = () => {
    // A read in flight was started under the grant that is gone: it admits nothing.
    generation += 1;
    settled.clear();
    if (faces.length === 0) return;
    faces = [];
    options.changed(true);
  };

  const watch = (status: PermissionStatusLike | undefined) => {
    if (!status || watched?.status === status) return;
    unwatch();
    const listener = () => {
      note(status.state === 'granted' || status.state === 'denied' ? status.state : 'prompt');
      if (status.state === 'granted') void read();
      else dropFaces();
    };
    status.addEventListener('change', listener);
    watched = { status, listener };
  };
  const unwatch = () => {
    watched?.status.removeEventListener('change', watched.listener);
    watched = null;
  };

  /**
   * Try once more on the next trusted pointer or key event in the editor's document. The
   * listener is on the document because activation belongs to the window, not to the editor.
   * It is one-shot and goes on detach, so it does not need `surface-host-listeners.ts`.
   */
  const armRetry = (win: LocalFontWindow) => {
    if (retry) return;
    if (retriedIn.has(win)) {
      refusedIn.add(win);
      // `policyBlocks` was checked: no reported policy explains the refusal.
      return warnRefused();
    }
    retriedIn.add(win);
    const onEvent = (event: Event) => {
      if (!event.isTrusted) return;
      disarm(false);
      void read();
    };
    const disarm = (unused: boolean) => {
      win.document.removeEventListener('pointerdown', onEvent, true);
      win.document.removeEventListener('keydown', onEvent, true);
      // A retry that a detach or a reset removed before its event is still owed.
      if (unused) retriedIn.delete(win);
      retry = null;
    };
    win.document.addEventListener('pointerdown', onEvent, true);
    win.document.addEventListener('keydown', onEvent, true);
    retry = disarm;
  };

  /** Admit the faces of the waiting families from `list`. */
  const admit = async (list: readonly LocalFontData[]) => {
    const started = generation;
    const waiting = new Map([...wanted].filter(([key]) => !settled.has(key)));
    for (const key of waiting.keys()) settled.add(key);
    const candidates = candidatesOf(list, waiting);
    let total = faces.reduce((sum, face) => sum + face.bytes.byteLength, 0);
    const added: FontSource[] = [];
    for (const [key, list] of candidates) {
      const family = waiting.get(key)!;
      const read: (LocalFaceTables & { bytes: Uint8Array })[] = [];
      // The candidate files held before the slots are picked count against the total too.
      let pending = 0;
      for (const face of list) {
        try {
          const blob = await face.blob();
          // System collections of CJK faces exceed the per-face limit; they stay on canvas.
          if (
            blob.size > options.maxFontBytes ||
            total + pending + blob.size > LOCAL_FONT_TOTAL_BYTES
          ) {
            continue;
          }
          const bytes = new Uint8Array(await blob.arrayBuffer());
          const tables = inspectLocalFace(bytes, String(face.postscriptName));
          if (!tables) continue;
          read.push({ ...tables, bytes });
          pending += bytes.byteLength;
        } catch {
          // An unreadable file stays on canvas measurement.
        }
        if (disposed || started !== generation) return;
      }
      for (const slot of pickSlots(read)) {
        if (total + slot.face.bytes.byteLength > LOCAL_FONT_TOTAL_BYTES) break;
        const hash = sha256FontBytes(slot.face.bytes);
        total += slot.face.bytes.byteLength;
        added.push({
          request: { family, weight: slot.weight, style: slot.italic ? 'italic' : 'normal' },
          id: `local-font:${hash}`,
          bytes: slot.face.bytes,
          hash,
          faceIndex: slot.face.faceIndex,
        });
      }
    }
    if (added.length === 0 || disposed || started !== generation) return;
    faces = [...faces, ...added];
    options.changed(false);
  };

  const readNow = async (): Promise<void> => {
    const win = options.hostWindow();
    if (!win || disposed || !enabled()) return;
    const started = epoch;
    const { access, status } = await permissionOf(win);
    if (disposed || !enabled()) return;
    watch(status);
    if (started === epoch) note(access);
    // Faces read under a grant go when this window has none (a revoke, or a move).
    if (access !== 'granted') dropFaces();
    if (access === 'blocked') return warnBlocked();
    if (access !== 'granted' || refusedIn.has(win)) return;
    if (![...wanted.keys()].some((key) => !settled.has(key))) return;
    let list: readonly LocalFontData[];
    try {
      list = await win.queryLocalFonts!();
    } catch (error) {
      const name = (error as { name?: unknown } | null)?.name;
      // Some builds ask for activation even when the permission is granted. The state is
      // granted, so the retry on a trusted event cannot show a prompt.
      if (name === 'SecurityError') {
        if (policyBlocks(win)) return warnBlocked();
        return armRetry(win);
      }
      return;
    }
    retriedIn.delete(win);
    if (!disposed) await admit(list);
  };

  /** One read at a time. A family offered during a read gets a second pass after it. */
  let readAgain = false;
  const read = (): Promise<void> => {
    if (reading) {
      readAgain = true;
      return reading;
    }
    reading = (async () => {
      do {
        readAgain = false;
        await readNow();
      } while (readAgain && !disposed);
    })().finally(() => {
      reading = null;
    });
    return reading;
  };

  /** The state and the permission watch of the current window, without a read. */
  const learnAccess = async () => {
    const win = options.hostWindow();
    if (!win) return;
    const started = epoch;
    const { access, status } = await permissionOf(win);
    if (!stillCurrent(win, started)) return;
    watch(status);
    note(access);
  };

  return {
    sources: () => faces,
    reading: () => reading,
    isLocal: (source) => source.id.startsWith('local-font:'),
    consider(families) {
      if (!enabled() || disposed) return;
      let grew = false;
      for (const family of families) {
        const key = fold(family);
        if (wanted.has(key) || wanted.size >= MAX_RESOLVER_FAMILIES) continue;
        wanted.set(key, family);
        grew = true;
      }
      if (grew) void read();
    },
    async access() {
      if (!enabled()) return 'disabled';
      let win = options.hostWindow();
      if (!win && !disposed) {
        // Never attached yet, for example a Vue watcher that runs before the attach. The
        // answer belongs to the window of the first attach. A headless editor that is never
        // attached must still settle, so the wait is bounded.
        await new Promise<void>((resolve) => {
          const done = () => {
            waiters.delete(done);
            // Any window will do for a plain delay.
            globalThis.clearTimeout(timer);
            resolve();
          };
          const timer = globalThis.setTimeout(
            done,
            options.attachWaitMs ?? LOCAL_FONT_ATTACH_WAIT_MS
          );
          waiters.add(done);
        });
        if (!enabled()) return 'disabled';
        win = options.hostWindow();
      }
      const started = epoch;
      const access = win ? (await permissionOf(win)).access : 'unsupported';
      if (win && stillCurrent(win, started)) note(access);
      return access;
    },
    knownAccess: () => (enabled() ? known : 'disabled'),
    request() {
      if (!enabled() || disposed) return Promise.resolve<LocalFontAccess>('disabled');
      if (requesting) return requesting;
      const win = options.hostWindow();
      if (!win || typeof win.queryLocalFonts !== 'function' || win.isSecureContext === false) {
        return Promise.resolve<LocalFontAccess>('unsupported');
      }
      if (policyBlocks(win)) return Promise.resolve<LocalFontAccess>('blocked');
      const started = epoch;
      // Before any await: the browser prompts only while the click's activation is live. The
      // list it answers is not kept; the read below takes the families it needs.
      const query = win.queryLocalFonts().then(
        () => undefined,
        () => undefined
      );
      const mine: Promise<LocalFontAccess> = (async (): Promise<LocalFontAccess> => {
        await query;
        if (disposed || !enabled()) return 'disabled';
        const { access, status } = await permissionOf(win);
        // The editor moved, changed mode, or loaded again while the prompt was open: the next
        // attach or read learns the state of the window it is in now.
        if (!stillCurrent(win, started)) return access;
        watch(status);
        note(access);
        if (access === 'granted') {
          // A grant from the reader's own click: an earlier refusal in this window is over. The
          // read runs on: the answer does not wait for the files, so the notice can move focus
          // as soon as its button goes.
          retriedIn.delete(win);
          refusedIn.delete(win);
          void read();
        }
        return access;
      })().finally(() => {
        if (requesting === mine) requesting = null;
      });
      requesting = mine;
      return mine;
    },
    detach() {
      epoch += 1;
      // A click in the next window asks there, so it must not join a request of this one.
      requesting = null;
      retry?.(true);
      unwatch();
    },
    resume() {
      wake();
      if (!enabled() || disposed) return;
      if (faces.length > 0 || wanted.size > 0) void read();
      else void learnAccess();
    },
    reset() {
      generation += 1;
      epoch += 1;
      // Out of the read mode, the state is not watched any more: a return learns it again. In
      // the read mode, a new document keeps the window: watch it again at once, so that a grant
      // or a revoke still reaches the snapshot when the document offers no family to read.
      if (!enabled()) known = undefined;
      else void learnAccess();
      retry?.(true);
      unwatch();
      wanted.clear();
      settled.clear();
      const dropped = faces.length > 0;
      faces = [];
      return dropped;
    },
    dispose() {
      disposed = true;
      epoch += 1;
      wake();
      retry?.(true);
      unwatch();
      faces = [];
      wanted.clear();
      settled.clear();
    },
  };
}
