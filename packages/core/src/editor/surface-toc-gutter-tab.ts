// The label tab of a table of contents (TOC field, ECMA-376 Part 1, 17.16.5.68, often in a
// `w:docPartObj` content control, 17.5.2.13), beside the page when the table starts below
// other content on its page.
//
// Above the region, the tab covered the last line of that content. Beside the page, in the
// window area outside the sheet, it covers no document content. The sheet clips its own
// furniture (`contain: content`), so this tab lives in a sheet of its own over the surface,
// a sibling of the pages, as the other overlay sheets are. Paint marks the tab that goes
// outside (`data-toc-outside`, the side, and `data-toc-line-middle`, the middle of the first
// line in sheet pixels); this sheet draws a copy there while the painted tab shows. When the
// window has no room beside the page, the painted tab above the region shows instead.

import type { SurfaceHostListeners } from './surface-host-listeners.ts';
import { overlaySheet } from './surface-overlay-sheet.ts';

/** Height of the label tab, in screen pixels (`.docx-content-control-label`). */
const TAB_HEIGHT = 16;
/** Space between the page edge and the tab, in screen pixels. */
const GAP = 8;
/** The narrowest room beside the page that holds the tab, in screen pixels. */
const MIN_ROOM = 64;

/** The tab's words, which `applySurfaceStrings` sets on the pages layer. */
const WORDS = ['--docx-toc-tab-name', '--docx-toc-tab-refresh'] as const;

const OUTSIDE_TAB = '.docx-content-control-chrome[data-docx-toc] .docx-toc-tab[data-toc-outside]';

export interface TocGutterTabs {
  /** The sheet, for the surface to stack and size with the other overlay sheets. */
  readonly layer: HTMLElement;
  /** Match the copies to the painted tabs: after paint, and after the chrome state changes. */
  update(): void;
  /** Whether `target` is in a copy: the pointer on its way to one keeps the hover. */
  contains(target: EventTarget | null): boolean;
  destroy(): void;
}

export interface TocGutterTabDeps {
  readonly pagesLayer: HTMLElement;
  readonly container: HTMLElement;
  readonly listeners: SurfaceHostListeners;
  scroller(): HTMLElement | null;
  /** A press on a copy's Refresh button, as a press on the painted one. */
  onWidget(controlId: string, kind: string): void;
  /** The pointer left a copy for somewhere other than the pages. */
  onLeave(): void;
}

/** Whether the painted tab shows now, by the same rules as the stylesheet. */
function shown(chrome: Element): boolean {
  return (
    chrome.hasAttribute('data-active') ||
    (chrome.hasAttribute('data-toc-empty') && chrome.hasAttribute('data-hover'))
  );
}

/** Copy the painted tab: its parts, words, and the state of its Refresh button. */
function copyTab(document: Document, painted: HTMLElement, into: HTMLElement): void {
  const tab = into.firstElementChild as HTMLElement | null;
  const button = painted.querySelector<HTMLButtonElement>('.docx-toc-tab__refresh');
  if (!tab) {
    const label = document.createElement('div');
    label.className = 'docx-content-control-label docx-toc-tab';
    label.setAttribute('aria-hidden', 'true');
    const name = document.createElement('span');
    name.className = 'docx-toc-tab__name';
    label.append(name);
    into.append(label);
    return copyTab(document, painted, into);
  }
  let copy = tab.querySelector<HTMLButtonElement>('.docx-toc-tab__refresh');
  if (!button) return copy?.remove();
  if (!copy) {
    copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'docx-toc-tab__refresh';
    copy.setAttribute('tabindex', '-1');
    tab.append(copy);
  }
  copy.dataset.docxCcWidget = button.dataset.docxCcWidget ?? 'tocRefresh';
  copy.dataset.docxCcId = button.dataset.docxCcId ?? '';
  copy.disabled = button.disabled;
  copy.title = button.title;
  if (button.dataset.disabledReason) copy.dataset.disabledReason = button.dataset.disabledReason;
  else delete copy.dataset.disabledReason;
}

export function createTocGutterTabs(deps: TocGutterTabDeps): TocGutterTabs {
  const document = deps.pagesLayer.ownerDocument;
  const layer = overlaySheet(document, 'docx-toc-gutter-layer', false);
  const copies = new Map<string, HTMLElement>();

  function update(): void {
    // The words of the interface language are properties on the pages, which this sibling
    // sheet does not inherit.
    for (const property of WORDS) {
      const value = deps.pagesLayer.style.getPropertyValue(property);
      if (layer.style.getPropertyValue(property) === value) continue;
      if (value) layer.style.setProperty(property, value);
      else layer.style.removeProperty(property);
    }
    const scroller = deps.scroller();
    const seen = new Set<string>();
    for (const painted of deps.pagesLayer.querySelectorAll<HTMLElement>(OUTSIDE_TAB)) {
      const chrome = painted.parentElement!;
      const page = painted.closest<HTMLElement>('.docx-page');
      const key = `${chrome.getAttribute('data-docx-content-control')}@${page?.dataset.pageIndex}`;
      painted.style.display = '';
      if (!page || !scroller || !shown(chrome)) continue;
      const side = painted.dataset.tocOutside === 'right' ? 'right' : 'left';
      const view = scroller.getBoundingClientRect();
      const sheet = page.getBoundingClientRect();
      const origin = deps.container.getBoundingClientRect();
      // The visible window beside the page: a scroll bar is not room.
      const room =
        side === 'left'
          ? sheet.left - view.left - 2 * GAP
          : view.left + scroller.clientWidth - sheet.right - 2 * GAP;
      if (room < MIN_ROOM) continue;
      seen.add(key);
      let copy = copies.get(key);
      if (!copy) {
        copy = document.createElement('div');
        copy.className = 'docx-toc-gutter-tab';
        copy.dataset.docxContentControl = chrome.getAttribute('data-docx-content-control') ?? '';
        copies.set(key, copy);
        layer.append(copy);
      }
      copyTab(document, painted, copy);
      copy.dataset.side = side;
      // The copy reaches the page edge, so the pointer goes from the page straight onto it.
      const middle = Number(painted.dataset.tocLineMiddle) || 0;
      copy.style.top = `${sheet.top - origin.top + middle - TAB_HEIGHT / 2}px`;
      copy.style.maxWidth = `${room + GAP}px`;
      if (side === 'left') {
        copy.style.left = '';
        copy.style.right = `${origin.right - sheet.left}px`;
      } else {
        copy.style.right = '';
        copy.style.left = `${sheet.right - origin.left}px`;
      }
      painted.style.display = 'none';
    }
    for (const [key, copy] of copies) {
      if (seen.has(key)) continue;
      copy.remove();
      copies.delete(key);
    }
  }

  // A press keeps the caret, as on the painted chrome; Refresh runs as the painted button.
  const onPointerDown = (event: PointerEvent) => {
    event.preventDefault();
    event.stopPropagation();
    const widget = (event.target as Element | null)?.closest?.<HTMLElement>(
      '[data-docx-cc-widget]'
    );
    if (!widget || widget.hasAttribute('disabled') || widget.dataset.disabledReason) return;
    const { docxCcId: controlId, docxCcWidget: kind } = widget.dataset;
    if (controlId && kind) deps.onWidget(controlId, kind);
  };
  const onMouseDown = (event: MouseEvent) => event.preventDefault();
  const onPointerOut = (event: PointerEvent) => {
    const next = event.relatedTarget as Node | null;
    if (next && (layer.contains(next) || deps.pagesLayer.contains(next))) return;
    deps.onLeave();
  };
  layer.addEventListener('pointerdown', onPointerDown);
  layer.addEventListener('mousedown', onMouseDown);
  layer.addEventListener('pointerout', onPointerOut);
  // The room beside the page changes with the window, not with a paint.
  const removeResize = deps.listeners.onWindow('resize', update);

  return {
    layer,
    update,
    contains: (target) =>
      typeof (target as Node | null)?.nodeType === 'number' && layer.contains(target as Node),
    destroy() {
      removeResize();
      layer.removeEventListener('pointerdown', onPointerDown);
      layer.removeEventListener('mousedown', onMouseDown);
      layer.removeEventListener('pointerout', onPointerOut);
      copies.clear();
      layer.remove();
    },
  };
}
