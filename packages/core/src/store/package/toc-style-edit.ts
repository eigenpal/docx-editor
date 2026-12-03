// The built-in TOC paragraph styles (`TOC1` to `TOC9`, names `toc 1` to `toc 9`), added to a
// document that does not define them when a table of contents names them on its rows.
//
// ECMA-376 Part 1: `w:style` (§17.7.4.17, `CT_Style`) with `w:name` (§17.7.4.9), `w:basedOn`
// (§17.7.4.3), `w:next` (§17.7.4.10), `w:uiPriority` (§17.7.4.19), and `w:unhideWhenUsed`
// (§17.7.4.20); rows name the style with `w:pStyle` (§17.3.1.27). Each level has spacing after
// of 100 twips (`w:spacing`, §17.3.1.33) and a left indent per level (`w:ind`, §17.3.1.12).

import type { OoxmlPackage } from './ooxml-package.ts';
import { stylesPartOf } from './ooxml-indexes.ts';
import { attributeOf, defaultStyleIdOf, ensureStyleDefinition } from './style-definition-edit.ts';
import { tocLeftIndentTwips } from './toc-build.ts';

/** The style id of a 0-based TOC level, as the rows name it. */
export function tocStyleIdOf(level: number): string {
  return `TOC${Math.max(1, Math.min(Math.trunc(level) + 1, 9))}`;
}

function nameOf(style: { readonly children: readonly unknown[] }): string | undefined {
  for (const child of style.children as readonly {
    kind: string;
    localName?: string;
    attributes?: readonly { localName: string; value: string }[];
  }[]) {
    if (child.kind === 'textValue' || child.localName !== 'name') continue;
    return child.attributes?.find((attribute) => attribute.localName === 'val')?.value;
  }
  return undefined;
}

/**
 * Package edits that define the TOC paragraph style of each level in `levels` that the
 * document does not define, by id or by name. With `createPart` false, a document without a
 * styles part gets no edit: a collaboration session never creates that part (see
 * `hyperlinkStyleFor`).
 */
export function tocStyleEdits(
  pkg: OoxmlPackage,
  levels: Iterable<number>,
  options: { readonly createPart?: boolean } = {}
): ((pkg: OoxmlPackage) => OoxmlPackage)[] {
  const root = stylesPartOf(pkg)?.root ?? null;
  if (!root && options.createPart === false) return [];
  const taken = new Set<string>();
  for (const style of root?.children ?? []) {
    if (style.kind === 'textValue' || style.localName !== 'style') continue;
    const id = attributeOf(style, 'styleId');
    if (id) taken.add(id.toLowerCase());
    const name = nameOf(style);
    if (name) taken.add(name.toLowerCase().replace(/^toc (\d)$/, 'toc$1'));
  }
  const edits: ((pkg: OoxmlPackage) => OoxmlPackage)[] = [];
  const wanted = new Set([...levels].map(tocStyleIdOf));
  for (const styleId of [...wanted].sort()) {
    if (taken.has(styleId.toLowerCase())) continue;
    const level = Number(styleId.slice(3)) - 1;
    edits.push(
      ensureStyleDefinition(styleId, (element, stylesRoot) => {
        const normal = defaultStyleIdOf(stylesRoot, 'paragraph');
        const indent = tocLeftIndentTwips(level);
        return element('style', { type: 'paragraph', styleId }, [
          element('name', { val: `toc ${level + 1}` }),
          ...(normal
            ? [element('basedOn', { val: normal }), element('next', { val: normal })]
            : []),
          element('autoRedefine'),
          element('uiPriority', { val: '39' }),
          element('unhideWhenUsed'),
          element('pPr', {}, [
            element('spacing', { after: '100' }),
            ...(indent > 0 ? [element('ind', { left: String(indent) })] : []),
          ]),
        ]);
      })
    );
  }
  return edits;
}
