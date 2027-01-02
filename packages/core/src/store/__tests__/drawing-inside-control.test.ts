// `insertDrawing` with `inside` puts a `w:drawing` (ECMA-376 Part 1, §17.3.3.9) in the content
// control (`w:sdt`, §17.5.2.31) that the op names. It replaces a placeholder (`w:showingPlcHdr`,
// §17.5.2.39) as typed text does. The store refuses an op whose control does not hold the offset.

import { describe, expect, test } from 'bun:test';
import { buildInlinePictureDrawing } from '../package/drawing-package-edit.ts';
import {
  readOoxmlPart,
  serializeOoxmlPart,
  type OoxmlDrawingNode,
  type OoxmlNode,
} from '../package/ooxml-tree.ts';
import { applyTreeOp, validateTreeOp, type TreeDocOp } from '../store/tree-ops.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
const control = (content: string, properties = '') =>
  `<w:sdt><w:sdtPr>${properties}</w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
const PROMPT = '<w:showingPlcHdr/>';
const REVISION = { author: 'Ada', date: '2026-12-01T10:00:00Z' };

function load(content: string) {
  const result = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body><w:p>${content}</w:p></w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!result.ok) throw new Error(result.reason);
  const ids = { paragraph: [] as string[], contentControl: [] as string[] };
  const walk = (node: OoxmlNode): void => {
    if (node.kind === 'paragraph' || node.kind === 'contentControl') ids[node.kind].push(node.id);
    if (node.kind !== 'textValue') node.children.forEach(walk);
  };
  walk(result.part.root);
  const op = (offset: number, extra: object = { inside: ids.contentControl[0] }) =>
    ({
      op: 'insertDrawing',
      paragraphId: ids.paragraph[0]!,
      offset,
      drawing: buildInlinePictureDrawing({
        docPrId: 1,
        relationshipId: 'rId1',
        extentEmu: { cx: 12700, cy: 12700 },
      }) as OoxmlDrawingNode,
      ...extra,
    }) as TreeDocOp;
  const insert = (offset: number, extra?: object) => {
    const applied = applyTreeOp(result.part, op(offset, extra));
    if (!applied.ok) throw new Error(applied.reason);
    return serializeOoxmlPart(applied.part)
      .replace(/^.*?<w:p>|<\/w:p>.*$/gs, '')
      .replace(/<w:drawing[ >].*?<\/w:drawing>/gs, 'D')
      .replace(/<w:sdtPr>.*?<\/w:sdtPr>|<w:sdtPr\/>/gs, (match) =>
        match.includes('showingPlcHdr') ? '~' : ''
      )
      .replace(/<w:sdt>/g, '[')
      .replace(/<\/w:sdt>/g, ']')
      .replace(/<\/?w:(r|t|sdtContent)( [^>]*)?>/g, '');
  };
  return { part: result.part, controls: ids.contentControl, op, insert };
}

describe('a drawing inside a named control', () => {
  test('replaces the placeholder', () => {
    expect(load(run('a') + control(run('Hint'), PROMPT) + run('z')).insert(1)).toBe('a[D]z');
  });

  test('goes into an empty control and into a value', () => {
    expect(load(run('a') + control('') + run('z')).insert(1)).toBe('a[D]z');
    expect(load(run('a') + control(run('xy')) + run('z')).insert(1)).toBe('a[Dxy]z');
    expect(load(run('a') + control(run('xy')) + run('z')).insert(3)).toBe('a[xyD]z');
  });

  test('is refused when the op and the control do not agree', () => {
    const loaded = load(run('ab') + control(run('xy')) + run('z'));
    const inside = loaded.controls[0]!;
    expect(validateTreeOp(loaded.part, loaded.op(2))).toBeNull();
    expect(validateTreeOp(loaded.part, loaded.op(0))).not.toBeNull();
    expect(validateTreeOp(loaded.part, loaded.op(2, { inside: 'missing' }))).not.toBeNull();
    expect(validateTreeOp(loaded.part, loaded.op(2, { inside, revision: REVISION }))).toBe(
      'invalid-property-value'
    );
  });

  test('is refused by a locked control', () => {
    const loaded = load(control(run('xy'), '<w:lock w:val="contentLocked"/>') + run('z'));
    expect(validateTreeOp(loaded.part, loaded.op(1))).not.toBeNull();
  });
});
