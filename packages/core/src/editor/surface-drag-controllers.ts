import { bindSurfaceDrop } from './surface-drop.ts';
import { createInlineImageDrag } from './inline-image-drag.ts';
import { createTextDrag, type TextDragHost } from './surface-text-drag.ts';

/** What the text drag reads beyond the arguments the drop controller takes. */
export type TextDragOptions = Omit<TextDragHost, 'surface' | 'pagesLayer' | 'listeners'>;

/**
 * Native drops, internal image drags and text drags share cancellation and mounted-host
 * ownership.
 */
export function bindSurfaceDragControllers(
  text: TextDragOptions,
  ...args: Parameters<typeof bindSurfaceDrop>
) {
  const drop = bindSurfaceDrop(...args);
  const image = createInlineImageDrag(args[0], args[1], args[3]);
  const selection = createTextDrag({
    ...text,
    surface: args[0],
    pagesLayer: args[1],
    listeners: args[3],
  });
  return {
    refresh: drop.refresh,
    beginTextDrag: selection.begin,
    textDragActive: selection.active,
    clear() {
      selection.cancel();
      image.cancel();
      drop.clear();
    },
    destroy() {
      selection.destroy();
      image.destroy();
      drop.destroy();
    },
  };
}
