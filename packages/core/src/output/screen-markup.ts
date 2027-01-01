import type { StyleSpanRecord } from '../layout/semantic-records.ts';
import { paragraphMarkOf, type ProofError } from '../layout/paragraph-markup-metadata.ts';

/** Retain the document's proofing report when a host removes an overlapping highlight. */
export function restoreProofingMark(element: HTMLElement) {
  const saved = element.dataset.docxProofError;
  if (saved) element.setAttribute('aria-invalid', saved === 'grammar' ? 'grammar' : 'spelling');
  else element.removeAttribute('aria-invalid');
}

export function setSavedProofingMark(element: HTMLElement, error: ProofError) {
  element.dataset.docxProofError = error;
  restoreProofingMark(element);
}

/** Return true when a label supplies all the content of a zero-width range. */
export function paintScreenMarkup(element: HTMLElement, span: StyleSpanRecord, scale: number) {
  const mark = paragraphMarkOf(span);
  if (typeof mark === 'object') {
    element.dataset.docxXml = mark.kind;
    element.textContent = mark.text;
    if (mark.kind === 'placeholder') {
      element.removeAttribute('aria-hidden');
      element.setAttribute('role', 'note');
    }
    element.style.textAlign = 'center';
    element.style.textIndent = '0';
    element.setAttribute('spellcheck', 'false');
    element.setAttribute('contenteditable', 'false');
    element.style.width = span.box.width * scale + 'px';
    element.style.userSelect = 'none';
    element.style.pointerEvents = 'none';
    return true;
  }
  if (mark) setSavedProofingMark(element, mark);
  return false;
}
