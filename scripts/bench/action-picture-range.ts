import { expect, spyOn } from 'bun:test';
import { docx } from '../../packages/core/src/editor/__tests__/paginated-surface-fixtures.ts';
import { createDocxEditor } from '../../packages/core/src/editor/docx-editor.ts';
import { toolbarCommandState } from '../../packages/core/src/editor/toolbar-commands.ts';
import * as bookmarks from '../../packages/core/src/store/package/bookmark-list.ts';
import * as preview from '../../packages/core/src/store/store/range-deletion-preview.ts';
import { storyParagraphOrder } from '../../packages/core/src/editor/surface-scope.ts';
import { indexPositions } from '../../packages/core/src/layout/document-order.ts';
import { findNode } from '../../packages/core/src/store/package/ooxml-edit.ts';
import { carriedFieldDepth } from '../../packages/core/src/store/store/cross-paragraph-field.ts';
import { withBody } from '../../packages/core/src/store/store/whole-body-removal.ts';
import { observeStoryOrder } from './action-story-order.ts';
import { reads } from './read-registry.ts';

// A caption contains a w:fldSimple (CT_SimpleField, ECMA-376 Part 1 §17.16.19).
// A partial selection beside the field can refuse an image after the join.
export function checkPictureRange(size: number, marked = false) {
  const run = (text: string) => '<w:r><w:t>' + text + '</w:t></w:r>';
  // w:bookmarkStart (CT_Bookmark, §17.13.6.2) and w:bookmarkEnd
  // (CT_MarkupRange, §17.13.6.1) either go together or span an endpoint.
  const lines = Array.from({ length: size }, (_, i) => {
    const content = run('Line ' + i);
    if (!marked || !i) return '<w:p>' + content + '</w:p>';
    return (
      '<w:p><w:bookmarkStart w:id="' +
      i +
      '" w:name="Line' +
      i +
      '"/>' +
      content +
      '<w:bookmarkEnd w:id="' +
      i +
      '"/></w:p>'
    );
  });
  const caption =
    '<w:p>' +
    run('Fig.') +
    '<w:fldSimple w:instr=" SEQ Figure ">' +
    run('19') +
    '</w:fldSimple>' +
    run(' Caption') +
    '</w:p>';
  const container = document.createElement('div');
  const editor = createDocxEditor({
    container,
    document: docx(lines.join('') + caption + lines[0]),
  });
  const probe = spyOn(preview, 'previewRangeDeletion');
  const pairs = spyOn(bookmarks, 'listBookmarkPairs');
  let restore = () => {};
  try {
    const surface = editor.surface!;
    const ids = surface.session.paragraphIds();
    expect(ids).toHaveLength(size + 2);
    const session = surface.session;
    const source = session.part();
    const body = source.root.children.find((child) => child.kind === 'body');
    if (body?.kind !== 'body') throw new Error('missing body');
    // Body children are frozen. Observe the same children behind a read-only
    // proxy. Keep the root and position index stable across toolbar queries.
    let blocks = 0;
    const children = new Proxy(body.children, {
      get(target, key, receiver) {
        if (typeof key === 'string' && /^\d+$/.test(key)) blocks++;
        return Reflect.get(target, key, receiver);
      },
    });
    const part = withBody(source, body, { ...body, children });
    const owner = spyOn(session, 'part').mockReturnValue(part);
    const all = spyOn(session, 'paragraphIds');
    const inScope = spyOn(session, 'paragraphIdsIn');
    restore = () => {
      inScope.mockRestore();
      all.mockRestore();
      owner.mockRestore();
    };
    const order = storyParagraphOrder(session, { kind: 'body' });
    indexPositions(order);
    findNode(part, ids[0]!);
    carriedFieldDepth(part, ids[0]!);
    const command = (limit: number, listLimit = 0) => {
      pairs.mockClear();
      let slots = 0;
      blocks = 0;
      all.mockClear();
      inScope.mockClear();
      const state = observeStoryOrder(
        order,
        () => slots++,
        () => toolbarCommandState(editor, 'image.insert')
      );
      for (const call of [...all.mock.results, ...inScope.mock.results]) {
        if (call.type === 'return' && Array.isArray(call.value)) slots += call.value.length;
      }
      const requests = pairs.mock.calls.length;
      if (requests !== listLimit)
        throw new Error(
          'editor.image requested the bookmark list ' +
            requests +
            ' times (expected ' +
            listLimit +
            ') for ' +
            size +
            ' paragraphs at ' +
            reads['editor.image'].owner
        );
      if (slots || blocks > limit)
        throw new Error(
          'editor.image read ' +
            slots +
            ' story positions (limit 0), ' +
            blocks +
            ' body children (limit ' +
            limit +
            ') at ' +
            reads['editor.image'].owner
        );
      expect(blocks).toBe(limit);
      return state;
    };
    let covered = -1;
    const point = (index: number, offset: number) => ({ paragraphId: ids[index]!, offset });
    const check = (end: number, offset: number, enabled: boolean, reverse = false) => {
      const first = point(0, 1),
        last = point(end, offset);
      probe.mockClear();
      surface.setSelection(reverse ? { anchor: last, head: first } : { anchor: first, head: last });
      // Include the first uncached pair scan. Every later range uses the same part.
      const cold = marked && covered < 0;
      const state = command(
        2 + Math.max(0, end - covered) + (cold ? body.children.length : 0),
        cold ? 1 : 0
      );
      covered = Math.max(end, covered);
      expect(state.enabled).toBe(enabled);
      const operations = probe.mock.calls.reduce((n, [, ops]) => n + ops.length, 0);
      if (operations > 3)
        throw new Error(
          'editor.image previewed ' +
            operations +
            ' operations (limit 3) for ' +
            size +
            ' paragraphs at ' +
            reads['editor.image'].owner
        );
      if (end !== size && !(marked && end < size)) expect(probe.mock.calls).toHaveLength(0);
      else {
        expect(probe.mock.calls).toHaveLength(1);
        const [part, ops] = probe.mock.calls[0]!;
        const body = part.root.children.find((child) => child.kind === 'body');
        if (body?.kind !== 'body') throw new Error('missing preview body');
        expect(body.children).toHaveLength(2);
        expect(ops.map((op) => op.op)).toEqual(['deleteText', 'deleteText', 'joinParagraphs']);
      }
      probe.mockClear();
      expect(command(2)).toEqual(state);
      expect(probe.mock.calls).toHaveLength(0);
    };
    check(size - 1, 1, true, true);
    if (marked) {
      check(size - 2, 2, true);
      check(size - 2, ('Line ' + (size - 2)).length, true);
    }
    check(size, 3, true);
    check(size, 4, false);
    check(size, 5, true, true);
    check(size + 1, 2, true);
    // A short selection takes the full preview. Confirm the probe sees the extra work.
    probe.mockClear();
    surface.setSelection({ anchor: point(0, 1), head: point(4, 1) });
    expect(toolbarCommandState(editor, 'image.insert').enabled).toBe(true);
    expect(probe.mock.calls[0]?.[1].length).toBeGreaterThan(3);
  } finally {
    restore();
    pairs.mockRestore();
    probe.mockRestore();
    editor.destroy();
    container.remove();
  }
}
