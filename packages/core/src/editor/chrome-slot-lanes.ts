// The chrome slots whose state and press live in their own lanes, asked in one place: charts,
// shapes, the contextual object groups, and the Hyphenation row. `toolbarCommandState` and
// `runToolbarCommand` ask these first; each lane answers null for a slot that is not its own.

import type { Editor, EditorExecOptions, ExecResult } from '../contracts/editor.ts';
import type { ChromeSlotId } from './chrome-controls.ts';
import type { ToolbarCommandState } from './toolbar-commands.ts';
import { chartChromeState, runChartControl } from './chart-chrome.ts';
import { runShapeControl, shapeChromeState } from './shape-chrome.ts';
import { chartSlotIsToggle, objectChromeState, runObjectControl } from './object-chrome-slots.ts';
import {
  HYPHENATION_SLOT,
  hyphenationChromeState,
  runHyphenationControl,
} from './hyphenation-chrome.ts';

/** The state of a lane-owned slot, or null for a slot that no lane owns. */
export function laneChromeState(editor: Editor, id: ChromeSlotId): ToolbarCommandState | null {
  return (
    chartChromeState(editor, id) ??
    shapeChromeState(editor, id) ??
    objectChromeState(editor, id) ??
    hyphenationChromeState(editor, id)
  );
}

/** Press a lane-owned slot, or null for a slot that no lane owns. */
export function runLaneControl(
  editor: Editor,
  id: ChromeSlotId,
  value: unknown,
  options?: EditorExecOptions
): ExecResult | null {
  return (
    runChartControl(editor, id, value) ??
    runShapeControl(editor, id) ??
    runObjectControl(editor, id, value, options) ??
    runHyphenationControl(editor, id, options)
  );
}

/** Whether a lane-owned slot renders as a toggle (`aria-pressed`, a checked menu row). */
export function laneSlotIsToggle(id: ChromeSlotId): boolean {
  return chartSlotIsToggle(id) || id === HYPHENATION_SLOT;
}
