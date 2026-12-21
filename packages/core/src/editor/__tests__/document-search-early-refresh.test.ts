// The early refresh of an active search: an edit that adds or removes a match shows before
// the typing pause, when the session can update the results without a story walk.
//
// ECMA-376 Part 1: the edits change text in w:t (CT_Text, §17.3.3.31) inside w:r (CT_R,
// §17.3.2.25) of one w:p (CT_P, §17.3.1.22) in w:body (CT_Body, §17.2.2).
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import * as frames from '../../binding/document-search-frames.ts';
import * as search from '../../binding/document-search.ts';
import { collectTextMatches } from '../../binding/document-search.ts';
import {
  currentFieldResultsMode,
  withFieldResultsMode,
  type FieldResultsMode,
} from '../../store/package/field-result-mode.ts';
import { docx } from './paginated-surface-fixtures.ts';
import { mountAnchorEditor } from './scroll-to-anchor-fixture.ts';
import {
  createDocumentSearch,
  SEARCH_DEBOUNCE_MS,
  SEARCH_MATCH_LIMIT,
} from '../document-search.ts';
import type { Editor } from '../../contracts/editor.ts';
import type { DocxEditorConfig } from '../docx-editor-types.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

const p = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
// Long enough for the zero-delay check, well inside the debounce.
const EARLY_MS = 20;
const SETTLED_MS = SEARCH_DEBOUNCE_MS + 40;

function mount(paragraphs: readonly string[], config: Partial<DocxEditorConfig> = {}) {
  // A paragraph given as XML is used as it is.
  const body = paragraphs.map((text) => (text.startsWith('<w:p>') ? text : p(text))).join('');
  const mounted = mountAnchorEditor(docx(body), config);
  cleanups.push(mounted.destroy);
  const { editor } = mounted;
  const session = editor.surface!.session;
  const ids = () => session.paragraphIds();
  const type = (index: number, text: string, offset = 0) => {
    const caret = { paragraphId: ids()[index]!, offset };
    editor.exec({ type: 'setSelection', range: { anchor: caret, head: caret } });
    expect(editor.exec({ type: 'insertText', text }).ok).toBe(true);
  };
  const remove = (index: number, start: number, end: number) => {
    const paragraphId = ids()[index]!;
    editor.exec({
      type: 'setSelection',
      range: { anchor: { paragraphId, offset: start }, head: { paragraphId, offset: end } },
    });
    expect(editor.exec({ type: 'deleteText' }).ok).toBe(true);
  };
  const fresh = (query: string, mode: FieldResultsMode = config.fieldResults ?? 'atomic') =>
    withFieldResultsMode(mode, () =>
      collectTextMatches(session.part(), query).matches.map((m) => [m.blockId, m.start])
    );
  return { ...mounted, ids, type, remove, fresh };
}

const addresses = (editor: Editor) =>
  createDocumentSearch(editor)
    .getState()
    .matches.map((m) => [m.blockId, m.start]);

const sparse = () => Array.from({ length: 600 }, (_, i) => (i % 50 ? `other ${i}` : 'key text'));

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
// A MERGEFIELD (§17.16.5.35) in w:fldChar (CT_FldChar, §17.16.18) and w:instrText (CT_Text,
// §17.16.23). In the `editable` mode its saved result is text: offsets 4 to 12 hold
// `Name key`. In the `atomic` mode the whole field is one offset.
const FIELD =
  '<w:p>' +
  run('key ') +
  '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
  '<w:r><w:instrText xml:space="preserve"> MERGEFIELD Name </w:instrText></w:r>' +
  '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
  run('Name key') +
  '<w:r><w:fldChar w:fldCharType="end"/></w:r>' +
  run(' tail') +
  '</w:p>';
/** 600 paragraphs, 12 of them with two matches: one in text and one in a saved field result. */
const withFields = () => Array.from({ length: 600 }, (_, i) => (i % 50 ? `other ${i}` : FIELD));

/** Record the field-results mode of each paragraph read that the session makes. */
function recordReadModes() {
  const read = search.paragraphOccurrences;
  const modes: [string, FieldResultsMode][] = [];
  const spy = spyOn(search, 'paragraphOccurrences').mockImplementation((paragraph, ...rest) => {
    modes.push([paragraph.id, currentFieldResultsMode()]);
    return read(paragraph, ...rest);
  });
  return { modes, restore: () => spy.mockRestore() };
}

describe('early refresh of an active search', () => {
  test('an edit that adds a match shows before the debounce, without a story walk', async () => {
    const { editor, type, remove, fresh } = mount(sparse());
    const search = createDocumentSearch(editor);
    const stop = search.showHighlights('all');
    search.find('key');
    const painted = spyOn(editor, 'setHighlights');
    const walks = spyOn(frames, 'searchStoryParagraphs');
    let now = 1_000_000;
    const clock = spyOn(performance, 'now').mockImplementation(() => now);
    try {
      type(301, 'key ');
      // Never in the input handler: the state changes in a later task.
      expect(search.getState().matches).toHaveLength(12);
      await wait(EARLY_MS);
      expect(walks, 'binding.search: an early refresh must not walk the story').not.toBeCalled();
      expect(search.getState().matches).toHaveLength(13);
      expect(addresses(editor)).toEqual(fresh('key'));
      expect(painted.mock.calls.at(-1)?.[1]).toBe(search.getState().matches);
      walks.mockClear();
      // The complete refresh then has nothing new to show.
      const before = search.getState().matches;
      await wait(SETTLED_MS);
      expect(search.getState().matches).toBe(before);
      // Deleting a match shows early too, a max wait after the last early commit.
      now += 1_000;
      remove(301, 0, 4);
      await wait(EARLY_MS);
      expect(walks).not.toBeCalled();
      expect(search.getState().matches).toHaveLength(12);
      expect(addresses(editor)).toEqual(fresh('key'));
    } finally {
      clock.mockRestore();
      walks.mockRestore();
      painted.mockRestore();
      stop();
    }
  });

  test('an edit that only moves matches waits for the debounce', async () => {
    const { editor, type, fresh } = mount(sparse());
    const search = createDocumentSearch(editor);
    search.find('key');
    const before = search.getState().matches;
    type(300, 'x');
    await wait(EARLY_MS);
    expect(search.getState().matches).toBe(before);
    await wait(SETTLED_MS);
    expect(search.getState().matches).not.toBe(before);
    expect(addresses(editor)).toEqual(fresh('key'));
  });

  test('short lists can show a second addition and removal before a full list can refresh', async () => {
    const { editor, type, remove, fresh } = mount(sparse());
    const search = createDocumentSearch(editor);
    search.find('key');
    let now = 1_000_000;
    const clock = spyOn(performance, 'now').mockImplementation(() => now);
    try {
      type(301, 'key ');
      await wait(EARLY_MS);
      expect(search.getState().matches).toHaveLength(13);
      now += 20;
      remove(301, 0, 4);
      await wait(EARLY_MS);
      expect(search.getState().matches).toHaveLength(12);
      expect(addresses(editor)).toEqual(fresh('key'));
      now += 20;
      type(301, 'key ');
      await wait(EARLY_MS);
      expect(search.getState().matches).toHaveLength(13);
      expect(addresses(editor)).toEqual(fresh('key'));
      // A paste that creates many matches must also fit the remaining work.
      now += 20;
      type(301, 'key '.repeat(400));
      await wait(EARLY_MS);
      expect(search.getState().matches).toHaveLength(13);
      await wait(SETTLED_MS);
      expect(search.getState().matches).toHaveLength(413);
      expect(addresses(editor)).toEqual(fresh('key'));
    } finally {
      clock.mockRestore();
    }
  });

  test('a nearly full list limits repeated early updates', async () => {
    const { editor, type, remove, fresh } = mount([
      ...sparse(),
      ...Array.from({ length: 472 }, () => 'key key key key'),
    ]);
    const search = createDocumentSearch(editor);
    search.find('key');
    // A controlled clock: the early commits and the refreshes read it.
    let now = 1_000_000;
    const clock = spyOn(performance, 'now').mockImplementation(() => now);
    try {
      type(301, 'key ');
      await wait(EARLY_MS);
      expect(search.getState().matches).toHaveLength(1901);
      now += 500;
      remove(301, 0, 4);
      await wait(EARLY_MS);
      expect(search.getState().matches, 'the second change waits').toHaveLength(1901);
      await wait(SETTLED_MS);
      expect(search.getState().matches).toHaveLength(1900);
      expect(addresses(editor)).toEqual(fresh('key'));
      // The debounced refresh also starts a max wait.
      now += 900;
      type(301, 'key ');
      await wait(EARLY_MS);
      expect(search.getState().matches, 'the debounced refresh took the turn').toHaveLength(1900);
      await wait(SETTLED_MS);
      expect(search.getState().matches).toHaveLength(1901);
      now += 1_000;
      remove(301, 0, 4);
      await wait(EARLY_MS);
      expect(search.getState().matches).toHaveLength(1900);
      expect(addresses(editor)).toEqual(fresh('key'));
    } finally {
      clock.mockRestore();
    }
  });

  test('a truncated result updates early before its last match and stays after it', async () => {
    const body = Array.from({ length: 700 }, (_, i) => `key key key ${i}`);
    const { editor, remove, type, fresh } = mount(body);
    const search = createDocumentSearch(editor);
    search.find('key');
    expect(search.getState()).toMatchObject({ truncated: true });
    expect(search.getState().matches).toHaveLength(SEARCH_MATCH_LIMIT);
    const walks = spyOn(frames, 'searchStoryParagraphs');
    try {
      const before = search.getState().matches;
      remove(10, 0, 4);
      await wait(EARLY_MS);
      expect(walks).not.toBeCalled();
      const after = search.getState().matches;
      expect(after).not.toBe(before);
      expect(after).toHaveLength(SEARCH_MATCH_LIMIT);
      expect(search.getState().truncated).toBe(true);
      expect(addresses(editor)).toEqual(fresh('key').slice(0, SEARCH_MATCH_LIMIT));
      walks.mockClear();
      // After the last reported match, an added match changes nothing visible.
      await wait(SETTLED_MS);
      type(690, 'key ');
      await wait(SETTLED_MS);
      expect(search.getState().matches).toBe(after);
      expect(walks).not.toBeCalled();
    } finally {
      walks.mockRestore();
    }
  });

  test('edits of two paragraphs wait for the complete refresh', async () => {
    const { editor, type, fresh } = mount(sparse());
    const search = createDocumentSearch(editor);
    search.find('key');
    const walks = spyOn(frames, 'searchStoryParagraphs');
    try {
      type(301, 'key ');
      type(101, 'key ');
      await wait(EARLY_MS);
      expect(search.getState().matches).toHaveLength(12);
      expect(walks).not.toBeCalled();
      await wait(SETTLED_MS);
      expect(walks).toHaveBeenCalledTimes(1);
      expect(addresses(editor)).toEqual(fresh('key'));
    } finally {
      walks.mockRestore();
    }
  });

  test('clear and a new find cancel the early refresh', async () => {
    const { editor, type, fresh } = mount(sparse());
    const search = createDocumentSearch(editor);
    search.find('key');
    type(301, 'key ');
    search.clear();
    await wait(SETTLED_MS);
    expect(search.getState()).toMatchObject({ query: '', matches: [] });
    search.find('key');
    type(302, 'key ');
    search.find('other 1');
    await wait(SETTLED_MS);
    expect(search.getState().query).toBe('other 1');
    expect(addresses(editor)).toEqual(fresh('other 1'));
  });

  test('a pending typed query keeps its debounce while the searched results update', async () => {
    const { editor, type, fresh } = mount(sparse());
    const search = createDocumentSearch(editor);
    search.find('key');
    type(301, 'key ');
    search.setQuery('other 1');
    await wait(EARLY_MS);
    expect(search.getState()).toMatchObject({ query: 'other 1', isPending: true });
    expect(addresses(editor)).toEqual(fresh('key'));
    await wait(SETTLED_MS);
    expect(search.getState()).toMatchObject({ query: 'other 1', isPending: false });
    expect(addresses(editor)).toEqual(fresh('other 1'));
  });

  test('the active match stays on its occurrence, and navigation continues', async () => {
    const { editor, type, ids } = mount(sparse());
    const search = createDocumentSearch(editor);
    search.find('key');
    expect(search.goTo(6)).toBe(true);
    const active = search.getState().activeMatch!;
    expect(active.blockId).toBe(ids()[300]);
    type(101, 'key ');
    await wait(EARLY_MS);
    expect(search.getState()).toMatchObject({ activeIndex: 7 });
    expect(search.getState().activeMatch?.blockId).toBe(active.blockId);
    expect(search.next()).toBe(true);
    expect(search.getState().activeMatch?.blockId).toBe(ids()[350]);
  });

  // ECMA-376 Part 1: a complex field (§17.16.18) shows the w:r runs between its separate
  // and end characters as its result. The `editable` mode addresses that result as text.
  test('an edit inside a saved field result shows early in the editable mode', async () => {
    const { editor, type, remove, fresh } = mount(withFields(), { fieldResults: 'editable' });
    const session = editor.surface!.session;
    const search = createDocumentSearch(editor);
    search.find('key');
    expect(search.getState().matches).toHaveLength(24);
    // The match in the saved result has its editable offset, not the field's atomic offset.
    expect(addresses(editor).slice(0, 2)).toEqual(fresh('key', 'editable').slice(0, 2));
    expect(addresses(editor)[1]![1]).toBe(9);
    expect(fresh('key', 'atomic')[1]![1]).not.toBe(9);
    const walks = spyOn(frames, 'searchStoryParagraphs');
    const reads = recordReadModes();
    let now = 1_000_000;
    const clock = spyOn(performance, 'now').mockImplementation(() => now);
    try {
      // `Na|me key` becomes `Nakey me key`: a new match inside the result.
      type(300, 'key ', 6);
      expect(session.bodyText()).toContain('Nakey me key');
      expect(search.getState().matches).toHaveLength(24);
      await wait(EARLY_MS);
      expect(currentFieldResultsMode(), 'no mode leaks out of the timer').toBe('atomic');
      expect(walks, 'binding.search: an early refresh must not walk the story').not.toBeCalled();
      expect(search.getState().matches).toHaveLength(25);
      expect(addresses(editor)).toEqual(fresh('key', 'editable'));
      expect(reads.modes, 'binding.search: one read of the edited paragraph').toEqual([
        [session.paragraphIds()[300]!, 'editable'],
      ]);
      const early = search.getState().matches;
      // The oracle above walks the story.
      walks.mockClear();
      await wait(SETTLED_MS);
      expect(search.getState().matches).toBe(early);
      expect(walks).not.toBeCalled();
      // Deleting the typed text inside the result removes the match early too.
      now += 1_000;
      remove(300, 6, 10);
      expect(session.bodyText()).toContain('Name key');
      await wait(EARLY_MS);
      expect(walks).not.toBeCalled();
      expect(search.getState().matches).toHaveLength(24);
      expect(addresses(editor)).toEqual(fresh('key', 'editable'));
      expect(reads.modes.map(([, mode]) => mode)).toEqual(['editable', 'editable']);
    } finally {
      clock.mockRestore();
      reads.restore();
      walks.mockRestore();
    }
  });

  test('an atomic editor next to an editable editor reads in its own mode', async () => {
    const editable = mount(withFields(), { fieldResults: 'editable' });
    const atomic = mount(withFields());
    const editableSearch = createDocumentSearch(editable.editor);
    const atomicSearch = createDocumentSearch(atomic.editor);
    editableSearch.find('key');
    atomicSearch.find('key');
    const walks = spyOn(frames, 'searchStoryParagraphs');
    const reads = recordReadModes();
    try {
      // After the field, offset 13 is in ` tail` in the editable mode, and offset 6 in the
      // atomic mode, where the field is one offset.
      editable.type(300, 'key', 13);
      atomic.type(100, 'key', 6);
      await wait(EARLY_MS);
      expect(currentFieldResultsMode()).toBe('atomic');
      expect(walks).not.toBeCalled();
      expect(editableSearch.getState().matches).toHaveLength(25);
      expect(atomicSearch.getState().matches).toHaveLength(25);
      expect(addresses(editable.editor)).toEqual(editable.fresh('key', 'editable'));
      expect(addresses(atomic.editor)).toEqual(atomic.fresh('key', 'atomic'));
      expect(new Map(reads.modes)).toEqual(
        new Map([
          [editable.ids()[300]!, 'editable'],
          [atomic.ids()[100]!, 'atomic'],
        ])
      );
    } finally {
      reads.restore();
      walks.mockRestore();
    }
  });

  test('a destroyed editor and a custom editor keep the debounced refresh alone', async () => {
    const first = mount(sparse());
    const search = createDocumentSearch(first.editor);
    search.find('key');
    first.type(301, 'key ');
    first.destroy();
    await wait(SETTLED_MS);

    const second = mount(sparse());
    const custom = { ...second.editor };
    const own = createDocumentSearch(custom);
    own.find('key');
    second.type(301, 'key ');
    await wait(EARLY_MS);
    expect(own.getState().matches).toHaveLength(12);
    await wait(SETTLED_MS);
    expect(own.getState().matches).toHaveLength(13);
  });
});
