// Change only the selected properties of a TOC level's w:style (CT_Style,
// ECMA-376 Part 1 §17.7.4.17). Keep its identity, base, extensions and other
// formatting. The same transaction rebuilds the result (§17.16.5.68).
import { readTwipsMeasure } from '../units.ts';
import { PackageEditRefusal } from '../store/package-edit-refusal.ts';
import { createNodeIdAllocator, replaceChildren } from './ooxml-edit.ts';
import { stylesPartOf } from './ooxml-indexes.ts';
import { type OoxmlPackage, withPart } from './ooxml-package.ts';
import type { OoxmlElement, OoxmlNode } from './ooxml-tree.ts';
import { WML_NAMESPACE_URI } from './ooxml-shared.ts';
import { CT_PPR_SEQUENCE, CT_RPR_SEQUENCE } from './ooxml-property-order.ts';
import { propertyElement, schemaInsertIndex } from '../store/tree-op-properties.ts';
import { attributeOf } from './style-definition-edit.ts';
import {
  tocDefinitions,
  tocRowStyles,
  wordChild,
  type TocFormat,
  type TocRowStyle,
} from './toc-format.ts';

export type TocChanges = ReadonlyMap<number, TocFormat>;
const STYLE_ORDER = ['pPr', 'rPr', 'tblPr', 'trPr', 'tcPr', 'tblStylePr'];

function put(children: OoxmlNode[], node: OoxmlElement, order: readonly string[]) {
  const index = children.findIndex(
    (child) =>
      child.kind !== 'textValue' &&
      child.namespaceUri === WML_NAMESPACE_URI &&
      child.localName === node.localName
  );
  if (index < 0) children.splice(schemaInsertIndex(children, order, node.localName), 0, node);
  else children[index] = node;
}

// w:spacing (CT_Spacing §17.3.1.33) and w:ind (CT_Ind §17.3.1.12)
// have alternate units. Remove competing attributes only for the edited axis.
// A literal w:rFonts (CT_Fonts §17.3.2.26) or w:color (CT_Color §17.3.2.6)
// selection overrides the corresponding theme reference.
function patchProperty(
  node: OoxmlElement | undefined,
  name: string,
  attrs: Record<string, string>,
  mint: () => string
) {
  const fresh = propertyElement({ localName: name, attributes: attrs }, mint()) as OoxmlElement;
  if (!node) return fresh;
  const replaced = new Set(Object.keys(attrs));
  if (name === 'spacing') {
    for (const side of ['before', 'after'])
      if (attrs[side] !== undefined) {
        replaced.add(side + 'Lines');
        replaced.add(side + 'Autospacing');
      }
  }
  if (name === 'ind') for (const key of ['start', 'startChars', 'leftChars']) replaced.add(key);
  if (name === 'rFonts') {
    for (const slot of ['ascii', 'hAnsi'])
      if (attrs[slot] !== undefined) replaced.add(slot + 'Theme');
  }
  if (name === 'color')
    for (const key of ['themeColor', 'themeTint', 'themeShade']) replaced.add(key);
  return {
    ...node,
    attributes: [
      ...node.attributes.filter(
        (a) => a.namespaceUri !== WML_NAMESPACE_URI || !replaced.has(a.localName)
      ),
      ...fresh.attributes,
    ],
  } as OoxmlElement;
}

function patchStyle(
  style: OoxmlElement,
  format: TocFormat,
  mint: () => string,
  previous?: TocRowStyle
) {
  const children: OoxmlNode[] = [...style.children];
  // Within a style, w:pPr is CT_PPrGeneral (§17.7.8.2) and w:rPr is
  // CT_RPr (§17.7.9.1). Keep the child order of the style definition.
  for (const name of ['pPr', 'rPr'] as const) {
    const keys =
      name === 'pPr'
        ? (['spacing', 'ind'] as const)
        : (['rFonts', 'sz', 'b', 'i', 'color'] as const);
    const prior = wordChild(style, name);
    const props: OoxmlNode[] = [...(prior?.children ?? [])];
    let changed = false;
    for (const key of keys) {
      if (!format[key]) continue;
      const attrs = { ...format[key] };
      // Dropping a direct attribute would expose the parent's line units
      // or automatic spacing. Explicit zero lets the edited point value
      // win (w:spacing CT_Spacing §17.3.1.33, ST_TwipsMeasure §22.9.2.14,
      // ST_DecimalNumber §17.18.10, ST_OnOff §22.9.2.7).
      if (key === 'spacing' && previous?.inheritedSpacing) {
        for (const side of ['before', 'after']) {
          if (attrs[side] === undefined) continue;
          for (const attr of [side + 'Lines', side + 'Autospacing']) {
            if (previous.inheritedSpacing[attr] !== undefined) attrs[attr] ??= '0';
          }
        }
      }
      changed = true;
      put(
        props,
        patchProperty(wordChild(prior, key), key, attrs, mint),
        name === 'pPr' ? CT_PPR_SEQUENCE : CT_RPR_SEQUENCE
      );
    }
    // w:tabs (CT_Tabs §17.3.1.38): only the page stop changes. Preserve
    // earlier stops (including a number separator) and explicit clears.
    if (name === 'pPr' && format.tabs?.[0]) {
      const old = wordChild(prior, 'tabs');
      const tabs: OoxmlNode[] = [...(old?.children ?? [])];
      const previousPosition = previous?.stop?.pos;
      const oldPosition = readTwipsMeasure(previousPosition);
      const nextPosition = readTwipsMeasure(format.tabs[0].pos);
      const at = (position: number | null) =>
        position === null
          ? -1
          : tabs.findIndex(
              (child) =>
                child.kind !== 'textValue' &&
                child.namespaceUri === WML_NAMESPACE_URI &&
                child.localName === 'tab' &&
                readTwipsMeasure(attributeOf(child, 'pos')) === position
            );
      if (previousPosition && oldPosition !== nextPosition) {
        // Moving an inherited page stop must cancel its old position, or
        // the first tab still lands there after saving in Word.
        const oldIndex = at(oldPosition);
        if (previous?.inheritedAtStop) {
          const clear = propertyElement(
            { localName: 'tab', attributes: { val: 'clear', pos: previousPosition } },
            mint()
          );
          if (oldIndex < 0) tabs.push(clear);
          else tabs[oldIndex] = clear;
        } else if (oldIndex >= 0) tabs.splice(oldIndex, 1);
      }
      const index = at(nextPosition);
      // Changing only w:leader (ST_TabTlc §17.18.85) on w:tab (CT_TabStop
      // §17.3.1.37) must retain direction-relative w:val (ST_TabJc §17.18.84)
      // and the original w:pos units (ST_SignedTwipsMeasure §17.18.81).
      const attrs = { ...format.tabs[0] };
      if (previousPosition && oldPosition === nextPosition) attrs.pos = previousPosition;
      const alignment = previous?.stop?.val;
      if (
        (alignment === 'end' && attrs.val === 'right') ||
        (alignment === 'start' && attrs.val === 'left')
      )
        attrs.val = alignment;
      const tab = patchProperty(
        index < 0 ? undefined : (tabs[index] as OoxmlElement),
        'tab',
        attrs,
        mint
      );
      if (index < 0) tabs.push(tab);
      else tabs[index] = tab;
      // Cancel inherited page stops at the style level so the result
      // survives a rebuild. Keep existing separators and clears (w:tab,
      // CT_TabStop §17.3.1.37, w:val="clear" ST_TabJc §17.18.84).
      for (const pos of previous?.clearInherited ?? []) {
        if (at(readTwipsMeasure(pos)) < 0) {
          tabs.push(
            propertyElement({ localName: 'tab', attributes: { val: 'clear', pos } }, mint())
          );
        }
      }
      put(
        props,
        {
          ...(old ?? propertyElement({ localName: 'tabs' }, mint())),
          children: tabs,
        } as OoxmlElement,
        CT_PPR_SEQUENCE
      );
      changed = true;
    }
    if (!changed) continue;
    const base = prior ?? propertyElement({ localName: name }, mint());
    put(
      children,
      {
        ...base,
        kind: name === 'pPr' ? 'paragraphProperties' : 'runProperties',
        children: props,
      } as OoxmlElement,
      STYLE_ORDER
    );
  }
  return children;
}

export function customizeTocStyles(changes: TocChanges) {
  return (pkg: OoxmlPackage): OoxmlPackage => {
    let part = stylesPartOf(pkg);
    if (!part) throw new PackageEditRefusal('Missing styles part');
    const definitions = tocDefinitions(part.root);
    const styles = tocRowStyles(part.root, changes);
    const mint = createNodeIdAllocator(part);
    for (const [level, format] of changes) {
      const style = definitions.get(level);
      if (!style) throw new PackageEditRefusal('Missing table of contents level');
      const result = replaceChildren(
        part,
        style.id,
        patchStyle(style, format, mint, styles.get(level))
      );
      if (!result.ok) throw new PackageEditRefusal('Invalid table of contents style');
      part = result.part;
    }
    return withPart(pkg, part);
  };
}
