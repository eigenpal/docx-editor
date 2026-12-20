import { sameOrderedChildren, sameOrderedNode } from '../store/package/same-ordered-children.ts';
import {
  WML_NAMESPACE_URI,
  type OoxmlElement,
  type OoxmlNode,
  type OoxmlRevisionContentNode,
} from '../store/package/ooxml-tree.ts';
import { copyLineHangingPunctuation } from './line-hanging-punctuation.ts';
import type { PendingLine } from './pending-line.ts';
import {
  revisionAttributionOf,
  revisionFilterSelects,
  type RevisionAttribution,
  type RevisionAuthorFilter,
} from './revision-projection.ts';
import type { StyleSpanRecord } from './semantic-records.ts';
import { ordinaryBreakParagraph } from './table-ordinary-paragraph.ts';

// Repeated tracked paragraphs: the same text and properties, with other
// review records. w:ins (CT_RunTrackChange, ECMA-376 Part 1 §17.13.5.18)
// and w:del (CT_RunTrackChange, §17.13.5.14) mark inline content as
// inserted or deleted. Their w:id, w:author and w:date attributes
// (CT_TrackChange, from CT_Markup) only identify the record. Without a
// reviewer filter, the projection of a record depends on its kind and on
// the display mode only, so the measured break is the same. We copy the
// break and project the paragraph's own records onto every span and line.

const MAX_ITEMS = 32;
const MAX_WRAPPERS = 16;
const MAX_WRAPPER_RUNS = 16;
const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;
// Outside UTF-16, so no boundary hashes like a character.
const RUN_BOUNDARY = 0x10000;
const INSERT_OPEN = 0x10001;
const DELETE_OPEN = 0x10002;
const WRAPPER_CLOSE = 0x10003;
const RECORD_ATTRIBUTES = new Set(['id', 'author', 'date']);

type Wrapper = OoxmlRevisionContentNode & { readonly kind: 'revisionInsert' | 'revisionDelete' };

function isWrapper(node: OoxmlNode): node is Wrapper {
  return node.kind === 'revisionInsert' || node.kind === 'revisionDelete';
}

/**
 * A w:r (CT_R, §17.3.2.25) with optional w:rPr and one w:t (CT_Text,
 * §17.3.3.31), or one w:delText (§17.3.3.7) inside a deletion. Returns the
 * text, or undefined for any other run.
 */
function runText(run: OoxmlNode, deleted: boolean): string | undefined {
  if (run.kind !== 'run') return;
  const index = run.children[0]?.kind === 'runProperties' ? 1 : 0;
  if (run.children.length !== index + 1) return;
  if (index && !ordinaryBreakParagraph(run.children[0]!)) return;
  const text = run.children[index]!;
  if (text.kind !== (deleted ? 'deletedText' : 'text') || text.children.length !== 1) return;
  const value = text.children[0]!;
  return value.kind === 'textValue' ? value.value : undefined;
}

// Only the record attributes, each once, in the WordprocessingML namespace.
function recordAttributesOnly(wrapper: Wrapper): boolean {
  const seen = new Set<string>();
  for (const attribute of wrapper.attributes) {
    if (
      attribute.namespaceUri !== WML_NAMESPACE_URI ||
      !RECORD_ATTRIBUTES.has(attribute.localName) ||
      seen.has(attribute.localName)
    )
      return false;
    seen.add(attribute.localName);
  }
  return true;
}

/**
 * A hash label for a w:p (CT_P, §17.3.1.22) with plain runs and at least one
 * w:ins or w:del directly in the paragraph, or undefined. The hash only
 * selects a candidate. {@link sameTrackedParagraph} compares the content.
 * A reviewer filter can project each record by its author or node, so we
 * never reuse a break under one.
 */
export function trackedParagraphLabel(
  paragraph: OoxmlElement,
  filter: RevisionAuthorFilter | undefined,
  maxText: number
): number | undefined {
  if (revisionFilterSelects(filter) || filter?.unlisted) return;
  const children = paragraph.children;
  const start = children[0]?.kind === 'paragraphProperties' ? 1 : 0;
  if (children.length - start > MAX_ITEMS) return;
  if (start && !ordinaryBreakParagraph(children[0]!)) return;
  let hash = FNV_OFFSET;
  let length = 0;
  let wrappers = 0;
  const mix = (code: number) => (hash = Math.imul(hash ^ code, FNV_PRIME));
  const text = (value: string | undefined): boolean => {
    // Check the bound before the scan, so a long w:t costs nothing.
    if (value === undefined || value.length + length > maxText) return false;
    length += value.length;
    for (let c = 0; c < value.length; c++) mix(value.charCodeAt(c));
    return true;
  };
  for (let i = start; i < children.length; i++) {
    const child = children[i]!;
    if (i > start) mix(RUN_BOUNDARY);
    if (!isWrapper(child)) {
      if (!text(runText(child, false))) return;
      continue;
    }
    if (
      ++wrappers > MAX_WRAPPERS ||
      child.namespaceUri !== WML_NAMESPACE_URI ||
      child.children.length === 0 ||
      child.children.length > MAX_WRAPPER_RUNS ||
      !recordAttributesOnly(child)
    )
      return;
    const deleted = child.kind === 'revisionDelete';
    mix(deleted ? DELETE_OPEN : INSERT_OPEN);
    for (let r = 0; r < child.children.length; r++) {
      if (r) mix(RUN_BOUNDARY);
      if (!text(runText(child.children[r]!, deleted))) return;
    }
    mix(WRAPPER_CLOSE);
  }
  return wrappers ? hash >>> 0 : undefined;
}

function attributeOf(wrapper: Wrapper, name: string): string | undefined {
  for (const attribute of wrapper.attributes)
    if (attribute.localName === name && 'value' in attribute) return String(attribute.value);
  return;
}

/**
 * Both paragraphs passed {@link trackedParagraphLabel}. Compare every child
 * exactly, except the values of w:id, w:author and w:date on each record.
 * Records must also agree in which of those values they share with each
 * other, so a projection that groups or merges records groups the same ones.
 */
export function sameTrackedParagraph(a: OoxmlElement, b: OoxmlElement): boolean {
  if (a.children.length !== b.children.length) return false;
  const left: Wrapper[] = [];
  const right: Wrapper[] = [];
  for (let i = 0; i < a.children.length; i++) {
    const x = a.children[i]!;
    const y = b.children[i]!;
    if (isWrapper(x) !== isWrapper(y)) return false;
    if (!isWrapper(x) || !isWrapper(y)) {
      if (!sameOrderedNode(x, y)) return false;
      continue;
    }
    if (
      x.kind !== y.kind ||
      x.localName !== y.localName ||
      x.prefix !== y.prefix ||
      x.namespaceBindings.length !== y.namespaceBindings.length ||
      x.attributes.length !== y.attributes.length
    )
      return false;
    for (let j = 0; j < x.namespaceBindings.length; j++) {
      const p = x.namespaceBindings[j]!;
      const q = y.namespaceBindings[j]!;
      if (p.prefix !== q.prefix || p.namespaceUri !== q.namespaceUri) return false;
    }
    for (let j = 0; j < x.attributes.length; j++) {
      const p = x.attributes[j]!;
      const q = y.attributes[j]!;
      if (p.localName !== q.localName || p.prefix !== q.prefix || p.kind !== q.kind) return false;
    }
    // The runs inside the record, with their properties and text.
    if (!sameOrderedChildren(x, y)) return false;
    left.push(x);
    right.push(y);
  }
  for (const name of RECORD_ATTRIBUTES)
    for (let i = 0; i < left.length; i++)
      for (let j = i + 1; j < left.length; j++)
        if (
          (attributeOf(left[i]!, name) === attributeOf(left[j]!, name)) !==
          (attributeOf(right[i]!, name) === attributeOf(right[j]!, name))
        )
          return false;
  return true;
}

function sameAttribution(a: RevisionAttribution, b: RevisionAttribution): boolean {
  return (
    a.kind === b.kind &&
    a.id === b.id &&
    a.author === b.author &&
    a.date === b.date &&
    a.nodeId === b.nodeId
  );
}

/**
 * Copy the measured lines of `prior` for `content`, which
 * {@link sameTrackedParagraph} matched. Every record on a span or a line
 * becomes the matching record of `content`. Returns undefined when a line
 * carries anything else that names a source node, so the caller breaks the
 * paragraph itself.
 *
 * A span without a record is the frozen span of the source break. Every
 * range still names the source paragraph: each placement gives each span
 * its own copy with the range of the placed paragraph, as for a plain copy
 * in paragraph-repeat.ts. Only a span with a w:ins or w:del record
 * (CT_RunTrackChange, ECMA-376 Part 1 §17.13.5.18 and §17.13.5.14) is
 * copied, to carry the records of `content`.
 */
export function projectTrackedLines(
  source: readonly PendingLine[],
  prior: OoxmlElement,
  content: OoxmlElement
): readonly PendingLine[] | undefined {
  const expected = new Map<string, RevisionAttribution>();
  const fresh = new Map<string, RevisionAttribution>();
  for (let i = 0; i < prior.children.length; i++) {
    const old = prior.children[i]!;
    if (!isWrapper(old)) continue;
    const before = revisionAttributionOf(old);
    const after = revisionAttributionOf(content.children[i]!);
    if (!before || !after) return;
    expected.set(old.id, before);
    fresh.set(old.id, Object.freeze(after));
  }
  const records = new Map<RevisionAttribution, RevisionAttribution>();
  const lists = new Map<readonly RevisionAttribution[], readonly RevisionAttribution[]>();
  let failed = false;
  const record = (old: RevisionAttribution): RevisionAttribution => {
    const known = records.get(old);
    if (known) return known;
    const previous = expected.get(old.nodeId);
    const next = fresh.get(old.nodeId);
    if (!previous || !next || !sameAttribution(old, previous)) {
      failed = true;
      return old;
    }
    records.set(old, next);
    return next;
  };
  // Keep shared lists shared: span merging compares records by reference.
  const list = (
    old: readonly RevisionAttribution[] | undefined
  ): readonly RevisionAttribution[] | undefined => {
    if (!old || old.length === 0) return old;
    let next = lists.get(old);
    if (!next) {
      const mapped = old.map(record);
      next = Object.isFrozen(old) ? Object.freeze(mapped) : mapped;
      lists.set(old, next);
    }
    return next;
  };
  const span = (old: StyleSpanRecord): StyleSpanRecord => {
    if (old.link || old.fieldAtom || old.unsupported || old.noteNav || old.equation) failed = true;
    if (!old.revisions?.length && !old.changeSites?.length) return old;
    return Object.freeze({
      ...old,
      ...(old.revisions ? { revisions: list(old.revisions) } : {}),
      ...(old.changeSites ? { changeSites: list(old.changeSites) } : {}),
    });
  };
  const result = source.map((line) => {
    if (line.drawings.length || line.anchorRevisions?.length) failed = true;
    return copyLineHangingPunctuation(
      line,
      Object.freeze({
        ...line,
        spans: line.spans.map(span),
        ...(line.changeSites ? { changeSites: list(line.changeSites) } : {}),
      })
    );
  });
  return failed ? undefined : result;
}
