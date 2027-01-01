import type { StyleSpanRecord } from '../layout/semantic-records.ts';
import { paragraphMarkOf } from '../layout/paragraph-markup-metadata.ts';
import { spanLanguage } from '../layout/script-itemization.ts';

/** Retain the document's proofing report when a host removes an overlapping highlight. */
export function restoreProofingMark(element: HTMLElement) {
  const saved = element.dataset.docxProofError;
  if (saved) element.setAttribute('aria-invalid', saved === 'grammar' ? 'grammar' : 'spelling');
  else element.removeAttribute('aria-invalid');
}

/**
 * w:lang (CT_Language, ECMA-376 Part 1 §17.3.2.20) and w:noProof
 * (CT_OnOff, §17.3.2.21) apply to the real text, not its XML labels.
 * Return true when the label supplies all the content of this zero-width range.
 */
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
  const language = spanLanguage(span.style, span.fontSlot, span.text);
  if (language !== undefined) element.setAttribute('lang', language);
  if (span.style.noProof) element.setAttribute('spellcheck', 'false');
  if (mark) {
    element.dataset.docxProofError = mark;
    restoreProofingMark(element);
  }
  return false;
}
