// The Vue twin of the docking predicate in packages/react/test/fit-to-viewport.test.tsx.
// A fit below its cap docks the navigation pane, at the floor too: undocking at the floor
// feeds a larger fit back, and the zoom then alternates on every frame.

import { describe, expect, test } from 'bun:test';
import type { ZoomMode } from '@docx-editor.dev/core/contracts/editor';
import { LOADING_SNAPSHOT } from '@docx-editor.dev/core/editor';
import { selectPaneGeometry } from '../src/editor/navigation/useNavigationPane.ts';

const AUTO: ZoomMode = { type: 'fit', fit: 'pageWidth', minZoom: 0.5, maxZoom: 1 };
const FIXED: ZoomMode = { type: 'fixed' };

function paneDocking(zoom: number, mode: ZoomMode): boolean {
  return selectPaneGeometry({ ...LOADING_SNAPSHOT, zoom, zoomMode: mode }).fitting;
}

describe('the navigation pane under a fit', () => {
  test('a fit at its cap is not docked', () => expect(paneDocking(1, AUTO)).toBe(false));
  test('a fit at its floor is docked', () => expect(paneDocking(0.5, AUTO)).toBe(true));
  test('a fit between its bounds is docked', () => expect(paneDocking(0.79, AUTO)).toBe(true));
  test('a fit with a non-finite cap is uncapped, so it docks above 100%', () =>
    expect(
      paneDocking(1.6, { type: 'fit', fit: 'pageWidth', minZoom: 0.5, maxZoom: Number.NaN })
    ).toBe(true));
  test('a fixed scale is never docked', () => expect(paneDocking(0.79, FIXED)).toBe(false));
});
