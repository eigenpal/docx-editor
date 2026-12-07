// The `setPageNumbering` command: the page number format and start of a section, written to
// `w:pgNumType` (`CT_PageNumber`, ECMA-376 §17.6.12) through `setSectionProperties`.

import type { EditorCommand, ExecResult } from '../contracts/editor.ts';
import type { PaginatedSurface } from './paginated-surface-contract.ts';
import {
  MAX_PAGE_NUMBER_START,
  PAGE_NUMBER_FORMATS,
  pageNumberingMatches,
} from '../store/store/tree-op-section-page-numbering.ts';
import { targetSectionNodes } from '../store/store/tree-op-section-address.ts';

type SetPageNumberingCommand = Extract<EditorCommand, { type: 'setPageNumbering' }>;

export const PAGE_NUMBERING_EMPTY_REFUSAL = 'setPageNumbering requires a format or a start';
export const PAGE_NUMBER_FORMAT_REFUSAL = 'the page number format is not supported';
export const PAGE_NUMBER_START_REFUSAL = `the first page number must be a whole number from 0 to ${MAX_PAGE_NUMBER_START}`;
export const PAGE_NUMBERING_SECTION_REFUSAL = 'this section holds no paragraph to address it by';

/** Whether the editor supports the command's arguments: the support table's answer. */
export function pageNumberingSupport(
  command: SetPageNumberingCommand
): { supported: true; mutating: true } | { supported: false; reason: string } {
  if (command.format === undefined && command.start === undefined) {
    return { supported: false, reason: PAGE_NUMBERING_EMPTY_REFUSAL };
  }
  if (command.format !== undefined && !PAGE_NUMBER_FORMATS.includes(command.format)) {
    return { supported: false, reason: PAGE_NUMBER_FORMAT_REFUSAL };
  }
  const start = command.start;
  if (
    start !== undefined &&
    start !== null &&
    !(Number.isInteger(start) && start >= 0 && start <= MAX_PAGE_NUMBER_START)
  ) {
    return { supported: false, reason: PAGE_NUMBER_START_REFUSAL };
  }
  if (command.scope !== undefined && command.scope !== 'section' && command.scope !== 'document') {
    return { supported: false, reason: `scope '${String(command.scope)}' is not supported` };
  }
  return { supported: true, mutating: true };
}

/**
 * Write the page numbering of the selection's section, or of every section.
 *
 * Section properties live on the body story, so the section is named by a body paragraph,
 * as `setPageSetup` names it. A section with no paragraph to name it by is refused rather
 * than written as the whole document.
 */
export function execSetPageNumbering(
  mounted: PaginatedSurface,
  command: SetPageNumberingCommand
): ExecResult {
  let anchor: string | undefined;
  if ((command.scope ?? 'section') === 'section') {
    const target = mounted.sectionAnchorParagraphAt(mounted.state().selection.head.paragraphId);
    if (target.kind === 'unaddressable') {
      return { ok: false, code: 'unsupported', reason: PAGE_NUMBERING_SECTION_REFUSAL };
    }
    anchor = target.kind === 'anchor' ? target.paragraphId : undefined;
  }
  // The default `w:fmt` is decimal, so decimal removes the attribute rather than stating it.
  const format =
    command.format === undefined ? undefined : command.format === 'decimal' ? null : command.format;
  const write = {
    ...(format !== undefined ? { pageNumberFormat: format } : {}),
    ...(command.start !== undefined ? { pageNumberStart: command.start } : {}),
  };
  // A write every target section already holds changes nothing, so it makes no undo step.
  const targets = targetSectionNodes(mounted.session.part(), anchor);
  if (targets.every((section) => pageNumberingMatches(section, write))) {
    return { ok: true, changed: false };
  }
  const committed = mounted.setSectionProperties({
    ...write,
    ...(anchor !== undefined ? { anchorParagraphId: anchor } : {}),
  });
  if (!committed) {
    return {
      ok: false,
      code: 'invalidArgs',
      reason: mounted.state().lastRejection ?? 'the page numbering change was refused',
    };
  }
  return { ok: true, changed: true };
}
