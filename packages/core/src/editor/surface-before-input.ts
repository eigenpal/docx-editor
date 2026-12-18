import type { PaginatedSurface } from './paginated-surface-contract.ts';
import type { createInputMethodLane } from './surface-ime-deletion.ts';
import { createBeforeInputHandler, keyMayEdit } from './surface-input.ts';
import type { SurfaceSelectionSync } from './surface-selection-sync-types.ts';

/** Resolve the browser selection before dispatch. Watch for native writes after a refusal. */
export function createSurfaceBeforeInput(
  surface: PaginatedSurface,
  deps: {
    pendingBreak?: (command: import('./surface-format-batch.ts').BreakCommand) => boolean;
    sync: SurfaceSelectionSync;
    inputMethod: ReturnType<typeof createInputMethodLane>;
    insertPlainText(text: string): void;
    around(event: InputEvent, run: () => void): void;
  }
): (event: InputEvent) => void {
  const { sync, inputMethod } = deps;
  const dispatch = createBeforeInputHandler(surface, {
    pendingBreak: deps.pendingBreak,
    isComposing: () => sync.isComposing(),
    insertPlainText: deps.insertPlainText,
    // Restore the selection after a browser substitution and ignore its queued echo.
    onBrowserSelectionFixup: (park) => {
      sync.mirrorToDom();
      if (park) sync.noteBrowserSelectionFixup();
    },
    ...inputMethod.hooks,
  });
  return (event) => {
    if (!sync.adoptBeforeInput(event.inputType)) {
      event.preventDefault();
      // A noncancelable replacement can still change the page. A refusal
      // queues no typing, so there is no later commit to erase that write.
      if (!sync.isComposing()) inputMethod.repair.watch(event, true);
      return;
    }
    deps.around(event, () => dispatch(event));
    if (!sync.isComposing()) inputMethod.repair.watch(event);
  };
}

const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'CapsLock']);

/** Keep the selection for the command after a modifier. Navigation and history
 * do not replace the script-selected w:t (CT_Text, ECMA-376 Part 1 §17.3.3.31).
 */
export function adoptKeySelection(sync: SurfaceSelectionSync, event: KeyboardEvent): boolean {
  if (MODIFIERS.has(event.key)) return true;
  const key = event.key.toLowerCase();
  const shortcut = (event.ctrlKey || event.metaKey) && !event.altKey;
  // The clipboard event has its own check. Consuming its key here would
  // prevent the browser from sending it. Alt+C/V instead runs Format Painter.
  if (shortcut && (key === 'c' || key === 'x' || key === 'v')) return true;
  return sync.adoptBeforeInput(keyMayEdit(event) ? 'keydown' : 'nonEditingKey');
}
