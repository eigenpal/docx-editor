// The delete companion of a table's hover insert control: a "−" beside the "+" that removes
// the row or column the "+" inserts after. A row is a `w:tr` (CT_Row, §17.4.78); a column is a
// `w:gridCol` (CT_TblGridCol, §17.4.16) and the `w:tc` cells (CT_Tc, §17.4.65) that cover it.
// The "−" uses the same delete plan as the `deleteRow` and `deleteColumn` commands.
//
// It lives and dies with the insert control. The interaction layer paints it with the "+",
// keeps it while either of the two holds focus or the pointer, and removes it with the "+".

import { tableChromeIconPaths } from './table-chrome.ts';
import type {
  SurfaceTableInteractionHost,
  SurfaceTableInteractionInput,
} from './surface-table-interaction.ts';
import { tableHoverPlan, type TableInsertHit as InsertHit } from './surface-table-hover-plans.ts';
import { markTableChromeControl } from './surface-table-chrome-refusal.ts';
import type { TableCommandPlan } from './table-command-plan.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';
/** The gap between the "−" and the "+", in CSS pixels: the 16 px control and 2 px of air. */
const PAIR_OFFSET_PX = 18;

export interface TableDeleteControl {
  /**
   * Paint the "−" for `hit`, beside a "+" whose CSS top-left is `insertAt`. A "−" the engine
   * would refuse for `input` shows as unavailable, with the reason, once the pointer or the
   * focus reaches it.
   */
  paint(
    hit: InsertHit,
    insertAt: { readonly left: number; readonly top: number },
    input: SurfaceTableInteractionInput
  ): void;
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
  /** Apply the plan, and explain a refusal to the reader. */
  apply(plan: TableCommandPlan): unknown;
  /** An engine refusal reason in the reader's language. */
  explain(reason: string): string;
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
    created.addEventListener('pointerenter', () => {
      deps.onPointerOver(true);
      mark(created, host.read());
    });
    created.addEventListener('focus', () => mark(created, host.read()));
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

  /** Show the "−" as unavailable, with the reason, when the engine would refuse its plan. */
  function mark(control: HTMLButtonElement, input: SurfaceTableInteractionInput): void {
    markTableChromeControl(
      control,
      target ? tableHoverPlan(host.session(), input, target, 'delete') : null,
      deps.explain
    );
  }

  function commit(hit: InsertHit, input: SurfaceTableInteractionInput): void {
    const plan = tableHoverPlan(host.session(), input, hit, 'delete');
    if (plan) deps.apply(plan);
  }

  return {
    paint(hit, insertAt, input) {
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
      // The plan is read when the pointer or the focus reaches the "−", as for the "+".
      if (layer.ownerDocument.activeElement === button || button.matches(':hover')) {
        mark(button, input);
      } else {
        markTableChromeControl(button, null, deps.explain);
      }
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
