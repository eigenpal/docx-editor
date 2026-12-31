// Find reads the text that the review view shows. No Markup and Simple Markup hide `w:del`
// (CT_RunTrackChange, ECMA-376 Part 1 §17.13.5.14), and Original hides `w:ins` (§17.13.5.18).
// All Markup shows both, so there Find reads both.

import { afterEach, describe, expect, test } from 'bun:test';
import {
  collectReviewItems,
  findNode,
  revisionItemsOf,
  serializeOoxmlPart,
} from '@docx-editor.dev/core/store';
import type { EditorModule, ReviewDisplayMode } from '../../contracts/modules.ts';
import type { DocxEditorInstance } from '../docx-editor.ts';
import { createDocumentSearch } from '../document-search.ts';
import { watchHighlights } from '../watch-highlights.ts';
import { docx } from './paginated-surface-fixtures.ts';
import { mountAnchorEditor, replacePart } from './scroll-to-anchor-fixture.ts';
import { storyParityDocx } from './story-parity-fixture.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

const STAMP = 'w:author="Ada" w:date="2026-01-05T10:00:00Z"';
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const del = (id: number, text: string) =>
  `<w:del w:id="${id}" ${STAMP}><w:r><w:delText xml:space="preserve">${text}</w:delText></w:r></w:del>`;
const ins = (id: number, text: string) => `<w:ins w:id="${id}" ${STAMP}>${run(text)}</w:ins>`;

// Accepted: "We receive goods from the supplier." and "Pay the Vendor fee."
// Rejected: "We recieve goods from the former supplier." and "Pay the fee."
const BODY =
  `<w:p>${run('We rec')}${del(1, 'ie')}${ins(2, 'ei')}${run('ve goods from the ')}` +
  `${del(3, 'former ')}${run('supplier.')}</w:p>` +
  `<w:p>${run('Pay the ')}${ins(4, 'Vendor ')}${run('fee.')}</w:p>`;

const REVIEW: EditorModule = {
  id: 'review',
  review: {
    displayModes: ['all-markup', 'simple-markup', 'proposed', 'original'],
    collectReviewItems,
    revisionItemsOfParagraph: (part, paragraphId) => {
      const paragraph = findNode(part, paragraphId);
      if (!paragraph || paragraph.kind !== 'paragraph') return [];
      return revisionItemsOf({ ...part, root: paragraph });
    },
  },
};

function mount(reviewDisplayMode?: ReviewDisplayMode, body = BODY) {
  const mounted = mountAnchorEditor(
    docx(body),
    reviewDisplayMode ? { modules: [REVIEW], reviewDisplayMode } : {}
  );
  cleanups.push(mounted.destroy);
  const editor = mounted.editor as DocxEditorInstance;
  const xml = () => serializeOoxmlPart(editor.surface!.session.part());
  const counts = () =>
    Object.fromEntries(
      ['receive', 'recieve', 'the supplier', 'former', 'Vendor', 'the fee'].map((query) => [
        query,
        editor.findMatches(query).length,
      ])
    );
  return { editor, xml, counts };
}

const ACCEPTED = { receive: 1, recieve: 0, 'the supplier': 1, former: 0, Vendor: 1, 'the fee': 0 };
const REJECTED = { receive: 0, recieve: 1, 'the supplier': 0, former: 1, Vendor: 0, 'the fee': 1 };
const BOTH = { receive: 0, recieve: 0, 'the supplier': 0, former: 1, Vendor: 1, 'the fee': 0 };

describe('Find in a review view', () => {
  test('an editor without a review module finds the text with every change accepted', () => {
    expect(mount().counts()).toEqual(ACCEPTED);
  });

  test.each([
    ['proposed', ACCEPTED],
    ['simple-markup', ACCEPTED],
    ['original', REJECTED],
    ['all-markup', BOTH],
  ] as const)('%s finds the text it shows', (view, expected) => {
    expect(mount(view).counts()).toEqual(expected);
  });

  test('a match reports its own text and context as the view shows them', () => {
    const [match] = mount('proposed').editor.findMatches('receive');
    expect(match).toMatchObject({
      text: 'receive',
      contextBefore: 'We ',
      contextAfter: ' goods from the supplier.',
    });
  });

  test('an open search follows a change of view', () => {
    const { editor } = mount('all-markup');
    const search = createDocumentSearch(editor);
    search.find('receive');
    const show = (mode: ReviewDisplayMode) => {
      expect(editor.exec({ type: 'setReviewDisplayMode', mode }).ok).toBe(true);
      return search.getState().matches.length;
    };
    expect(search.getState().matches).toHaveLength(0);
    expect(show('proposed')).toBe(1);
    expect(show('original')).toBe(0);
    expect(show('simple-markup')).toBe(1);
    expect(show('all-markup')).toBe(0);
  });
});

describe('Find reads the same view everywhere', () => {
  const p = (...content: string[]) => `<w:p>${content.join('')}</w:p>`;
  const counts = (editor: DocxEditorInstance, ...queries: string[]) =>
    queries.map((query) => editor.findMatches(query).length);

  // CT_RunTrackChange: `w:moveFrom` §17.13.5.22 and `w:moveTo` §17.13.5.25.
  const MOVES = p(
    run('a '),
    `<w:moveFrom w:id="1" ${STAMP}>${run('source ')}</w:moveFrom>`,
    run('b '),
    `<w:moveTo w:id="2" ${STAMP}>${run('target ')}</w:moveTo>`,
    run('c')
  );

  test('moved text is found where the view shows it', () => {
    const queries = ['source', 'a b', 'target', 'b c'];
    expect(counts(mount('proposed', MOVES).editor, ...queries)).toEqual([0, 1, 1, 0]);
    expect(counts(mount('original', MOVES).editor, ...queries)).toEqual([1, 0, 0, 1]);
  });

  // A floating object has no text, so only its place in the paragraph shows that it is hidden.
  const FLOATING =
    '<w:r><w:drawing><wp:anchor xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="1" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1"><wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="column"><wp:posOffset>0</wp:posOffset></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV><wp:extent cx="914400" cy="914400"/><wp:wrapNone/><wp:docPr id="7" name="Object"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="x"/></a:graphic></wp:anchor></w:drawing></w:r>';

  test.each([
    ['original', 'ins'],
    ['original', 'moveTo'],
    ['proposed', 'del'],
    ['proposed', 'moveFrom'],
  ] as const)('in %s, a replacement keeps a floating object in a hidden w:%s', (view, element) => {
    const hidden = `<w:${element} w:id="1" ${STAMP}>${FLOATING}</w:${element}>`;
    const { editor, xml } = mount(view, p(run('one '), hidden, run('two')));
    const before = xml();
    const [match] = editor.findMatches('one two');
    const command = { type: 'replaceMatch', match: match!, text: 'new' } as const;
    expect(editor.can(command)).toMatchObject({ ok: false, code: 'unsupported' });
    expect(editor.exec(command)).toMatchObject({ ok: false, code: 'unsupported' });
    expect(editor.exec({ type: 'replaceAllMatches', query: 'one two', text: 'new' })).toMatchObject(
      {
        replacements: { replaced: 0, skipped: 1 },
      }
    );
    expect(xml()).toBe(before);
    expect(editor.selectMatch(match!).ok).toBe(true);
  });

  test('a match from All Markup does not replace text that Original hides', () => {
    const { editor, xml } = mount('all-markup', p(run('one '), ins(1, 'new '), run('two')));
    const before = xml();
    const [match] = editor.findMatches('one new two');
    expect(editor.exec({ type: 'setReviewDisplayMode', mode: 'original' }).ok).toBe(true);
    expect(editor.exec({ type: 'replaceMatch', match: match!, text: 'x' })).toMatchObject({
      ok: false,
      code: 'unsupported',
    });
    expect(xml()).toBe(before);
  });

  test('a match in a header follows the view', () => {
    const xml = p(run('Head '), del(1, 'gone '), run('line'));
    const bytes = replacePart(storyParityDocx(), 'word/header1.xml', (part) =>
      part.replace(/(<w:hdr[^>]*>).*(<\/w:hdr>)/s, `$1${xml}$2`)
    );
    const header = (reviewDisplayMode: ReviewDisplayMode) => {
      const mounted = mountAnchorEditor(bytes, { modules: [REVIEW], reviewDisplayMode });
      cleanups.push(mounted.destroy);
      return counts(mounted.editor as DocxEditorInstance, 'gone', 'Head line');
    };
    expect(header('proposed')).toEqual([0, 1]);
    expect(header('all-markup')).toEqual([1, 0]);
  });

  test('an open search keeps the view when an edit updates it', () => {
    const { editor } = mount('proposed', p(run('x '), del(1, 'cat '), run('cat')));
    const search = createDocumentSearch(editor);
    expect(search.find('cat')).toHaveLength(1);
    expect(editor.exec({ type: 'insertText', text: 'cat ' }).ok).toBe(true);
    search.next();
    expect(search.getState().matches).toHaveLength(2);
  });

  test('a reviewer filter keeps painted text findable', () => {
    const { editor } = mount('original', p(run('keep '), ins(1, 'fresh '), run('tail')));
    const search = createDocumentSearch(editor);
    expect(search.find('fresh')).toHaveLength(0);
    // A hidden reviewer's changes paint as accepted, so the insertion is on the page.
    editor.surface!.setRevisionAuthorVisible('Ada', false);
    expect(search.getState().matches).toHaveLength(1);
  });

  test('watched highlights follow a change of view', () => {
    const { editor } = mount('proposed');
    const watch = watchHighlights(editor, 'terms', (e) => e.findMatches('former'));
    expect(watch.result.applied).toBe(0);
    expect(editor.exec({ type: 'setReviewDisplayMode', mode: 'all-markup' }).ok).toBe(true);
    expect(watch.result.applied).toBe(1);
    watch.stop();
  });

  test('watched highlights follow a reviewer filter', () => {
    const { editor } = mount('original', p(run('keep '), ins(1, 'fresh '), run('tail')));
    const watch = watchHighlights(editor, 'terms', (e) => e.findMatches('fresh'));
    expect(watch.result.applied).toBe(0);
    editor.surface!.setRevisionAuthorVisible('Ada', false);
    expect(watch.result.applied).toBe(1);
    watch.stop();
  });
});

describe('Replace in a review view', () => {
  const char = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
  test.each([
    ['proposed', 'keep fins'],
    ['original', 'keep fdel '],
  ] as const)('%s refuses a field result with a hidden change inside', (view, query) => {
    const { editor, xml } = mount(
      view,
      `<w:p>${run('a ')}${char('begin')}<w:r><w:instrText>REF x</w:instrText></w:r>` +
        `${char('separate')}${run('keep ')}${del(1, 'fdel ')}${ins(2, 'fins')}${char('end')}${run(' z')}</w:p>`
    );
    const before = xml();
    const [match] = editor.findMatches(query);
    expect(match).toBeDefined();
    expect(editor.exec({ type: 'replaceMatch', match: match!, text: 'ZZ' })).toMatchObject({
      ok: false,
      code: 'unsupported',
    });
    expect(xml()).toBe(before);
  });

  test.each(['reviewer', 'predicate'] as const)(
    'Replace after a %s filter ends selects the match first',
    (filter) => {
      const { editor, xml } = mount(
        'original',
        `<w:p>${run('one cat and ')}${ins(1, 'cat')}${run(' end')}</w:p>`
      );
      const surface = editor.surface!;
      if (filter === 'reviewer') surface.setRevisionAuthorVisible('Ada', false);
      else surface.setTrackedChangesFilter(() => false);
      const search = createDocumentSearch(editor);
      expect(search.find('cat')).toHaveLength(2);
      search.goTo(1);
      if (filter === 'reviewer') surface.setRevisionAuthorVisible('Ada', true);
      else surface.setTrackedChangesFilter(null);
      // No snapshot field names a predicate, so its search refreshes with the next option change.
      search.setMatchCase(true);
      expect(search.getState().matches).toHaveLength(1);
      const before = xml();
      expect(search.replace('DOG')).toEqual({ ok: true, changed: false });
      expect(xml()).toBe(before);
    }
  );

  test('Replace after a change of view selects the match first', () => {
    const { editor, xml } = mount(
      'all-markup',
      `<w:p>${run('one cat and ')}${del(1, 'cat')}${run(' end')}</w:p>`
    );
    const search = createDocumentSearch(editor);
    search.find('cat');
    search.goTo(1);
    expect(editor.exec({ type: 'setReviewDisplayMode', mode: 'proposed' }).ok).toBe(true);
    const before = xml();
    expect(search.replace('DOG')).toEqual({ ok: true, changed: false });
    expect(xml()).toBe(before);
    expect(editor.getSelectionRange()?.anchor.offset).toBe(4);
    expect(search.replace('DOG')).toMatchObject({ ok: true, changed: true });
    expect(xml()).toContain('one DOG and');
  });

  test.each([
    ['proposed', 'the supplier', 'deleted text'],
    ['original', 'the fee', 'inserted text'],
  ] as const)(
    '%s selects a match with a hidden change inside and refuses to replace it',
    (view, query, reason) => {
      const { editor, xml } = mount(view);
      const before = xml();
      const [match] = editor.findMatches(query);
      expect(match).toBeDefined();
      expect(editor.selectMatch(match!)).toEqual({ ok: true, changed: false });
      const command = { type: 'replaceMatch' as const, match: match!, text: 'ZZ' };
      const refusal = { ok: false, code: 'unsupported', reason: expect.stringContaining(reason) };
      expect(editor.can(command)).toMatchObject(refusal);
      expect(editor.exec(command)).toMatchObject(refusal);
      expect(editor.exec({ type: 'replaceAllMatches', query, text: 'ZZ' })).toMatchObject({
        changed: false,
        replacements: { replaced: 0, skipped: 1 },
      });
      expect(xml()).toBe(before);
    }
  );

  test('Replace all in Original leaves inserted text it does not show', () => {
    const { editor, xml } = mount('original');
    const before = xml();
    editor.exec({ type: 'replaceAllMatches', query: 'Vendor', text: 'ZZ' });
    expect(xml()).toBe(before);
  });

  test('a match beside a hidden change is replaced and the change stays', () => {
    const { editor, xml } = mount('original');
    const [match] = editor.findMatches('fee');
    expect(editor.exec({ type: 'replaceMatch', match: match!, text: 'price' }).ok).toBe(true);
    expect(xml()).toContain('Vendor ');
    expect(editor.findMatches('the price')).toHaveLength(1);
  });
});
