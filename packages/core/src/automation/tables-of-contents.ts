// What a table of contents states about itself: the switches of its TOC field instruction
// (ECMA-376 Part 1, §17.16.5.68). The instruction comes from the file. It is parsed bounded and
// never executed.

import type { DetectedToc } from '../store/package/toc-detect.ts';

/**
 * The switches of one table of contents, read from its TOC field instruction.
 *
 * @public
 */
export interface AutomationTableOfContentsRead {
  /** The first heading level the table lists: the start of `\o "n-m"`, or 1. */
  readonly upperHeadingLevel: number;
  /** The last heading level the table lists: the end of `\o "n-m"`, or 9. */
  readonly lowerHeadingLevel: number;
  /** False when the instruction has `\n`, which omits page numbers. */
  readonly arePageNumbersIncluded: boolean;
  /** True when the instruction has `\o`: the table lists paragraphs in heading styles. */
  readonly areBuiltInHeadingStylesUsed: boolean;
  /** True when the instruction has `\f`: the table lists TC field entries. */
  readonly areFieldsUsed: boolean;
  /** True when the instruction has `\h`: the entries are hyperlinks. */
  readonly areHyperlinksUsedOnWeb: boolean;
  /** True when the instruction has `\z`: web view hides tab leaders and page numbers. */
  readonly arePageNumbersHiddenOnWeb: boolean;
}

/** The instruction text outside quoted arguments, so `\o "1-3"` cannot read as other switches. */
function switchesOf(raw: string): string {
  return raw.replace(/"[^"]*"/g, '""');
}

function has(switches: string, letter: string): boolean {
  return new RegExp(`\\\\${letter}(?![A-Za-z])`, 'i').test(switches);
}

/** The switches of one detected table of contents. */
export function tableOfContentsRead(toc: DetectedToc): AutomationTableOfContentsRead {
  const switches = switchesOf(toc.instruction.raw);
  return Object.freeze({
    upperHeadingLevel: toc.instruction.outlineStart,
    lowerHeadingLevel: toc.instruction.outlineEnd,
    arePageNumbersIncluded: !toc.instruction.omitPageNumbers,
    areBuiltInHeadingStylesUsed: has(switches, 'o'),
    areFieldsUsed: has(switches, 'f'),
    areHyperlinksUsedOnWeb: has(switches, 'h'),
    arePageNumbersHiddenOnWeb: has(switches, 'z'),
  });
}

/**
 * Whether `\n` has a level range, which omits page numbers only at those levels. Without a
 * range, `\n` omits them at every level.
 */
export function omitsSomePageNumbers(toc: DetectedToc): boolean {
  return /\\n(?![A-Za-z])\s*(?!\\)\S/i.test(switchesOf(toc.instruction.raw));
}

/** Whether a TOC field lists captions (`\a`, `\c`): a table of figures, not of contents. */
export function listsCaptions(toc: DetectedToc): boolean {
  const switches = switchesOf(toc.instruction.raw);
  return has(switches, 'a') || has(switches, 'c');
}
