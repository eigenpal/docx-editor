// `localFonts: 'read'`: read the files of installed fonts with the Local Font Access API, so that
// HarfBuzz measures a tier 3 family (`local-fonts.ts`) instead of the canvas.
//
// The editor never shows a permission prompt by itself. It reads only when the browser has
// already granted `local-fonts` to the origin; a host that wants to ask calls
// `requestLocalFontAccess()` from its own click or key handler.
//
// Privacy: the font list that `queryLocalFonts()` returns stays in this closure. It is filtered
// at once against the families the document renders in tier 3, and it is never returned,
// logged, stored, or sent anywhere. The bytes of an admitted face go only to the shaper and to
// paint under a private alias, like any other font source. They never enter the document, the
// collaboration transport, `snapshot()`, an `onFontError` payload, or telemetry. A file that
// cannot be used is not an error: the family stays on canvas measurement, with no notice.

import type { FontSource } from '../contracts/editor-fonts.ts';
import { sha256FontBytes } from '../layout/font-resource.ts';
import { MAX_RESOLVER_FAMILIES } from './font-composition.ts';
import { inspectLocalFace, type LocalFaceTables } from './local-font-tables.ts';

/**
 * The state of the browser's `local-fonts` permission for this editor.
 *
 * - `'granted'`, `'prompt'`, `'denied'`: the permission state of the origin.
 * - `'unsupported'`: the browser has no Local Font Access API (for example Firefox, Safari,
 *   mobile browsers, or an insecure context).
 * - `'blocked'`: a Permissions Policy blocks `local-fonts`, for example in a cross-origin
 *   iframe without `allow="local-fonts"`.
 * - `'disabled'`: the editor's `localFonts` mode is not `'read'`.
 *
 * @public
 */
export type LocalFontAccess =
  'granted' | 'prompt' | 'denied' | 'unsupported' | 'blocked' | 'disabled';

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

/** The closest face to each of the four slots, within 150 weight units. */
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
  return picked.slice(0, FACES_PER_FAMILY);
}

/** The installed font files of one editor in `'read'` mode. */
export interface LocalFontFiles {
  /** The faces read so far, as font sources for the normal admission path. */
  sources(): readonly FontSource[];
  /** Whether `source` is a local face. Its refusal is not reported to the host. */
  isLocal(source: { readonly id: string }): boolean;
  /**
   * Offer the families that render in tier 3 now. New ones are read when the permission is
   * already granted; otherwise they wait for a grant.
   */
  consider(families: readonly string[]): void;
  /** The permission state. Never prompts. */
  access(): Promise<LocalFontAccess>;
  /** Ask for the permission and read the waiting families. Call it from a user gesture. */
  request(): Promise<LocalFontAccess>;
  /** Stop listening; the faces stay until `dispose`. */
  detach(): void;
  dispose(): void;
}

export function createLocalFontFiles(options: {
  readonly enabled: boolean;
  /** The window that the editor's container is in, at call time. */
  readonly hostWindow: () => LocalFontWindow | null;
  readonly maxFontBytes: number;
  /**
   * The faces changed: resolve the document's fonts again. `dropped` is true when faces went
   * (a revoke), so the installed measurement that holds them must go first.
   */
  readonly changed: (dropped: boolean) => void;
}): LocalFontFiles {
  let faces: FontSource[] = [];
  /** Families offered, case-folded, with the document's spelling. */
  const wanted = new Map<string, string>();
  /** Families read with the permission granted: not read again until a revoke. */
  const settled = new Set<string>();
  let reading: Promise<void> | null = null;
  let disposed = false;
  let warnedBlocked = false;
  let watched: { status: PermissionStatusLike; listener: () => void } | null = null;
  let retry: (() => void) | null = null;

  const warnBlocked = () => {
    if (warnedBlocked) return;
    warnedBlocked = true;
    console.warn(
      '[docx-editor] localFonts: a Permissions Policy blocks local-fonts; installed fonts use ' +
        'canvas measurement. Add allow="local-fonts" to the iframe to read them.'
    );
  };

  const dropFaces = () => {
    settled.clear();
    if (faces.length === 0) return;
    faces = [];
    options.changed(true);
  };

  const watch = (status: PermissionStatusLike | undefined) => {
    if (!status || watched?.status === status) return;
    unwatch();
    const listener = () => {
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

  /** Try once more on the next trusted pointer or key event in the editor's document. */
  const armRetry = (win: LocalFontWindow) => {
    if (retry) return;
    const onEvent = (event: Event) => {
      if (!event.isTrusted) return;
      disarm();
      void read();
    };
    const disarm = () => {
      win.document.removeEventListener('pointerdown', onEvent, true);
      win.document.removeEventListener('keydown', onEvent, true);
      retry = null;
    };
    win.document.addEventListener('pointerdown', onEvent, true);
    win.document.addEventListener('keydown', onEvent, true);
    retry = disarm;
  };

  /** Admit the faces of the waiting families from `list`. */
  const admit = async (list: readonly LocalFontData[]) => {
    const waiting = new Map([...wanted].filter(([key]) => !settled.has(key)));
    for (const key of waiting.keys()) settled.add(key);
    const candidates = candidatesOf(list, waiting);
    let total = faces.reduce((sum, face) => sum + face.bytes.byteLength, 0);
    const added: FontSource[] = [];
    for (const [key, list] of candidates) {
      const family = waiting.get(key)!;
      const read: (LocalFaceTables & { bytes: Uint8Array })[] = [];
      for (const face of list) {
        try {
          const blob = await face.blob();
          // System collections of CJK faces exceed the per-face limit; they stay on canvas.
          if (blob.size > options.maxFontBytes || total + blob.size > LOCAL_FONT_TOTAL_BYTES) {
            continue;
          }
          const bytes = new Uint8Array(await blob.arrayBuffer());
          const tables = inspectLocalFace(bytes, String(face.postscriptName));
          if (!tables) continue;
          read.push({ ...tables, bytes });
        } catch {
          // An unreadable file stays on canvas measurement.
        }
        if (disposed) return;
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
    if (added.length === 0 || disposed) return;
    faces = [...faces, ...added];
    options.changed(false);
  };

  const readNow = async (): Promise<void> => {
    const win = options.hostWindow();
    if (!win || disposed) return;
    const { access, status } = await permissionOf(win);
    watch(status);
    if (access === 'blocked') return warnBlocked();
    if (access !== 'granted' || ![...wanted.keys()].some((key) => !settled.has(key))) return;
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
    if (!disposed) await admit(list);
  };

  const read = (): Promise<void> => {
    reading ??= readNow().finally(() => {
      reading = null;
    });
    return reading;
  };

  return {
    sources: () => faces,
    isLocal: (source) => source.id.startsWith('local-font:'),
    consider(families) {
      if (!options.enabled || disposed) return;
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
      if (!options.enabled) return 'disabled';
      const win = options.hostWindow();
      return win ? (await permissionOf(win)).access : 'unsupported';
    },
    async request() {
      if (!options.enabled) return 'disabled';
      const win = options.hostWindow();
      if (!win) return 'unsupported';
      const before = await permissionOf(win);
      if (before.access === 'unsupported' || before.access === 'blocked') {
        if (before.access === 'blocked') warnBlocked();
        return before.access;
      }
      watch(before.status);
      let list: readonly LocalFontData[];
      try {
        // The call that can show the browser's prompt: only from the host's own gesture.
        list = await win.queryLocalFonts!();
      } catch (error) {
        const name = (error as { name?: unknown } | null)?.name;
        if (name === 'NotAllowedError') return 'denied';
        if (name === 'SecurityError' && policyBlocks(win)) return 'blocked';
        return (await permissionOf(win)).access;
      }
      const after = (await permissionOf(win)).access;
      // A denied prompt resolves with an empty list in some builds.
      if (after === 'granted') await admit(list);
      return after;
    },
    detach() {
      retry?.();
      unwatch();
    },
    dispose() {
      disposed = true;
      retry?.();
      unwatch();
      faces = [];
      wanted.clear();
      settled.clear();
    },
  };
}
