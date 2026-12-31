// Selection ring and eight resize handles for the selected drawing — geometry from layout records.

import {
  computed,
  defineComponent,
  ref,
  shallowRef,
  Teleport,
  watch,
  type PropType,
  type Ref,
} from 'vue';
import {
  beginInlineImageDrag,
  leaveGroupMember,
  leaveDrawingByOverlayKey,
  overlayTakesPageKeys,
  pointerDragStarted,
  drawingFramePressTarget,
  type DrawingFramePress,
  passDrawingFramePress,
  canMoveInlineImage,
  captureImageMutationPreconditions,
  computeMovedImagePosition,
  shownImagePosition,
  forwardClipboardEvents,
  historyShortcutOf,
  IMAGE_OVERLAY_NUDGE_PT,
  IMAGE_OVERLAY_NUDGE_SHIFT_PT,
  isStaleImageInteractionCommit,
  openChartPaneFor,
  selectedDrawingOverlayTargetOf,
  textboxFrameReason,
  type ImageInteractionSession,
  type ImageOverlayScrollPort,
  type ImageResizeHandle,
  type SelectedDrawingOverlayTarget,
  isElementNode,
  hostWindowOf,
  isHTMLElementNode,
} from '@docx-editor.dev/core/editor';
import {
  computeImageResizeResult,
  createImageOverlayScrollPort,
  cssPixelsToLayoutPoints,
  finalizeImageOverlayInteraction,
  overlayFrameCssBox,
  overlayFrameToSheetCssPixels,
  overlayHostOrigin,
  resizePreservesAspect,
} from '@docx-editor.dev/core/editor';
import type { DrawingPositionInput } from '@docx-editor.dev/core/editor';
import { useTranslation } from '../../i18n';
import { useDocxEditor } from '../context';
import { guardToolbarMousedown } from '../toolbar/ToolbarButton';
import { useImageFilePaste } from './useImageFilePaste';

const HANDLES: readonly ImageResizeHandle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
const AUTO_SCROLL_EDGE_PX = 40;
const AUTO_SCROLL_MAX_PT = 12;

/** Where the pointer went down, and whether the press became a drag. */
interface PressState {
  readonly x: number;
  readonly y: number;
  dragged: boolean;
}

interface PreviewState {
  readonly session: ImageInteractionSession;
  readonly bounds: SelectedDrawingOverlayTarget;
  readonly accumulatedScrollPt: number;
}

/** @public */
export interface ImageSelectionOverlayProps {
  containerRef: Ref<HTMLElement | null>;
  portalRef: Ref<HTMLElement | null>;
  scrollPort?: ImageOverlayScrollPort;
}

function handleLabelKey(handle: ImageResizeHandle): `imageOverlay.handle.${ImageResizeHandle}` {
  return `imageOverlay.handle.${handle}`;
}

function cursorForHandle(handle: ImageResizeHandle): string {
  switch (handle) {
    case 'nw':
    case 'se':
      return 'nwse-resize';
    case 'ne':
    case 'sw':
      return 'nesw-resize';
    case 'n':
    case 's':
      return 'ns-resize';
    default:
      return 'ew-resize';
  }
}

function handlePosition(handle: ImageResizeHandle): { readonly x: string; readonly y: string } {
  const map: Record<ImageResizeHandle, { x: string; y: string }> = {
    nw: { x: '0%', y: '0%' },
    n: { x: '50%', y: '0%' },
    ne: { x: '100%', y: '0%' },
    e: { x: '100%', y: '50%' },
    se: { x: '100%', y: '100%' },
    s: { x: '50%', y: '100%' },
    sw: { x: '0%', y: '100%' },
    w: { x: '0%', y: '50%' },
  };
  return map[handle];
}

function handleFromDelta(dx: number, dy: number): ImageResizeHandle {
  if (dx > 0 && dy > 0) return 'se';
  if (dx > 0 && dy < 0) return 'ne';
  if (dx < 0 && dy > 0) return 'sw';
  if (dx < 0 && dy < 0) return 'nw';
  if (dx > 0) return 'e';
  if (dx < 0) return 'w';
  if (dy > 0) return 's';
  return 'n';
}

/** @public */
export const ImageSelectionOverlay = defineComponent({
  name: 'ImageSelectionOverlay',
  props: {
    containerRef: { type: Object as PropType<Ref<HTMLElement | null>>, required: true },
    portalRef: { type: Object as PropType<Ref<HTMLElement | null>>, required: true },
    scrollPort: { type: Object as PropType<ImageOverlayScrollPort>, default: undefined },
  },
  setup(props) {
    const editorRef = useDocxEditor();
    const { t } = useTranslation();
    const target = ref<SelectedDrawingOverlayTarget | null>(null);
    const preview = ref<PreviewState | null>(null);
    // Where the surface's box begins inside the overlay's containing block. The surface
    // centres itself with an auto margin, so a viewport resize moves this origin without
    // any engine event firing. Held in a ref and measured in the observer (and once per
    // selection), never per render: `overlayHostOrigin` reads offsetLeft/offsetTop, which
    // forces layout, and preview renders arrive at pointermove frequency during a drag.
    const origin = shallowRef<{ readonly left: number; readonly top: number }>({
      left: 0,
      top: 0,
    });
    const refreshOrigin = (): void => {
      const next = overlayHostOrigin(props.containerRef.value);
      if (next.left !== origin.value.left || next.top !== origin.value.top) {
        origin.value = next;
      }
    };
    const previewRef = shallowRef<PreviewState | null>(null);
    watch(
      preview,
      (next) => {
        previewRef.value = next;
      },
      { flush: 'sync' }
    );
    const pointerStartRef = shallowRef<PressState | null>(null);
    const captureTargetRef = shallowRef<HTMLElement | null>(null);
    const overlayRef = shallowRef<HTMLDivElement | null>(null);
    // Focus sits on the overlay, so copy, cut and paste reach the editor from here, and an
    // image file pastes from here as it does from the pages.
    const pasteImageFile = useImageFilePaste();
    watch([overlayRef, editorRef], ([element, editor], _previous, onCleanup) => {
      if (!element || !editor) return;
      const unforward = forwardClipboardEvents(element, editor);
      // Bound after the engine's listener, so the engine sees a paste first, as in React.
      element.addEventListener('paste', pasteImageFile);
      onCleanup(() => {
        unforward();
        element.removeEventListener('paste', pasteImageFile);
      });
    });
    const focusRequestedForDrawingRef = shallowRef<string | null>(null);
    const scrollPortRef = shallowRef<ImageOverlayScrollPort | null>(null);

    watch(
      [() => props.containerRef.value, () => target.value?.id],
      ([container], _, onCleanup) => {
        if (!container) return;
        const onPointerDown = (event: PointerEvent): void => {
          const element = isElementNode(event.target) ? event.target : null;
          if (element?.closest('.docx-drawing-textbox-content')) {
            focusRequestedForDrawingRef.value = null;
            return;
          }
          const instance = editorRef.value;
          // A drawing behind the text paints under it, so the hit names what the press reaches.
          const drawingId =
            element
              ?.closest<HTMLElement>('[data-drawing-node-id]')
              ?.getAttribute('data-drawing-node-id') ??
            instance?.surface?.pointAt(event.clientX, event.clientY)?.hit.drawing?.drawingNodeId;
          // A press on the frame goes where the frame hands it: text keeps the keyboard with
          // the editor, another drawing takes it once selected.
          const onFrame = !!instance && !!drawingId && drawingId === target.value?.id;
          const press: DrawingFramePress = onFrame
            ? drawingFramePressTarget(instance, event)
            : 'frame';
          focusRequestedForDrawingRef.value =
            press === 'text' ? null : press === 'frame' ? (drawingId ?? null) : press.drawingNodeId;
          if (onFrame && press === 'frame') queueMicrotask(() => instance.focus());
        };
        container.addEventListener('pointerdown', onPointerDown, { capture: true });
        onCleanup(() =>
          container.removeEventListener('pointerdown', onPointerDown, { capture: true })
        );
      },
      { flush: 'post' }
    );

    watch(
      editorRef,
      (editor, _, onCleanup) => {
        if (!editor) {
          target.value = null;
          return;
        }
        const sync = (): void => {
          target.value = selectedDrawingOverlayTargetOf(editor.surface);
        };
        const syncAfterCommit = (): void => {
          queueMicrotask(sync);
        };
        // A selection of a drawing measures the origin again, as a new target used to: the
        // target keeps its object while its values hold, and content above the pages can
        // move the origin without resizing what the observer watches.
        const onSelectionChange = (): void => {
          sync();
          if (target.value) refreshOrigin();
        };
        sync();
        const off = [
          editor.on('change', syncAfterCommit),
          editor.on('selectionChange', onSelectionChange),
        ];
        onCleanup(() => {
          for (const unsubscribe of off) unsubscribe();
        });
      },
      { immediate: true, flush: 'post' }
    );

    watch(
      [() => props.portalRef.value, () => props.containerRef.value],
      ([portal, container], _, onCleanup) => {
        refreshOrigin();
        const win = hostWindowOf(portal ?? container);
        if ((!portal && !container) || typeof win.ResizeObserver !== 'function') return;
        const observer = new win.ResizeObserver(refreshOrigin);
        if (portal) observer.observe(portal);
        // The origin is a function of BOTH boxes: the surface's own width moves the
        // centring margin at a constant portal box (a page-size change), so observe both.
        if (container) observer.observe(container);
        onCleanup(() => observer.disconnect());
      },
      { immediate: true, flush: 'post' }
    );
    // A fresh selection re-measures a moved origin the observer could not see.
    watch(target, refreshOrigin, { flush: 'post' });

    watch(
      [() => props.scrollPort, () => props.containerRef.value, editorRef],
      ([scrollPortOverride, container, editor], _, onCleanup) => {
        if (scrollPortOverride) {
          scrollPortRef.value = scrollPortOverride;
          return;
        }
        if (!container || !editor?.surface) return;
        const scroller = container.closest('.docx-editor__scroll-container') as HTMLElement | null;
        if (!scroller) return;
        const coordinates = editor.surface.overlayCoordinates();
        scrollPortRef.value = createImageOverlayScrollPort(scroller, coordinates.paintScale);
        onCleanup(() => {
          scrollPortRef.value = null;
        });
      },
      { flush: 'post' }
    );

    const clearPreview = (): void => {
      preview.value = null;
      pointerStartRef.value = null;
      const captured = captureTargetRef.value;
      captureTargetRef.value = null;
      if (captured) {
        try {
          captured.releasePointerCapture(
            (captured as HTMLElement & { _lastPointerId?: number })._lastPointerId ?? 0
          );
        } catch {
          // Already released.
        }
      }
    };

    const beginSession = (
      mode: 'move' | 'resize',
      handle: ImageResizeHandle | null,
      active: SelectedDrawingOverlayTarget,
      clientX: number,
      clientY: number,
      captureTarget: HTMLElement,
      pointerId: number
    ): void => {
      const editor = editorRef.value;
      if (!editor?.surface) return;
      // The flushing read FIRST: a pass still parked on the scheduler's timer would
      // otherwise publish mid-drag and fail the commit's staleness check for nothing, so
      // the session is stamped against the flushed layout. Preconditions are captured
      // after it, so a flush that lands buffered input cannot stamp a selection the
      // flush is about to move.
      const scope = editor.surface.activeScope();
      if (scope.kind === 'frame' && !editor.surface.selectDrawing(active.id, scope.hostParagraphId))
        return;
      const layout = editor.surface.layout();
      const pre = captureImageMutationPreconditions(editor);
      if (!pre) return;
      pointerStartRef.value = { x: clientX, y: clientY, dragged: false };
      captureTargetRef.value = captureTarget;
      (captureTarget as HTMLElement & { _lastPointerId?: number })._lastPointerId = pointerId;
      try {
        captureTarget.setPointerCapture(pointerId);
      } catch {
        // Capture is best-effort.
      }
      preview.value = {
        session: Object.freeze({
          drawingNodeId: active.id,
          startBounds: Object.freeze({
            x: active.x,
            y: active.y,
            width: active.width,
            height: active.height,
          }),
          startWidthEmu: active.widthEmu,
          startHeightEmu: active.heightEmu,
          startPosition: active.position,
          anchorFrameOrigin: active.anchorFrameOrigin,
          transform: active.transform,
          ...(active.turnedFrame ? { turnedFrame: true as const } : {}),
          mode,
          handle,
          preconditions: pre,
          layoutRevision: layout.revision,
          packageRevision: editor.surface.session.packageRevision(),
          kind: active.kind,
        }),
        bounds: active,
        accumulatedScrollPt: 0,
      };
      editor.focus();
    };

    const commitSession = (
      session: ImageInteractionSession,
      widthEmu: number,
      heightEmu: number,
      _bounds: {
        readonly x: number;
        readonly y: number;
        readonly width: number;
        readonly height: number;
      },
      position: DrawingPositionInput | null
    ): void => {
      const editor = editorRef.value;
      if (!editor) return;
      if (isStaleImageInteractionCommit(editor, session)) {
        clearPreview();
        return;
      }
      if (session.mode === 'resize') {
        editor.exec({
          type: 'setImageProperties',
          widthEmu,
          heightEmu,
          ...(position?.mode === 'simple'
            ? {
                horizontalEmu: position.horizontalEmu,
                verticalEmu: position.verticalEmu,
              }
            : {}),
          ...(position?.mode === 'frame'
            ? {
                ...(position.horizontalEmu !== undefined
                  ? { horizontalEmu: position.horizontalEmu }
                  : {}),
                ...(position.verticalEmu !== undefined
                  ? { verticalEmu: position.verticalEmu }
                  : {}),
              }
            : {}),
        });
      } else if (session.mode === 'move' && position) {
        editor.exec({ type: 'setImagePosition', ...position });
      }
      clearPreview();
    };

    const onOverlayKeyDown = (event: KeyboardEvent): void => {
      const editor = editorRef.value;
      if (!editor) return;
      const active = previewRef.value?.bounds ?? selectedDrawingOverlayTargetOf(editor.surface);
      if (!active) return;
      if (previewRef.value && event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        clearPreview();
        return;
      }
      // A drag or resize in progress keeps every other key from the document.
      if (previewRef.value) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      // Escape on a shape inside a group selects the group again.
      if (event.key === 'Escape' && leaveGroupMember(editor)) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      // Focus can sit on the overlay, not the text surface, so history keys stop here unless
      // the overlay forwards them. Undo usually reverts the resize or move just made.
      const history = historyShortcutOf(event);
      if (history) {
        event.preventDefault();
        event.stopPropagation();
        editor.exec({ type: history });
        return;
      }
      const step = event.shiftKey ? IMAGE_OVERLAY_NUDGE_SHIFT_PT : IMAGE_OVERLAY_NUDGE_PT;
      if (event.key === 'Delete' || event.key === 'Backspace') {
        event.preventDefault();
        event.stopPropagation();
        // The frame goes with the drawing: the caret it leaves keeps the keyboard, for undo.
        if (editor.exec({ type: 'deleteImage' }).ok) editor.focus();
        return;
      }
      // A caret key leaves an inline picture; typed text goes into a text box, not a picture.
      const outcome = leaveDrawingByOverlayKey(editor, event);
      // A composition continues in the text, which has the keyboard now.
      if (outcome === 'composing') return;
      if (outcome === 'handled') {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      const dx = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0;
      const dy = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0;
      if (event.altKey) {
        if (!active.canResize) return;
        const handle = handleFromDelta(dx, dy);
        const resized = computeImageResizeResult({
          handle,
          startWidthEmu: active.widthEmu,
          startHeightEmu: active.heightEmu,
          startBounds: { x: active.x, y: active.y, width: active.width, height: active.height },
          startPosition: active.position,
          anchorFrameOrigin: active.anchorFrameOrigin,
          deltaXPt: dx,
          deltaYPt: dy,
          transform: active.transform,
          ...(active.turnedFrame ? { turnedFrame: true as const } : {}),
          preserveAspect: resizePreservesAspect(
            handle,
            active.aspectLocked,
            event.shiftKey,
            active.textbox || active.shape
          ),
          kind: active.kind,
        });
        editor.exec({
          type: 'setImageProperties',
          widthEmu: resized.widthEmu,
          heightEmu: resized.heightEmu,
          ...(resized.position?.mode === 'simple'
            ? {
                horizontalEmu: resized.position.horizontalEmu,
                verticalEmu: resized.position.verticalEmu,
              }
            : {}),
          ...(resized.position?.mode === 'frame'
            ? {
                ...(resized.position.horizontalEmu !== undefined
                  ? { horizontalEmu: resized.position.horizontalEmu }
                  : {}),
                ...(resized.position.verticalEmu !== undefined
                  ? { verticalEmu: resized.position.verticalEmu }
                  : {}),
              }
            : {}),
        });
        return;
      }
      if (active.kind !== 'anchored' || !active.canMove || !active.position) return;
      // A wrapping float can show away from its stored offset; the nudge moves what is shown.
      const moved = computeMovedImagePosition(
        shownImagePosition(active.position, active.x, active.anchorFrameOrigin),
        dx,
        dy
      );
      editor.exec({ type: 'setImagePosition', ...moved });
    };

    // Keyed on the drag being active, not on each preview: every pointer move sets a new
    // preview, and the handlers read the current one through `previewRef`.
    watch(
      [() => preview.value !== null, editorRef, () => props.containerRef.value],
      ([dragging, editor, container], _, onCleanup) => {
        if (!dragging || !editor?.surface) return;
        const coordinates = editor.surface.overlayCoordinates();
        const onPointerMove = (event: PointerEvent) => {
          const current = previewRef.value;
          const startPointer = pointerStartRef.value;
          if (!current || !startPointer) return;
          // Until the press is a drag, the picture stays in place and the page does not scroll.
          if (!startPointer.dragged && !pointerDragStarted(startPointer, event)) return;
          startPointer.dragged = true;
          const deltaX = cssPixelsToLayoutPoints(
            event.clientX - startPointer.x,
            coordinates.paintScale
          );
          const deltaY = cssPixelsToLayoutPoints(
            event.clientY - startPointer.y,
            coordinates.paintScale
          );
          if (current.session.mode === 'move') {
            let scrollDelta = 0;
            const scrollPort = scrollPortRef.value;
            const scroller = container?.closest(
              '.docx-editor__scroll-container'
            ) as HTMLElement | null;
            if (scrollPort && scroller) {
              const scrollerRect = scroller.getBoundingClientRect();
              if (event.clientY > scrollerRect.bottom - AUTO_SCROLL_EDGE_PX)
                scrollDelta = AUTO_SCROLL_MAX_PT;
              else if (event.clientY < scrollerRect.top + AUTO_SCROLL_EDGE_PX)
                scrollDelta = -AUTO_SCROLL_MAX_PT;
              if (scrollDelta !== 0) scrollDelta = scrollPort.scrollBy(scrollDelta);
            }
            const accumulatedScrollPt = current.accumulatedScrollPt + scrollDelta;
            preview.value = {
              ...current,
              accumulatedScrollPt,
              bounds: Object.freeze({
                ...current.bounds,
                x: current.session.startBounds.x + deltaX,
                y: current.session.startBounds.y + deltaY + accumulatedScrollPt,
              }),
            };
            return;
          }
          if (!current.session.handle) return;
          const resized = computeImageResizeResult({
            handle: current.session.handle,
            startWidthEmu: current.session.startWidthEmu,
            startHeightEmu: current.session.startHeightEmu,
            startBounds: current.session.startBounds,
            startPosition: current.session.startPosition,
            anchorFrameOrigin: current.session.anchorFrameOrigin,
            deltaXPt: deltaX,
            deltaYPt: deltaY,
            transform: current.session.transform,
            ...(current.session.turnedFrame ? { turnedFrame: true as const } : {}),
            preserveAspect: resizePreservesAspect(
              current.session.handle,
              current.bounds.aspectLocked,
              event.shiftKey,
              current.bounds.textbox || current.bounds.shape
            ),
            kind: current.session.kind,
          });
          preview.value = {
            ...current,
            bounds: Object.freeze({
              ...current.bounds,
              x: resized.previewBounds.x,
              y: resized.previewBounds.y,
              width: resized.previewBounds.width,
              height: resized.previewBounds.height,
              widthEmu: resized.widthEmu,
              heightEmu: resized.heightEmu,
            }),
          };
        };
        const finish = (event: PointerEvent) => {
          const current = previewRef.value;
          if (!current) return;
          if (event.type === 'pointerup') {
            const startPointer = pointerStartRef.value;
            // A click is not a drag, and must not move the picture or add an undo step.
            if (
              !startPointer ||
              !(startPointer.dragged || pointerDragStarted(startPointer, event))
            ) {
              clearPreview();
              return;
            }
            const deltaX = cssPixelsToLayoutPoints(
              event.clientX - startPointer.x,
              coordinates.paintScale
            );
            const deltaY = cssPixelsToLayoutPoints(
              event.clientY - startPointer.y,
              coordinates.paintScale
            );
            // A drag that came back to its start changes nothing.
            if (deltaX === 0 && deltaY === 0 && current.accumulatedScrollPt === 0) {
              clearPreview();
              return;
            }
            const finalized = finalizeImageOverlayInteraction({
              session: current.session,
              deltaXPt: deltaX,
              deltaYPt: deltaY,
              accumulatedScrollPt: current.accumulatedScrollPt,
              aspectLocked: current.bounds.aspectLocked,
              textbox: current.bounds.textbox || current.bounds.shape,
              shiftKey: event.shiftKey,
              anchorFrameOrigin: current.session.anchorFrameOrigin,
            });
            commitSession(
              current.session,
              finalized.widthEmu,
              finalized.heightEmu,
              finalized.previewBounds,
              finalized.position
            );
          } else clearPreview();
        };
        // The drag runs in the window the editor paints in, which a pop-out window can own.
        const win = hostWindowOf(props.containerRef.value);
        win.addEventListener('pointermove', onPointerMove);
        win.addEventListener('pointerup', finish);
        win.addEventListener('pointercancel', finish);
        onCleanup(() => {
          win.removeEventListener('pointermove', onPointerMove);
          win.removeEventListener('pointerup', finish);
          win.removeEventListener('pointercancel', finish);
        });
      },
      { flush: 'post' }
    );

    watch(
      target,
      (nextTarget) => {
        if (!nextTarget || focusRequestedForDrawingRef.value !== nextTarget.id) return;
        focusRequestedForDrawingRef.value = null;
        // The text surface keeps the keyboard for a selected drawing, so an input method
        // composes in the document from the first key. The overlay takes its own keys below.
        editorRef.value?.focus();
      },
      { flush: 'post' }
    );

    // Keys typed with the selection in the pages reach the overlay first, as if it had focus:
    // nudge, resize, and the rest. Keys it does not take go on to the text.
    watch(
      () => props.containerRef.value,
      (container, _, onCleanup) => {
        if (!container) return;
        const onKeyDown = (event: KeyboardEvent): void => {
          const element = isElementNode(event.target) ? event.target : null;
          const editor = editorRef.value;
          // A drag takes the keys while its drawing is still selected; a remote edit can remove it.
          const drag = previewRef.value?.session.drawingNodeId;
          const dragging =
            !!drag && !!editor && selectedDrawingOverlayTargetOf(editor.surface)?.id === drag;
          if (
            element?.closest('.docx-pages') &&
            editor &&
            (dragging || overlayTakesPageKeys(editor))
          ) {
            // Tab moves the keyboard to the selection frame, and from there to its handles.
            const tab = event.key === 'Tab' && !event.shiftKey && !event.altKey && !event.ctrlKey;
            if (tab && !event.metaKey && overlayRef.value) {
              overlayRef.value.focus();
              event.preventDefault();
              event.stopPropagation();
            } else onOverlayKeyDown(event);
          }
        };
        container.addEventListener('keydown', onKeyDown, { capture: true });
        onCleanup(() => container.removeEventListener('keydown', onKeyDown, { capture: true }));
      },
      { immediate: true }
    );

    const active = computed(() => preview.value?.bounds ?? target.value);

    return () => {
      const editor = editorRef.value;
      const current = active.value;
      const portal = props.portalRef.value;
      if (!editor?.surface || !current || !portal) return null;
      const layout = editor.surface.publishedLayout();
      const coordinates = editor.surface.overlayCoordinates();
      const sheetRect = overlayFrameToSheetCssPixels(
        layout,
        {
          pageIndex: current.pageIndex,
          x: current.x,
          y: current.y,
          width: current.width,
          height: current.height,
        },
        coordinates
      );
      // Sheet-space is surface-relative; the overlay's containing block is not the surface.
      // Reading the reactive `origin` re-runs this render when the measured origin moves.
      const rect = {
        left: sheetRect.left + origin.value.left,
        top: sheetRect.top + origin.value.top,
        width: sheetRect.width,
        height: sheetRect.height,
      };
      // A turned shape's frame rings its unturned extent, turned; a drag preview keeps the turn.
      const frame = overlayFrameCssBox(rect, target.value?.turn, coordinates.paintScale);
      const showHandles = current.canResize;
      const showMove = current.kind === 'anchored' && current.canMove;
      const showInlineMove = current.kind === 'inline' && canMoveInlineImage(editor, current.id);
      // A text box frame says why it takes no caret or offers no handles.
      const frameReason = textboxFrameReason(
        current,
        editorRef.value?.surface?.editingMode() ?? 'view'
      );
      const frameLabel = frameReason ? t(frameReason) : undefined;
      return (
        <Teleport to={portal}>
          <div
            ref={(el: unknown) => {
              overlayRef.value =
                isHTMLElementNode(el) && el.localName === 'div' ? (el as HTMLDivElement) : null;
            }}
            class="docx-image-selection-overlay"
            data-drawing-node-id={current.id}
            tabindex={0}
            onKeydown={onOverlayKeyDown}
          >
            <div
              class={`docx-image-selection-overlay__frame${
                showMove || showInlineMove ? ' docx-editor-one-surface__overlay-control' : ''
              }`}
              data-textbox={current.textbox ? 'true' : undefined}
              data-turned={frame.transform ? 'true' : undefined}
              // To pointer and screen reader users alike.
              title={frameLabel}
              aria-description={frameLabel}
              role="group"
              aria-label={t(
                current.shape ? 'imageOverlay.selectionShape' : 'imageOverlay.selection'
              )}
              style={{
                left: `${frame.left}px`,
                top: `${frame.top}px`,
                width: `${frame.width}px`,
                height: `${frame.height}px`,
                transform: frame.transform,
                cursor: showMove || showInlineMove ? 'move' : 'default',
              }}
              // A double press on a chart opens the Chart pane, as Edit chart does.
              onDblclick={(event: MouseEvent) => {
                const instance = editorRef.value;
                if (instance && openChartPaneFor(instance, current.id)) event.preventDefault();
              }}
              onPointerdown={(event: PointerEvent) => {
                // Over text in front of a drawing behind it, the text takes the press.
                const passed = passDrawingFramePress(editor, event);
                if (passed !== 'frame') {
                  // The forwarded press ran the capture listener again; the frame's answer wins.
                  focusRequestedForDrawingRef.value =
                    passed === 'text' ? null : passed.drawingNodeId;
                  return;
                }
                if (showInlineMove && beginInlineImageDrag(editor, event, current.id)) return;
                guardToolbarMousedown(event as unknown as MouseEvent);
                if (!showMove || !current.position) return;
                if (event.button !== 0) return;
                event.preventDefault();
                event.stopPropagation();
                beginSession(
                  'move',
                  null,
                  current,
                  event.clientX,
                  event.clientY,
                  event.currentTarget as HTMLElement,
                  event.pointerId
                );
              }}
            />
            {showHandles
              ? HANDLES.map((handle) => {
                  const pos = handlePosition(handle);
                  return (
                    <button
                      key={handle}
                      type="button"
                      class="docx-image-selection-overlay__handle"
                      aria-label={t(handleLabelKey(handle))}
                      tabindex={0}
                      style={{
                        left: `calc(${rect.left}px + ${rect.width}px * ${parseFloat(pos.x) / 100} - 5px)`,
                        top: `calc(${rect.top}px + ${rect.height}px * ${parseFloat(pos.y) / 100} - 5px)`,
                        cursor: cursorForHandle(handle),
                      }}
                      onPointerdown={(event: PointerEvent) => {
                        guardToolbarMousedown(event as unknown as MouseEvent);
                        if (event.button !== 0) return;
                        event.preventDefault();
                        event.stopPropagation();
                        beginSession(
                          'resize',
                          handle,
                          current,
                          event.clientX,
                          event.clientY,
                          event.currentTarget as HTMLElement,
                          event.pointerId
                        );
                      }}
                    />
                  );
                })
              : null}
          </div>
        </Teleport>
      );
    };
  },
});
