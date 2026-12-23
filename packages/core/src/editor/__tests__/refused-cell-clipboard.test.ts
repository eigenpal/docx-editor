// A refused copy or cut keeps the selected cells (w:tc, CT_Tc, ECMA-376 Part 1 §17.4.65), as it
// keeps the document. The next command then acts on the cells that the reader still sees.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import type { EditorCollaborationSession } from '../../collaboration/index.ts';
import type { CellSelection } from '../../layout/semantic-cell-selection.ts';
import { chartexDocx, classicBarChartSpace } from '../../store/__tests__/chartex-fixture.ts';
import { CHART_CLIPBOARD_REASON } from '../clipboard-object-selection.ts';
import { createDocxEditor } from '../docx-editor.ts';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';
import { stubCollaborationSession } from './collaboration-test-module.ts';
import { docx, selectCellRectangle } from './paginated-surface-fixtures.ts';

const cleanup: (() => void)[] = [];
/** What reached the clipboard outside an event. The system clipboard is not used. */
let written: string[] = [];
beforeEach(() => {
  written = [];
  const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  const writeText = (text: string) => {
    written.push(text);
    return Promise.resolve();
  };
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  cleanup.push(() => {
    if (original) Object.defineProperty(navigator, 'clipboard', original);
    else Reflect.deleteProperty(navigator, 'clipboard');
  });
});
afterEach(() => {
  for (const run of cleanup.splice(0).reverse()) run();
});

const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
const p = (content: string) => `<w:p>${content}</w:p>`;
const tc = (content: string) =>
  `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${content}</w:tc>`;
const PLAIN = p(run('A1'));
/** An embedded object (w:object, CT_Object, §17.3.3.19). Its parts cannot travel in a copy. */
const OBJECT = p(
  run('Object') +
    '<w:r><w:object w:dxaOrig="2000" w:dyaOrig="570"><v:shape xmlns:v="urn:schemas-microsoft-com:vml" ' +
    'id="s1" type="#_x0000_t75" style="width:20pt;height:10pt"/></w:object></w:r>'
);
/** A control whose content cannot change (w:lock, CT_Lock, §17.5.2.23). A copy can hold it. */
const LOCKED =
  '<w:sdt><w:sdtPr><w:id w:val="7"/><w:lock w:val="sdtContentLocked"/></w:sdtPr>' +
  `<w:sdtContent>${p(run('Locked'))}</w:sdtContent></w:sdt>${p(run('Free'))}`;

/** `Before`, a table of two rows and three columns with `cell` first, and `After`. */
function bodyWith(cell: string): string {
  const row = (first: string, name: string) =>
    `<w:tr>${tc(first)}${tc(p(run(`B${name}`)))}${tc(p(run(`C${name}`)))}</w:tr>`;
  return (
    `${p(run('Before'))}<w:tbl><w:tblGrid>${'<w:gridCol w:w="2000"/>'.repeat(3)}</w:tblGrid>` +
    `${row(cell, '1')}${row(p(run('A2')), '2')}</w:tbl>${p(run('After'))}`
  );
}

interface MountOptions {
  readonly gate?: EditorCollaborationSession['gateOperations'];
  readonly onRejection?: (reason: string) => void;
}
function mount(cell: string, { gate, onRejection }: MountOptions = {}) {
  const container = document.createElement('div');
  document.body.append(container);
  const states: (CellSelection | null)[] = [];
  const shared: unknown[] = [];
  const mounted = mountPaginatedSurface(container, docx(bodyWith(cell)), {
    scale: 1,
    onChange: (state) => states.push(state.cellSelection),
    onRejection,
    ...(gate
      ? {
          collaborationModel: {
            session: stubCollaborationSession({
              gateOperations: gate,
              setLocalSelection: (next) => shared.push(next?.kind),
            }),
          },
        }
      : {}),
  });
  if (!mounted.ok) throw new Error(mounted.reason);
  const { surface } = mounted;
  cleanup.push(() => {
    surface.destroy();
    container.remove();
  });
  const pages = container.querySelector<HTMLElement>('.docx-pages')!;
  const highlights = () => container.querySelectorAll('.docx-cell-selection-rect').length;
  return { surface, states, shared, pages, highlights };
}

/** Send a clipboard event that holds its own data. The system clipboard is not used. */
function transfer(pages: HTMLElement, type: 'copy' | 'cut'): ReadonlyMap<string, string> {
  const data = new Map<string, string>();
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', {
    value: { setData: (kind: string, value: string) => data.set(kind, value) },
  });
  pages.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  return data;
}

const documentXml = (surface: PaginatedSurface) =>
  strFromU8(unzipSync(new Uint8Array(surface.session.save()))['word/document.xml']!);
const content = (surface: PaginatedSurface) => ({
  revision: surface.session.packageRevision(),
  undo: surface.session.canUndo(),
  redo: surface.session.canRedo(),
  selection: surface.state().selection,
  cells: surface.state().cellSelection,
  xml: documentXml(surface),
});
const select = (surface: PaginatedSurface, row: number, column: number) =>
  selectCellRectangle(surface, { row: 0, column: 0 }, { row, column });

describe('a copy or cut of content that cannot travel', () => {
  // Two of three cells, and a whole row, which a cut removes from the table.
  for (const column of [1, 2])
    for (const type of ['copy', 'cut'] as const)
      test(`a refused ${type} of ${column + 1} cells with an object keeps the cells`, () => {
        const { surface, states, pages, highlights } = mount(OBJECT);
        select(surface, 0, column);
        const before = content(surface);
        const shown = highlights();
        expect(before.cells?.cellIds).toHaveLength(column + 1);
        expect(shown).toBe(column + 1);
        states.length = 0;
        expect(transfer(pages, type).size).toBe(0);
        expect(surface.state().lastRejection).toBe('unsupported-content');
        expect(content(surface)).toEqual(before);
        expect(highlights()).toBe(shown);
        // No state report shows the selection go and come back.
        expect(states.filter((cells) => cells === null)).toEqual([]);
        expect(states.length).toBeGreaterThan(0);

        // The next command acts on the cells, and one undo step restores them.
        surface.deleteSelection();
        expect(documentXml(surface)).not.toContain('Object');
        expect(documentXml(surface)).not.toContain('B1');
        surface.undo();
        expect(documentXml(surface)).toBe(before.xml);
      });

  for (const type of ['copy', 'cut'] as const)
    test(`the ${type} command keeps the cells and names the reason`, () => {
      for (const [bytes, reason] of [
        [docx(bodyWith(OBJECT)), 'unsupported-content'],
        [chartInTable(), CHART_CLIPBOARD_REASON],
      ] as const) {
        const editor = createDocxEditor({
          container: document.createElement('div'),
          document: bytes,
        });
        cleanup.push(() => editor.destroy());
        const surface = editor.surface!;
        select(surface, 0, 1);
        const before = content(surface);
        expect(before.cells?.cellIds).toHaveLength(2);
        expect(editor.exec({ type })).toEqual({ ok: false, code: 'unsupported', reason });
        expect(editor.snapshot().lastRejection).toBe(reason);
        expect(content(surface)).toEqual(before);
      }
      expect(written).toEqual([]);
    });

  test('a refused copy of text in one cell keeps the text selection', () => {
    const { surface, pages } = mount(OBJECT);
    const paragraphId = surface.session.paragraphIds()[1]!;
    surface.setSelection({
      anchor: { paragraphId, offset: 0 },
      head: { paragraphId, offset: 'Object'.length + 1 },
    });
    const before = content(surface);
    expect(before.cells).toBeNull();
    expect(transfer(pages, 'copy').size).toBe(0);
    expect(content(surface)).toEqual(before);
  });

  test('a refused cut writes no clipboard data later, also after the editor closes', async () => {
    const { surface, pages } = mount(OBJECT);
    select(surface, 0, 1);
    const data = transfer(pages, 'cut');
    surface.destroy();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(data.size).toBe(0);
    expect(written).toEqual([]);
  });
});

describe('a cut whose removal is refused', () => {
  test('locked content keeps the cells', () => {
    const { surface, states, pages } = mount(LOCKED);
    select(surface, 0, 1);
    const before = content(surface);
    states.length = 0;
    transfer(pages, 'cut');
    expect(surface.state().lastRejection).toBe('this content is locked');
    expect(content(surface)).toEqual(before);
    expect(states.filter((cells) => cells === null)).toEqual([]);
  });

  // A cut of whole rows (w:tr, CT_Row, §17.4.78) removes the rows, and of every row the table.
  for (const [name, row, column] of [
    ['two cells', 0, 1],
    ['a whole row', 0, 2],
    ['every row', 1, 2],
  ] as const)
    test(`the collaboration gate keeps ${name}, and the next cut takes them`, () => {
      let open = false;
      const { surface, states, shared, pages, highlights } = mount(PLAIN, {
        gate: () => (open ? null : 'collaboration-session-not-ready'),
      });
      select(surface, row, column);
      const before = content(surface);
      const shown = highlights();
      const whole = column === 2;
      expect(shown).toBe((row + 1) * (column + 1));
      states.length = 0;
      shared.length = 0;

      const data = transfer(pages, 'cut');
      expect(surface.state().lastRejection).toBe('collaboration-session-not-ready');
      expect(content(surface)).toEqual(before);
      expect(highlights()).toBe(shown);
      expect(states.filter((cells) => cells === null)).toEqual([]);
      // The other participants never see fewer cells.
      expect(shared.filter((kind) => kind !== 'cells')).toEqual([]);
      if (whole) expect(data.size).toBe(0);

      open = true;
      expect(transfer(pages, 'cut').get('text/plain')).toContain('A1\tB1');
      expect(surface.state().cellSelection).toBeNull();
      expect(highlights()).toBe(0);
      expect(documentXml(surface)).not.toContain('A1');
      expect(documentXml(surface).includes('C1')).toBe(!whole);
    });
});

describe('a listener that hears the refusal', () => {
  const REFUSE = () => 'collaboration-session-not-ready' as const;
  for (const [name, cell, column, type, gate] of [
    ['copy', OBJECT, 1, 'copy', undefined],
    ['cut of two cells', LOCKED, 1, 'cut', undefined],
    ['cut of a whole row', PLAIN, 2, 'cut', REFUSE],
  ] as const) {
    test(`a refused ${name} shows it the selected cells`, () => {
      const heard: (readonly string[] | undefined)[] = [];
      const { surface, pages } = mount(cell, {
        gate,
        onRejection: () => heard.push(surface.state().cellSelection?.cellIds),
      });
      select(surface, 0, column);
      const { cellIds } = surface.state().cellSelection!;
      transfer(pages, type);
      expect(heard).toEqual([cellIds]);
    });

    for (const next of ['text', 'other cells'] as const)
      test(`a refused ${name} keeps the ${next} it selects`, () => {
        let chosen: ReturnType<PaginatedSurface['state']> | undefined;
        const { surface, pages } = mount(cell, {
          gate,
          onRejection: () => {
            if (next === 'other cells') {
              selectCellRectangle(surface, { row: 1, column: 1 }, { row: 1, column: 2 });
            } else {
              const at = { paragraphId: surface.session.paragraphIds()[0]!, offset: 2 };
              surface.setSelection({ anchor: at, head: at });
            }
            chosen = surface.state();
          },
        });
        select(surface, 0, column);
        transfer(pages, type);
        expect(chosen).toBeDefined();
        expect(surface.state().selection).toEqual(chosen!.selection);
        expect(surface.state().cellSelection).toEqual(chosen!.cellSelection);
      });
  }

  test('a selection made while the gate decides stays', () => {
    const { surface, pages } = mount(PLAIN, {
      gate: () => {
        const at = { paragraphId: surface.session.paragraphIds()[0]!, offset: 2 };
        surface.setSelection({ anchor: at, head: at });
        return 'collaboration-session-not-ready';
      },
    });
    select(surface, 0, 2);
    transfer(pages, 'cut');
    expect(surface.state().selection.head.offset).toBe(2);
    expect(surface.state().cellSelection).toBeNull();
  });
});

describe('a cut that lands', () => {
  for (const column of [1, 2]) {
    const text = ['A1', 'B1', 'C1'].slice(0, column + 1).join('\t');
    test(`still ends the selection of ${column + 1} cells`, () => {
      const { surface, pages } = mount(PLAIN);
      select(surface, 0, column);
      const xml = documentXml(surface);
      expect(transfer(pages, 'cut').get('text/plain')).toBe(text);
      expect(surface.state().cellSelection).toBeNull();
      expect(documentXml(surface)).not.toContain('A1');
      surface.undo();
      expect(documentXml(surface)).toBe(xml);
    });

    test(`from the command also ends the selection of ${column + 1} cells`, () => {
      const editor = createDocxEditor({
        container: document.createElement('div'),
        document: docx(bodyWith(PLAIN)),
      });
      cleanup.push(() => editor.destroy());
      const surface = editor.surface!;
      select(surface, 0, column);
      const xml = documentXml(surface);
      expect(editor.exec({ type: 'copy' })).toEqual({ ok: true, changed: false });
      expect(surface.state().cellSelection?.cellIds).toHaveLength(column + 1);
      expect(editor.exec({ type: 'cut' })).toEqual({ ok: true, changed: true });
      expect(written).toEqual([text, text]);
      expect(surface.state().cellSelection).toBeNull();
      expect(documentXml(surface)).not.toContain('A1');
      editor.exec({ type: 'undo' });
      expect(documentXml(surface)).toBe(xml);
    });
  }
});

/** A table whose first cell holds a chart (c:chart, CT_RelId, §21.2.2.26). */
function chartInTable(): Uint8Array {
  const files = unzipSync(chartexDocx(classicBarChartSpace(), { classic: true }));
  const xml = strFromU8(files['word/document.xml']!);
  const start = xml.indexOf('<w:p>');
  const end = xml.indexOf('</w:p>', start) + '</w:p>'.length;
  const chart = xml.slice(start, end).replace('<w:p>', `<w:p>${run('Chart')}`);
  files['word/document.xml'] = strToU8(xml.slice(0, start) + bodyWith(chart) + xml.slice(end));
  return zipSync(files);
}
