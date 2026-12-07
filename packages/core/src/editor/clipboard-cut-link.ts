// The link between a cut and a paste of its clipboard copy.
//
// A cut copies a range and deletes it. A paste of that copy moves the content. A
// collaboration writer can keep text that a peer typed into the cut paragraphs (`w:p`, CT_P,
// ECMA-376 Part 1 §17.3.1.22) only if it knows which paste moves which removal. Text alone
// does not tell it: two cells can hold the same label, and other text can equal the cut.
//
// So a cut mints a random id. The HTML flavor of its copy carries the id on the fragment
// wrapper (`data-docx-cut`), and the journal of the delete names the id and the copied
// paragraphs (`runAsCut`). A paste whose HTML carries an id names it and where each copied
// paragraph landed (`runAsPasteOfCut`). The id is local metadata. Shared state never holds it,
// and a writer that knows no cut with that id does nothing with it.

import { runAsCut, runAsPasteOfCut } from '../store/package/canonical-primitive-capture.ts';
import type { CopyFlavours } from './clipboard-copy-payload.ts';
import { cutIdFromHtml, withCutId } from './clipboard-fragment-codec.ts';

/** A cut ready to run: its flavors carry its id, and `run` makes its delete name it. */
export interface LinkedCut {
  readonly flavours: CopyFlavours;
  run<T>(body: () => T): T;
}

function randomCutId(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * The cut of `flavours`: the same flavors with a new cut id, and a runner for the delete. A
 * copy without a fragment or without its paragraphs gets no id, and its delete names no cut.
 */
export function linkCut(flavours: CopyFlavours): LinkedCut {
  const paragraphIds = flavours.sourceParagraphIds;
  if (!paragraphIds || paragraphIds.length === 0 || (!flavours.html && !flavours.pendingHtml)) {
    return { flavours, run: (body) => body() };
  }
  const cutId = randomCutId();
  const stamp = (html: string | null): string | null => (html ? withCutId(html, cutId) : html);
  const linked: CopyFlavours = {
    ...flavours,
    html: stamp(flavours.html),
    ...(flavours.pendingHtml ? { pendingHtml: flavours.pendingHtml.then(stamp) } : {}),
  };
  return { flavours: linked, run: (body) => runAsCut({ cutId, paragraphIds }, body) };
}

/** Run `paste` so that the journal of the paste names the cut that `html` names, if any. */
export function pasteOfCut<T>(html: string | null, paste: () => T): T {
  const cutId = html ? cutIdFromHtml(html) : null;
  return cutId === null ? paste() : runAsPasteOfCut(cutId, paste);
}
