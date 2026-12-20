// Paint reuse for sheets that only moved in the sheet stack.
//
// A new sheet near the start gives every later sheet a new index and top. Their body blocks
// and their w:footnote (CT_FtnEdn, ECMA-376 Part 1 §17.11.10) pieces are the same records.
// Paint keeps those sheets and paints the w:ftr (CT_HdrFtr, §17.10.3) again, because its PAGE
// field (§17.16.5.44) can change. The result must equal a paint from nothing. Facing pages
// (w:mirrorMargins, §17.15.1.57) refuse a move that changes the side of the sheet.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { mountPaginatedSurface } from '../../editor/paginated-surface.ts';
import { reindexAndRestackPages } from '../../layout/page-restacking.ts';
import type { PageRecord, SemanticLayout } from '../../layout/semantic-records.ts';
import { pageMoves } from '../semantic-paint-moved-sheets.ts';
import { movedPageBodies, retainedPaints } from '../semantic-paint-retained.ts';
import { paintSemanticLayout, type PaintOptions } from '../semantic-paint.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG = 'http://schemas.openxmlformats.org/package/2006/relationships';
const MAIN = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

const text = (t: string) => `<w:r><w:t xml:space="preserve">${t}</w:t></w:r>`;

/**
 * About eight sheets with `Page N` in the footer and a long footnote on every fourth w:p.
 * With `first`, the first sheet has its own footer (w:titlePg, CT_OnOff, §17.10.6) with a
 * tracked insertion (w:ins, CT_RunTrackChange, §17.13.5.18).
 */
function document(first: boolean, guarded: boolean, chapters = false): Uint8Array {
  const body: string[] = [];
  const notes: string[] = [];
  for (let i = 0; i < (chapters ? 40 : 90); i++) {
    let p = text(i % 3 === 1 ? `Long clause ${i} `.repeat(12) : `Clause ${i}`);
    if (!chapters && i % 4 === 2) {
      const id = notes.length + 1;
      notes.push(
        `<w:footnote w:id="${id}"><w:p><w:r><w:footnoteRef/></w:r>${text(` note ${id} `.repeat(40))}</w:p></w:footnote>`
      );
      p += `<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteReference w:id="${id}"/></w:r>`;
    }
    // For a real split, fill the first page up to the last line. Each
    // following chapter starts a new page with w:pageBreakBefore (CT_OnOff,
    // ECMA-376 Part 1 §17.3.1.23) in w:pPr (CT_PPr, §17.3.1.26).
    if (chapters && i === 1) body.push('<w:p/>'.repeat(13));
    const props = chapters && i > 0 && i % 10 === 0 ? '<w:pPr><w:pageBreakBefore/></w:pPr>' : '';
    body.push(`<w:p>${props}${p}</w:p>`);
    if (guarded && i === 28) {
      // The NUMPAGES field in w:fldSimple (CT_SimpleField, ECMA-376 Part 1 §17.16.19
      // and §17.16.5.42) needs the count after the edit.
      body.push(
        '<w:p><w:fldSimple w:instr=" NUMPAGES "><w:r><w:t>9</w:t></w:r></w:fldSimple></w:p>'
      );
    }
    if (guarded && i === 58) {
      // A w:sdt (CT_SdtBlock, §17.5.2.29) records the sheet that holds its
      // w:sdtContent (CT_SdtContentBlock, §17.5.2.34).
      body.push(
        '<w:sdt><w:sdtPr><w:alias w:val="Box"/><w:id w:val="5"/></w:sdtPr>' +
          `<w:sdtContent><w:p>${text('In the control')}</w:p></w:sdtContent></w:sdt>`
      );
    }
  }
  return zipSync({
    '[Content_Types].xml': strToU8(
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        `<Override PartName="/word/document.xml" ContentType="${MAIN}.document.main+xml"/>` +
        `<Override PartName="/word/footer1.xml" ContentType="${MAIN}.footer+xml"/>` +
        `<Override PartName="/word/footer2.xml" ContentType="${MAIN}.footer+xml"/>` +
        `<Override PartName="/word/footnotes.xml" ContentType="${MAIN}.footnotes+xml"/></Types>`
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${PKG}"><Relationship Id="rId1" ` +
        `Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${PKG}"><Relationship Id="rIdFtr" Type="${R}/footer" Target="footer1.xml"/>` +
        `<Relationship Id="rIdFtr1" Type="${R}/footer" Target="footer2.xml"/>` +
        `<Relationship Id="rIdFn" Type="${R}/footnotes" Target="footnotes.xml"/></Relationships>`
    ),
    'word/footer1.xml': strToU8(
      `<w:ftr xmlns:w="${W}"><w:p>${text('Page ')}` +
        '<w:fldSimple w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple></w:p></w:ftr>'
    ),
    'word/footer2.xml': strToU8(
      `<w:ftr xmlns:w="${W}"><w:p>${text('First ')}<w:ins w:id="90" w:author="QA" ` +
        `w:date="2026-03-26T11:00:00Z">${text('added')}</w:ins></w:p></w:ftr>`
    ),
    'word/footnotes.xml': strToU8(
      `<w:footnotes xmlns:w="${W}">` +
        '<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>' +
        '<w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>' +
        `${notes.join('')}</w:footnotes>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${body.join('')}<w:sectPr>` +
        '<w:footerReference w:type="default" r:id="rIdFtr"/>' +
        (first ? '<w:footerReference w:type="first" r:id="rIdFtr1"/>' : '') +
        '<w:pgSz w:w="11906" w:h="16838"/>' +
        '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" ' +
        `w:footer="720"/>${first ? '<w:titlePg/>' : ''}</w:sectPr></w:body></w:document>`
    ),
  });
}

function open(first: boolean, guarded = false): SemanticLayout {
  const host = globalThis.document.createElement('div');
  globalThis.document.body.append(host);
  try {
    const mounted = mountPaginatedSurface(host, document(first, guarded), { scale: 1 });
    if (!mounted.ok) throw new Error(mounted.reason);
    try {
      return mounted.surface.layout();
    } finally {
      mounted.surface.destroy();
    }
  } finally {
    host.remove();
  }
}
const opened = open(false);

/** `layout` with `count` new sheets before sheet 1, each holding the first block of sheet 1. */
function inserted(layout: SemanticLayout, count: number): SemanticLayout {
  const first = layout.pages[1]!;
  const added: PageRecord[] = Array.from({ length: count }, () => {
    const { footnotes: _, ...rest } = first;
    return { ...rest, fragments: first.fragments.slice(0, 1) };
  });
  return {
    ...layout,
    pages: reindexAndRestackPages([layout.pages[0]!, ...added, ...layout.pages.slice(1)]),
  };
}

function cold(layout: SemanticLayout, options: PaintOptions): string {
  const container = globalThis.document.createElement('div');
  paintSemanticLayout(container, layout, options);
  return container.innerHTML;
}

const sheets = (container: HTMLElement) => [...container.children] as HTMLElement[];

test('the document has footnotes, continued notes and footers on every sheet', () => {
  expect(opened.pages.length).toBeGreaterThan(5);
  expect(opened.pages.every((page) => page.footer)).toBe(true);
  expect(opened.pages.filter((page) => page.footnotes).length).toBeGreaterThan(4);
  expect(opened.pages.some((page) => page.footnotes?.notes.some((note) => note.continuation))).toBe(
    true
  );
});

test('a new sheet moves each later sheet and keeps its notes', () => {
  const options = { scale: 1 };
  const container = globalThis.document.createElement('div');
  paintSemanticLayout(container, opened, options);
  const before = sheets(container);
  const notes = [...container.querySelectorAll('.docx-note')];

  const grown = inserted(opened, 1);
  paintSemanticLayout(container, grown, options);
  expect(container.innerHTML).toBe(cold(grown, options));
  const after = sheets(container);
  expect(after[0]).toBe(before[0]!);
  for (let i = 1; i < before.length; i++) expect(after[i + 1]).toBe(before[i]!);
  expect(after[2]!.dataset.pageIndex).toBe('2');
  // The note elements stay; only the inserted sheet is new.
  const kept = [...container.querySelectorAll('.docx-note')];
  expect(kept.filter((note) => notes.includes(note)).length).toBe(notes.length);

  // The sheet goes away again: each later sheet moves back up.
  paintSemanticLayout(container, opened, options);
  expect(container.innerHTML).toBe(cold(opened, options));
  expect(sheets(container)).toEqual(before);
});

test('a full paint finds moved sheets in the existing block search', () => {
  const container = globalThis.document.createElement('div');
  paintSemanticLayout(container, opened, { scale: 1 });
  const retained = retainedPaints.get(container)!;
  const next = inserted(opened, 1);
  const visits = next.pages.map(() => 0);
  const pages = new Proxy(next.pages, {
    get(target, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key)) visits[Number(key)]!++;
      return Reflect.get(target, key, receiver);
    },
  });
  const { sheets: moved, bodies } = pageMoves(retained, { pages }, {}, false);
  expect(moved?.claimed.size).toBe(opened.pages.length - 1);
  expect(bodies.incoming.size).toBe(0);
  // One lookup at the old index and one visit to each page for the block search.
  expect(Math.max(...visits)).toBeLessThanOrEqual(2);
  expect(visits.at(-1)).toBe(1);
});

test('facing pages keep a moved sheet only on the same side', () => {
  const options = { scale: 1, facingPages: true };
  const container = globalThis.document.createElement('div');
  paintSemanticLayout(container, opened, options);
  const before = sheets(container);

  const odd = inserted(opened, 1);
  paintSemanticLayout(container, odd, options);
  expect(container.innerHTML).toBe(cold(odd, options));
  expect(sheets(container).filter((sheet) => before.includes(sheet))).toEqual([before[0]!]);

  paintSemanticLayout(container, opened, options);
  const reset = sheets(container);
  const even = inserted(opened, 2);
  paintSemanticLayout(container, even, options);
  expect(container.innerHTML).toBe(cold(even, options));
  for (let i = 1; i < reset.length; i++) expect(sheets(container)[i + 2]).toBe(reset[i]!);
});

test('a moved sheet that shows another footer updates its change bars', () => {
  const layout = open(true);
  const first = layout.pages[0]!;
  expect(first.footer).toBeDefined();
  const options = { scale: 1, changeBars: 'all-markup' as const };
  const container = globalThis.document.createElement('div');
  paintSemanticLayout(container, layout, options);
  const bars = () => container.querySelectorAll('.docx-change-bars').length;
  expect(bars()).toBe(1);

  // Each later sheet moves one place and shows the first footer, with its tracked insertion.
  const grown = inserted(layout, 1);
  const pages = grown.pages.map((page, index) => {
    if (index < 2 || !page.footer) return page;
    const dy = page.box.y - first.box.y;
    const box = { ...first.footer!.box, y: first.footer!.box.y + dy };
    return { ...page, footer: { ...first.footer!, box } };
  });
  const moved = { ...grown, pages };
  const before = sheets(container);
  paintSemanticLayout(container, moved, options);
  expect(sheets(container)[2]).toBe(before[1]!);
  expect(container.innerHTML).toBe(cold(moved, options));
  expect(bars()).toBe(pages.length - 1);
});

// Check the retained element as well as the painted text. A stale page index can
// change a hit test even when the visible text does not move.
test('a control or a body page field keeps a sheet out of the move set', () => {
  const layout = open(false, true);
  const next = inserted(layout, 1);
  const field = layout.pages.findIndex((p) => p.hasBodyPageFields);
  const control = layout.pages.findIndex((p) => p.contentControls?.length);
  expect(field).toBeGreaterThan(0);
  expect(control).toBeGreaterThan(field);
  const container = globalThis.document.createElement('div');
  const options = { scale: 1 };
  paintSemanticLayout(container, layout, options);
  const before = sheets(container);
  paintSemanticLayout(container, next, options);
  expect(container.innerHTML).toBe(cold(next, options));
  const after = sheets(container);
  expect(after[field + 1] === before[field]).toBe(false);
  expect(after[control + 1] === before[control]).toBe(false);
  expect(after[2] === before[1]).toBe(true);
  paintSemanticLayout(container, layout, options);
  expect(container.innerHTML).toBe(cold(layout, options));
});

test('a move reads only visible candidates and refuses changed sheet properties', () => {
  const record = opened.pages[2]!;
  const element = globalThis.document.createElement('div');
  const source = { record, materialized: true, element, content: element };
  const old = {
    pages: new Proxy([source], {
      get(target, key, receiver) {
        if (key !== 'length') throw new Error('read the full previous page list');
        return Reflect.get(target, key, receiver);
      },
    }),
    visible: [source],
  };
  const next = inserted(opened, 1);
  const moved = next.pages[3]!;
  const check = (page: PageRecord) => {
    const pages = new Proxy(next.pages, {
      get(target, key, receiver) {
        if (key === '3') return page;
        if (key !== 'length') throw new Error('read outside the viewport');
        return Reflect.get(target, key, receiver);
      },
    });
    return (
      pageMoves(old, { pages }, { materialize: new Set([3]) }, false).sheets?.claimed.has(source) ??
      false
    );
  };
  expect(check(moved)).toBe(true);
  // The change is smaller than a millionth of a point. It is not a restack.
  expect(
    check({ ...moved, contentBox: { ...moved.contentBox, y: moved.contentBox.y + 1e-8 } })
  ).toBe(false);
  // w:cols with w:sep (CT_Columns, ECMA-376 Part 1 §17.6.4) adds a column rule.
  expect(check({ ...moved, columnSeparators: [{ x: 40, y: 0, width: 1, height: 70 }] })).toBe(
    false
  );
  expect(check({ ...moved, contentBox: { ...moved.contentBox, x: moved.contentBox.x + 1 } })).toBe(
    false
  );
});

test('a changed duplicate cannot give its old sheet to a different target visited first or last', () => {
  const container = globalThis.document.createElement('div');
  paintSemanticLayout(container, opened, { scale: 1, materialize: new Set([2]) });
  const retained = retainedPaints.get(container)!;
  const next = inserted(opened, 1);
  const target = next.pages[3]!;
  // Both pages share the old blocks. Only the first keeps the original column rules.
  const pages = next.pages.slice();
  pages[4] = { ...target, index: 4, columnSeparators: [{ x: 40, y: 0, width: 1, height: 70 }] };
  for (const order of [
    [4, 3],
    [3, 4],
  ]) {
    expect(
      pageMoves(retained, { pages }, { materialize: new Set(order) }, false).sheets?.claimed.size ??
        0
    ).toBe(0);
  }
});

test('a viewport that moves only whole sheets skips the document block index', () => {
  const container = globalThis.document.createElement('div');
  const indices = [1, 2, 3];
  paintSemanticLayout(container, opened, { scale: 1, materialize: new Set(indices) });
  const retained = retainedPaints.get(container)!;
  const next = inserted(opened, 1);
  const materialize = new Set(indices.map((index) => index + 1));
  const moved = pageMoves(retained, next, { materialize }, false).sheets;
  expect(moved?.claimed.size).toBe(indices.length);
  const seen: number[] = [];
  const pages = next.pages.map(
    (page) =>
      new Proxy(page, {
        get(target, key, receiver) {
          if (key === 'fragments') seen.push(page.index);
          return Reflect.get(target, key, receiver);
        },
      })
  );
  const result = movedPageBodies(retained.visible!, pages, materialize, moved);
  expect(result.incoming.size).toBe(0);
  expect(result.remaining.size).toBe(0);
  expect(seen).toEqual([]);

  // A body that moves separately still needs the global uniqueness check.
  const unclaimed = movedPageBodies(retained.visible!, pages, materialize);
  expect(unclaimed.incoming.size).toBeGreaterThan(0);
  expect(new Set(seen).size).toBe(pages.length);
});

test('a split, Undo, and Redo move the same chapter sheets and update each page field', () => {
  const host = globalThis.document.createElement('div');
  globalThis.document.body.append(host);
  try {
    const opened = mountPaginatedSurface(host, document(false, false, true), { scale: 1 });
    if (!opened.ok) throw new Error(opened.reason);
    const { surface } = opened;
    try {
      const root = host.querySelector<HTMLElement>('[data-page-index]')!.parentElement!;
      const chapters = sheets(root).slice(1);
      expect(chapters).toHaveLength(3);
      const check = (count: number) => {
        const after = sheets(root);
        expect(after).toHaveLength(count);
        // Keep the existing elements and check the new indexes and footer
        // text against a separate paint of the same layout.
        for (const [i, sheet] of chapters.entries())
          expect(after[count - chapters.length + i] === sheet).toBe(true);
        const reference = globalThis.document.createElement('div');
        paintSemanticLayout(reference, surface.layout(), { scale: 1 });
        const content = (s: HTMLElement) => [s.dataset.pageIndex, s.style.top, s.textContent];
        expect(after.map(content)).toEqual(sheets(reference).map(content));
        expect(after.map((s) => s.querySelector('[data-docx-hf="footer"]')?.textContent)).toEqual(
          Array.from({ length: count }, (_, i) => 'Page ' + (i + 1))
        );
      };
      const point = { paragraphId: surface.session.paragraphIds()[0]!, offset: 2 };
      surface.setSelection({ anchor: point, head: point });
      surface.splitParagraph();
      check(5);
      surface.undo();
      check(4);
      surface.redo();
      check(5);
    } finally {
      surface.destroy();
    }
  } finally {
    host.remove();
  }
});
