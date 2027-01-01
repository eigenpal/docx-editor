// What the XML reader learns about each block while it builds the tree.
//
// Opening a document asks many questions of the whole tree: which fonts it names, whether it has
// content controls, drawings, note references, or fields. Each question was a walk, and on a long
// document those walks took longer than the layout of the first pages. The reader visits every
// element anyway, so it answers for each paragraph, table row, table and story as it closes them.
//
// Only an immutable node owns an answer. An edit rebuilds the nodes above it, and a rebuilt node
// has none, so a caller asks its children. Every untouched block keeps its own.

import type { OoxmlElement, OoxmlNode } from './ooxml-tree.ts';
import {
  elementFlags,
  EVERY_FLAG,
  flagsForParent,
  joinFlags,
  kindFlags,
  knownNodeFacts,
  noteNodeFacts,
  PROPERTIES,
  textFlags,
  type NodeFacts,
} from './paragraph-content-flags.ts';

/** Elements whose text the font scans do not read as run formatting. */
export const FONT_TEXT_ELEMENTS: ReadonlySet<string> = new Set([
  't',
  'delText',
  'instrText',
  'delInstrText',
]);

/** More distinct font declarations than this in one block: the font scans walk it. */
const MAX_FONT_DECLARATIONS = 64;

/**
 * The declarations of one block, one for each distinct attribute list. The reader shares equal
 * attribute lists, so identity decides. Sets are shared too: a document has few of them.
 */
export class FontSet {
  private readonly larger = new Map<object, FontSet>();
  private readonly records = new Map<number, NodeFacts>();
  private joined: { readonly other: FontSet; readonly result: FontSet } | undefined;
  readonly fonts: readonly OoxmlElement[] | null;

  constructor(private readonly members: ReadonlyMap<object, OoxmlElement> | null) {
    this.fonts = members && Object.freeze([...members.values()]);
  }

  /** The one record of a block that holds this set and `flags`. */
  facts(flags: number): NodeFacts {
    let known = this.records.get(flags);
    if (known === undefined)
      this.records.set(flags, (known = Object.freeze({ flags, fonts: this.fonts })));
    return known;
  }

  private add(font: OoxmlElement): FontSet {
    if (this.members === null) return this;
    const member = this.members.get(font.attributes);
    // Equal attributes in another namespace are another declaration.
    if (member) return member.namespaceUri === font.namespaceUri ? this : TOO_MANY_FONTS;
    if (this.members.size >= MAX_FONT_DECLARATIONS) return TOO_MANY_FONTS;
    let next = this.larger.get(font.attributes);
    if (next?.members?.get(font.attributes)?.namespaceUri !== font.namespaceUri) {
      next = new FontSet(new Map([...this.members, [font.attributes, font]]));
      this.larger.set(font.attributes, next);
    }
    return next!;
  }

  /** This set, then the declarations of a later sibling's. */
  join(later: FontSet): FontSet {
    if (later === this || later === NO_FONTS || this.fonts === null) return this;
    if (this === NO_FONTS || later.fonts === null) return later;
    if (this.joined?.other === later) return this.joined.result;
    let result: FontSet = this;
    for (const font of later.fonts) result = result.add(font);
    this.joined = { other: later, result };
    return result;
  }
}
/** A block whose declarations a font scan must read itself. */
const TOO_MANY_FONTS = new FontSet(null);
/** A block without declarations. Shared by every read, so it never remembers a larger set. */
const NO_FONTS = new FontSet(new Map());

const textLengths = new WeakMap<OoxmlNode, number>();

/**
 * One `w:rFonts` for each distinct attribute list under `block`, in document order. Undefined
 * when the reader left no list, and then the caller walks the block.
 */
export function knownFontDeclarations(block: OoxmlNode): readonly OoxmlElement[] | undefined {
  return knownNodeFacts(block)?.fonts ?? undefined;
}

/** The length of all text under a table or content control the reader built. */
export function knownTextLength(block: OoxmlNode): number | undefined {
  return textLengths.get(block);
}

/**
 * Keep the facts of `before` for `after`, which holds the same elements, fonts and text.
 * `added` are flags that only `after` has.
 */
export function carryBlockFacts(before: OoxmlNode, after: OoxmlNode, added = 0): void {
  const known = knownNodeFacts(before);
  if (known !== undefined)
    noteNodeFacts(
      after,
      (known.flags & added) === added
        ? known
        : Object.freeze({ flags: known.flags | added, fonts: known.fonts })
    );
  const text = textLengths.get(before);
  if (text !== undefined) textLengths.set(after, text);
}

/** The nodes that keep their facts: the units an edit replaces, and the stories above them. */
function keepsFacts(kind: OoxmlNode['kind']): boolean {
  return (
    kind === 'paragraph' ||
    kind === 'tableRow' ||
    kind === 'table' ||
    kind === 'contentControl' ||
    kind === 'body' ||
    kind === 'note'
  );
}

/** A repair that moves more nodes than this leaves its element to the scans. */
const MAX_REPAIRED_NODES = 1024;

/** The flags, font attribute lists and text length of `nodes`, or null when there are many. */
function repairedContent(nodes: readonly OoxmlNode[]) {
  let flags = 0;
  let text = 0;
  const fonts: object[] = [];
  const pending = [...nodes].reverse();
  for (let visited = 0; pending.length > 0; visited += 1) {
    if (visited >= MAX_REPAIRED_NODES) return null;
    const node = pending.pop()!;
    if (node.kind === 'textValue') {
      text += node.value.length;
      flags |= textFlags(node.value);
      continue;
    }
    flags |= elementFlags(node.localName, node.attributes) | kindFlags(node.kind);
    if (node.localName === 'rFonts') fonts.push(node.attributes);
    for (let index = node.children.length - 1; index >= 0; index -= 1)
      pending.push(node.children[index]!);
    if (node.kind === 'paragraph' && node.children.length === 0)
      noteNodeFacts(node, NO_FONTS.facts(0));
  }
  return { flags, text, fonts };
}

/**
 * Collects the facts of one part read. While an element is open, the fields hold what its
 * children so far hold. The caller keeps its parent's fields, clears them for the element, and
 * gives them back to {@link close}.
 */
export class BlockFactsReader {
  flags = 0;
  fonts: FontSet = NO_FONTS;
  /** The length of all text read so far in the part. */
  text = 0;
  /** The set of each declaration alone. */
  private readonly single = new Map<object, FontSet>();

  /**
   * A repair put `added` in place of `removed` among the open element's children. Flags of
   * removed content stay: they only cost a caller a walk that finds nothing.
   */
  repair(removed: readonly OoxmlNode[], added: readonly OoxmlNode[]): void {
    const lost = repairedContent(removed);
    const gained = repairedContent(added);
    if (lost === null || gained === null) {
      this.flags = EVERY_FLAG;
      this.fonts = TOO_MANY_FONTS;
      return;
    }
    this.text += gained.text - lost.text;
    this.flags = joinFlags(this.flags, gained.flags);
    if (
      lost.fonts.length !== gained.fonts.length ||
      lost.fonts.some((font, index) => font !== gained.fonts[index])
    )
      this.fonts = TOO_MANY_FONTS;
  }

  /** A text node among the open element's children. */
  noteText(value: string): void {
    this.text += value.length;
    this.flags |= textFlags(value);
  }

  /** Clear the fields for an element's children. */
  open(): void {
    this.flags = 0;
    this.fonts = NO_FONTS;
  }

  /**
   * End `node`, whose children the fields describe, and leave the fields describing it and its
   * earlier siblings. `own` is `elementFlags` of `node`, and `textBefore` the text length when
   * it opened.
   */
  close(
    node: OoxmlElement,
    own: number,
    siblingFlags: number,
    siblingFonts: FontSet,
    textBefore: number
  ): void {
    const { kind, localName } = node;
    const held = this.flags;
    let { fonts } = this;
    if (keepsFacts(kind)) this.note(node, textBefore);
    this.flags = joinFlags(siblingFlags, flagsForParent(own | kindFlags(kind), held));
    if (localName === 'rFonts') fonts = this.only(node);
    // The script scan skips these elements whole, so it cannot use a declaration inside one.
    else if (fonts !== NO_FONTS && FONT_TEXT_ELEMENTS.has(localName)) fonts = TOO_MANY_FONTS;
    this.fonts = siblingFonts.join(fonts);
  }

  /** Keep the facts of a node whose children the fields describe. */
  note(node: OoxmlElement, textBefore: number): void {
    noteNodeFacts(node, this.fonts.facts(this.flags & ~PROPERTIES));
    if (node.kind === 'table' || node.kind === 'contentControl')
      textLengths.set(node, this.text - textBefore);
  }

  private only(font: OoxmlElement): FontSet {
    if (font.children.length > 0) return TOO_MANY_FONTS;
    let set = this.single.get(font.attributes);
    if (set === undefined || set.fonts![0]!.namespaceUri !== font.namespaceUri) {
      set = new FontSet(new Map([[font.attributes, font]]));
      this.single.set(font.attributes, set);
    }
    return set;
  }
}
