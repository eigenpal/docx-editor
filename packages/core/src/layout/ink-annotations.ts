// Screen-only projection of ink carried by w:contentPart (CT_Rel, ECMA-376 Part 1,
// §17.3.3.2 and §15.2.4). Only internal customXml parts may supply the drawing.
import type {
  HeadlessDocumentView,
  OoxmlElement,
  OoxmlPart,
  OoxmlPackage,
  RelationshipRecord,
} from '@docx-editor.dev/core/store';
import { resolveContentType } from '../store/package/content-types.ts';
import { resolveRelationship } from '../store/package/relationships.ts';
import {
  RELATIONSHIPS_NAMESPACE_URI as R,
  WML_NAMESPACE_URI as W,
} from '../store/package/ooxml-tree.ts';
import { settingsAttributeValue, settingsChildNamed } from '../store/package/settings-onoff.ts';
import { createContentProjector, unsupportedContentOf } from './unsupported-content.ts';

const INK = 'http://www.w3.org/2003/InkML';
const MIME = 'application/inkml+xml';
const MAX_PARTS = 16;
const MAX_POINTS = 256;
const MAX_TRACES = 8;
const MAX_TEXT = 8192;
const COORDINATE = /^[-+]?(?:[0-9]{1,6}(?:\.[0-9]{1,6})?|\.[0-9]{1,6})$/;

export interface InkAnnotation {
  readonly width: number;
  readonly height: number;
  // Generated solely from bounded numeric coordinates. No source path, URL, or style.
  readonly path: string;
}

// W3C InkML §3, default two-channel traces with explicit absolute coordinates.
// Other channel orders, deltas, contexts, and brushes need a different reader.
function readInk(root: OoxmlElement): InkAnnotation | undefined {
  if (root.namespaceUri !== INK || root.localName !== 'ink' || root.attributes.length) return;
  const traces: [number, number][][] = [];
  let left = Infinity,
    top = Infinity,
    right = -Infinity,
    bottom = -Infinity;
  let length = 0,
    count = 0;
  for (const trace of root.children) {
    if (trace.kind === 'textValue' && !trace.value.trim()) continue;
    if (
      trace.kind === 'textValue' ||
      trace.namespaceUri !== INK ||
      trace.localName !== 'trace' ||
      trace.attributes.length ||
      traces.length >= MAX_TRACES ||
      trace.children.length !== 1
    )
      return;
    const value = trace.children[0]!;
    if (value.kind !== 'textValue' || (length += value.value.length) > MAX_TEXT) return;
    const points: [number, number][] = [];
    for (const pair of value.value.split(',')) {
      if (++count > MAX_POINTS) return;
      const numbers = pair.trim().split(/\s+/);
      if (numbers.length !== 2 || !numbers.every((item) => COORDINATE.test(item))) return;
      const x = Number(numbers[0]),
        y = Number(numbers[1]);
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
      points.push([x, y]);
    }
    if (points.length < 2) return;
    traces.push(points);
  }
  if (!traces.length || (left === right && top === bottom)) return;
  const scale = Math.min(0.75, 116 / (right - left), 50 / (bottom - top));
  const width = (right - left) * scale + 4,
    height = (bottom - top) * scale + 4;
  const path = traces
    .map((points) =>
      points
        .map(
          ([x, y], index) =>
            (index ? 'L' : 'M') +
            ((x - left) * scale + 2).toFixed(3) +
            ' ' +
            ((y - top) * scale + 2).toFixed(3)
        )
        .join(' ')
    )
    .join(' ');
  return { width, height, path };
}

interface InkSources {
  readonly types: OoxmlPackage['contentTypes'];
  readonly targets: ReadonlyMap<string, string>;
  readonly parts: ReadonlyMap<string, OoxmlPart | undefined>;
  readonly hidden: boolean;
  readonly projector: ReturnType<typeof createContentProjector>;
}

// Relationship lists and part trees are immutable. Reuse the visitor and its per-node
// results across edits, invalidating on a replaced target, type table, or visibility bit.
const cached = new WeakMap<readonly RelationshipRecord[], InkSources>();
function targetsOf(pkg: OoxmlPackage, links: readonly RelationshipRecord[]) {
  const targets = new Map<string, string>();
  for (const rel of links) {
    if (rel.targetMode !== 'Internal' || rel.type !== R + '/customXml') continue;
    const target = resolveRelationship(rel);
    if (target.mode !== 'Internal' || !target.target.ok) continue;
    const name = target.target.partName;
    const type = resolveContentType(pkg.contentTypes, name);
    if (!type.ok || type.contentType.toLowerCase() !== MIME) continue;
    targets.set(rel.id, name);
    if (targets.size >= MAX_PARTS) break;
  }
  return targets;
}

// w:revisionView/@w:inkAnnotations (CT_TrackChangesView, §17.15.1.69;
// ST_OnOff, §22.9.2.7). Omission shows ink. This does not resolve text revisions.
function inkHidden(settings: OoxmlElement | null): boolean {
  const view = settings && settingsChildNamed(settings, 'revisionView');
  const value = view && settingsAttributeValue(view, 'inkAnnotations');
  return value === '0' || value === 'false' || value === 'off';
}

export function screenInk(
  part: OoxmlPart,
  pkg: OoxmlPackage,
  links: readonly RelationshipRecord[],
  view: HeadlessDocumentView
): OoxmlPart {
  const old = cached.get(links);
  const sameTypes = old?.types === pkg.contentTypes;
  const targets = sameTypes ? old.targets : targetsOf(pkg, links);
  const hidden = targets.size > 0 && inkHidden(view.settingsRoot());
  if (
    sameTypes &&
    hidden === old.hidden &&
    [...old.parts].every(([name, p]) => pkg.parts.get(name) === p)
  )
    return targets.size ? old.projector.part(part) : part;
  const parts = new Map<string, OoxmlPart | undefined>();
  const byId = new Map<string, InkAnnotation | null>();
  for (const [id, name] of targets) {
    const source = pkg.parts.get(name);
    parts.set(name, source);
    if (!source || (pkg.partBytes.get(name)?.length ?? Infinity) > MAX_TEXT * 2) continue;
    if (source.root.namespaceUri !== INK || source.root.localName !== 'ink') continue;
    const ink = hidden ? null : readInk(source.root);
    if (ink !== undefined) byId.set(id, ink);
  }
  const projector = createContentProjector((element) => {
    const node = element.source;
    if (
      !node ||
      element.placement !== 'inline' ||
      node.namespaceUri !== W ||
      node.localName !== 'contentPart' ||
      unsupportedContentOf(node)?.notice !== 'XML'
    )
      return null;
    const id = node.attributes.find((a) => a.namespaceUri === R && a.localName === 'id')?.value;
    if (!id) return null;
    const ink = byId.get(id);
    return ink === undefined
      ? null
      : { element, display: 'inline', ink, width: ink?.width ?? 0, height: ink?.height ?? 0 };
  });
  cached.set(links, { types: pkg.contentTypes, targets, parts, hidden, projector });
  return byId.size ? projector.part(part) : part;
}
