import type { PageRecord } from '../layout/semantic-records.ts';
import { isolatePageFromHost } from './page-host-isolation.ts';

interface FrameOptions {
  readonly scale: number;
  readonly ariaHidden: boolean;
}

// A frame inherits the host reset even when it has no visible content. Keep a
// detached template in each owning document, with no page data or child nodes.
const templates = new WeakMap<Document, HTMLElement>();

export function pageFrame(
  document: Document,
  page: PageRecord,
  options: FrameOptions,
  materialized: boolean
): HTMLElement {
  let template = templates.get(document);
  if (!template) {
    template = document.createElement('div');
    template.className = 'docx-page';
    template.style.position = 'absolute';
    isolatePageFromHost(template);
    templates.set(document, template);
  }
  const element = template.cloneNode(false) as HTMLElement;
  element.dataset.pageIndex = String(page.index);
  element.dataset.materialized = String(materialized);
  updatePageFrame(element, page, options);
  return element;
}

/**
 * A virtual page has only its sheet geometry and accessibility attributes.
 * Apply w:pgSz (CT_PageSz, ECMA-376 Part 1, 17.6.13) at the new scale without
 * rebuilding the sheet or reading rounded pixel values back from the browser.
 */
export function updatePageFrame(
  element: HTMLElement,
  page: PageRecord,
  options: FrameOptions,
  previous?: FrameOptions,
  oldBox?: PageRecord['box']
): void {
  const { scale, ariaHidden } = options;
  const box = page.box;
  const resized = previous?.scale !== scale;
  if (resized || oldBox?.x !== box.x) element.style.left = `${box.x * scale}px`;
  if (resized || oldBox?.y !== box.y) element.style.top = `${box.y * scale}px`;
  if (resized || oldBox?.width !== box.width) element.style.width = `${box.width * scale}px`;
  if (resized || oldBox?.height !== box.height) element.style.height = `${box.height * scale}px`;
  if (ariaHidden === previous?.ariaHidden) return;
  if (ariaHidden) {
    element.setAttribute('aria-hidden', 'true');
    element.setAttribute('role', 'presentation');
  } else if (previous) {
    element.removeAttribute('aria-hidden');
    element.removeAttribute('role');
  }
}

// With hundreds of overlapping w:tc (CT_Tc, ECMA-376 Part 1 §17.4.65)
// paint boxes, composing the page with the rest of the editor can take
// longer than laying out the edit. Count actual cells, never grid spans.
function denseTable(page: PageRecord): boolean {
  let cells = 0;
  for (const block of page.fragments) {
    if (block.kind !== 'table') continue;
    for (const row of block.rows) {
      cells += row.cells.length;
      if (cells >= 256) return true;
    }
  }
  return false;
}

/**
 * Allow the editor stylesheet to request separate layers while typing.
 * Limit the hint to a small viewport and normal sheet sizes at this zoom.
 * A retained page can lose the hint on scrolling, zooming or reflow.
 */
export function markDenseTablePages(
  visible: readonly { readonly record: PageRecord; readonly element: HTMLElement }[],
  scale: number
): void {
  for (const { record, element } of visible) {
    const area = record.box.width * record.box.height * scale * scale;
    element.toggleAttribute(
      'data-docx-dense-table',
      visible.length <= 4 && area <= 1_600_000 && denseTable(record)
    );
  }
}
