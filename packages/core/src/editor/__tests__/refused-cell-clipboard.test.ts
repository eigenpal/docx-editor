// A refused cut keeps the selected cells (w:tc, CT_Tc, ECMA-376 Part 1 §17.4.65), as it keeps
// the document. A copy never refuses because of what the cells hold. The next command then acts on the cells that the reader still sees.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import type { EditorCollaborationSession } from '../../collaboration/index.ts';
import type { CellSelection } from '../../layout/semantic-cell-selection.ts';
import { chartexDocx, classicBarChartSpace } from '../../store/__tests__/chartex-fixture.ts';
import {
  docBytes,
  NS,
  relationshipsXml,
} from '../../store/__tests__/clipboard-round-trip-fixture.ts';
import { createDocxEditor } from '../docx-editor.ts';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';
import { stubCollaborationSession } from './collaboration-test-module.ts';
import { body, bytesOf, selectFirstDrawing, TEXT_BOX } from './drawing-paste-fixture.ts';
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
/** An embedded object (w:object, CT_Object, §17.3.3.19). It travels in a copy. */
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

describe('a copy or cut of cells with an object or a chart', () => {
  // Two of three cells, and a whole row, which a cut removes from the table.
  for (const column of [1, 2])
    test(`a copy of ${column + 1} cells keeps the cells, and a cut takes them`, () => {
      const { surface, states, pages, highlights } = mount(OBJECT);
      select(surface, 0, column);
      const before = content(surface);
      const shown = highlights();
      expect(shown).toBe(column + 1);
      states.length = 0;
      const copied = transfer(pages, 'copy');
      expect(copied.get('text/plain')).toContain('Object');
      expect(copied.get('text/html')).toContain('data-docx-fragment');
      expect(surface.state().lastRejection).toBeNull();
      expect(content(surface)).toEqual(before);
      expect(highlights()).toBe(shown);
      expect(states.filter((cells) => cells === null)).toEqual([]);

      expect(transfer(pages, 'cut').get('text/html')).toContain('data-docx-fragment');
      expect(surface.state().cellSelection).toBeNull();
      expect(documentXml(surface)).not.toContain('Object');
      expect(documentXml(surface)).not.toContain('B1');
      surface.undo();
      expect(documentXml(surface)).toBe(before.xml);
    });

  test('the copy command keeps the cells and reports no reason', () => {
    for (const bytes of [docx(bodyWith(OBJECT)), chartInTable()]) {
      const editor = createDocxEditor({
        container: document.createElement('div'),
        document: bytes,
      });
      cleanup.push(() => editor.destroy());
      const surface = editor.surface!;
      select(surface, 0, 1);
      const before = content(surface);
      expect(before.cells?.cellIds).toHaveLength(2);
      expect(editor.exec({ type: 'copy' })).toEqual({ ok: true, changed: false });
      expect(editor.snapshot().lastRejection).toBeNull();
      expect(content(surface)).toEqual(before);
    }
    expect(written).toHaveLength(2);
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

test('filling two cells with a chart gives each cell its own chart part', () => {
  const editor = createDocxEditor({
    container: document.createElement('div'),
    document: chartInTable(),
  });
  cleanup.push(() => editor.destroy());
  const surface = editor.surface!;
  select(surface, 0, 0);
  const copy = surface.copyFlavours();
  selectCellRectangle(surface, { row: 1, column: 0 }, { row: 1, column: 1 });
  expect(surface.pasteRich(copy.text, copy.html)).toBe(true);
  const chartParts = () =>
    Object.keys(unzipSync(new Uint8Array(surface.session.save()))).filter((name) =>
      /^word\/charts\/chart[0-9]+\.xml$/.test(name)
    );
  const xml = documentXml(surface);
  expect(xml.match(/<c:chart\b/g)).toHaveLength(3);
  expect(chartParts()).toHaveLength(3);
  surface.undo();
  expect(documentXml(surface).match(/<c:chart\b/g)).toHaveLength(1);
  surface.redo();
  expect(chartParts()).toHaveLength(3);
});

// The chart is in the paragraph itself or in a note that it references.
function cutMarkedChart(kind: 'comment' | 'bookmark' | 'footnote' | 'endnote') {
  const container = document.createElement('div');
  document.body.append(container);
  const chart =
    '<w:r><w:drawing><wp:inline><wp:extent cx="914400" cy="914400"/><wp:docPr id="1" name="Totals"/>' +
    '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart">' +
    '<c:chart r:id="rChart"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>';
  const label =
    kind === 'comment'
      ? '<w:commentRangeStart w:id="4"/>' +
        run('Sales') +
        '<w:commentRangeEnd w:id="4"/><w:r><w:commentReference w:id="4"/></w:r>'
      : '<w:bookmarkStart w:id="4" w:name="Totals"/>' + run('Sales') + '<w:bookmarkEnd w:id="4"/>';
  const field =
    '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> PAGE </w:instrText></w:r>' +
    '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
    run('1') +
    '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
  const dataPart = { 'word/charts/chart1.xml': classicBarChartSpace() };
  const chartType = {
    '/word/charts/chart1.xml': 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml',
  };
  const documentBytes =
    kind === 'footnote' || kind === 'endnote'
      ? docBytes({
          body: p(run('Sales') + field + `<w:r><w:${kind}Reference w:id="4"/></w:r>`),
          rels: [['rNote', kind + 's', kind + 's.xml']],
          files: {
            ...dataPart,
            [`word/${kind}s.xml`]: `<w:${kind}s ${NS}><w:${kind} w:id="4">${p(run('Totals') + chart)}</w:${kind}></w:${kind}s>`,
            [`word/_rels/${kind}s.xml.rels`]: relationshipsXml([
              ['rChart', 'chart', 'charts/chart1.xml'],
            ]),
          },
          types: {
            ...chartType,
            [`/word/${kind}s.xml`]: `application/vnd.openxmlformats-officedocument.wordprocessingml.${kind}s+xml`,
          },
        })
      : docBytes({
          body: p(label + field + chart),
          rels: [
            ['rChart', 'chart', 'charts/chart1.xml'],
            ['rComments', 'comments', 'comments.xml'],
          ],
          files: {
            ...dataPart,
            'word/comments.xml': `<w:comments ${NS}><w:comment w:id="4" w:author="Reviewer">${p(run('Check totals'))}</w:comment></w:comments>`,
          },
          types: {
            ...chartType,
            '/word/comments.xml':
              'application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml',
          },
        });
  const source = createDocxEditor({ container, document: documentBytes });
  cleanup.push(() => {
    source.destroy();
    container.remove();
  });
  expect(source.exec({ type: 'selectAll' }).ok).toBe(true);
  const data = transfer(container.querySelector<HTMLElement>('.docx-pages')!, 'cut');
  expect(data.get('text/html')).toContain('data-docx-fragment');
  expect(documentXml(source.surface!)).not.toContain('<c:chart');
  return { html: data.get('text/html')!, text: data.get('text/plain')! };
}

test('a cut chart with a comment fills two cells without flattening the field or repeating the thread', () => {
  const { text, html } = cutMarkedChart('comment');
  const { surface } = mount(PLAIN);
  select(surface, 0, 1);
  expect(surface.pasteRich(text, html)).toBe(true);
  const xml = documentXml(surface);
  expect(xml.match(/<c:chart\b/g)).toHaveLength(2);
  expect(xml.match(/<w:instrText\b/g)).toHaveLength(2);
  expect(xml.match(/<w:commentReference\b/g)).toHaveLength(1);
  expect(xml.match(/<w:commentRangeStart\b/g)).toHaveLength(1);
  expect(xml.match(/<w:commentRangeEnd\b/g)).toHaveLength(1);
  const saved = unzipSync(new Uint8Array(surface.session.save()));
  expect(strFromU8(saved['word/comments.xml']!).match(/Check totals/g)).toHaveLength(1);
  expect(
    Object.keys(saved).filter((name) => /^word\/charts\/chart[0-9]+\.xml$/.test(name))
  ).toHaveLength(2);
  surface.undo();
  expect(documentXml(surface)).not.toContain('<c:chart');
  surface.redo();
  expect(documentXml(surface).match(/<c:chart\b/g)).toHaveLength(2);
});

test('a cut chart with a bookmark cannot replace selected cells with its text alone', () => {
  const { text, html } = cutMarkedChart('bookmark');
  const { surface } = mount(PLAIN);
  select(surface, 0, 1);
  const before = content(surface);
  expect(surface.pasteRich(text, html)).toBe(false);
  expect(surface.state().lastRejection).toBe('place the caret in the text to paste a drawing');
  expect(content(surface)).toEqual(before);
});

for (const kind of ['footnote', 'endnote'] as const) {
  test(`a chart in a cut ${kind} cannot disappear when pasting into a text box`, () => {
    const { text, html } = cutMarkedChart(kind);
    const editor = createDocxEditor({
      container: document.createElement('div'),
      document: bytesOf(body(TEXT_BOX)),
    });
    cleanup.push(() => editor.destroy());
    const box = selectFirstDrawing(editor);
    const before = documentXml(editor.surface!);
    expect(editor.surface!.pasteRich(text, html)).toBe(false);
    expect(editor.snapshot().image?.id).toBe(box);
    expect(documentXml(editor.surface!)).toBe(before);
  });

  test(`a chart in a cut ${kind} refuses a cell fill but pastes at a caret`, () => {
    const { text, html } = cutMarkedChart(kind);
    const { surface } = mount(PLAIN);
    select(surface, 0, 1);
    const before = content(surface);
    expect(surface.pasteRich(text, html)).toBe(false);
    expect(surface.state().lastRejection).toBe('place the caret in the text to paste a drawing');
    expect(content(surface)).toEqual(before);
    const at = { paragraphId: surface.session.paragraphIds()[0]!, offset: 0 };
    surface.setSelection({ anchor: at, head: at });
    expect(surface.pasteRich(text, html)).toBe(true);
    const files = unzipSync(new Uint8Array(surface.session.save()));
    const xml = strFromU8(files['word/document.xml']!);
    expect(xml).toContain('<w:instrText');
    expect(xml).toContain(`<w:${kind}Reference`);
    expect(strFromU8(files[`word/${kind}s.xml`]!)).toContain('<c:chart');
    expect(
      Object.keys(files).filter((name) => /^word\/charts\/chart[0-9]+\.xml$/.test(name))
    ).toHaveLength(1);
  });
}
