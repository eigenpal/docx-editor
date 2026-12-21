import type { MovedSheets } from './semantic-paint-moved-sheets.ts';
import {
  paragraphFragmentsOfBlocks,
  type BlockFragmentRecord,
  type PageRecord,
  type ParagraphFragmentRecord,
} from '../layout/semantic-records.ts';
import { sameDataWithin } from './semantic-paint-record-equality.ts';
import { controlLayers } from './semantic-paint-content-controls.ts';

/**
 * One painted page, retained so an unchanged page never has to be rebuilt.
 *
 * Incremental layout keeps the RECORD of an untouched page identical across revisions —
 * same object, by design — so record identity is a complete reuse test: same record, same
 * materialization, same paint parameters means the element in hand is already exactly what
 * this pass would build. Rebuilding every sheet per commit made the browser restyle the
 * whole document on each keystroke, which at several hundred pages cost more than layout
 * and paint together.
 */
export interface RetainedPage {
  readonly record: PageRecord;
  readonly materialized: boolean;
  readonly element: HTMLElement;
  /**
   * The body content layer and its block elements by RECORD, kept so the next pass can
   * repaint the one block that moved instead of the sheet it sits on. Absent on a page
   * that was never materialized.
   */
  readonly content?: HTMLElement;
  readonly blocks?: ReadonlyMap<BlockFragmentRecord, HTMLElement>;
}

interface RetainedPaint {
  readonly scale: number;
  readonly ariaHidden: boolean;
  readonly records: readonly PageRecord[];
  /** A zoom or accessibility change rebuilds the materialized pages. */
  readonly parameters: string;
  readonly chromeKey: string;
  readonly pages: readonly RetainedPage[];
  /** A partial discard invalidates lookups until the next complete paint. */
  readonly visible: readonly RetainedPage[] | undefined;
  readonly activeHeaderFooterRId: string | undefined;
  readonly activeHeaderFooterPageIndex: number | undefined;
}

export const retainedPaints = new WeakMap<Element, RetainedPaint>();

type BlockElements = ReadonlyMap<BlockFragmentRecord, HTMLElement>;

function paragraphHasPicture(paragraph: ParagraphFragmentRecord): boolean {
  return !!paragraph.marker?.picture || paragraph.lines.some((line) => line.drawings?.length);
}

/** A w:drawing (CT_Drawing, ECMA-376 Part 1 §17.3.3.9) needs the new page's image key. */
export function hasPicture(block: BlockFragmentRecord): boolean {
  return block.kind === 'paragraph'
    ? paragraphHasPicture(block)
    : paragraphFragmentsOfBlocks([block], true).some(paragraphHasPicture);
}

function uniqueTargets(pages: readonly PageRecord[], visit?: (page: PageRecord) => void) {
  const targets = new Map<string, { page: PageRecord; block: BlockFragmentRecord } | null>();
  for (const page of pages) {
    visit?.(page);
    for (const block of page.fragments) {
      targets.set(block.id, targets.has(block.id) ? null : { page, block });
    }
  }
  return targets;
}

/**
 * A page break can shift a whole sequence of unchanged body blocks.
 * Move only a unique, unchanged fragment with the same tab origin.
 * A w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) beside a changed PAGE field
 * (§17.16.5.44) or picture can still move with its own painted text.
 * The sheet keeps its own header and footer (w:hdr and w:ftr, CT_HdrFtr,
 * ECMA-376 Part 1 §§17.10.4, 17.10.3). Drawings use a per-page image key
 * (w:drawing, CT_Drawing, §17.3.3.9), so keep them out of the pool.
 *
 * Reserve the source before painting either page. Only the original sheet
 * can reuse its remaining blocks. A fresh sheet can take incoming blocks only.
 */
export function movedPageBodies(
  previous: readonly RetainedPage[],
  next: readonly PageRecord[],
  materialize?: ReadonlySet<number>,
  /** Sheets that move whole keep their blocks. */
  sheets?: MovedSheets
): {
  incoming: ReadonlyMap<number, BlockElements>;
  remaining: ReadonlyMap<number, BlockElements>;
} {
  // In a viewport the visible sheets already have their matches. Skip the block
  // index if they all move whole. A full paint shares the block index walk:
  // visit every target before the first block moves, including note-only pages.
  let targets: ReturnType<typeof uniqueTargets> | undefined;
  const incoming = new Map<number, Map<BlockFragmentRecord, HTMLElement>>();
  const remaining = new Map<number, Map<BlockFragmentRecord, HTMLElement>>();
  for (const entry of previous) {
    const { record, blocks, content, element } = entry;
    if (
      sheets?.claimed.has(entry) ||
      !blocks ||
      blocks.size !== record.fragments.length ||
      content?.parentElement !== element ||
      next[record.index]?.fragments === record.fragments
    )
      continue;
    if (!targets && (blocks.size || sheets?.visit)) {
      targets = uniqueTargets(next, sheets?.visit);
      if (sheets?.claimed.has(entry)) continue;
    }
    if (!targets) continue;
    for (const [source, node] of blocks) {
      const match = targets.get(source.id);
      if (!match) continue;
      const { page, block } = match;
      if (
        page.index === record.index ||
        (materialize && !materialize.has(page.index)) ||
        record.contentBox.x - record.box.x !== page.contentBox.x - page.box.x ||
        (source !== block &&
          (source.kind !== 'paragraph' || !sameDataWithin(source, block, 2000))) ||
        hasPicture(source)
      )
        continue;
      targets.delete(source.id);
      let kept = remaining.get(record.index);
      if (!kept) remaining.set(record.index, (kept = new Map(blocks)));
      kept.delete(source);
      let received = incoming.get(page.index);
      if (!received) incoming.set(page.index, (received = new Map()));
      received.set(block, node);
    }
  }
  return { incoming, remaining };
}

// Only membership fixed by paint belongs here. Caret and hover state can
// change values on these elements without adding or removing targets.
// ECMA-376 Part 1: w:fldChar (CT_FldChar, §17.16.18), w:fldSimple
// (CT_SimpleField, §17.16.19), w:ffData (CT_FFData, §17.16.17),
// txbx (CT_TextboxInfo, §20.4.2.37), w:sdt (CT_SdtBlock, §17.5.2.29).
const selectors = {
  field: '.docx-field-atom',
  form: '[data-field-atom="form"][data-start]',
  textbox: '.docx-drawing-textbox',
  toc: '.docx-content-control-chrome[data-docx-toc]',
} as const;
type Target = keyof typeof selectors;

type Matches = Partial<Record<Target, readonly HTMLElement[]>> & {
  fieldParagraphs?: ReadonlySet<string>;
};
const matches = new WeakMap<RetainedPage, Matches>();

// Only rule out absent targets. A w:drawing (CT_Drawing, ECMA-376
// Part 1 §17.3.3.9) can hold a text box with its own fields. Notes have
// separate stories and separators. Keep the DOM query for both cases.
function initialMatches(page: PageRecord): Matches {
  if (page.footnotes || page.endnotes) return {};
  const fieldParagraphs = new Set<string>();
  let forms = false;
  for (const story of [page, page.header, page.footer]) {
    if (!story) continue;
    if (story.anchoredDrawings?.length) return {};
    for (const paragraph of paragraphFragmentsOfBlocks(story.fragments, true)) {
      for (const line of paragraph.lines) {
        if (line.drawings?.length) return {};
        for (const span of line.spans) {
          if (!span.fieldAtom) continue;
          fieldParagraphs.add(span.range.paragraphId);
          if (span.fieldAtom.formField) forms = true;
        }
      }
    }
  }
  return { textbox: [], fieldParagraphs, ...(!forms ? { form: [] } : {}) };
}

/** Only field text changed. All selector matches still refer to the same live nodes. */
export function retainPageTargets(previous: RetainedPage, next: RetainedPage): RetainedPage {
  const groups = matches.get(previous);
  if (groups) matches.set(next, groups);
  return next;
}

/** Query changed sheets only. A replacement of even one block gives the sheet a new entry. */
export function paintedTargets(
  root: HTMLElement,
  target: Target,
  paragraphId?: string
): readonly HTMLElement[] | NodeListOf<HTMLElement> {
  const selector = selectors[target];
  const visible = retainedPaints.get(root)?.visible;
  if (!visible || visible.length < 2) return root.querySelectorAll<HTMLElement>(selector);
  const found: HTMLElement[] = [];
  for (const page of visible) {
    let groups = matches.get(page);
    if (!groups) matches.set(page, (groups = initialMatches(page.record)));
    // A repeated PAGE result (ECMA-376 Part 1 §17.16.5.44) belongs
    // to the same header or footer paragraph on hundreds of sheets.
    if (
      target === 'field' &&
      groups.fieldParagraphs &&
      (paragraphId === undefined
        ? !groups.fieldParagraphs.size
        : !groups.fieldParagraphs.has(paragraphId))
    )
      continue;
    const elements = (groups[target] ??=
      target === 'toc'
        ? controlLayers(page.element).filter((element) => element.dataset.docxToc !== undefined)
        : Array.from(page.element.querySelectorAll<HTMLElement>(selector)));
    for (const element of elements) found.push(element);
  }
  return found;
}
