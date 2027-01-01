import type {
  OpenedElement,
  OoxmlAttribute,
  OoxmlElement,
  OoxmlNamespaceBinding,
  OoxmlNode,
} from './ooxml-tree.ts';
import { BlockFactsReader } from './block-facts.ts';
import { W14_NAMESPACE_URI } from './ooxml-shared.ts';

const EMPTY_ATTRIBUTES: readonly OoxmlAttribute[] = Object.freeze([]);
export const EMPTY_NAMESPACE_BINDINGS: readonly OoxmlNamespaceBinding[] = Object.freeze([]);
export const EMPTY_NODE_CHILDREN: readonly OoxmlNode[] = Object.freeze([]);

const MAX_ENTRIES = 2_048;
const MAX_KEY_BYTES = 1024 * 1024;

/**
 * One string per attribute list, length-framed so no value can forge a field boundary. It
 * covers every field and the attribute order. An absent prefix (`-`) and a present one (a
 * length, then `:`) cannot be confused.
 */
function attributesKey(attributes: readonly OoxmlAttribute[]): string {
  let key = '';
  for (const { kind, namespaceUri, prefix, localName, value } of attributes) {
    key += `${kind.length}:${kind}${namespaceUri.length}:${namespaceUri}`;
    key += prefix === undefined ? '-' : `${prefix.length}:${prefix}`;
    key += `${localName.length}:${localName}${value.length}:${value}`;
  }
  return key;
}

// Only the two XML readers establish this fact, on the frozen root.
// They assign the part name and each retained child index, starting at
// #0. No authored attribute supplies a node id. Never infer this from a
// root id alone, or carry it across a structural edit.
interface ReadFacts {
  readonly pathsIntact: boolean;
  /** Nodes read when each id names the parent that holds the node, else 0. */
  readonly namedNodes: number;
  readonly dirtyAttribute: boolean;
  readonly names?: ReadonlySet<string>;
  /** Every prefix a binding ties to a URI other than w14. */
  readonly foreignPrefixes: ReadonlySet<string>;
}
const readFacts = new WeakMap<OoxmlElement, ReadFacts>();

export function hasParsedPaths(root: OoxmlElement): boolean {
  return readFacts.get(root)?.pathsIntact === true;
}

/**
 * How many nodes the reader built under `root` when every id is unique and names the parent
 * that holds the node, or 0. A repair that only reorders children, such as properties put in
 * schema order, or trims text keeps this fact. Any other repair, and every edit, ends it.
 */
export function readNodesNamingParents(root: OoxmlElement): number {
  return readFacts.get(root)?.namedNodes ?? 0;
}

/**
 * Every prefix that a binding under `root` ties to a URI other than w14, when the reader built
 * each element of `root` from the part. Undefined after an edit or a repair that adds elements.
 */
export function readForeignPrefixes(root: OoxmlElement): ReadonlySet<string> | undefined {
  const facts = readFacts.get(root);
  return facts?.namedNodes ? facts.foreignPrefixes : undefined;
}

/**
 * Whether an XML reader built this root, with or without a repair, or paragraph-identity
 * normalization rebuilt such a root. The readers freeze the whole tree (`deepFreezeNode`),
 * and normalization freezes every node it rebuilds, so nothing under this root can change.
 */
export function isReaderTree(root: OoxmlElement): boolean {
  return readFacts.has(root);
}

/** w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) identity normalization
 * replaces attributes and namespace bindings only. */
export function carryReadFacts(before: OoxmlElement, after: OoxmlElement): void {
  const facts = readFacts.get(before);
  if (facts) readFacts.set(after, facts);
}

// w:dirty (ST_OnOff, §22.9.2.7) can mark a w:fldChar (CT_FldChar,
// §17.16.18) or a w:fldSimple (CT_SimpleField, §17.16.19). Count every
// spelling of the local name. Only an unchanged read can prove absence.
export function readWithoutDirtyFields(root: OoxmlElement): boolean {
  const facts = readFacts.get(root);
  return !!facts?.pathsIntact && !facts.dirtyAttribute;
}

// Only complete XML reads establish absence. A repair can insert new
// elements. An edit, an unfamiliar root or a saturated set needs a walk.
export function readOmitsElements(root: OoxmlElement, names: readonly string[]): boolean {
  const facts = readFacts.get(root);
  if (!facts?.pathsIntact || !facts.names) return false;
  for (const name of names) if (facts.names.has(name)) return false;
  return true;
}

/** Whether `after` differs from `before` only in the value of text with the same id. */
function replacesOnlyText(before: readonly OoxmlNode[], after: readonly OoxmlNode[]): boolean {
  return (
    before.length === after.length &&
    before.every((node, index) => {
      const next = after[index]!;
      return (
        node === next ||
        (node.kind === 'textValue' && next.kind === 'textValue' && node.id === next.id)
      );
    })
  );
}

/** Shares immutable metadata within one part read, without retaining document nodes. */
export class OoxmlReadMetadata {
  private names: Set<string> | undefined = new Set();

  // Only the first resolution of a reused opening tag reaches here. A
  // foreign element with the same local name keeps the ordinary walk.
  noteElement(name: string): void {
    if (!this.names) return;
    if (name.length > 128 || this.names.add(name).size > 256) this.names = undefined;
  }

  /** What each block holds, for the scans of an opened document. */
  readonly blocks = new BlockFactsReader();

  private readonly foreignPrefixes = new Set<string>();

  /** Note the bindings of a start tag. A reused start tag has the same ones. */
  noteBindings(bindings: readonly OoxmlNamespaceBinding[]): void {
    for (const binding of bindings)
      if (binding.namespaceUri !== W14_NAMESPACE_URI) this.foreignPrefixes.add(binding.prefix);
  }

  pathsIntact = true;
  private parentsNamed = true;
  /** Nodes read so far, the root included. */
  nodes = 1;
  private dirtyAttribute = false;

  /** Note that a repair changed the children an element was read with. */
  noteRepair(before: readonly OoxmlNode[], after: readonly OoxmlNode[]): void {
    this.pathsIntact = false;
    const removed = new Set(before);
    const added = after.filter((node) => !removed.delete(node));
    if (removed.size === 0 && added.length === 0) return;
    this.parentsNamed &&= replacesOnlyText(before, after);
    this.blocks.repair([...removed], added);
  }

  finish(root: OoxmlElement): OoxmlElement {
    readFacts.set(root, {
      pathsIntact: this.pathsIntact,
      namedNodes: this.parentsNamed ? this.nodes : 0,
      dirtyAttribute: this.dirtyAttribute,
      names: this.names,
      foreignPrefixes: this.foreignPrefixes,
    });
    return root;
  }

  // Fast XML reads share frozen attribute records, especially for w:p,
  // w:r and w:t (CT_P, CT_R, CT_Text, ECMA-376 Part 1 §§17.3.1.22,
  // 17.3.2.25, 17.3.3.31). Resolve the same start tag once per context.
  // Never reuse its content, path, or decision about its children's kinds.
  private readonly openings = new Map<
    string,
    {
      record: object;
      inherited: ReadonlyMap<string, string>;
      preserve: boolean;
      value: OpenedElement;
    }
  >();

  opening(parent: OpenedElement, name: string, record: object): OpenedElement | undefined {
    const known = this.openings.get(name);
    if (
      !known ||
      known.record !== record ||
      known.inherited !== parent.declarations.bindings ||
      known.preserve !== parent.preserve
    )
      return;
    const before = known.value.parent!;
    const after = parent.childParent;
    if (before === after) return known.value;
    if (
      before.wmlLocalName !== after.wmlLocalName ||
      before.kind !== after.kind ||
      before.localName !== after.localName ||
      before.namespaceUri !== after.namespaceUri ||
      before.attributes !== after.attributes
    )
      return;
    return known.value;
  }

  rememberOpening(parent: OpenedElement, name: string, record: object, value: OpenedElement): void {
    if (name.length > 128 || this.openings.size >= 128 || !Object.isFrozen(record)) return;
    this.openings.set(name, {
      record,
      inherited: parent.declarations.bindings,
      preserve: parent.preserve,
      value: { ...value, id: '', retainedChildren: [] },
    });
  }

  private readonly attributes = new Map<string, readonly OoxmlAttribute[]>();
  private keyBytes = 0;
  /** Reads of a shared, frozen authored record, with the namespace scope they were read in. */
  private readonly recordReads = new WeakMap<
    object,
    { readonly bindings: ReadonlyMap<string, string>; readonly read: unknown }
  >();

  /**
   * The read of the authored attribute `record` in scope `bindings`, remembered. Only a frozen
   * record is remembered: the XML reader freezes the records it shares between elements with
   * equal attribute text, and the read depends on the record and the scope alone.
   */
  recordRead<T>(record: object, bindings: ReadonlyMap<string, string>, read: () => T): T {
    if (!Object.isFrozen(record)) return read();
    const known = this.recordReads.get(record);
    if (known !== undefined && known.bindings === bindings) return known.read as T;
    const value = read();
    this.recordReads.set(record, { bindings, read: value });
    return value;
  }

  shareAttributes(attributes: readonly OoxmlAttribute[]): readonly OoxmlAttribute[] {
    if (attributes.length === 0) return EMPTY_ATTRIBUTES;
    // A w:rPrChange (CT_RPrChange, ECMA-376 Part 1 §17.13.5.31) carries
    // a revision id. Avoid building a long key for each distinct change.
    // Repeated start tags still share their read. deepFreezeNode freezes
    // the other lists before the reader publishes the part.
    let unique = false;
    for (const attribute of attributes) {
      if (attribute.localName === 'dirty') this.dirtyAttribute = true;
      if (attribute.localName === 'id' || attribute.localName === 'paraId') unique = true;
    }
    if (unique) return attributes;
    const key = attributesKey(attributes);
    // A hit does not move the entry. Reordering on every hit cost more than the sharing saved
    // on a long part; eviction stays oldest-first.
    const cached = this.attributes.get(key);
    if (cached) return cached;
    const bytes = key.length * 2;
    if (bytes > MAX_KEY_BYTES) return attributes;
    for (const attribute of attributes) Object.freeze(attribute);
    Object.freeze(attributes);
    this.attributes.set(key, attributes);
    this.keyBytes += bytes;
    if (this.attributes.size <= MAX_ENTRIES && this.keyBytes <= MAX_KEY_BYTES) return attributes;
    for (const oldest of this.attributes.keys()) {
      this.attributes.delete(oldest);
      this.keyBytes -= oldest.length * 2;
      if (this.attributes.size <= MAX_ENTRIES && this.keyBytes <= MAX_KEY_BYTES) break;
    }
    return attributes;
  }
}

// Parsed w:p, w:r and w:t (ECMA-376 Part 1 §§17.3.1.22 CT_P, 17.3.2.25 CT_R,
// 17.3.3.31 CT_Text) name their parent. Compare without slicing each path.
// Moved nodes and minted ids still need explicit parent entries.
export function namesParent(id: string, parent: string): boolean {
  const dot = parent.length;
  if (id[dot] !== '.' || !id.startsWith(parent)) return false;
  const hash = id.lastIndexOf('#');
  return hash >= 0 && hash < dot && id.lastIndexOf('.') === dot;
}

// Keep negative answers for unchanged blocks after the first edit. Start at
// w:body (CT_Body, ECMA-376 Part 1 §17.2.2) or another story. Stop at w:p
// (CT_P, §17.3.1.22) and w:tr (CT_Row, §17.4.78) inside w:tbl (CT_Tbl, §17.4.37).
// A block or row can sit inside w:sdt (CT_SdtBlock/CT_SdtRow, §§17.5.2.29,
// 17.5.2.30), w:sdtContent (CT_SdtContentBlock/CT_SdtContentRow, §§17.5.2.34,
// 17.5.2.35) or w:customXml (CT_CustomXmlRow/CT_CustomXmlBlock, §§17.5.1.5,
// 17.5.1.6). Visit w:endnote and w:footnote (CT_FtnEdn, §§17.11.2, 17.11.10) too.
export function forReadBlocks(root: OoxmlElement, note: (block: OoxmlElement) => void): void {
  const pending = [root];
  while (pending.length) {
    for (const child of pending.pop()!.children) {
      if (child.kind === 'textValue') continue;
      if (child.kind === 'paragraph' || child.kind === 'table' || child.kind === 'tableRow')
        note(child);
      if (
        child.kind === 'body' ||
        child.kind === 'table' ||
        child.kind === 'note' ||
        child.localName === 'sdt' ||
        child.localName === 'sdtContent' ||
        child.localName === 'customXml'
      )
        pending.push(child);
    }
  }
}
