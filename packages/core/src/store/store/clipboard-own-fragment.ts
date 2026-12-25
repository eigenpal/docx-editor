// The clipboard fragments that this page wrote itself.
//
// Any page can put a fragment on the clipboard, so a paste closes the list of what it lets in
// (`clipboard-travel-parts.ts`): no OLE storage, no control, no link to another server. That
// would also strip an embedded object from a cut and paste inside one document.
//
// So the page remembers the bytes of its latest copies. A pasted fragment with exactly those
// bytes is content that already was in a document open here, and it keeps every part. Bytes from
// anywhere else never match. The clipboard holds no marker that another page could forge.
//
// The clipboard also has a size budget, and a copy over it leaves its pictures out. The
// remembered copy is the full one, so a paste in the same page brings the pictures back. A copy
// that is over the budget without its pictures too, or that is one drawing, writes a random name
// instead of a fragment.

/** How many copies the page remembers. A drag or a second copy must not forget the first. */
const REMEMBERED_COPIES = 2;

interface OwnCopy {
  /** The fragment as the clipboard holds it. */
  readonly written: Uint8Array;
  /** The fragment with everything it had before the clipboard's size budget. */
  readonly full: Uint8Array;
}

let copies: readonly OwnCopy[] = [];
const ownBytes = new WeakSet<Uint8Array>();

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a === b) return true;
  if (a.byteLength !== b.byteLength) return false;
  for (let index = 0; index < a.byteLength; index += 1) if (a[index] !== b[index]) return false;
  return true;
}

/** Remember a copy: the bytes `written` to the clipboard, and the `full` fragment behind them. */
export function rememberOwnCopy(written: Uint8Array, full: Uint8Array): void {
  copies = [{ written, full }, ...copies].slice(0, REMEMBERED_COPIES);
}

/** Remember `full`, which the clipboard cannot hold, and answer the bytes that name it there. */
export function rememberKeptCopy(full: Uint8Array): Uint8Array {
  const name = globalThis.crypto.getRandomValues(new Uint8Array(32));
  rememberOwnCopy(name, full);
  return name;
}

/** Whether this page remembers the copy that wrote `pasted`. */
export function isRememberedCopy(pasted: Uint8Array): boolean {
  return copies.some(({ written }) => sameBytes(written, pasted));
}

/**
 * The fragment to paste for `pasted`: the full copy when this page wrote those bytes, and
 * `pasted` itself otherwise.
 */
export function fragmentToPaste(pasted: Uint8Array): Uint8Array {
  const own = copies.find(({ written }) => sameBytes(written, pasted));
  if (!own) return pasted;
  ownBytes.add(own.full);
  return own.full;
}

/** Mark `bytes` that never left this page, such as the fragment of a text drag. */
export function markOwnFragment(bytes: Uint8Array): void {
  ownBytes.add(bytes);
}

/** Whether `bytes` are a fragment of this page. */
export function isOwnFragment(bytes: Uint8Array): boolean {
  return ownBytes.has(bytes);
}

/** Forget the remembered copies. For tests. */
export function forgetOwnCopies(): void {
  copies = [];
}
