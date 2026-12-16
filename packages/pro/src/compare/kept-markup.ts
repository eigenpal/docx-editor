/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Fingerprints of tracked-change markup, for the check of a compare that keeps the original's
 * tracked changes (`keptRevisionsCheck`).
 *
 * A fingerprint lists each paragraph's text in segments. Each segment names the content
 * revisions around it (`w:ins` 17.13.5.18, `w:del` 17.13.5.14, and the moves) with their
 * authors, dates, and ids, and its run properties (CT_RPr, 17.3.2.28) with any format record,
 * `w:rPrChange` (17.13.5.31). The paragraph mark adds the paragraph properties (CT_PPr,
 * 17.3.1.26) with any `w:pPrChange` (17.13.5.29) and the mark's properties and revisions
 * (CT_ParaRPr, 17.3.1.29). Run splits, field structure, and other wrappers do not count.
 */
import type { OoxmlPart } from '@docx-editor.dev/core/store';
import { keyOf, propertySet } from './document-defaults.ts';
import { CONTENT_REVISIONS, W_NS } from './kept-tokens.ts';
import { attributeOf, childNamed, elementChildren, type ElementNode } from './xml-fragments.ts';

/** Parts whose children are separate stories: one note or one comment each. */
const UNIT_PARTS = new Set(['footnotes', 'endnotes', 'comments']);

/** The stories of a part by key: the whole part, or each note or comment by its id. */
export function storyUnits(part: OoxmlPart): Map<string, ElementNode> {
  const root = part.root as ElementNode;
  const out = new Map<string, ElementNode>();
  if (!UNIT_PARTS.has(root.localName)) {
    out.set(part.name, root);
    return out;
  }
  for (const child of elementChildren(root)) {
    const id = attributeOf(child, 'id', W_NS);
    if (id !== undefined) out.set(`${part.name}#${id}`, child);
  }
  return out;
}

const isW = (node: ElementNode, name: string) =>
  node.namespaceUri === W_NS && node.localName === name;

const identity = (node: ElementNode) =>
  ['author', 'date', 'id'].reduce(
    (out, name) => `${out}|${attributeOf(node, name, W_NS) ?? ''}`,
    node.localName
  );

/** Properties without the revisions a paragraph mark holds, as a comparison key. */
function propertiesKey(node: ElementNode | undefined, half: 'rPr' | 'pPr'): string {
  if (!node) return '';
  const children = elementChildren(node).filter(
    (child) => !(child.namespaceUri === W_NS && CONTENT_REVISIONS.has(child.localName))
  );
  return propertySet({ ...node, children } as ElementNode, half).key;
}

/** A format record as a key, with its author, date, id, and recorded properties. */
const recordKey = (node: ElementNode | undefined, name: string) => {
  const record = node && childNamed(node, name);
  return record ? keyOf(record) : '';
};

/**
 * The markup of every paragraph under `node`, one per line. With `revisions` false, only text
 * and properties count: the fingerprint of a document with every revision decided.
 */
export function markupFingerprint(node: ElementNode, revisions = true): string {
  const lines: string[] = [];
  const visit = (element: ElementNode) => {
    if (isW(element, 'p')) lines.push(paragraphMarkup(element, revisions));
    else for (const child of elementChildren(element)) visit(child);
  };
  visit(node);
  return lines.join('\n');
}

function paragraphMarkup(paragraph: ElementNode, revisions: boolean): string {
  const segments: { key: string; text: string }[] = [];
  const inline = (node: ElementNode, wrappers: readonly string[]) => {
    if (isW(node, 'pPr')) return;
    if (node.namespaceUri === W_NS && CONTENT_REVISIONS.has(node.localName)) {
      const next = revisions ? [...wrappers, identity(node)] : wrappers;
      for (const child of elementChildren(node)) inline(child, next);
      return;
    }
    if (isW(node, 'r')) {
      const rPr = childNamed(node, 'rPr');
      const key = [
        ...wrappers,
        propertiesKey(rPr, 'rPr'),
        revisions ? recordKey(rPr, 'rPrChange') : '',
      ].join('\u0001');
      for (const child of elementChildren(node)) {
        if (!isW(child, 't') && !isW(child, 'delText')) continue;
        const text = child.children.map((item) => (item.kind === 'textValue' ? item.value : ''));
        const last = segments[segments.length - 1];
        if (last && last.key === key) last.text += text.join('');
        else segments.push({ key, text: text.join('') });
      }
      return;
    }
    for (const child of elementChildren(node)) inline(child, wrappers);
  };
  for (const child of elementChildren(paragraph)) inline(child, []);
  const pPr = childNamed(paragraph, 'pPr');
  const markRPr = pPr && childNamed(pPr, 'rPr');
  const markRevisions =
    revisions && markRPr
      ? elementChildren(markRPr)
          .filter((child) => child.namespaceUri === W_NS && CONTENT_REVISIONS.has(child.localName))
          .map(identity)
      : [];
  const mark = [
    propertiesKey(pPr, 'pPr'),
    revisions ? recordKey(pPr, 'pPrChange') : '',
    propertiesKey(markRPr, 'rPr'),
    revisions ? recordKey(markRPr, 'rPrChange') : '',
    ...markRevisions,
  ].join('\u0001');
  return `${segments.map((segment) => `[${segment.key}]${segment.text}`).join('')}¶${mark}`;
}

/**
 * Positions include deleted text. Accepting it first would hide a range boundary
 * crossing w:del (CT_RunTrackChange, 17.13.5.14). Only original ranges must match.
 * See w:bookmarkStart (CT_Bookmark, 17.13.6.2), w:bookmarkEnd (CT_MarkupRange,
 * 17.13.6.1) and w:commentRangeStart/End (CT_MarkupRange, 17.13.4.4 and 17.13.4.3).
 */
export function rangePositions(root: ElementNode): Map<string, number> {
  const positions = new Map<string, number>();
  let offset = 0;
  const visit = (node: ElementNode) => {
    if (node.namespaceUri === W_NS) {
      switch (node.localName) {
        case 'commentRangeStart':
        case 'commentRangeEnd':
        case 'bookmarkStart':
        case 'bookmarkEnd':
          positions.set(`${node.localName}:${attributeOf(node, 'id', W_NS)}`, offset);
          return;
        case 't':
        case 'delText':
          for (const child of node.children)
            if (child.kind === 'textValue') offset += child.value.length;
          return;
        case 'p':
        case 'tab':
        case 'br':
        case 'drawing':
          offset++;
      }
    }
    for (const child of elementChildren(node)) visit(child);
  };
  visit(root);
  return positions;
}
