// The delete companion of a table's hover insert control: a "−" beside the "+" that removes
// the row or column the "+" inserts after. A row is a `w:tr` (CT_Row, §17.4.78); a column is a
// `w:gridCol` (CT_TblGridCol, §17.4.16) and the `w:tc` cells (CT_Tc, §17.4.65) that cover it.
// The "−" uses the same delete plan as the `deleteRow` and `deleteColumn` commands.
//
// It lives and dies with the insert control. The interaction layer paints it with the "+",
// keeps it while either of the two holds focus or the pointer, and removes it with the "+".

import type { SemanticLayout } from '@docx-editor.dev/core/layout';
import type { TableInteractionHit } from '../layout/semantic-table-interaction.ts';
import {
  findTableOccurrence,
  tableColumnOccurrenceTargetFrom,
  tableRowOccurrenceTargetFrom,
} from '../layout/table-interaction-targets.ts';
import { partOfTableIn } from './surface-table-story.ts';
import { planTableCommand } from './table-command-plan.ts';
import { tableChromeIconPaths } from './table-chrome.ts';
import type {
  SurfaceTableInteractionHost,
  SurfaceTableInteractionInput,
} from './surface-table-interaction.ts';

type InsertHit = Extract<TableInteractionHit, { kind: 'insertRow' | 'insertColumn' }>;

const SVG_NS = 'http://www.w3.org/2000/svg';
/** The gap between the "−" and the "+", in CSS pixels: the 16 px control and 2 px of air. */
const PAIR_OFFSET_PX = 18;

export interface TableDeleteControl {
  /** Paint the "−" for `hit`, beside a "+" whose CSS top-left is `insertAt`. */
  paint(hit: InsertHit, insertAt: { readonly left: number; readonly top: number }): void;
  /** Take the "−" off the layer. */
  remove(): void;
  /** Whether `node` is the "−" or inside it. */
  owns(node: Node | null): boolean;
  /** Whether the "−" holds keyboard focus. */
  focused(): boolean;
}

export function createTableDeleteControl(deps: {
  readonly layer: HTMLElement;
  readonly host: SurfaceTableInteractionHost;
  /** The pointer reached or left the control: the pair stays while it is over either. */
  onPointerOver(over: boolean): void;
  /** The control lost focus: the pair may now hide. */
  onBlur(): void;
}): TableDeleteControl {
  const { layer, host } = deps;
  let button: HTMLButtonElement | null = null;
  let target: InsertHit | null = null;

  const guard = (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
  };

  function create(): HTMLButtonElement {
    const created = layer.ownerDocument.createElement('button');
    created.type = 'button';
    created.style.position = 'absolute';
    created.style.pointerEvents = 'auto';
    const svg = layer.ownerDocument.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 -960 960 960');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    for (const data of tableChromeIconPaths('remove')) {
      const path = layer.ownerDocument.createElementNS(SVG_NS, 'path');
      path.setAttribute('d', data);
      svg.append(path);
    }
    created.append(svg);
    created.addEventListener('pointerenter', () => deps.onPointerOver(true));
    created.addEventListener('pointerleave', () => deps.onPointerOver(false));
    created.addEventListener('pointerdown', guard);
    created.addEventListener('mousedown', guard);
    // `click` also fires for Enter and Space, so the keyboard reaches the same commit.
    created.addEventListener('click', (event) => {
      guard(event);
      if (target) commit(target, host.read());
    });
    created.addEventListener('blur', () => deps.onBlur());
    return created;
  }

  function commit(hit: InsertHit, input: SurfaceTableInteractionInput): void {
    const command = deleteCommand(input.layout, hit);
    if (!command) return;
    const plan = planTableCommand({
      command,
      part: partOfTableIn(host.session(), hit.tableId),
      layout: input.layout,
      storeRevision: input.storeRevision,
      selection: input.selection,
      cellSelection: input.cellSelection,
      themeColors: input.themeColors,
      editable: input.editingMode !== 'view',
      viewing: input.editingMode === 'view',
    });
    host.applyTableCommandPlan(plan);
  }

  return {
    paint(hit, insertAt) {
      button ??= create();
      target = hit;
      button.dataset.tableId = hit.tableId;
      if (hit.kind === 'insertRow') {
        button.className = 'docx-table-delete-row';
        button.dataset.rowId = hit.rowId;
        delete button.dataset.gridColumnId;
        button.setAttribute('aria-label', host.label('table.deleteRow'));
        button.style.left = `${insertAt.left - PAIR_OFFSET_PX}px`;
        button.style.top = `${insertAt.top}px`;
      } else {
        button.className = 'docx-table-delete-column';
        button.dataset.gridColumnId = hit.gridColumnId;
        delete button.dataset.rowId;
        button.setAttribute('aria-label', host.label('table.deleteColumn'));
        button.style.left = `${insertAt.left}px`;
        button.style.top = `${insertAt.top - PAIR_OFFSET_PX}px`;
      }
      button.title = button.getAttribute('aria-label') ?? '';
      if (!layer.contains(button)) layer.append(button);
    },
    remove() {
      button?.remove();
      target = null;
    },
    owns: (node) => node !== null && button !== null && button.contains(node),
    focused: () => button !== null && layer.ownerDocument.activeElement === button,
  };
}

/** The delete command for the row or column a hover insert control names. */
function deleteCommand(
  layout: SemanticLayout,
  hit: InsertHit
): Extract<
  import('../contracts/editor.ts').EditorCommand,
  { type: 'deleteRow' | 'deleteColumn' }
> | null {
  const ref = findTableOccurrence(layout, hit.tableId, hit.rowId, hit.isHeaderRepeat);
  if (!ref) return null;
  if (hit.kind === 'insertRow') {
    return { type: 'deleteRow', target: tableRowOccurrenceTargetFrom(hit.sourceRevision, ref) };
  }
  const cell = ref.row.cells.find((candidate) => candidate.gridColumnId === hit.gridColumnId);
  const target = cell ? tableColumnOccurrenceTargetFrom(hit.sourceRevision, ref, cell) : null;
  return target ? { type: 'deleteColumn', target } : null;
}
