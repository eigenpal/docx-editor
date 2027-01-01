// Text typed in a content control at the edge of a tracked deletion.
//
// The control (`w:sdt`, CT_SdtRun, ECMA-376 Part 1, §17.5.2.31) owns the text. The deletion in it
// (`w:del`, §17.13.5.14) does not: text in a deletion goes when the deletion is accepted.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { createDocxEditor } from '../docx-editor.ts';
import { docx, paragraph } from './paginated-surface-fixtures.ts';
import { stubReviewModule } from './review-test-module.ts';

const mark = (author: string) => `w:id="9" w:author="${author}" w:date="2026-12-01T10:00:00Z"`;
const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
const struck = (author: string) =>
  `<w:del ${mark(author)}><w:r><w:rPr><w:b/></w:rPr><w:delText>SS</w:delText></w:r></w:del>`;
const moved = (author: string) =>
  `<w:moveFrom ${mark(author)}><w:r><w:t>SS</w:t></w:r></w:moveFrom>`;

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()));

function open(content: string, kind: string, offset: number) {
  const container = document.createElement('div');
  document.body.append(container);
  const sdt = `<w:sdt><w:sdtPr><w:${kind}/></w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
  const editor = createDocxEditor({
    container,
    document: docx(`<w:p>${run('q')}${sdt}${run('z')}</w:p>${paragraph('end')}`),
    fonts: [],
    author: 'Ada',
    modules: [stubReviewModule()],
  });
  cleanups.push(() => {
    editor.destroy();
    container.remove();
  });
  const surface = editor.surface!;
  const caret = { paragraphId: surface.session.paragraphIds()[0]!, offset };
  surface.setSelection({ anchor: caret, head: caret });
  const xml = async () =>
    strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
  /** The control in `[]`, and the deletion in `<>`. */
  const saved = async () =>
    ((await xml()).match(/<[^>]*>|[^<]+/g) ?? [])
      .map((part) => {
        if (!part.startsWith('<')) return part;
        if (/^<w:sdt>$/.test(part)) return '[';
        if (/^<\/w:sdt>$/.test(part)) return ']';
        if (/^<w:(del|moveFrom) /.test(part)) return '<';
        return /^<\/w:(del|moveFrom)>$/.test(part) ? '>' : '';
      })
      .join('')
      .split('end')[0]!;
  return { surface, saved, xml };
}

describe.each(['text', 'richText'])('a %s control', (kind) => {
  describe.each(['Ada', 'Bob'])("with %s's deletion", (author) => {
    test.each([
      ['at the end, before the deletion', run('ab') + struck(author), 3, 'q[abXY<SS>]z'],
      ['at the start, before the deletion', struck(author) + run('ab'), 1, 'q[XY<SS>ab]z'],
      [
        'before a deletion in the middle',
        run('ab') + struck(author) + run('c'),
        3,
        'q[abXY<SS>c]z',
      ],
      ['a deletion that holds all the text', struck(author), 1, 'q[XY<SS>]z'],
      ['before text that moved away', run('ab') + moved(author), 3, 'q[abXY<SS>]z'],
    ])('%s', async (_, content, offset, expected) => {
      const { surface, saved, xml } = open(content, kind, offset);
      const original = await saved();
      surface.type('X');
      surface.type('Y');
      expect(await saved()).toBe(expected);
      expect(await xml()).not.toMatch(/<w:delText[^>]*>[^<]*[XY]/);
      while (surface.state().canUndo) surface.undo();
      expect(await saved()).toBe(original);
      while (surface.state().canRedo) surface.redo();
      expect(surface.session.applyTreeOps([{ op: 'acceptAllRevisions' }]).committed).toBe(true);
      expect(await saved()).toBe(expected.replace('<SS>', ''));
    });
  });
});
