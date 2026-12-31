/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * The pictures and styles that an undo took out show while content names them.
 *
 * A paste uses the picture file or the style that the document already holds, also when another
 * participant's paste brought it. The undo of that first paste cannot know who else uses it, or
 * who starts to use it at the same moment. So the undo leaves the resource in shared state and
 * marks it undone (`undo-shared-resources.ts`), and every replica reads alike whether it shows:
 *
 * - The relationship of a picture shows while its owner part names its ID in an `r:*` attribute,
 *   as `a:blip` does (CT_Blip, ECMA-376 Part 1 §20.1.8.13). The picture file shows with it.
 * - A style (`w:style`, CT_Style, §17.7.4.17) shows while content names its ID, and no listed
 *   style has that ID. A shown style can itself name one that it builds on.
 *
 * A saved file then holds the resource only when something in it uses it. An older version reads
 * no mark on a relationship, so it keeps the unused picture file. It shows no undone style.
 *
 * A replica with nothing marked does no work here. Otherwise the names are read once per block
 * and kept with that block, because a block that does not change keeps its identity.
 */
import {
  partNameKey,
  resolveInternalTarget,
  WML_NAMESPACE_URI,
  type OoxmlElement,
  type OoxmlNode,
  type OoxmlPart,
} from '@docx-editor.dev/core/store';
import { idOf, type LogicalId } from './identity.ts';
import { attributeValue } from './materialize-freeze.ts';
import { shownMemberChildren } from './materialize-part-members.ts';
import { withChildren } from './node-shapes.ts';
import type { DocumentRegistry } from './registry.ts';
import { isElementRecord, nodeRecordUndone, type EncodedRelationship } from './schema.ts';
import { isStyle } from './undo-replied-comment.ts';

const R_NAMESPACE_URI = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const GLOSSARY = '/word/glossary/';

/** The elements whose `w:val` is a style ID (CT_String). */
export const STYLE_REFERENCES = new Set([
  'pStyle',
  'rStyle',
  'tblStyle',
  'basedOn',
  'link',
  'next',
  'styleLink',
  'numStyleLink',
  'clickAndTypeStyle',
  'defaultTableStyle',
]);

interface Names {
  readonly styles: readonly string[];
  readonly relationships: readonly string[];
}

const NO_NAMES: Names = Object.freeze({ styles: [], relationships: [] });
const namesByNode = new WeakMap<OoxmlNode, Names>();

function addNames(node: OoxmlElement, styles: Set<string>, relationships: Set<string>): void {
  for (const { namespaceUri, value } of node.attributes) {
    if (namespaceUri === R_NAMESPACE_URI && value.length > 0) relationships.add(value);
  }
  if (node.namespaceUri === WML_NAMESPACE_URI && STYLE_REFERENCES.has(node.localName)) {
    const value = attributeValue(node, 'val');
    if (value) styles.add(value);
  }
}

/** The style and relationship IDs named in `node`, kept per block. */
function namesIn(node: OoxmlNode): Names {
  if (node.kind === 'textValue') return NO_NAMES;
  const known = namesByNode.get(node);
  if (known) return known;
  const styles = new Set<string>();
  const relationships = new Set<string>();
  const visit = (at: OoxmlElement): void => {
    addNames(at, styles, relationships);
    for (const child of at.children) {
      if (child.kind === 'textValue') continue;
      if (node.kind === 'paragraph') {
        visit(child);
        continue;
      }
      const names = namesIn(child);
      for (const id of names.styles) styles.add(id);
      for (const id of names.relationships) relationships.add(id);
    }
  };
  visit(node);
  const names =
    styles.size === 0 && relationships.size === 0
      ? NO_NAMES
      : { styles: [...styles], relationships: [...relationships] };
  namesByNode.set(node, names);
  return names;
}

/** The undone relationships among `records` that no content of their owner in `parts` names. */
export function unusedRelationships(
  records: readonly EncodedRelationship[],
  parts: ReadonlyMap<string, OoxmlPart>
): ReadonlySet<EncodedRelationship> {
  const unused = new Set<EncodedRelationship>();
  for (const record of records) {
    if (!record.undone) continue;
    const owner = parts.get(record.ownerPart);
    if (!owner || !namesIn(owner.root).relationships.includes(record.id)) unused.add(record);
  }
  return unused;
}

/** The part-name keys of the files that only relationships in `unused` target. */
export function unusedTargets(
  records: readonly EncodedRelationship[],
  unused: ReadonlySet<EncodedRelationship>
): ReadonlySet<string> {
  const targets = new Set<string>();
  if (unused.size === 0) return targets;
  const targetOf = (record: EncodedRelationship): string | null => {
    if (record.targetMode === 'External') return null;
    const target = resolveInternalTarget(record.ownerPart, record.rawTarget);
    return target.ok ? partNameKey(target.partName) : null;
  };
  for (const record of unused) {
    const target = targetOf(record);
    if (target !== null) targets.add(target);
  }
  for (const record of records) {
    if (unused.has(record)) continue;
    const target = targetOf(record);
    if (target !== null) targets.delete(target);
  }
  return targets;
}

/** Shows the undone styles that content names, after the listed styles. */
export class UndoneStyles {
  private readonly undone = new Set<LogicalId>();
  private shown: { listed: OoxmlPart; styles: readonly OoxmlNode[]; part: OoxmlPart } | null = null;

  constructor(private readonly registry: DocumentRegistry) {}

  /**
   * Learn which styles are undone. `every` is the whole node table on a full pass, or null, and
   * `marked` the records whose undo mark changed since the last pass.
   */
  update(
    every: Iterable<LogicalId> | null,
    marked: readonly LogicalId[],
    placed: ReadonlySet<LogicalId>
  ): void {
    if (every) this.undone.clear();
    for (const id of every ?? marked) {
      if (every && placed.has(id)) continue;
      const record = nodeRecordUndone(this.registry.schema.nodes.get(id))
        ? this.registry.record(id)
        : null;
      if (record && isElementRecord(record) && isStyle(record)) this.undone.add(id);
      else this.undone.delete(id);
    }
  }

  /** Put the undone styles that `parts` name into the styles part. `build` makes a style's node. */
  show(parts: Map<string, OoxmlPart>, build: (id: LogicalId) => OoxmlNode | null): void {
    const listed = this.undone.size === 0 ? undefined : stylesPartOf(parts);
    const styles = listed ? this.named(listed, parts, build) : [];
    if (!listed || styles.length === 0) {
      this.shown = null;
      return;
    }
    const last = this.shown;
    const same =
      last?.listed === listed &&
      last.styles.length === styles.length &&
      styles.every((style, index) => style === last.styles[index]);
    if (!same) {
      const root = Object.freeze(withChildren(listed.root, [...listed.root.children, ...styles]));
      this.shown = { listed, styles, part: Object.freeze({ ...listed, root }) };
    }
    parts.set(listed.name, this.shown!.part);
  }

  /** The children a member part's root in `parts` shows, with the undone styles, or null. */
  shownChildren(rootId: LogicalId, parts: Iterable<OoxmlPart>): readonly LogicalId[] | null {
    const root = this.shown?.part.root;
    if (root && idOf(root) === rootId) return root.children.map(idOf);
    return shownMemberChildren(parts, rootId);
  }

  private named(
    listed: OoxmlPart,
    parts: ReadonlyMap<string, OoxmlPart>,
    build: (id: LogicalId) => OoxmlNode | null
  ): readonly OoxmlNode[] {
    const taken = new Set<string>();
    for (const child of listed.root.children) {
      const id = child.kind === 'textValue' ? undefined : attributeValue(child, 'styleId');
      if (id) taken.add(id);
    }
    // One undone style per ID, the same one on every replica.
    const waiting = new Map<string, LogicalId>();
    for (const id of [...this.undone].sort()) {
      if (this.registry.isTombstoned(id) || this.registry.listingParents(id).length > 0) continue;
      const record = this.registry.record(id);
      if (!record || !isElementRecord(record)) continue;
      const value = record.attributes.find(
        (entry) => entry.localName === 'styleId' && entry.namespaceUri === WML_NAMESPACE_URI
      )?.value;
      if (value && !taken.has(value) && !waiting.has(value)) waiting.set(value, id);
    }
    if (waiting.size === 0) return [];
    const shown: OoxmlNode[] = [];
    // A loop, not recursion: a file can chain any number of styles.
    const roots = [...parts].filter(([name]) => !name.startsWith(GLOSSARY));
    const queue: OoxmlNode[] = roots.map(([, part]) => part.root);
    for (let at = 0; at < queue.length && waiting.size > 0; at += 1) {
      for (const name of namesIn(queue[at]!).styles) {
        const id = waiting.get(name);
        const node = id === undefined ? null : build(id);
        waiting.delete(name);
        if (!node) continue;
        shown.push(node);
        queue.push(node);
      }
    }
    return shown.sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
  }
}

function stylesPartOf(parts: ReadonlyMap<string, OoxmlPart>): OoxmlPart | undefined {
  for (const [name, part] of parts) {
    const { localName, namespaceUri } = part.root;
    if (localName === 'styles' && namespaceUri === WML_NAMESPACE_URI && !name.startsWith(GLOSSARY))
      return part;
  }
  return undefined;
}
