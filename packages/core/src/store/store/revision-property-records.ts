import type { OoxmlElement, OoxmlNode } from '../package/ooxml-tree.ts';
import { WML_NAMESPACE_URI } from '../package/ooxml-tree.ts';
import { equivalentNodes } from './ooxml-node-equality.ts';

/** Property snapshots are historical copies, never live revision subtrees. */
export const REVISION_PROPERTY_CONTAINERS: ReadonlyMap<string, string> = new Map([
  ['rPrChange', 'rPr'],
  ['pPrChange', 'pPr'],
  ['trPrChange', 'trPr'],
  ['tcPrChange', 'tcPr'],
  ['tblPrChange', 'tblPr'],
  ['tblPrExChange', 'tblPrEx'],
  ['tblGridChange', 'tblGrid'],
  ['sectPrChange', 'sectPr'],
]);

export function preservedRevisionProperty(wrapperName: string, child: OoxmlNode): boolean {
  if (child.kind === 'textValue' || child.namespaceUri !== WML_NAMESPACE_URI) return false;
  const name = child.localName;
  switch (wrapperName) {
    case 'pPrChange':
      return name === 'rPr' || name === 'sectPr';
    case 'rPrChange':
      return ['ins', 'del', 'moveFrom', 'moveTo'].includes(name);
    case 'trPrChange':
      return name === 'ins' || name === 'del';
    case 'tcPrChange':
      return name === 'cellIns' || name === 'cellDel' || name === 'cellMerge';
    case 'sectPrChange':
      return name === 'headerReference' || name === 'footerReference';
    default:
      return false;
  }
}

/**
 * Whether these records of one container are cell formatting histories that hold one state.
 *
 * `CT_TcPr` (ECMA-376 Part 1 §17.4.69) holds one `w:tcPrChange`. A suggested cell format records
 * every cell of its row, so two people who format one row at once each leave a record in every
 * cell. Both hold the properties from before, so they are one history with one answer. Records
 * that differ are not: nothing says which of them a rejection restores.
 */
export function repeatsOneCellHistory(records: readonly OoxmlNode[]): boolean {
  const [first, ...rest] = records;
  if (!first || first.kind === 'textValue' || first.localName !== 'tcPrChange') return false;
  return rest.every(
    (record) =>
      record.kind !== 'textValue' &&
      record.localName === first.localName &&
      equivalentNodes(record.children, first.children)
  );
}

const singleHistories = new WeakMap<OoxmlElement, boolean>();
/**
 * Whether a property container holds one history: a single record of this name, or repeats of one
 * cell history. Every record of the container asks, so the container answers once.
 */
function holdsOneHistory(container: OoxmlElement, changeName: string): boolean {
  let one = singleHistories.get(container);
  if (one === undefined) {
    const records = container.children.filter(
      (child) =>
        child.kind !== 'textValue' &&
        child.namespaceUri === WML_NAMESPACE_URI &&
        child.localName === changeName
    );
    one = records.length === 1 || repeatsOneCellHistory(records);
    singleHistories.set(container, one);
  }
  return one;
}

/** Reject ambiguous duplicate live records before choosing a historical state. */
export function validRevisionPropertyRecord(node: OoxmlNode, parent: OoxmlNode | null): boolean {
  if (node.kind === 'textValue' || !parent || parent.kind === 'textValue') return false;
  const container = REVISION_PROPERTY_CONTAINERS.get(node.localName);
  if (parent.namespaceUri !== WML_NAMESPACE_URI || parent.localName !== container) return false;
  if (!holdsOneHistory(parent, node.localName)) return false;
  return (
    node.children.filter(
      (child) =>
        child.kind !== 'textValue' &&
        child.namespaceUri === WML_NAMESPACE_URI &&
        child.localName === container
    ).length <= 1
  );
}

/** Rejection restores the recorded section fields, retaining fields absent from the record. */
export function restoredSectionProperties(
  current: readonly OoxmlNode[],
  recorded: readonly OoxmlNode[]
): OoxmlNode[] {
  const key = (n: OoxmlNode) =>
    n.kind === 'textValue' ? n.id : `${n.namespaceUri}:${n.localName}`;
  const oldByKey = new Map(recorded.map((n) => [key(n), n]));
  const seen = new Set<string>();
  const restored = current.map((node) => {
    const name = key(node);
    seen.add(name);
    const old = oldByKey.get(name);
    if (!old) return node;
    if (node.kind === 'textValue' || old.kind === 'textValue') return old;
    const attrs = new Map(node.attributes.map((a) => [`${a.namespaceUri}:${a.localName}`, a]));
    for (const a of old.attributes) attrs.set(`${a.namespaceUri}:${a.localName}`, a);
    return { ...old, attributes: [...attrs.values()] } as typeof old;
  });
  return [...restored, ...recorded.filter((n) => !seen.has(key(n)))];
}

/** Numbering-reference history is metadata; numPr stays in either direction. */
export function validNumberingRevision(node: OoxmlNode, parent: OoxmlNode | null): boolean {
  const named = (n: OoxmlNode, name: string) =>
    n.kind !== 'textValue' && n.namespaceUri === WML_NAMESPACE_URI && n.localName === name;
  if (
    !parent ||
    parent.kind === 'textValue' ||
    !named(parent, 'numPr') ||
    node.kind === 'textValue' ||
    !named(node, 'ins') ||
    node.children.length !== 0
  )
    return false;
  if (parent.children.filter((n) => named(n, 'ins')).length !== 1) return false;
  const ids = parent.children.filter((n) => named(n, 'numId'));
  if (ids.length !== 1 || ids[0]!.kind === 'textValue') return false;
  const value = ids[0]!.attributes.find(
    (a) => a.namespaceUri === WML_NAMESPACE_URI && a.localName === 'val'
  )?.value;
  return /^\d+$/.test(value ?? '');
}
