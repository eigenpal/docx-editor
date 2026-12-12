// Replace and Replace all through the shared search session: what a Find pane's Replace field
// drives. Replace changes the active match and goes to the next one; Replace all changes every
// match as one undo step. Suggesting mode records tracked replacements.

import { afterEach, describe, expect, test } from 'bun:test';
import {
  collectReviewItems as engineCollectReviewItems,
  findNode,
  revisionItemsOf,
  serializeOoxmlPart,
} from '@docx-editor.dev/core/store';
import type { EditorModule } from '../../contracts/modules.ts';
import type { DocxEditorInstance } from '../docx-editor.ts';
import { createDocumentSearch } from '../document-search.ts';
import { docx } from './paginated-surface-fixtures.ts';
import { mountAnchorEditor } from './scroll-to-anchor-fixture.ts';
import { everyStoryDocx, mount as mountStories, storyXml } from './replace-all-matches-fixture.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

const p = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

function reviewModule(): EditorModule {
  return {
    id: 'review',
    review: {
      displayModes: ['all-markup', 'proposed', 'original'],
      collectReviewItems: engineCollectReviewItems,
      revisionItemsOfParagraph: (part, paragraphId) => {
        const paragraph = findNode(part, paragraphId);
        if (!paragraph || paragraph.kind !== 'paragraph') return [];
        return revisionItemsOf({ ...part, root: paragraph });
      },
    },
  };
}

function mount(body = p('Supplier pays Supplier.') + p('The Supplier signs.')) {
  const mounted = mountAnchorEditor(docx(body), {
    author: 'Grace Hopper',
    modules: [reviewModule()],
  });
  cleanups.push(mounted.destroy);
  const editor = mounted.editor as DocxEditorInstance;
  const xml = () => serializeOoxmlPart(editor.surface!.session.part());
  return { ...mounted, editor, xml };
}

describe('DocumentSearch.replace', () => {
  test('a first Replace selects the first match and changes nothing', () => {
    const { editor, xml } = mount();
    const search = createDocumentSearch(editor);
    search.find('Supplier');
    const before = xml();
    expect(search.replace('Vendor')).toEqual({ ok: true, changed: false });
    expect(search.getState().activeIndex).toBe(0);
    expect(xml()).toBe(before);
  });

  test('replaces the active match and goes to the next one, one undo step each', () => {
    const { editor, xml } = mount();
    const search = createDocumentSearch(editor);
    search.find('Supplier');
    search.next();
    expect(search.replace('Vendor')).toMatchObject({ ok: true, changed: true });
    expect(search.getState().matches).toHaveLength(2);
    expect(search.getState().activeMatch).toMatchObject({ start: 12, text: 'Supplier' });
    expect(search.replace('Vendor').ok).toBe(true);
    // The next match is in the second paragraph.
    expect(search.getState().activeMatch).toMatchObject({ start: 4, text: 'Supplier' });
    expect(xml()).toContain('Vendor pays Vendor.');
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(xml()).toContain('Vendor pays Supplier.');
  });

  test('skips the replacement when it contains the query', () => {
    const { editor, xml } = mount();
    const search = createDocumentSearch(editor);
    search.find('Supplier');
    search.next();
    search.replace('Supplier Ltd');
    // Three matches still, and the active one is the second original, not the new text.
    expect(search.getState().matches).toHaveLength(3);
    expect(search.getState().activeIndex).toBe(1);
    expect(search.getState().activeMatch).toMatchObject({ start: 18 });
    expect(xml()).toContain('Supplier Ltd pays Supplier.');
  });

  test('goes to a match right after the replaced text', () => {
    const { editor, xml } = mount(p('abab ab'));
    const search = createDocumentSearch(editor);
    search.find('ab');
    search.next();
    search.replace('x');
    expect(xml()).toContain('xab ab');
    expect(search.getState().activeMatch).toMatchObject({ start: 1 });
  });

  test('skips a new match that runs into the replaced text', () => {
    const { editor, xml } = mount(p('aaab ab'));
    const search = createDocumentSearch(editor);
    search.find('ab');
    search.next();
    // "aaab" becomes "aab", which holds a new "ab" made from the replacement. Skip it.
    search.replace('b');
    expect(xml()).toContain('aab ab');
    expect(search.getState().activeMatch).toMatchObject({ start: 4 });
  });

  test('selects the active match again when the selection moved away, and replaces nothing', () => {
    const { editor, xml } = mount();
    const search = createDocumentSearch(editor);
    search.find('Supplier');
    search.next();
    const before = xml();
    const range = editor.getSelectionRange()!;
    expect(editor.exec({ type: 'setSelection', range: { ...range, anchor: range.head } }).ok).toBe(
      true
    );
    expect(search.replace('Vendor')).toEqual({ ok: true, changed: false });
    expect(xml()).toBe(before);
    expect(editor.query({ type: 'selectedText' })).toBe('Supplier');
    expect(search.replace('Vendor')).toMatchObject({ ok: true, changed: true });
  });

  test('does not stick on a match in a field result', () => {
    const { editor, xml } = mount(
      '<w:p><w:r><w:t xml:space="preserve">Beta one </w:t></w:r>' +
        '<w:fldSimple w:instr=" DOCPROPERTY Title "><w:r><w:t>Beta</w:t></w:r></w:fldSimple>' +
        '<w:r><w:t xml:space="preserve"> Beta two</w:t></w:r></w:p>'
    );
    const search = createDocumentSearch(editor);
    expect(search.find('Beta')).toHaveLength(3);
    for (let press = 0; press < 8 && xml().includes(' Beta two'); press += 1) {
      search.replace('Gamma');
    }
    expect(xml()).toContain('Gamma one ');
    expect(xml()).toContain(' Gamma two');
  });

  test('replaces in headers, footers, and notes, and moves past a text box it cannot change', () => {
    const { editor, dispose } = mountStories(everyStoryDocx());
    cleanups.push(dispose);
    const search = createDocumentSearch(editor);
    const total = search.find('Beta').length;
    expect(total).toBeGreaterThan(4);
    const refused: string[] = [];
    for (let press = 0; press <= total * 2 && editor.findMatches('Beta').length > 0; press += 1) {
      const result = search.replace('Gamma');
      if (!result.ok) refused.push(result.code);
      if (refused.length > 2) break;
    }
    // Only the text box keeps its text: replaceMatch refuses it.
    expect(editor.findMatches('Beta')).toHaveLength(1);
    expect(refused).toContain('unsupported');
    const parts = storyXml(editor);
    for (const name of ['header1', 'footer1', 'footnotes', 'endnotes']) {
      const part = Object.entries(parts).find(([key]) => key.includes(name))?.[1] ?? '';
      expect(part, name).toContain('Gamma');
      expect(part, name).not.toContain('Beta');
    }
  });

  test('wraps to the first match after the last one, and clears at the last replacement', () => {
    const { editor } = mount(p('one Supplier'));
    const search = createDocumentSearch(editor);
    search.find('Supplier');
    search.next();
    expect(search.replace('Vendor').ok).toBe(true);
    expect(search.getState()).toMatchObject({ activeIndex: -1, matches: [] });
    expect(search.replace('Vendor')).toMatchObject({ ok: false, code: 'notFound' });
  });

  test('runs a typed query that waits for its debounce', () => {
    const { editor } = mount();
    const search = createDocumentSearch(editor);
    search.setQuery('signs');
    expect(search.getState().isPending).toBe(true);
    search.replace('agrees');
    expect(search.getState()).toMatchObject({ isPending: false, activeIndex: 0 });
  });

  test('records a tracked replacement in suggesting mode and goes past the struck text', () => {
    const { editor, xml } = mount();
    expect(editor.setEditingMode('suggesting').ok).toBe(true);
    const search = createDocumentSearch(editor);
    search.find('Supplier');
    search.next();
    expect(search.replace('Vendor')).toMatchObject({ ok: true, changed: true });
    expect(xml()).toMatch(/<w:del w:author="Grace Hopper"[^>]*><w:r><w:delText>Supplier/);
    expect(xml()).toMatch(/<w:ins w:author="Grace Hopper"[^>]*><w:r><w:t>Vendor/);
    // The struck "Supplier" is still found; the search goes to the next live match.
    const active = search.getState().activeMatch!;
    expect(active.text).toBe('Supplier');
    expect(active.start).toBeGreaterThan(14);
    // Replace on struck text is refused, and the search moves on.
    search.goTo(0);
    expect(search.replace('Vendor')).toMatchObject({ ok: false, code: 'unsupported' });
    expect(search.getState().activeIndex).toBe(1);
  });
});

describe('DocumentSearch.replaceAll', () => {
  test('replaces every match as one undo step and reports the count', () => {
    const { editor, xml } = mount();
    const search = createDocumentSearch(editor);
    search.find('supplier');
    const result = search.replaceAll('Vendor');
    expect(result).toMatchObject({ ok: true, replacements: { replaced: 3, skipped: 0 } });
    expect(search.getState()).toMatchObject({ matches: [], activeIndex: -1 });
    expect(xml()).toContain('Vendor pays Vendor.');
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(xml()).toContain('Supplier pays Supplier.');
    expect(xml()).toContain('The Supplier signs.');
  });

  test('leaves no current match when the replacement makes new matches', () => {
    const { editor } = mount(p('cat and cat'));
    const search = createDocumentSearch(editor);
    search.find('cat');
    search.next();
    expect(search.replaceAll('cats')).toMatchObject({ replacements: { replaced: 2 } });
    expect(search.getState().activeIndex).toBe(-1);
    expect(search.getState().matches).toHaveLength(2);
  });

  test('follows match case and whole words', () => {
    const { editor } = mount(p('Cat cat cats'));
    const search = createDocumentSearch(editor);
    search.find('cat', { matchCase: true, wholeWord: true });
    expect(search.replaceAll('dog')).toMatchObject({ replacements: { replaced: 1 } });
    expect(editor.findMatches('Cat dog cats')).toHaveLength(1);
  });

  test('refuses an empty query', () => {
    const { editor } = mount();
    const search = createDocumentSearch(editor);
    expect(search.replaceAll('x')).toMatchObject({ ok: false, code: 'invalidArgs' });
  });

  test('records tracked replacements in suggesting mode', () => {
    const { editor } = mount();
    expect(editor.setEditingMode('suggesting').ok).toBe(true);
    const search = createDocumentSearch(editor);
    search.find('Supplier');
    expect(search.replaceAll('Vendor')).toMatchObject({ replacements: { replaced: 3 } });
    expect(editor.getTrackedChanges()).toHaveLength(6);
  });
});
