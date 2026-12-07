// Moving and copying selected text with a drag (`surface-text-move.ts`).

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import type { PaginatedSurface } from '../paginated-surface.ts';
import type { ScaleMutableSurface } from '../paginated-surface-contract.ts';
import {
  carryDrop,
  leftoverMark,
  moveSelectedText,
  planMove,
  TEXT_DRAG_BODY_ONLY_REASON,
  TEXT_DRAG_OTHER_STORY_REASON,
} from '../surface-text-move.ts';
import { mountPaginatedSurface } from '../paginated-surface.ts';
import { docx, mount, paragraph } from './paginated-surface-fixtures.ts';
import { createDocxEditor } from '../docx-editor.ts';
import { HEADER_R_ID, storyParityDocx } from './story-parity-fixture.ts';

const mounted: HTMLElement[] = [];
afterEach(() => {
  for (const container of mounted.splice(0)) container.remove();
  document.getSelection()?.removeAllRanges();
});

function open(body: string, suggest = false): PaginatedSurface {
  if (!suggest) {
    const { surface, container } = mount(body);
    mounted.push(container);
    return surface;
  }
  const container = document.createElement('div');
  const result = mountPaginatedSurface(container, docx(body), {
    scale: 1,
    author: 'Reviewer',
    editingMode: 'suggest',
  });
  if (!result.ok) throw new Error(result.reason);
  mounted.push(container);
  return result.surface;
}

const bold = (text: string) =>
  `<w:p><w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const cellTable = (a: string, b: string) =>
  '<w:tbl><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid><w:tr>' +
  `<w:tc>${paragraph(a)}</w:tc><w:tc>${paragraph(b)}</w:tc></w:tr></w:tbl>`;
const point = (surface: PaginatedSurface, index: number, offset: number) => ({
  paragraphId: surface.session.paragraphIdsIn(surface.storyScope())[index]!,
  offset,
});

const host = (surface: PaginatedSurface) => ({
  surface,
  paragraphOrder: () => surface.session.paragraphIdsIn(surface.storyScope()),
  copy: () => surface.copyFlavours(),
});

/** The surface without its single-write lane, so a drop takes the cut and paste lanes. */
function throughLanes(surface: PaginatedSurface): PaginatedSurface {
  (surface as Partial<ScaleMutableSurface>).moveFragment = undefined;
  return surface;
}

function bodyXml(surface: PaginatedSurface): string {
  return serializeOoxmlPart(surface.session.part());
}

function select(surface: PaginatedSurface, p1: number, o1: number, p2: number, o2: number) {
  const ids = surface.session.paragraphIdsIn(surface.storyScope());
  surface.setSelection({
    anchor: { paragraphId: ids[p1]!, offset: o1 },
    head: { paragraphId: ids[p2]!, offset: o2 },
  });
}

describe('moveSelectedText', () => {
  test('moves a word later in its paragraph as one undo step', () => {
    const surface = open(paragraph('alpha beta gamma'));
    select(surface, 0, 0, 0, 6);
    const id = surface.session.paragraphIds()[0]!;
    const result = moveSelectedText(host(surface), { paragraphId: id, offset: 16 }, false);
    expect(result).toEqual({ ok: true, outcome: 'moved' });
    expect(bodyXml(surface)).toContain('beta gamma');
    expect(surface.selectedText()).toBe('alpha ');
    surface.undo();
    expect(bodyXml(surface)).toContain('alpha beta gamma');
    // Undo puts back the selection that was dragged.
    expect(surface.selectedText()).toBe('alpha ');
  });

  test('moves a word earlier, and redo moves it again', () => {
    const surface = open(paragraph('alpha beta gamma'));
    select(surface, 0, 11, 0, 16);
    expect(moveSelectedText(host(surface), point(surface, 0, 0), false).ok).toBe(true);
    expect(surface.session.bodyText()).toBe('gamma alpha beta');
    expect(surface.selectedText()).toBe('gamma');
    surface.undo();
    expect(surface.session.bodyText()).toBe('alpha beta gamma');
    surface.redo();
    expect(surface.session.bodyText()).toBe('gamma alpha beta');
  });

  test('keeps run formatting across paragraphs', () => {
    const surface = open(paragraph('first') + bold('strong words'));
    select(surface, 1, 0, 1, 7);
    expect(moveSelectedText(host(surface), point(surface, 0, 5), false).ok).toBe(true);
    expect(surface.session.bodyText()).toBe('firststrong \nwords');
    expect(bodyXml(surface)).toMatch(
      /<w:t>first<\/w:t><\/w:r><w:r><w:rPr><w:b\/><\/w:rPr><w:t xml:space="preserve">strong <\/w:t>/
    );
    surface.undo();
    expect(surface.session.bodyText()).toBe('first\nstrong words');
  });

  test('moves a selection of two paragraphs after a later paragraph', () => {
    const surface = open(paragraph('one') + paragraph('two') + paragraph('three'));
    select(surface, 0, 0, 1, 3);
    expect(moveSelectedText(host(surface), point(surface, 2, 5), false).ok).toBe(true);
    expect(surface.session.bodyText()).toBe('three\none\ntwo');
    expect(surface.selectedText()).toBe('one\ntwo');
    surface.undo();
    expect(surface.session.bodyText()).toBe('one\ntwo\nthree');
  });

  test('moves a whole paragraph between paragraphs with its properties', () => {
    const centered = '<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:t>title</w:t></w:r></w:p>';
    for (const drop of [
      [2, 0],
      [1, 4],
    ] as const) {
      const surface = open(centered + paragraph('body') + paragraph('tail'));
      select(surface, 0, 0, 0, 5);
      expect(moveSelectedText(host(surface), point(surface, drop[0], drop[1]), false).ok).toBe(
        true
      );
      expect(surface.session.bodyText()).toBe('body\ntitle\ntail');
      const xml = bodyXml(surface);
      expect(xml.indexOf('w:jc')).toBeGreaterThan(xml.indexOf('body'));
      expect(xml.indexOf('w:jc')).toBeLessThan(xml.indexOf('title'));
      surface.undo();
      expect(surface.session.bodyText()).toBe('title\nbody\ntail');
    }
  });

  test('moves a whole paragraph up', () => {
    const surface = open(paragraph('one') + paragraph('two') + paragraph('three'));
    select(surface, 2, 0, 2, 5);
    expect(moveSelectedText(host(surface), point(surface, 0, 0), false).ok).toBe(true);
    expect(surface.session.bodyText()).toBe('three\none\ntwo');
    expect(surface.selectedText()).toBe('three\n');
  });

  test('moves text into a table cell and back out', () => {
    const surface = open(paragraph('move me') + cellTable('left', 'right') + paragraph('end'));
    select(surface, 0, 0, 0, 5);
    expect(moveSelectedText(host(surface), point(surface, 2, 5), false).ok).toBe(true);
    expect(surface.session.bodyText()).toBe('me\nleft\nrightmove \nend');
    select(surface, 2, 5, 2, 10);
    expect(moveSelectedText(host(surface), point(surface, 0, 0), false).ok).toBe(true);
    expect(surface.session.bodyText()).toBe('move me\nleft\nright\nend');
  });

  test('moves a heading with the whole table it covers', () => {
    const surface = open(
      paragraph('Heading') + cellTable('a', 'b') + paragraph('after') + paragraph('end')
    );
    select(surface, 0, 0, 3, 0);
    expect(moveSelectedText(host(surface), point(surface, 4, 3), false).ok).toBe(true);
    const xml = bodyXml(surface);
    expect(xml.indexOf('after')).toBeLessThan(xml.indexOf('Heading'));
    expect(xml.indexOf('Heading')).toBeLessThan(xml.indexOf('<w:tbl>'));
    expect(xml.match(/<w:tbl>/g)?.length).toBe(1);
    surface.undo();
    expect(surface.session.bodyText()).toBe('Heading\na\nb\nafter\nend');
  });

  test('copies with the copy modifier and keeps the source', () => {
    const surface = open(paragraph('copy this'));
    select(surface, 0, 0, 0, 4);
    expect(moveSelectedText(host(surface), point(surface, 0, 9), true)).toEqual({
      ok: true,
      outcome: 'copied',
    });
    expect(surface.session.bodyText()).toBe('copy this copy');
    surface.undo();
    expect(surface.session.bodyText()).toBe('copy this');
  });

  test('a drop on the selection changes nothing', () => {
    const surface = open(paragraph('stay here'));
    select(surface, 0, 0, 0, 4);
    const revision = surface.session.packageRevision();
    expect(moveSelectedText(host(surface), point(surface, 0, 2), false)).toEqual({
      ok: true,
      outcome: 'inside',
    });
    expect(surface.session.packageRevision()).toBe(revision);
    expect(surface.state().canUndo).toBe(false);
  });

  test('suggesting mode writes a tracked deletion and a tracked insertion', () => {
    const surface = open(paragraph('alpha beta'), true);
    select(surface, 0, 0, 0, 6);
    expect(moveSelectedText(host(surface), point(surface, 0, 10), false).ok).toBe(true);
    const xml = bodyXml(surface);
    expect(xml).toMatch(
      /<w:del [^>]*w:author="Reviewer"[^>]*><w:r><w:delText xml:space="preserve">alpha <\/w:delText>/
    );
    expect(xml).toMatch(
      /<w:ins [^>]*w:author="Reviewer"[^>]*><w:r><w:t xml:space="preserve">alpha <\/w:t>/
    );
    surface.undo();
    expect(bodyXml(surface)).not.toContain('w:del ');
    expect(bodyXml(surface)).not.toContain('w:ins ');
  });

  test('a locked source refuses and changes nothing', () => {
    const locked =
      '<w:sdt><w:sdtPr><w:lock w:val="sdtContentLocked"/></w:sdtPr><w:sdtContent>' +
      paragraph('locked text') +
      '</w:sdtContent></w:sdt>';
    const surface = open(locked + paragraph('free'));
    select(surface, 0, 0, 0, 6);
    const result = moveSelectedText(host(surface), point(surface, 1, 4), false);
    expect(result.ok).toBe(false);
    expect(surface.session.bodyText()).toBe('locked text\nfree');
    expect(surface.state().canUndo).toBe(false);
  });

  test('a locked drop point refuses, and the source comes back', () => {
    const locked =
      '<w:sdt><w:sdtPr><w:lock w:val="sdtContentLocked"/></w:sdtPr><w:sdtContent>' +
      paragraph('locked text') +
      '</w:sdtContent></w:sdt>';
    for (const [source, target] of [
      [1, 0],
      [0, 1],
    ] as const) {
      const surface = open(
        source === 1 ? locked + paragraph('free words') : paragraph('free words') + locked
      );
      select(surface, source, 0, source, 5);
      const result = moveSelectedText(host(surface), point(surface, target, 3), false);
      expect(result.ok).toBe(false);
      expect(surface.session.bodyText()).toBe(
        source === 1 ? 'locked text\nfree words' : 'free words\nlocked text'
      );
      expect(surface.selectedText()).toBe('free ');
      // Refused before any write: no undo step, and no redo step that repeats half a move.
      expect(surface.state().canUndo).toBe(false);
      expect(surface.state().canRedo).toBe(false);
    }
  });

  test('a drop point in another story refuses', () => {
    const surface = open(paragraph('body text'));
    select(surface, 0, 0, 0, 4);
    const result = moveSelectedText(host(surface), { paragraphId: 'missing', offset: 0 }, false);
    expect(result).toEqual({ ok: false, reason: TEXT_DRAG_OTHER_STORY_REASON });
    expect(surface.state().lastRejection).toBe(TEXT_DRAG_OTHER_STORY_REASON);
  });

  test('the last two whole paragraphs move up and leave no empty paragraph', () => {
    for (const [offset, expected] of [
      [0, 'two\nthree\none'],
      [1, 'otwo\nthree\nne'],
    ] as const) {
      const surface = open(paragraph('one') + paragraph('two') + paragraph('three'));
      select(surface, 1, 0, 2, 5);
      expect(moveSelectedText(host(surface), point(surface, 0, offset), false).ok).toBe(true);
      expect(surface.session.bodyText()).toBe(expected);
      surface.undo();
      expect(surface.session.bodyText()).toBe('one\ntwo\nthree');
    }
  });

  test('the joins after the removal keep indented and numbered paragraphs whole', () => {
    const fmt = (text: string, pPr: string) =>
      `<w:p><w:pPr>${pPr}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
    for (const pPr of [
      '<w:ind w:left="720"/>',
      '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>',
    ]) {
      const partial = open(paragraph('one') + fmt('two', pPr) + paragraph('three'));
      select(partial, 0, 1, 1, 2);
      expect(moveSelectedText(host(partial), point(partial, 2, 2), false).ok).toBe(true);
      expect(partial.session.bodyText()).toBe('oo\nthne\ntwree');
      expect(bodyXml(partial)).not.toContain('w:left="0"');
      const last = open(paragraph('one') + fmt('two', pPr) + fmt('three', pPr));
      select(last, 1, 0, 2, 5);
      expect(moveSelectedText(host(last), point(last, 0, 0), false).ok).toBe(true);
      expect(last.session.bodyText()).toBe('two\nthree\none');
      expect(bodyXml(last).split(pPr).length - 1).toBe(2);
    }
  });

  test('a partial selection of two paragraphs keeps the paragraph count', () => {
    const surface = open(paragraph('one') + paragraph('two') + paragraph('three'));
    select(surface, 0, 1, 1, 2);
    // The removal keeps both paragraph marks ("o", "o"), so the drop point shifts left.
    // The ends join ("oo"), as they do when the text is dragged away, so no paragraph is added.
    expect(moveSelectedText(host(surface), point(surface, 1, 3), false).ok).toBe(true);
    expect(surface.session.bodyText()).toBe('oone\ntw\nthree');
    expect(surface.selectedText()).toBe('ne\ntw');
    surface.undo();
    expect(surface.session.bodyText()).toBe('one\ntwo\nthree');
    expect(surface.state().canRedo).toBe(true);
    surface.redo();
    expect(surface.session.bodyText()).toBe('oone\ntw\nthree');
  });

  test('a drop at the selection edge changes nothing', () => {
    const surface = open(paragraph('one') + paragraph('two'));
    select(surface, 0, 1, 1, 2);
    expect(moveSelectedText(host(surface), point(surface, 1, 2), false)).toEqual({
      ok: true,
      outcome: 'inside',
    });
    expect(surface.state().canUndo).toBe(false);
  });

  test('a move that starts inside a prompt takes the whole control', () => {
    const prompt =
      '<w:p><w:r><w:t xml:space="preserve">Pick: </w:t></w:r><w:sdt><w:sdtPr><w:showingPlcHdr/></w:sdtPr>' +
      '<w:sdtContent><w:r><w:t>Click here.</w:t></w:r></w:sdtContent></w:sdt>' +
      '<w:r><w:t xml:space="preserve"> end</w:t></w:r></w:p>';
    const surface = open(prompt + paragraph('target'));
    select(surface, 0, 0, 0, 9);
    expect(moveSelectedText(host(surface), point(surface, 1, 6), false).ok).toBe(true);
    expect(bodyXml(surface).match(/<w:sdt>/g)?.length).toBe(1);
    expect(surface.session.bodyText()).toBe(' end\ntargetPick: Click here.');
  });

  test('a move in a header refuses, because a paste there keeps only plain text', () => {
    const container = document.createElement('div');
    document.body.append(container);
    const editor = createDocxEditor({ container, document: storyParityDocx() });
    try {
      editor.setActiveScope({ kind: 'headerFooter', rId: HEADER_R_ID });
      const surface = editor.surface!;
      const order = surface.session.paragraphIdsIn(surface.storyScope());
      const id = order[0]!;
      surface.setSelection({
        anchor: { paragraphId: id, offset: 0 },
        head: { paragraphId: id, offset: 2 },
      });
      const revision = surface.session.packageRevision();
      const result = moveSelectedText(host(surface), { paragraphId: id, offset: 4 }, false);
      expect(result).toEqual({ ok: false, reason: TEXT_DRAG_BODY_ONLY_REASON });
      expect(surface.session.packageRevision()).toBe(revision);
    } finally {
      editor.destroy();
      container.remove();
    }
  });

  test('a join that the lanes refuse keeps the moved text, and one undo restores it', () => {
    const surface = throughLanes(open(paragraph('one') + paragraph('two') + paragraph('three')));
    select(surface, 0, 1, 1, 2);
    const deleteSelection = surface.deleteSelection.bind(surface);
    // The cut lands; the join of the leftover mark writes nothing, as a refused join does.
    surface.deleteSelection = ((options?: { cut?: boolean }) =>
      options?.cut ? deleteSelection(options) : false) as typeof surface.deleteSelection;
    const result = moveSelectedText(host(surface), point(surface, 1, 3), false);
    surface.deleteSelection = deleteSelection;
    expect(result).toEqual({ ok: true, outcome: 'moved' });
    expect(surface.selectedText()).toBe('ne\ntw');
    expect(surface.session.bodyText()).toBe('o\none\ntw\nthree');
    surface.undo();
    expect(surface.session.bodyText()).toBe('one\ntwo\nthree');
  });
});

describe('a drop as one write', () => {
  const ind = (text: string) =>
    `<w:p><w:pPr><w:ind w:left="720"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const three = paragraph('one') + paragraph('two') + paragraph('three');
  const table = paragraph('move me') + cellTable('left', 'right') + paragraph('end');
  /** [name, body, selection, drop, copy]: the moves and copies that land as one write. */
  const drops: readonly [string, string, readonly number[], readonly number[], boolean][] = [
    ['a word later', paragraph('alpha beta gamma'), [0, 0, 0, 6], [0, 16], false],
    ['a word earlier', paragraph('alpha beta gamma'), [0, 11, 0, 16], [0, 0], false],
    [
      'text into a later paragraph',
      paragraph('alpha beta') + paragraph('gamma'),
      [0, 0, 0, 6],
      [1, 5],
      false,
    ],
    ['parts of two paragraphs', three, [0, 1, 1, 2], [1, 3], false],
    ['parts of two paragraphs, later', three, [0, 1, 1, 2], [2, 2], false],
    ['parts of two paragraphs, earlier', three, [1, 1, 2, 2], [0, 1], false],
    ['a whole paragraph down', three, [0, 0, 0, 3], [2, 0], false],
    ['a whole paragraph to a paragraph end', three, [0, 0, 0, 3], [1, 3], false],
    ['the last two whole paragraphs up', three, [1, 0, 2, 5], [0, 1], false],
    [
      'an indented paragraph part',
      paragraph('one') + ind('two') + paragraph('three'),
      [0, 1, 1, 2],
      [2, 2],
      false,
    ],
    ['text into a table cell', table, [0, 0, 0, 5], [2, 5], false],
    ['text out of a table cell', table, [2, 0, 2, 3], [0, 0], false],
    [
      'a heading with its table',
      paragraph('Heading') + cellTable('a', 'b') + paragraph('after') + paragraph('end'),
      [0, 0, 3, 0],
      [4, 3],
      false,
    ],
    ['a copy', paragraph('copy this'), [0, 0, 0, 4], [0, 9], true],
  ];

  function dropOn(
    surface: PaginatedSurface,
    sel: readonly number[],
    drop: readonly number[],
    copy: boolean
  ) {
    select(surface, sel[0]!, sel[1]!, sel[2]!, sel[3]!);
    return moveSelectedText(host(surface), point(surface, drop[0]!, drop[1]!), copy);
  }

  test('each drop commits one transaction and lays out once', () => {
    for (const suggest of [false, true]) {
      for (const [name, body, sel, drop, copy] of drops) {
        const layouts: string[] = [];
        const container = document.createElement('div');
        const opened = mountPaginatedSurface(container, docx(body), {
          scale: 1,
          onTiming: (phase) => void (phase === 'layout' && layouts.push(phase)),
          ...(suggest ? { author: 'Reviewer', editingMode: 'suggest' as const } : {}),
        });
        if (!opened.ok) throw new Error(opened.reason);
        mounted.push(container);
        const surface = opened.surface;
        const before = bodyXml(surface);
        const revision = surface.session.packageRevision();
        layouts.length = 0;
        expect([name, dropOn(surface, sel, drop, copy).ok]).toEqual([name, true]);
        expect([name, surface.session.packageRevision() - revision]).toEqual([name, 1]);
        expect([name, layouts.length]).toEqual([name, 1]);
        surface.undo();
        expect([name, bodyXml(surface)]).toEqual([name, before]);
        expect([name, surface.state().canUndo]).toEqual([name, false]);
      }
    }
  });

  test('the one write gives the document and selection that the cut and paste lanes give', () => {
    const noDates = (xml: string) => xml.replace(/ w:date="[^"]*"/g, '');
    for (const suggest of [false, true]) {
      for (const [name, body, sel, drop, copy] of drops) {
        const results = [open(body, suggest), throughLanes(open(body, suggest))].map((surface) => {
          const revision = surface.session.packageRevision();
          const result = dropOn(surface, sel, drop, copy);
          const after = { xml: noDates(bodyXml(surface)), text: surface.selectedText() };
          return { result, after, writes: surface.session.packageRevision() - revision };
        });
        const [one, lanes] = results as [(typeof results)[0], (typeof results)[0]];
        expect([name, suggest, one.result, one.after]).toEqual([
          name,
          suggest,
          lanes.result,
          lanes.after,
        ]);
        expect([name, one.writes]).toEqual([name, 1]);
      }
    }
  });

  test('whole paragraphs dropped at the end of the last paragraph split it through the lanes', () => {
    const surface = open(paragraph('one') + paragraph('two'));
    const revision = surface.session.packageRevision();
    expect(dropOn(surface, [0, 0, 0, 3], [1, 3], false).ok).toBe(true);
    expect(surface.session.bodyText()).toBe('two\none');
    expect(surface.session.packageRevision() - revision).toBe(3);
    surface.undo();
    expect(surface.session.bodyText()).toBe('one\ntwo');
  });
});

describe('move planning', () => {
  const p = (paragraphId: string, offset: number) => ({ paragraphId, offset });

  test('carryDrop keeps a drop in another paragraph than the removal end', () => {
    const plan = { start: p('a', 1), end: p('b', 2), drop: p('c', 3) };
    expect(carryDrop(plan, 'two', 'three')).toEqual(p('c', 3));
  });

  test('carryDrop shifts a drop left by the text removed before it', () => {
    const plan = { start: p('a', 1), end: p('b', 2), drop: p('b', 3) };
    expect(carryDrop(plan, 'two', 'o')).toEqual(p('b', 1));
  });

  test('carryDrop moves a drop into the start paragraph when the removal joined them', () => {
    const plan = { start: p('a', 1), end: p('b', 2), drop: p('b', 3) };
    expect(carryDrop(plan, 'two', null)).toEqual(p('a', 2));
  });

  test('carryDrop keeps a drop when the removal changed no text (suggesting mode)', () => {
    const plan = { start: p('a', 1), end: p('b', 2), drop: p('b', 3) };
    expect(carryDrop(plan, 'two', 'two')).toEqual(p('b', 3));
  });

  test('planMove carries whole paragraphs with their marks and snaps a drop at an end', () => {
    const surface = open(paragraph('one') + paragraph('two') + paragraph('three'));
    const order = surface.session.paragraphIdsIn(surface.storyScope());
    const plan = planMove(
      surface,
      order,
      p(order[0]!, 0),
      p(order[0]!, 3),
      p(order[1]!, 3),
      false,
      true
    );
    expect(plan).toEqual({
      start: p(order[0]!, 0),
      end: p(order[1]!, 0),
      previous: null,
      next: order[1]!,
      drop: p(order[2]!, 0),
      split: false,
      openEnd: false,
      spaced: false,
    });
  });

  test('planMove reports a drop that leaves whole paragraphs where they are', () => {
    const surface = open(paragraph('one') + paragraph('two') + paragraph('three'));
    const order = surface.session.paragraphIdsIn(surface.storyScope());
    // The end of the paragraph before the selection snaps to the selection start.
    const before = planMove(
      surface,
      order,
      p(order[1]!, 0),
      p(order[1]!, 3),
      p(order[0]!, 3),
      false,
      true
    );
    expect(before).toBe('inside');
  });

  test('planMove splits the last paragraph for a drop at its end, and opens a partial end', () => {
    const surface = open(paragraph('one') + paragraph('two'));
    const order = surface.session.paragraphIdsIn(surface.storyScope());
    const whole = planMove(
      surface,
      order,
      p(order[0]!, 0),
      p(order[0]!, 3),
      p(order[1]!, 3),
      false,
      true
    );
    expect(whole).toMatchObject({ drop: p(order[1]!, 3), split: true, openEnd: true });
    const partial = planMove(
      surface,
      order,
      p(order[0]!, 1),
      p(order[0]!, 3),
      p(order[1]!, 3),
      false,
      true
    );
    expect(partial).toMatchObject({ next: null, split: false, openEnd: true });
  });

  test('leftoverMark selects the mark between the partial paragraphs a cut left', () => {
    const surface = open(paragraph('o') + paragraph('o') + paragraph('three'));
    const order = surface.session.paragraphIdsIn(surface.storyScope());
    const plan = { start: p(order[0]!, 1), end: p(order[1]!, 0), previous: null, next: null };
    expect(leftoverMark(surface, order, plan)).toEqual({
      anchor: p(order[0]!, 1),
      head: p(order[1]!, 0),
    });
    expect(leftoverMark(surface, order, { ...plan, end: p(order[2]!, 0) })).toBeNull();
  });

  test('leftoverMark selects the empty paragraph after the last whole paragraphs', () => {
    const surface = open(paragraph('one') + paragraph(''));
    const order = surface.session.paragraphIdsIn(surface.storyScope());
    const plan = { start: p(order[0]!, 3), end: p(order[1]!, 0), previous: order[0]!, next: null };
    expect(leftoverMark(surface, order, plan)).toEqual({
      anchor: p(order[0]!, 3),
      head: p(order[1]!, 0),
    });
  });
});

describe('word spacing of a drag', () => {
  /** The text of a body with its tracked deletions accepted. */
  const acceptedText = (xml: string) =>
    [
      ...xml
        .replace(/<w:del\b.*?<\/w:del>/g, '')
        .matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>|<w:tab\/>/g),
    ]
      .map((match) => match[1] ?? '\t')
      .join('');
  const line = 'Drag line: Apple Mango Banana Kiwi Cherry.';
  const word = (text: string, w: string) => [text.indexOf(w), text.indexOf(w) + w.length];

  // [name, paragraph text, selected text, drop before this text (or 'end'), copy, result]
  const cases: readonly (readonly [string, string, string, string, boolean, string])[] = [
    [
      'a word dropped before a later word',
      line,
      'Mango',
      'Kiwi',
      false,
      'Drag line: Apple Banana Mango Kiwi Cherry.',
    ],
    [
      'a word dropped at the paragraph end',
      line,
      'Mango',
      'end',
      false,
      'Drag line: Apple Banana Kiwi Cherry. Mango',
    ],
    [
      'a word dropped before punctuation',
      line,
      'Mango',
      '.',
      false,
      'Drag line: Apple Banana Kiwi Cherry Mango.',
    ],
    [
      'a last word dropped earlier',
      line,
      'Cherry',
      'Banana',
      false,
      'Drag line: Apple Mango Cherry Banana Kiwi.',
    ],
    [
      'a first word dropped later',
      'Apple Mango Banana',
      'Apple',
      'Banana',
      false,
      'Mango Apple Banana',
    ],
    [
      'two words dropped earlier',
      line,
      'Kiwi Cherry',
      'Apple',
      false,
      'Drag line: Kiwi Cherry Apple Mango Banana.',
    ],
    [
      'a copy before a later word',
      line,
      'Mango',
      'Kiwi',
      true,
      'Drag line: Apple Mango Banana Mango Kiwi Cherry.',
    ],
    [
      'a word with its own space',
      line,
      'Mango ',
      'Kiwi',
      false,
      'Drag line: Apple Banana Mango Kiwi Cherry.',
    ],
    ['astral letters', 'Apple 𝐌𝐚𝐧𝐠𝐨 Kiwi', '𝐌𝐚𝐧𝐠𝐨', 'end', false, 'Apple Kiwi 𝐌𝐚𝐧𝐠𝐨'],
    ['after an astral letter', 'Apple Mango 𝐊', 'Mango', 'end', false, 'Apple 𝐊 Mango'],
    ['part after an astral letter', '𠀋abc def', 'abc', 'end', false, '𠀋 defabc'],
    ['partial contraction', 'I don’t go', 'don', 'end', false, 'I ’t godon'],
    ['partial identifier', 'a key_name x', 'key', 'end', false, 'a _name xkey'],
    ['before a bracket', 'Mango Apple (note)', 'Mango', '(note)', false, 'Apple Mango (note)'],
    ['before an opening quote', 'Mango say “hi”', 'Mango', '“hi”', false, 'say Mango “hi”'],
    ['part of a word', line, 'ang', 'Kiwi', false, 'Drag line: Apple Mo Banana angKiwi Cherry.'],
    [
      'a word dropped inside a word',
      line,
      'Mango',
      'wi',
      false,
      'Drag line: Apple Banana KiMangowi Cherry.',
    ],
    ['a word beside a tab', 'Apple\tMango Kiwi', 'Mango', 'end', false, 'Apple\tKiwi Mango'],
  ];

  for (const lanes of [false, true]) {
    for (const suggest of [false, true]) {
      for (const [name, text, selected, before, copy, result] of cases) {
        test(`${name}${lanes ? ' through the lanes' : ''}${suggest ? ' in suggesting mode' : ''}`, () => {
          const body = text.includes('\t')
            ? `<w:p><w:r><w:t>${text.split('\t')[0]}</w:t></w:r><w:r><w:tab/></w:r>` +
              `<w:r><w:t>${text.split('\t')[1]}</w:t></w:r></w:p>`
            : paragraph(text);
          const opened = open(body, suggest);
          const surface = lanes ? throughLanes(opened) : opened;
          const original = surface.session.bodyText();
          const [from, to] = word(original, selected);
          select(surface, 0, from!, 0, to!);
          const at = before === 'end' ? original.length : original.indexOf(before);
          const revision = surface.session.packageRevision();
          expect(moveSelectedText(host(surface), point(surface, 0, at), copy).ok).toBe(true);
          // In suggesting mode the removal and the spaces are tracked; accepting them gives the result.
          expect(suggest ? acceptedText(bodyXml(surface)) : surface.session.bodyText()).toBe(
            result
          );
          expect(surface.selectedText()).toBe(selected);
          if (!lanes) expect(surface.session.packageRevision() - revision).toBe(1);
          surface.undo();
          expect(surface.session.bodyText()).toBe(original);
        });
      }
    }
  }

  test('rejecting all suggested changes restores both the word and its spaces', () => {
    const surface = open(paragraph(line), true);
    const start = line.indexOf('Mango');
    select(surface, 0, start, 0, start + 'Mango'.length);
    expect(moveSelectedText(host(surface), point(surface, 0, line.indexOf('Kiwi')), false).ok).toBe(
      true
    );
    surface.session.applyTreeOps([{ op: 'rejectAllRevisions' }]);
    expect(surface.session.bodyText()).toBe(line);
    expect(bodyXml(surface)).not.toMatch(/<w:(?:ins|del)\b/);
  });

  test('the spaces take the formatting beside them and the moved word keeps its bold', () => {
    const surface = open(
      '<w:p><w:r><w:t xml:space="preserve">Apple </w:t></w:r>' +
        '<w:r><w:rPr><w:b/></w:rPr><w:t>Mango</w:t></w:r>' +
        '<w:r><w:t xml:space="preserve"> Banana Kiwi</w:t></w:r></w:p>'
    );
    select(surface, 0, 6, 0, 11);
    expect(moveSelectedText(host(surface), point(surface, 0, 19), false).ok).toBe(true);
    expect(surface.session.bodyText()).toBe('Apple Banana Mango Kiwi');
    expect(bodyXml(surface)).toMatch(
      /<w:rPr><w:b\/><\/w:rPr><w:t>Mango<\/w:t><\/w:r><w:r><w:t xml:space="preserve"> Kiwi/
    );
  });
});
