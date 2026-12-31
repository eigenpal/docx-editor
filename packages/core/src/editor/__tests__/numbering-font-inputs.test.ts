import { describe, expect, test } from 'bun:test';
import { TreeDocumentStore } from '../../store/store/tree-store.ts';
import type { OoxmlElement, OoxmlNode } from '../../store/package/ooxml-tree.ts';
import { bodyOf, buildPackage } from '../../store/__tests__/clipboard-fragment-fixtures.ts';
import { numberingFontInputs, sameNumberingFontInputs } from '../numbering-font-inputs.ts';

const item = (text: string) =>
  `<w:p><w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
const plain = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const body = (...blocks: string[]) =>
  bodyOf(buildPackage(blocks.join('')).parts.get('/word/document.xml')!);
const withChildren = (node: OoxmlElement, children: readonly OoxmlNode[]) =>
  ({ ...node, children }) as OoxmlElement;

/** The answer from every paragraph, which the comparison must give without reading them. */
const sameLists = (before: OoxmlElement, after: OoxmlElement) =>
  JSON.stringify(numberingFontInputs([before])) === JSON.stringify(numberingFontInputs([after]));

describe('comparing the inputs of marker fonts', () => {
  const before = body(item('a'), plain('b'), item('c'), plain('d'), item('e'));
  const [a, b, c, d, e] = before.children;
  const other = body(item('x'), plain('y')).children;

  const edits: Record<string, readonly OoxmlNode[]> = {
    none: [a!, b!, c!, d!, e!],
    'new text': [withChildren(a as OoxmlElement, (a as OoxmlElement).children), b!, c!, d!, e!],
    'one item removed': [a!, b!, d!, e!],
    'one item added': [a!, b!, other[0]!, c!, d!, e!],
    'one item replaced': [other[0]!, b!, c!, d!, e!],
    'one plain paragraph added': [a!, b!, other[1]!, c!, d!, e!],
    'one plain paragraph removed': [a!, b!, c!, e!],
    'all plain paragraphs removed': [a!, c!, e!],
    'an item instead of a plain paragraph': [a!, other[0]!, c!, d!, e!],
  };
  for (const [name, children] of Object.entries(edits))
    test(`agrees with the inputs of the whole body: ${name}`, () => {
      const after = withChildren(before, children);
      expect(sameNumberingFontInputs([before], [after])).toBe(sameLists(before, after));
      expect(sameNumberingFontInputs([after], [before])).toBe(sameLists(before, after));
    });

  test('reads through tables and text boxes', () => {
    const nested = body(
      `<w:tbl><w:tr><w:tc>${item('a')}</w:tc><w:tc>${plain('b')}</w:tc></w:tr></w:tbl>`,
      `<w:p><w:r><w:pict><v:shape xmlns:v="urn:schemas-microsoft-com:vml"><v:textbox><w:txbxContent>${item('c')}</w:txbxContent></v:textbox></v:shape></w:pict></w:r></w:p>`
    );
    /** `nested` with every paragraph properties node that holds `numPr` rebuilt, or only text. */
    const rebuild = (node: OoxmlNode, kind: string): OoxmlNode =>
      node.kind === 'textValue'
        ? node
        : withChildren(
            node.kind === kind ? { ...node } : node,
            node.children.map((child) =>
              child.kind === kind ? { ...child } : rebuild(child, kind)
            )
          );
    const keepProperties = (node: OoxmlNode): OoxmlNode =>
      node.kind === 'textValue' || node.kind === 'paragraphProperties'
        ? node
        : withChildren(node, node.children.map(keepProperties));
    expect(sameNumberingFontInputs([nested], [keepProperties(nested) as OoxmlElement])).toBe(true);
    expect(
      sameNumberingFontInputs([nested], [rebuild(nested, 'paragraphProperties') as OoxmlElement])
    ).toBe(false);
  });

  test('typing keeps the inputs, and a new list level changes them', () => {
    const pkg = buildPackage([item('a'), plain('b')].join(''));
    const store = new TreeDocumentStore(pkg.parts.get(pkg.mainDocumentPart)!);
    const first = store.part.root;
    const paragraphId = bodyOf(store.part).children[0]!.id;
    store.transact((tx) => tx.apply({ op: 'insertText', paragraphId, offset: 1, text: 'z' }));
    expect(store.part.root).not.toBe(first);
    expect(sameNumberingFontInputs([first], [store.part.root])).toBe(true);
    store.transact((tx) => tx.apply({ op: 'setListNumbering', paragraphId, numId: '1', level: 1 }));
    expect(sameNumberingFontInputs([first], [store.part.root])).toBe(false);
  });
});
