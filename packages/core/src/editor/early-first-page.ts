// The first page of a very long document, shown while the rest of it still reads.
//
// Reading a main part of tens of megabytes takes a second or more, and the page needs only its
// first blocks. The package reader hands those out as a small document of their own
// (`document-prefix.ts`). This module mounts it where the document will show, and takes it away
// in the same task that mounts the document, so the reader sees one page that becomes editable.
//
// The page is for reading only. The facade still reports `isOpening` and no document, and the
// page is inert: a caret, a selection, or a copy in it would be lost at the mount.

import type { OpenTreeSessionViewResult } from '../binding/tree-session.ts';
import { mountPaginatedSurface, type PaginatedSurface } from './paginated-surface.ts';
import type { PaginatedSurfaceRuntimeOptions } from './surface-runtime-options.ts';

const NO_BYTES = new Uint8Array(0);

export interface EarlyFirstPageHost {
  /** The element the document will show in, or null when it shows nowhere. */
  container(): HTMLElement | null;
  /** The mount options of the document that decide how its pages look. */
  surfaceOptions(): PaginatedSurfaceRuntimeOptions;
  /** The page shows: give it the scale and the opening indicator the document will have. */
  shown(surface: PaginatedSurface): void;
}

export interface EarlyFirstPage {
  /** The surface of the page while it shows. */
  surface(): PaginatedSurface | null;
  /** Show the first page of `opened`, a document of the first blocks. */
  show(opened: OpenTreeSessionViewResult): void;
  /** Take the page away. */
  end(): void;
  /** Run `mount`, which takes the page away, and keep the place the reader scrolled to. */
  replaceWith(mount: () => void): void;
}

/**
 * Let go of the browser's selection that the page wrote at its mount. The removal of the page
 * would leave it on the container, where it looks like a caret of the host: the document would
 * then open without its own caret, and the first keys would go nowhere.
 */
function releaseSelection(container: HTMLElement): void {
  const selection = container.ownerDocument.getSelection();
  if (selection?.anchorNode && container.contains(selection.anchorNode))
    selection.removeAllRanges();
}

export function createEarlyFirstPage(host: EarlyFirstPageHost): EarlyFirstPage {
  let surface: PaginatedSurface | null = null;
  let takeAway = (): void => {};
  const end = (): void => {
    if (!surface) return;
    surface = null;
    takeAway();
  };
  return {
    surface: () => surface,
    show(opened) {
      const container = host.container();
      if (!container || !opened.ok) return;
      end();
      const { position, width, height } = container.style;
      const mounted = mountPaginatedSurface(container, NO_BYTES, {
        ...host.surfaceOptions(),
        openedSession: opened,
        // Only the first layout runs: the blocks after it belong to the document.
        progressiveOpen: true,
      } as PaginatedSurfaceRuntimeOptions);
      if (!mounted.ok) return;
      const shown = mounted.surface;
      surface = shown;
      takeAway = () => {
        releaseSelection(container);
        shown.destroy();
        // A document that cannot be read leaves the host's element as it was.
        Object.assign(container.style, { position, width, height });
      };
      shown.setEditable(false);
      for (const layer of container.children)
        // The host can offer a button in the opening indicator, and its status is announced.
        if (!layer.matches('.docx-opening-indicator')) layer.setAttribute('inert', '');
      host.shown(shown);
    },
    end,
    replaceWith(mount) {
      const container = surface ? host.container() : null;
      if (!container) return mount();
      // The scroll offset would clamp to the emptied container. The height holds it, so a host
      // that scrolls while it hears of the document keeps its own place too.
      const { minHeight } = container.style;
      container.style.minHeight = `${container.offsetHeight}px`;
      try {
        mount();
      } finally {
        container.style.minHeight = minHeight;
      }
    },
  };
}
