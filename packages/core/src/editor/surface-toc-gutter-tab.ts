// The label tab of a table of contents (TOC field, ECMA-376 Part 1, 17.16.5.68, often in a
// `w:docPartObj` content control, 17.5.2.13), beside the page when the table starts below
// other content on its page.
//
// Above the region, the tab covered the last line of that content. Beside the page, in the
// window area outside the sheet, it covers no document content. The sheet clips its own
// furniture (`contain: content`), so this tab lives in a sheet of its own over the surface,
// a sibling of the pages, as the other overlay sheets are. Paint marks the tab that goes
// outside (`data-toc-outside`, the side, and `data-toc-line-middle`, the middle of the first
// line in sheet pixels); this sheet draws a copy there while the painted tab shows.
//
// The painted tab above the region shows instead when the window has no room beside the page,
// or when host chrome (a side panel, a ruler) covers the copy: the tab is never hidden twice.

import { frameCoalescer } from './frame-coalescer.ts';
import { hostDocumentOf, hostWindowOf } from './host-realm.ts';
import type { SurfaceHostListeners } from './surface-host-listeners.ts';
import { overlaySheet } from './surface-overlay-sheet.ts';

/** Height of the label tab, in screen pixels (`.docx-content-control-label`). */
const TAB_HEIGHT = 16;
/** Space between the page edge and the tab, in screen pixels. */
const GAP = 8;
/** The narrowest room beside the page that holds the tab, in screen pixels. */
const MIN_ROOM = 64;
/** How far in from each end of the copy the cover check looks, in screen pixels. */
const PROBE_INSET = 3;

/** The tab's words, which `applySurfaceStrings` sets on the pages layer. */
const WORDS = ['--docx-toc-tab-name', '--docx-toc-tab-refresh'] as const;

const OUTSIDE_TAB = '.docx-content-control-chrome[data-docx-toc] .docx-toc-tab[data-toc-outside]';

export interface TocGutterTabs {
  /** The sheet, for the surface to stack and size with the other overlay sheets. */
  readonly layer: HTMLElement;
  /** Match the copies to the painted tabs: after paint, a chrome change, or a viewport change. */
  update(): void;
  /** Whether `target` is in a copy: the pointer on its way to one keeps the hover. */
  contains(target: EventTarget | null): boolean;
  /** The copy that shows for the control `controlId`, if one does. */
  tabFor(controlId: string): HTMLElement | null;
  destroy(): void;
}

export interface TocGutterTabDeps {
  readonly pagesLayer: HTMLElement;
  readonly container: HTMLElement;
  readonly listeners: SurfaceHostListeners;
  scroller(): HTMLElement | null;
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

/** Copy the painted tab: its parts, and the state of its Refresh button. */
function copyTab(document: Document, painted: HTMLElement, into: HTMLElement): void {
  let tab = into.firstElementChild as HTMLElement | null;
  if (!tab) {
    tab = document.createElement('div');
    tab.className = 'docx-content-control-label docx-toc-tab';
    tab.setAttribute('aria-hidden', 'true');
    const name = document.createElement('span');
    name.className = 'docx-toc-tab__name';
    tab.append(name);
    into.append(tab);
  }
  const button = painted.querySelector<HTMLButtonElement>('.docx-toc-tab__refresh');
  let copy = tab.querySelector<HTMLButtonElement>('.docx-toc-tab__refresh');
  if (!button) return copy?.remove();
  if (!copy) {
    copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'docx-toc-tab__refresh';
    copy.setAttribute('tabindex', '-1');
    tab.append(copy);
  }
  if (copy.disabled !== button.disabled) copy.disabled = button.disabled;
  if (copy.title !== button.title) copy.title = button.title;
}

function setDisplay(element: HTMLElement, value: '' | 'none'): void {
  if (element.style.display !== value) element.style.display = value;
}

export function createTocGutterTabs(deps: TocGutterTabDeps): TocGutterTabs {
  const layer = overlaySheet(deps.pagesLayer.ownerDocument, 'docx-toc-gutter-layer', false);
  /** Each copy, by control and page, with the painted tab it stands for. */
  const copies = new Map<string, { readonly copy: HTMLElement; painted: HTMLElement }>();
  /** Tabs that host chrome covered at the last update, and so show above their region. */
  let coveredCount = 0;

  /** Whether host chrome covers the copy: what the window shows at its ends is not the copy. */
  function covered(copy: HTMLElement): boolean {
    const probe = copy.ownerDocument;
    if (typeof probe.elementFromPoint !== 'function') return false;
    const box = (copy.firstElementChild as HTMLElement | null)?.getBoundingClientRect();
    if (!box || box.width === 0) return false;
    const y = box.top + box.height / 2;
    return [box.left + PROBE_INSET, box.right - PROBE_INSET].some((x) => {
      // No element at a point outside the window: the copy is off screen there, not covered.
      const hit = probe.elementFromPoint(x, y);
      return hit !== null && !copy.contains(hit);
    });
  }

  function update(): void {
    const paintedTabs = deps.pagesLayer.querySelectorAll<HTMLElement>(OUTSIDE_TAB);
    // Most documents have no table of contents beside the page: no layout read for them.
    if (paintedTabs.length === 0 && copies.size === 0) {
      coveredCount = 0;
      return;
    }
    // The document is resolved at use time: `attach()` can move the editor to another window.
    const document = hostDocumentOf(layer);
    // The words of the interface language are properties on the pages, which this sibling
    // sheet does not inherit.
    for (const property of WORDS) {
      const value = deps.pagesLayer.style.getPropertyValue(property);
      if (layer.style.getPropertyValue(property) === value) continue;
      if (value) layer.style.setProperty(property, value);
      else layer.style.removeProperty(property);
    }
    const scroller = deps.scroller();
    const view = scroller?.getBoundingClientRect();
    const origin = deps.container.getBoundingClientRect();
    const seen = new Set<string>();
    coveredCount = 0;
    for (const painted of paintedTabs) {
      const chrome = painted.parentElement!;
      const page = painted.closest<HTMLElement>('.docx-page');
      const controlId = chrome.getAttribute('data-docx-content-control') ?? '';
      const key = `${controlId}@${page?.dataset.pageIndex}`;
      if (!page || !scroller || !view || !shown(chrome)) {
        setDisplay(painted, '');
        continue;
      }
      const side = painted.dataset.tocOutside === 'right' ? 'right' : 'left';
      const sheet = page.getBoundingClientRect();
      // The visible window beside the page: a scroll bar is not room.
      const room =
        side === 'left'
          ? sheet.left - view.left - 2 * GAP
          : view.left + scroller.clientWidth - sheet.right - 2 * GAP;
      if (room < MIN_ROOM) {
        setDisplay(painted, '');
        continue;
      }
      let entry = copies.get(key);
      if (!entry) {
        const copy = document.createElement('div');
        copy.className = 'docx-toc-gutter-tab';
        copy.dataset.docxContentControl = controlId;
        layer.append(copy);
        entry = { copy, painted };
        copies.set(key, entry);
      }
      entry.painted = painted;
      const { copy } = entry;
      copyTab(document, painted, copy);
      copy.dataset.side = side;
      // The copy reaches the page edge, so the pointer goes from the page straight onto it.
      const middle = Number(painted.dataset.tocLineMiddle) || 0;
      copy.style.top = `${sheet.top - origin.top + middle - TAB_HEIGHT / 2}px`;
      copy.style.maxWidth = `${room + GAP}px`;
      copy.style.left = side === 'left' ? '' : `${sheet.right - origin.left}px`;
      copy.style.right = side === 'left' ? `${origin.right - sheet.left}px` : '';
      if (covered(copy)) {
        coveredCount++;
        setDisplay(painted, '');
        continue;
      }
      seen.add(key);
      setDisplay(painted, 'none');
    }
    for (const [key, { copy }] of copies) {
      if (seen.has(key)) continue;
      copy.remove();
      copies.delete(key);
    }
  }

  /**
   * A press keeps the caret, as on the painted chrome. A primary press on Refresh goes to the
   * painted button, so it takes the one path a press on the painted chrome takes, with its
   * gate. Any other press (a right-click, a middle click, a Control-click) does nothing.
   */
  const onPointerDown = (event: PointerEvent) => {
    event.preventDefault();
    event.stopPropagation();
    if (event.button !== 0 || event.ctrlKey) return;
    const target = event.target as Element | null;
    if (!target?.closest?.('.docx-toc-tab__refresh')) return;
    const copy = target.closest<HTMLElement>('.docx-toc-gutter-tab');
    const entry = [...copies.values()].find((candidate) => candidate.copy === copy);
    const button = entry?.painted.querySelector('.docx-toc-tab__refresh');
    if (!button) return;
    const view = hostWindowOf(layer);
    const Press = typeof view.PointerEvent === 'function' ? view.PointerEvent : view.MouseEvent;
    button.dispatchEvent(
      new Press('pointerdown', {
        bubbles: true,
        cancelable: true,
        button: 0,
        clientX: event.clientX,
        clientY: event.clientY,
      })
    );
  };
  const onMouseDown = (event: MouseEvent) => event.preventDefault();
  const onPointerOut = (event: PointerEvent) => {
    const next = event.relatedTarget as Node | null;
    if (next && (layer.contains(next) || deps.pagesLayer.contains(next))) return;
    deps.onLeave();
  };
  // Host chrome opens and closes without a paint or a viewport change: a side panel slides
  // over the window area beside the page. The pointer moves to open or close it, so a moved
  // pointer checks again, once a frame, while a tab is beside the page or covered.
  const recheck = frameCoalescer(deps.pagesLayer, () => {
    if (copies.size > 0 || coveredCount > 0) update();
  });
  const removePointerMove = deps.listeners.onDocument('pointermove', recheck, { passive: true });
  layer.addEventListener('pointerdown', onPointerDown);
  layer.addEventListener('mousedown', onMouseDown);
  layer.addEventListener('pointerout', onPointerOut);

  return {
    layer,
    update,
    contains: (target) =>
      typeof (target as Node | null)?.nodeType === 'number' && layer.contains(target as Node),
    tabFor: (controlId) =>
      [...copies.values()].find((entry) => entry.copy.dataset.docxContentControl === controlId)
        ?.copy ?? null,
    destroy() {
      removePointerMove();
      layer.removeEventListener('pointerdown', onPointerDown);
      layer.removeEventListener('mousedown', onMouseDown);
      layer.removeEventListener('pointerout', onPointerOut);
      copies.clear();
      layer.remove();
    },
  };
}
