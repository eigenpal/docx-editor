// The surface half of the chart clipboard (`chart-clipboard.ts`): the copy of the one selected
// chart, and the paste of a copied chart at the selection as ONE commit. A paste replaces a
// range selection in the same undo unit, then selects the new chart.
//
// The paste follows the chart insert's rules: viewing refuses it, and so does suggesting,
// because this lane has no tracked form. When the copy is no longer in memory, or the paste is a
// suggestion, the fragment that the clipboard holds beside the token pastes instead.

import type { TreeApplyResult } from '@docx-editor.dev/core/binding';
import type { TreeDocOp } from '@docx-editor.dev/core/store';
import {
  CHART_CLIPBOARD_STALE_REASON,
  chartClipboardFlavours,
  chartClipboardToken,
  chartCopyFor,
  chartCopySourceOf,
} from './chart-clipboard.ts';
import { CHART_SUGGESTING_REFUSAL, CHART_VIEWING_REFUSAL } from './surface-chart-ops.ts';
import { buildCopyFlavours, type CopyFlavours } from './clipboard-copy-payload.ts';
import { fragmentFromHtml } from './clipboard-fragment-codec.ts';
import { findNode } from '../store/package/ooxml-edit.ts';
import { withDrawing } from '../store/store/clipboard-standalone-drawing.ts';
import {
  drawingCoverage,
  KEPT_IN_PAGE_ATTRIBUTE,
  isDrawingOfAnotherPage,
  DRAWING_CLIPBOARD_SIZE_REASON,
} from './surface-drawing-clipboard.ts';
import { collapsedAt, type RangeDeletionPlan } from './surface-selection-ops.ts';
import type { SurfaceClipboardDeps } from './surface-clipboard-ops.ts';

const refusal = (reason: string): TreeApplyResult =>
  ({ committed: false, rejected: true, opCount: 0, reason }) as TreeApplyResult;

/** The flavours of the one selected chart, or null when the selection is not one chart. */
export function chartCopyFlavours(deps: SurfaceClipboardDeps): CopyFlavours | null {
  if (deps.cellSelection()) return null;
  const { from, to } = deps.orderedRange();
  if (from.paragraphId !== to.paragraphId || from.offset !== to.offset) return null;
  const drawing = deps.selectedDrawing?.();
  if (!drawing) return null;
  const source = chartCopySourceOf(
    deps.session.currentPackage(),
    drawing.ownerPartName,
    drawing.drawingNodeId
  );
  if (!source) return null;
  // The clipboard also holds the chart as a fragment, for a paste where the page's own copy
  // cannot answer: another tab, a suggestion, or after a newer copy.
  const part = source.pkg.parts.get(drawing.ownerPartName);
  const held = part && findNode(part, drawing.drawingNodeId);
  const isolated =
    held &&
    held.kind !== 'textValue' &&
    withDrawing(source.pkg, part.name, drawing.drawingNodeId, held);
  const pkg = isolated || source.pkg;
  // c:chart (CT_RelId, ECMA-376 Part 1 §21.2.2.26) needs its full
  // fragment when filling cells, even if the workbook stays in this tab.
  const flavours = buildCopyFlavours({
    text: '',
    cellRectangle: false,
    coverage: drawingCoverage(pkg, drawing),
    pkg,
    keepOversized: true,
    interopHtml: () => '',
  });
  const fragment = flavours.oversized
    ? (flavours.html?.replace(/^<div /, `<div ${KEPT_IN_PAGE_ATTRIBUTE}="1" `) ?? null)
    : flavours.html;
  return {
    ...chartClipboardFlavours(source, fragment),
    chartDrawingNodeId: drawing.drawingNodeId,
    drawingNodeId: drawing.drawingNodeId,
  };
}

/**
 * Paste the copied chart that `html` names: true when it landed, false when it was refused,
 * and null when `html` names no copied chart, so the ordinary paste lanes run.
 */
export function pasteCopiedChart(deps: SurfaceClipboardDeps, html: string | null): boolean | null {
  const token = chartClipboardToken(html);
  if (token === null) return null;
  const needsFragment = deps.inTextBox?.() || deps.cellSelection();
  const source = chartCopyFor(token);
  const mode = deps.editingMode();
  if ((needsFragment || !source || mode === 'suggest') && mode !== 'view') {
    if (isDrawingOfAnotherPage(html)) {
      deps.commit(() => refusal(DRAWING_CLIPBOARD_SIZE_REASON), undefined, {
        refusalKeepsCells: true,
      });
      return false;
    }
    if (fragmentFromHtml(html!)) return null;
  }
  const refused =
    !source || needsFragment
      ? CHART_CLIPBOARD_STALE_REASON
      : mode === 'view'
        ? CHART_VIEWING_REFUSAL
        : mode === 'suggest'
          ? CHART_SUGGESTING_REFUSAL
          : null;
  if (refused || !source) {
    deps.commit(() => refusal(refused ?? CHART_CLIPBOARD_STALE_REASON), undefined, {
      refusalKeepsCells: true,
    });
    return false;
  }
  deps.flushPendingInputAndLayout();
  const plan: RangeDeletionPlan & { readonly outsidePromptId?: string } =
    deps.typingSelectionPlan?.() ?? deps.deleteSelectionPlan();
  const target = plan.replaceAt ?? plan.collapseTo;
  const scope = deps.storyScope();
  let drawingNodeId: string | null = null;
  deps.commit(
    () => {
      const gate = deps.collaborationGate(plan.ops as unknown as TreeDocOp[], scope);
      if (gate) return refusal(gate);
      const actorId = deps.actorId();
      const historyGroup = deps.historyGroup();
      const result = deps.session.charts().duplicate(scope, {
        source,
        paragraphId: target.paragraphId,
        offset: target.offset,
        priorOps: plan.ops as unknown as TreeDocOp[],
        ...(plan.outsidePromptId ? { bias: 'left' as const } : {}),
        ...(actorId ? { actorId } : {}),
        ...(historyGroup !== undefined ? { historyGroup } : {}),
      });
      if (result.ok) drawingNodeId = result.drawingNodeId ?? null;
      return {
        committed: result.ok,
        rejected: !result.ok,
        opCount: result.ok ? 1 : 0,
        ...(result.ok ? {} : { reason: result.detail ?? result.reason }),
      } as unknown as TreeApplyResult;
    },
    () => collapsedAt(target)
  );
  if (drawingNodeId === null) return false;
  deps.selectPastedDrawing?.(drawingNodeId, target.paragraphId);
  return true;
}
