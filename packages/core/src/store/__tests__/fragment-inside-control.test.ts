// `insertFragment` with `inside` puts the content of one paragraph in the content control (`w:sdt`,
// ECMA-376 Part 1, §17.5.2.31) that the op names. It replaces a placeholder (`w:showingPlcHdr`,
// §17.5.2.39) as typed text does. The store refuses a fragment that one control cannot hold.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, serializeOoxmlPart, type OoxmlNode } from '../package/ooxml-tree.ts';
import { applyTreeOp, validateTreeOp, type TreeDocOp } from '../store/tree-ops.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const run = (text: string, properties = '') =>
  `<w:r>${properties && `<w:rPr>${properties}</w:rPr>`}<w:t>${text}</w:t></w:r>`;
const control = (content: string, properties = '') =>
  `<w:sdt><w:sdtPr>${properties}</w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
const PROMPT = '<w:showingPlcHdr/>';

function read(content: string) {
  const result = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body>${content}</w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!result.ok) throw new Error(result.reason);
  const ids = { paragraph: [] as string[], contentControl: [] as string[] };
  const walk = (node: OoxmlNode): void => {
    if (node.kind === 'paragraph' || node.kind === 'contentControl') ids[node.kind].push(node.id);
    if (node.kind !== 'textValue') node.children.forEach(walk);
  };
  walk(result.part.root);
  return { part: result.part, ids };
}

/** The blocks of a fragment, with ids that the target part does not have. */
function blocksOf(...paragraphs: string[]): readonly OoxmlNode[] {
  const { part } = read(paragraphs.map((content) => `<w:p>${content}</w:p>`).join(''));
  const fresh = (node: OoxmlNode): OoxmlNode =>
    ({
      ...node,
      id: `pasted-${node.id}`,
      ...(node.kind === 'textValue' ? {} : { children: node.children.map(fresh) }),
    }) as OoxmlNode;
  const body = part.root.kind === 'textValue' ? undefined : part.root.children[0];
  return body && body.kind !== 'textValue' ? body.children.map(fresh) : [];
}

const PASTED = run('B', '<w:b/>') + run('c');

function load(content: string) {
  const { part, ids } = read(`<w:p>${content}</w:p>`);
  const op = (offset: number, extra: object = {}) =>
    ({
      op: 'insertFragment',
      paragraphId: ids.paragraph[0]!,
      offset,
      blocks: blocksOf(PASTED),
      inside: ids.contentControl[0],
      ...extra,
    }) as TreeDocOp;
  const insert = (offset: number) => {
    const applied = applyTreeOp(part, op(offset));
    if (!applied.ok) throw new Error(applied.reason);
    const shape = serializeOoxmlPart(applied.part)
      .replace(/^.*?<w:p>|<\/w:p>.*$/gs, '')
      .replace(/<w:b\/>/g, '!')
      .replace(/<w:sdtPr>.*?<\/w:sdtPr>|<w:sdtPr\/>/gs, (match) =>
        match.includes('showingPlcHdr') ? '~' : ''
      )
      .replace(/<w:sdt>/g, '[')
      .replace(/<\/w:sdt>/g, ']')
      .replace(/<\/?w:(r|rPr|t|sdtContent)( [^>]*)?\/?>/g, '');
    return { shape, caret: applied.effect.caret?.offset };
  };
  return { part, op, insert };
}

describe('a fragment inside a named control', () => {
  test('replaces the placeholder from any offset in it', () => {
    const { insert } = load(run('a') + control(run('Hint'), PROMPT) + run('z'));
    expect(insert(1)).toEqual({ shape: 'a[!Bc]z', caret: 3 });
    expect(insert(3)).toEqual({ shape: 'a[!Bc]z', caret: 3 });
  });

  test('goes into an empty control and into a value', () => {
    expect(load(run('a') + control('') + run('z')).insert(1).shape).toBe('a[!Bc]z');
    const { insert } = load(run('a') + control(run('xy')) + run('z'));
    expect(insert(1)).toEqual({ shape: 'a[!Bcxy]z', caret: 3 });
    expect(insert(2)).toEqual({ shape: 'a[x!Bcy]z', caret: 4 });
    expect(insert(3)).toEqual({ shape: 'a[xy!Bc]z', caret: 5 });
  });

  test('takes the place of a temporary control', () => {
    const { insert } = load(run('a') + control(run('Hint'), `<w:temporary/>${PROMPT}`) + run('z'));
    expect(insert(1)).toEqual({ shape: 'a!Bcz', caret: 3 });
  });

  test('is refused when the op and the control do not agree', () => {
    const { part, op } = load(run('ab') + control(run('xy')) + run('z'));
    expect(validateTreeOp(part, op(2))).toBeNull();
    expect(validateTreeOp(part, op(0))).not.toBeNull();
    expect(validateTreeOp(part, op(2, { inside: 'missing' }))).not.toBeNull();
  });

  test('is refused for blocks when the control is only part of the paragraph', () => {
    const { part, op } = load(control(run('xy')) + run('z'));
    const refused = 'fragment-invalid-block';
    expect(validateTreeOp(part, op(1, { blocks: blocksOf(run('B'), run('c')) }))).toBe(refused);
    expect(validateTreeOp(part, op(1, { lastMarkCovered: true }))).toBe(refused);
  });

  test('is refused by a locked control', () => {
    const { part, op } = load(control(run('xy'), '<w:lock w:val="contentLocked"/>') + run('z'));
    expect(validateTreeOp(part, op(1))).not.toBeNull();
  });
});

describe('blocks inside a control around the whole paragraph (`CT_SdtBlock`, §17.5.2.29)', () => {
  const edit = (content: string, offset: number, extra: object = {}) => {
    const { part, ids } = read(content);
    const op = {
      op: 'insertFragment',
      paragraphId: ids.paragraph[0]!,
      offset,
      blocks: blocksOf(run('Bob'), run('Cy')),
      inside: ids.contentControl[0],
      ...extra,
    } as TreeDocOp;
    const applied = applyTreeOp(part, op);
    if (!applied.ok) return applied.reason;
    return serializeOoxmlPart(applied.part)
      .replace(/^.*?<w:body>|<\/w:body>.*$/gs, '')
      .replace(/<w:sdtPr>.*?<\/w:sdtPr>|<w:sdtPr\/>/gs, (match) =>
        match.includes('showingPlcHdr') ? '~' : ''
      )
      .replace(/<w:sdt>/g, '[')
      .replace(/<\/w:sdt>/g, ']')
      .replace(/<w:p[ >]/g, '|$&')
      .split(/<[^>]*>/)
      .join('');
  };
  const paragraph = `<w:p>${run('Hint')}</w:p>`;

  test('replace the placeholder from any offset in it', () => {
    for (const offset of [0, 2, 4])
      expect(edit(control(paragraph, PROMPT), offset)).toBe('[|Bob|Cy]');
  });

  test('go into a value', () => {
    expect(edit(control(paragraph), 2)).toBe('[|HiBob|Cynt]');
  });

  test('take the place of a temporary control', () => {
    expect(edit(control(paragraph, `<w:temporary/>${PROMPT}`), 0)).toBe('|Bob|Cy');
  });

  test('replace the placeholder when the last paragraph mark is covered', () => {
    const covered = { lastMarkCovered: true };
    expect(edit(control(paragraph, PROMPT), 0, covered)).toBe('[|Bob|Cy]');
  });

  test('are refused by a locked control', () => {
    const locked = `<w:lock w:val="contentLocked"/>${PROMPT}`;
    expect(edit(control(paragraph, locked), 0)).toBe('locked');
  });
});
