import {
  paragraphFragmentsOf,
  type BlockFragmentRecord,
  type PageRecord,
} from '../layout/semantic-records.ts';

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
const noBlocks: BlockElements = new Map();

/**
 * A page break can shift a whole sequence of unchanged body blocks.
 * Move only a unique, identical fragment list with the same tab origin.
 * The sheet keeps its own header and footer (w:hdr and w:ftr, CT_HdrFtr,
 * ECMA-376 Part 1 §§17.10.4, 17.10.3). Drawings use a per-page image key
 * (w:drawing, CT_Drawing, §17.3.3.9), so keep them out of the pool.
 *
 * Reserve the source before painting either page. The old page must not
 * take one of its outgoing blocks back by value or reuse its table rows.
 */
export function movedPageBodies(
  previous: readonly RetainedPage[],
  next: readonly PageRecord[],
  materialize?: ReadonlySet<number>
): ReadonlyMap<number, BlockElements> {
  const targets = new Map<PageRecord['fragments'], PageRecord | null>();
  for (const page of next) {
    const blocks = page.fragments;
    if (blocks.length) targets.set(blocks, targets.has(blocks) ? null : page);
  }
  const moved = new Map<number, BlockElements>();
  for (const { record, blocks, content, element } of previous) {
    const page = targets.get(record.fragments);
    if (
      !page ||
      page.index === record.index ||
      (materialize && !materialize.has(page.index)) ||
      !blocks ||
      blocks.size !== record.fragments.length ||
      content?.parentElement !== element ||
      record.contentBox.x - record.box.x !== page.contentBox.x - page.box.x ||
      paragraphFragmentsOf(record, true).some(
        (block) => block.marker?.picture || block.lines.some((line) => line.drawings?.length)
      )
    )
      continue;
    targets.delete(record.fragments);
    if (!moved.has(record.index)) moved.set(record.index, noBlocks);
    moved.set(page.index, blocks);
  }
  return moved;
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

const matches = new WeakMap<RetainedPage, Partial<Record<Target, readonly HTMLElement[]>>>();

/** Query changed sheets only. A replacement of even one block gives the sheet a new entry. */
export function paintedTargets(
  root: HTMLElement,
  target: Target
): readonly HTMLElement[] | NodeListOf<HTMLElement> {
  const selector = selectors[target];
  const visible = retainedPaints.get(root)?.visible;
  if (!visible || visible.length < 2) return root.querySelectorAll<HTMLElement>(selector);
  const found: HTMLElement[] = [];
  for (const page of visible) {
    let groups = matches.get(page);
    if (!groups) matches.set(page, (groups = {}));
    const elements = (groups[target] ??= Array.from(
      page.element.querySelectorAll<HTMLElement>(selector)
    ));
    for (const element of elements) found.push(element);
  }
  return found;
}
