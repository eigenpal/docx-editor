import type { ReviewRevisionItem } from './review-items.ts';
// Formatting details for the review queue; language names belong to localized chrome.
import { WML_NAMESPACE_URI, type OoxmlElement } from '../package/ooxml-tree.ts';
import { readTwipsMeasure } from '../units.ts';
import type { RevisionSite } from './tree-op-revisions.ts';

type FormattingSite = Pick<RevisionSite, 'node' | 'parent'>;

export function formattingDetails(site: FormattingSite) {
  return {
    formattingLanguages: changedLanguages(site),
    formattingChanges: changedFormatting(site),
  };
}

function changedLanguages(site: FormattingSite): string[] {
  if (!site.parent) return [];
  // The three w:lang attributes share one property (CT_Language,
  // ECMA-376 Part 1 §17.3.2.20).
  const language = (properties: OoxmlElement | undefined) => {
    const lang = properties?.children.find(
      (child) =>
        child.kind !== 'textValue' &&
        child.namespaceUri === WML_NAMESPACE_URI &&
        child.localName === 'lang'
    );
    return lang?.kind !== 'textValue' ? lang : undefined;
  };
  const value = (lang: OoxmlElement | undefined, attribute: string) =>
    lang?.attributes.find(
      (entry) => entry.namespaceUri === WML_NAMESPACE_URI && entry.localName === attribute
    )?.value;
  const previous = site.node.children.find(
    (child) => child.kind !== 'textValue' && child.localName === site.parent!.localName
  );
  const now = language(site.parent);
  if (!now) return [];
  const before = language(previous?.kind !== 'textValue' ? previous : undefined);
  const codes: string[] = [];
  for (const attribute of ['val', 'eastAsia', 'bidi']) {
    const current = value(now, attribute);
    const old = value(before, attribute);
    if (current && current !== old && !codes.includes(current)) codes.push(current);
  }
  return codes;
}

/** Direct formatting values that changed; null means return to inherited formatting. */
export type ReviewFormattingChange = NonNullable<ReviewRevisionItem['formattingChanges']>[number];

const FORMATTING_PROPERTIES: readonly {
  property: ReviewFormattingChange['property'];
  element: string;
  attribute: string;
  kind?: 'toggle' | 'halfPoints' | 'twips' | 'direction';
}[] = [
  { property: 'bold', element: 'b', attribute: 'val', kind: 'toggle' },
  { property: 'italic', element: 'i', attribute: 'val', kind: 'toggle' },
  { property: 'underline', element: 'u', attribute: 'val' },
  { property: 'strike', element: 'strike', attribute: 'val', kind: 'toggle' },
  { property: 'fontFamily', element: 'rFonts', attribute: 'ascii' },
  { property: 'fontSize', element: 'sz', attribute: 'val', kind: 'halfPoints' },
  { property: 'color', element: 'color', attribute: 'val' },
  { property: 'highlight', element: 'highlight', attribute: 'val' },
  { property: 'alignment', element: 'jc', attribute: 'val' },
  { property: 'leftIndent', element: 'ind', attribute: 'left', kind: 'twips' },
  { property: 'rightIndent', element: 'ind', attribute: 'right', kind: 'twips' },
  { property: 'firstLineIndent', element: 'ind', attribute: 'firstLine', kind: 'twips' },
  { property: 'hangingIndent', element: 'ind', attribute: 'hanging', kind: 'twips' },
  { property: 'spaceBefore', element: 'spacing', attribute: 'before', kind: 'twips' },
  { property: 'spaceAfter', element: 'spacing', attribute: 'after', kind: 'twips' },
  // Paragraph base direction, read as layout reads it: the last `w:bidi` wins, with the on/off
  // values layout honours. Only a paragraph's own properties carry it; a section's `w:bidi` is a
  // different setting.
  { property: 'direction', element: 'bidi', attribute: 'val', kind: 'direction' },
];

// A w:rPrChange (CT_RPrChange, §17.13.5.31) or w:pPrChange
// (CT_PPrChange, §17.13.5.29) normally names few properties. Check only
// those present on either side. The original lookup still decides namespace,
// duplicate precedence and value. A bit collision can only add a lookup.
const propertyBits = new Map<string, number>();
FORMATTING_PROPERTIES.forEach(({ element }, index) => {
  propertyBits.set(element, (propertyBits.get(element) ?? 0) | (1 << index));
});

function propertyMask(properties: OoxmlElement | undefined): number {
  let mask = 0;
  if (properties) {
    for (const node of properties.children) {
      if (node.kind !== 'textValue') mask |= propertyBits.get(node.localName) ?? 0;
    }
  }
  return mask;
}

function changedFormatting(site: FormattingSite): ReviewFormattingChange[] {
  if (!site.parent) return [];
  const old = site.node.children.find(
    (child) =>
      child.kind !== 'textValue' &&
      child.namespaceUri === WML_NAMESPACE_URI &&
      child.localName === site.parent!.localName
  );
  const changes: ReviewFormattingChange[] = [];
  const previous = old?.kind !== 'textValue' ? old : undefined;
  const mask = propertyMask(site.parent) | propertyMask(previous);
  for (let index = 0; index < FORMATTING_PROPERTIES.length; index++) {
    if (!(mask & (1 << index))) continue;
    const spec = FORMATTING_PROPERTIES[index]!;
    if (spec.kind === 'direction' && site.parent.localName !== 'pPr') continue;
    const valueOf = (properties: OoxmlElement | undefined): string | null => {
      const matches = (child: NonNullable<typeof properties>['children'][number]) =>
        child.kind !== 'textValue' &&
        child.namespaceUri === WML_NAMESPACE_URI &&
        child.localName === spec.element;
      const children = properties?.children ?? [];
      const element =
        spec.kind === 'direction' ? [...children].reverse().find(matches) : children.find(matches);
      if (!element || element.kind === 'textValue') return null;
      const raw = element.attributes.find(
        (attr) => attr.namespaceUri === WML_NAMESPACE_URI && attr.localName === spec.attribute
      )?.value;
      if (spec.kind === 'toggle')
        return raw === '0' || raw === 'false' || raw === 'off' ? 'false' : 'true';
      if (spec.kind === 'direction')
        return raw === undefined || raw === '1' || raw === 'true' || raw === 'on' ? 'rtl' : 'ltr';
      if (raw === undefined) return null;
      if (spec.kind === 'halfPoints' || spec.kind === 'twips') {
        const numeric = spec.kind === 'twips' ? (readTwipsMeasure(raw) ?? Number.NaN) : Number(raw);
        return Number.isFinite(numeric)
          ? String(numeric / (spec.kind === 'halfPoints' ? 2 : 20))
          : raw;
      }
      return raw;
    };
    const value = valueOf(site.parent);
    if (value !== valueOf(previous)) changes.push({ property: spec.property, value });
  }
  return changes;
}
