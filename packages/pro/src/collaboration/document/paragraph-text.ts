/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * The shared form of a paragraph's inline content (openspec `paragraph-text-collaboration`).
 *
 * A paragraph's inline sequence (`paragraph-linear.ts`) is stored in one shared text. A
 * character is a character; an inline element that is not text is an embed naming its
 * registry node; an element that holds no content is an anchor. Everything around an item
 * is a formatting attribute on it, as JSON:
 *
 * - `r`: the run element without children.
 * - `rp`: the run's `w:rPr` without children, and the order of its properties.
 * - `p:<namespace>|<local name>`: one property element of that `w:rPr`, with its subtree.
 * - `t`: the text element without children, and the ID of its text value.
 * - `w`: the wrappers around the item other than revisions, outer to inner, each with its
 *   fixed children and the revisions nested inside it.
 * - `v:<wrapper ID>`: one tracked insertion, deletion or move around the item, and `b`, the
 *   revisions the item holds but does not belong to (`paragraph-text-revisions.ts`).
 *
 * Two peers formatting the same characters then merge property by property, and a deletion
 * removes only the characters its author saw. Every value comes from a peer, so decoding
 * validates shape, size and depth, and drops what it cannot trust instead of throwing.
 */
import {
  WML_NAMESPACE_URI,
  XML_NAMESPACE_URI,
  type OoxmlElement,
  type OoxmlNode,
} from '@docx-editor.dev/core/store';
import type * as Y from 'yjs';
import { emptyWmlElement, expectElement, withChildren } from './node-shapes.ts';
import { rejectDangerousKey, type DocumentLimits } from './limits.ts';
import { asLogicalId, type LogicalId } from './identity.ts';
import {
  decodeId,
  elementData,
  encodeId,
  isRecord,
  MAX_JSON_DEPTH,
  MAX_JSON_NODES,
  namespaceCode,
  namespaceFromCode,
  readElement,
  RUN_PROPERTIES_SLOT,
  hasLongString,
  refusalOf,
  RUN_SLOT,
  SharedTextValueRefused,
  TEXT_SLOT,
  type JsonValue,
  type Slot,
} from './paragraph-text-codec.ts';
import type { ElementShell, LinearAttributes, LinearItem } from './paragraph-linear.ts';
import {
  encodeRevisions,
  parseJson,
  placeRevisions,
  insideOf,
  readRevisions,
  shellData,
  wrapperData,
} from './paragraph-text-revisions.ts';
import { emptyControlCopies } from './control-empty-copies.ts';
import { agreeControlProperties } from './control-one-element.ts';
import { agreeWrapperRevisions } from './paragraph-text-wrapper-revisions.ts';

/** The record field that holds a paragraph's shared inline text. */
export const INLINE_FIELD = 'inline';

const KEY_RUN = 'r';
const KEY_RUN_PROPERTIES = 'rp';
const KEY_TEXT = 't';
const KEY_WRAP = 'w';
const PROPERTY_PREFIX = 'p:';

/** Whether an attribute of shared text holds run properties (`w:rPr`, ECMA-376 §17.3.2.28). */
export const isFormattingKey = (key: string): boolean =>
  key === KEY_RUN_PROPERTIES || key.startsWith(PROPERTY_PREFIX);

/** Whether an attribute of shared text names the run or the text element it stands in. */
export const isRunIdentityKey = (key: string): boolean => key === KEY_RUN || key === KEY_TEXT;

export type InlineAttributes = Readonly<Record<string, string>>;

/**
 * An embedded registry node, with `r: 1` when it belongs in a run, or an anchor. Run
 * placement is part of the content, because formatting can move a run attribute.
 */
export type InlineEmbed = { readonly n: string; readonly r?: 1 } | { readonly a: 1 };

/** The shared text content of a non-character item. */
export function embedContent(item: LinearItem): InlineEmbed {
  if (item.kind !== 'embed') return { a: 1 };
  return item.attributes.run ? { n: item.node.id, r: 1 } : { n: item.node.id };
}

export interface InlineDeltaOp {
  readonly insert: string | InlineEmbed;
  readonly attributes?: InlineAttributes;
}

// ---------------------------------------------------------------------------------------------
// Encoding

/**
 * The attribute key of one run property: `p:` and the local name for WordprocessingML,
 * `p:<namespace code>|<local name>` otherwise. A repeated name gets a counter.
 */
function propertyKeys(properties: readonly OoxmlElement[]): string[] {
  const seen = new Map<string, number>();
  return properties.map((property) => {
    const code = namespaceCode(property.namespaceUri);
    const base = `${PROPERTY_PREFIX}${code === '' ? '' : `${code}|`}${property.localName}`;
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return count === 1 ? base : `${base}#${count}`;
  });
}

/** The namespace and local name a property key names, or null for a key it cannot read. */
function propertyName(key: string): { namespaceUri: string; localName: string } | null {
  const name = key.slice(PROPERTY_PREFIX.length).replace(/#\d+$/, '');
  const bar = name.indexOf('|');
  const namespaceUri = namespaceFromCode(bar < 0 ? '' : name.slice(0, bar));
  const localName = bar < 0 ? name : name.slice(bar + 1);
  if (namespaceUri === null || localName.length === 0) return null;
  return { namespaceUri, localName };
}

/**
 * One item's attributes in shared form. Shell IDs are relative to the paragraph, never to
 * each other: concurrent formatting can pair one run's `w:rPr` with another run.
 */
export function encodeAttributes(
  attributes: LinearAttributes,
  paragraphId: string,
  /** The bounds readers apply: the writer refuses a value they would drop. */
  limits: DocumentLimits
): InlineAttributes {
  const out: Record<string, string> = {};
  const run = attributes.run;
  if (run) out[KEY_RUN] = JSON.stringify(shellData(run, paragraphId, RUN_SLOT));
  if (run && attributes.runProperties) {
    const keys = propertyKeys(attributes.properties);
    out[KEY_RUN_PROPERTIES] = JSON.stringify(
      shellData(attributes.runProperties, paragraphId, RUN_PROPERTIES_SLOT, { o: keys })
    );
    attributes.properties.forEach((property, index) => {
      const slot = { kind: 'generic', localName: property.localName };
      out[keys[index]!] = JSON.stringify(elementData(property, slot, true));
    });
  }
  if (attributes.text) {
    const textId = attributes.text.id;
    const valueId = attributes.textValueId ?? `${textId}~v`;
    const extra: { [key: string]: JsonValue } =
      valueId === `${textId}~v` ? {} : { v: encodeId(valueId, textId) };
    out[KEY_TEXT] = JSON.stringify(shellData(attributes.text, paragraphId, TEXT_SLOT, extra));
  }
  if (attributes.wrap.length > MAX_JSON_DEPTH) {
    throw new SharedTextValueRefused('tree-too-deep', `${attributes.wrap.length} nested wrappers`);
  }
  // Each revision is an attribute of its own (`paragraph-text-revisions.ts`); `w` keeps the rest.
  const plain = encodeRevisions(attributes.wrap, paragraphId, out);
  if (plain.length > 0) {
    out[KEY_WRAP] = JSON.stringify(
      plain.map(({ wrapper, inside, outside }) => ({
        ...wrapperData(wrapper, paragraphId),
        ...(inside.length > 0 ? { r: inside } : {}),
        ...(outside.length > 0 ? { x: outside } : {}),
      }))
    );
  }
  if (Object.values(out).some((value) => mayBeUnreadable(value, limits))) {
    refuseUnreadable(attributes, out, paragraphId, limits);
  }
  return out;
}

/**
 * Whether a reader could drop an encoded value: it is long enough to break one of the
 * reader's length bounds, nests deeper than it reads, or names a key it refuses. Every
 * other value reads back whole, so a keystroke encodes without reading its value back.
 */
function mayBeUnreadable(value: string, limits: DocumentLimits): boolean {
  const shortest = Math.min(
    limits.maxStringLength,
    limits.maxAttributes,
    limits.maxChildren,
    limits.maxTextLength,
    MAX_JSON_NODES
  );
  if (value.length > shortest || DANGEROUS_KEY.test(value)) return true;
  // Each element level opens an object and its child list.
  let depth = 0;
  for (let at = 0; at < value.length; at += 1) {
    const code = value.charCodeAt(at);
    if (code === 0x7b || code === 0x5b) {
      depth += 1;
      if (depth > 2 * MAX_JSON_DEPTH + 2) return true;
    } else if (code === 0x7d || code === 0x5d) {
      depth -= 1;
    }
  }
  return false;
}

/** A key the reader refuses wherever it stands. */
const DANGEROUS_KEY = /__proto__|constructor|prototype/;

/**
 * Refuse attributes a reader would read back with a part missing: a run, a property, a text
 * element, or a wrapper. The reader drops what breaks one of its bounds, so the writer reads
 * its own output under the same bounds, and refuses with the bound broken rather than
 * publish a document every replica shows without the part.
 */
function refuseUnreadable(
  attributes: LinearAttributes,
  out: Readonly<Record<string, string>>,
  paragraphId: string,
  limits: DocumentLimits
): void {
  const read = decodeAttributes(out, limits, paragraphId);
  // A `w:rPr` shell the reader drops is replaced by a plain one, so only reading the shell
  // itself shows that its attributes are lost.
  const runPropertiesRead =
    out[KEY_RUN_PROPERTIES] === undefined ||
    readShell(parseJson(out[KEY_RUN_PROPERTIES]), paragraphId, RUN_PROPERTIES_SLOT, limits) !==
      null;
  if (
    runPropertiesRead &&
    (read.run === null) === (attributes.run === null) &&
    read.properties.length === (attributes.run ? attributes.properties.length : 0) &&
    (read.text === null) === (attributes.text === null) &&
    read.wrap.length === attributes.wrap.length
  ) {
    return;
  }
  for (const [key, value] of Object.entries(out)) {
    const parsed = parseJson(value);
    const values = Array.isArray(parsed) ? parsed : [parsed];
    for (const entry of values) {
      const code = refusalOf(entry as JsonValue, limits);
      if (code !== 'invalid-string' || hasLongString(entry, limits)) {
        throw new SharedTextValueRefused(code, `${key} of an item in ${paragraphId}`);
      }
    }
  }
  throw new SharedTextValueRefused('invalid-string', `an item in ${paragraphId}`);
}

/** The shared text's content for one inline sequence, consecutive equal attributes merged. */
export function encodeItems(
  items: readonly LinearItem[],
  paragraphId: string,
  limits: DocumentLimits
): InlineDeltaOp[] {
  const ops: InlineDeltaOp[] = [];
  let pending: { text: string; attributes: InlineAttributes; signature: string } | null = null;
  const flush = (): void => {
    if (pending) ops.push({ insert: pending.text, attributes: pending.attributes });
    pending = null;
  };
  for (const item of items) {
    const attributes = encodeAttributes(item.attributes, paragraphId, limits);
    if (item.kind === 'char') {
      const signature = attributeSignature(attributes);
      if (pending && pending.signature === signature) pending.text += item.value;
      else {
        flush();
        pending = { text: item.value, attributes, signature };
      }
      continue;
    }
    flush();
    ops.push({ insert: embedContent(item), attributes });
  }
  flush();
  return ops;
}

/**
 * Equal attribute sets give equal signatures, whatever order their keys were written in, and
 * different ones give different signatures: a peer writes keys and values, so no separator
 * character may join them. A value that is not a string decodes as nothing, so only its type
 * counts.
 */
export function attributeSignature(attributes: InlineAttributes | undefined): string {
  if (!attributes) return '';
  const entries = Object.keys(attributes)
    .sort()
    .map((key) => {
      const value: unknown = attributes[key];
      return typeof value === 'string' ? [key, value] : [key, null, typeof value];
    });
  return entries.length === 0 ? '' : JSON.stringify(entries);
}

// ---------------------------------------------------------------------------------------------
// Decoding

/** A shell with its ID resolved against `base`, or null for data it cannot trust. */
function readShell(
  value: unknown,
  base: string,
  slot: Slot | null,
  limits: DocumentLimits,
  withChildren = false
): { shell: ElementShell; data: Record<string, unknown> } | null {
  if (!isRecord(value)) return null;
  const id = decodeId(value.i, base, limits);
  if (!id) return null;
  const { i: _id, v: _value, o: _order, c: children, ...element } = value;
  const read = readElement(
    withChildren ? { ...element, c: children } : element,
    id,
    slot,
    limits,
    { nodes: 0 },
    0
  );
  if (!read || read.kind === 'textValue') return null;
  return { shell: read as ElementShell, data: value };
}

/** `CT_RPr`'s element order (ECMA-376 Part 1, 17.3.2.28), for properties without a recorded order. */
const RUN_PROPERTY_ORDER = [
  'rStyle',
  'rFonts',
  'b',
  'bCs',
  'i',
  'iCs',
  'caps',
  'smallCaps',
  'strike',
  'dstrike',
  'outline',
  'shadow',
  'emboss',
  'imprint',
  'noProof',
  'snapToGrid',
  'vanish',
  'webHidden',
  'color',
  'spacing',
  'w',
  'kern',
  'position',
  'sz',
  'szCs',
  'highlight',
  'u',
  'effect',
  'bdr',
  'shd',
  'fitText',
  'vertAlign',
  'rtl',
  'cs',
  'em',
  'lang',
  'eastAsianLayout',
  'specVanish',
  'oMath',
  'rPrChange',
];

function schemaRank(key: string): number {
  const name = propertyName(key);
  const at =
    name?.namespaceUri === WML_NAMESPACE_URI ? RUN_PROPERTY_ORDER.indexOf(name.localName) : -1;
  // Names outside the schema's list follow it, in name order; `w:rPrChange` stays last.
  return at < 0 ? RUN_PROPERTY_ORDER.length - 1 : at;
}

function bySchemaOrder(left: string, right: string): number {
  return schemaRank(left) - schemaRank(right) || (left < right ? -1 : left > right ? 1 : 0);
}

function runPropertiesShell(id: string): ElementShell {
  return emptyWmlElement(id, 'runProperties', 'rPr');
}

/**
 * Decoded attribute sets, per limits: a decode under one session's limits is not another's.
 * Keyed by paragraph, then by attribute signature: IDs are relative to the paragraph, so one
 * attribute set reads differently in each.
 *
 * A whole-document format change reads every run of the document several times in one edit:
 * the change observers, the projection, and the materializer each decode them. A cache
 * smaller than the document's run count, cleared when full, missed on every read of such
 * an edit. This one holds two generations: when the newer one is full it becomes the older
 * one, and a hit there moves the entry back. Entries the document still uses survive.
 */
interface DecodedGeneration {
  readonly byParagraph: Map<string, Map<string, LinearAttributes>>;
  size: number;
}

interface DecodedCache {
  young: DecodedGeneration;
  old: DecodedGeneration;
}

const decodedAttributes = new WeakMap<DocumentLimits, DecodedCache>();
/** Entries per generation. Two generations bound the cache at twice this. */
const MAX_DECODED_GENERATION = 32_768;

function emptyGeneration(): DecodedGeneration {
  return { byParagraph: new Map(), size: 0 };
}

function remember(
  cache: DecodedCache,
  paragraphId: string,
  signature: string,
  decoded: LinearAttributes
): void {
  if (cache.young.size >= MAX_DECODED_GENERATION) {
    cache.old = cache.young;
    cache.young = emptyGeneration();
  }
  let entries = cache.young.byParagraph.get(paragraphId);
  if (!entries) cache.young.byParagraph.set(paragraphId, (entries = new Map()));
  if (!entries.has(signature)) cache.young.size += 1;
  entries.set(signature, decoded);
}

/**
 * One item's attributes from shared form. Unknown or untrusted parts are dropped, so a bad
 * value from a peer shows its characters as plain text rather than ending the session.
 */
export function decodeAttributes(
  attributes: Readonly<Record<string, unknown>> | undefined,
  limits: DocumentLimits,
  paragraphId: string
): LinearAttributes {
  const signature = attributeSignature(attributes as InlineAttributes | undefined);
  let cache = decodedAttributes.get(limits);
  if (!cache) {
    cache = { young: emptyGeneration(), old: emptyGeneration() };
    decodedAttributes.set(limits, cache);
  }
  const young = cache.young.byParagraph.get(paragraphId)?.get(signature);
  if (young) return young;
  const old = cache.old.byParagraph.get(paragraphId)?.get(signature);
  if (old) {
    remember(cache, paragraphId, signature, old);
    return old;
  }
  const decoded = decodeUncached(attributes ?? {}, limits, paragraphId);
  remember(cache, paragraphId, signature, decoded);
  return decoded;
}

function decodeUncached(
  attributes: Readonly<Record<string, unknown>>,
  limits: DocumentLimits,
  paragraphId: string
): LinearAttributes {
  const run = readShell(parseJson(attributes[KEY_RUN]), paragraphId, RUN_SLOT, limits);
  const recordedShell = run
    ? readShell(parseJson(attributes[KEY_RUN_PROPERTIES]), paragraphId, RUN_PROPERTIES_SLOT, limits)
    : null;
  const properties: OoxmlElement[] = [];
  const propertyKeysShown: string[] = [];
  // A peer writes these keys: as many as a `w:rPr` may hold children, cut in one order on
  // every replica, and one decode budget for all of them, so more keys buy no more decoding.
  const keys = run
    ? Object.keys(attributes)
        .filter((key) => key.startsWith(PROPERTY_PREFIX))
        .sort()
        .slice(0, limits.maxChildren)
    : [];
  const budget = { nodes: 0 };
  // The `w:rPr` shell and its property order are one attribute that a peer's formatting range
  // can reset at its end while another peer's properties stay. Properties never depend on
  // it: without it the run gets a plain `w:rPr`, and properties take the schema's order.
  const runProperties =
    recordedShell?.shell ??
    (run && keys.length > 0 ? runPropertiesShell(`${run.shell.id}~rPr`) : null);
  if (run && runProperties) {
    const recorded = Array.isArray(recordedShell?.data.o)
      ? (recordedShell!.data.o as unknown[])
      : [];
    const ordered = keys.every((key) => recorded.includes(key))
      ? recorded.filter((key): key is string => typeof key === 'string' && keys.includes(key))
      : [...keys].sort(bySchemaOrder);
    for (const key of ordered) {
      const name = propertyName(key);
      if (!name || rejectDangerousKey(key)) continue;
      const element = readElement(
        parseJson(attributes[key]),
        `${runProperties.id}~${key}`,
        { kind: 'generic', localName: name.localName },
        limits,
        budget,
        0
      );
      if (element && element.kind !== 'textValue') {
        properties.push(element);
        propertyKeysShown.push(key);
      }
    }
  }
  const textData = parseJson(attributes[KEY_TEXT]);
  const text = readShell(textData, paragraphId, TEXT_SLOT, limits);
  const textValueId = text
    ? ((isRecord(textData) && textData.v !== undefined
        ? decodeId(textData.v, text.shell.id, limits)
        : null) ?? `${text.shell.id}~v`)
    : null;
  const wrapData = parseJson(attributes[KEY_WRAP]);
  const plain: {
    shell: ElementShell;
    signature: string;
    inside: ReadonlySet<string>;
    outside: ReadonlySet<string>;
  }[] = [];
  if (Array.isArray(wrapData) && wrapData.length <= MAX_JSON_DEPTH) {
    for (const entry of wrapData) {
      const shell = readShell(entry, paragraphId, null, limits, true);
      if (!shell) break;
      // The revisions a wrapper holds are not the wrapper: they never split one element.
      const { r: _inside, x: _outside, ...wrapper } = entry as Record<string, unknown>;
      plain.push({
        shell: shell.shell,
        // Text another paragraph held names the same wrapper from there: compare whole IDs.
        signature: JSON.stringify({ ...wrapper, i: shell.shell.id }),
        inside: insideOf(entry, limits, paragraphId),
        outside: insideOf(entry, limits, paragraphId, 'x'),
      });
    }
  }
  const chain = placeRevisions(plain, readRevisions(attributes, limits, paragraphId));
  const wrap = chain.map((entry) => entry.shell);
  const wrapSignatures = chain.map((entry) => entry.signature);
  const runSignature = run
    ? JSON.stringify([
        attributes[KEY_RUN],
        typeof attributes[KEY_RUN_PROPERTIES] === 'string' ? attributes[KEY_RUN_PROPERTIES] : '',
        ...propertyKeysShown.map((key) => [key, attributes[key]]),
      ])
    : undefined;
  return Object.freeze({
    run: run?.shell ?? null,
    runProperties: properties.length > 0 || recordedShell ? runProperties : null,
    properties: Object.freeze(properties),
    text: text?.shell ?? null,
    textValueId,
    wrap: Object.freeze(wrap),
    ...(runSignature !== undefined ? { runSignature } : {}),
    wrapSignatures: Object.freeze(wrapSignatures),
  });
}

/** One piece of following text as it shows: its items, each with the pieces placed at it. */
export interface ShownPiece {
  readonly entries: readonly {
    /** Absent for a character that cannot show, which still holds the pieces at it. */
    readonly item: LinearItem | undefined;
    /** For an embed, whether it sits inside its run, as `placements` reads it. */
    readonly placement: boolean | undefined;
    readonly slot?: ShownSlot;
    /** For a character, the shared character it shows. */
    readonly character?: SharedCharacter;
  }[];
}

/** A character of a paragraph's shared text: its Yjs item ID and its identity. */
export interface SharedCharacter {
  readonly item: string;
  readonly identity: string | null;
}

/** The pieces that show before and after one character. */
export interface ShownSlot {
  readonly before: readonly ShownPiece[];
  readonly after: readonly ShownPiece[];
}

/** What of a shared text shows, and text from other paragraphs that shows in it. */
export interface DecodeView {
  /** Positions of the text that do not show. */
  readonly hidden?: ReadonlySet<number>;
  /** Text that follows a move, where `placeFollowingText` places it. */
  readonly following?: {
    /** The pieces at each position of the text. */
    readonly at: ReadonlyMap<number, ShownSlot>;
    /** Pieces whose place is not shown here: they show at the end. */
    readonly atEnd: readonly ShownPiece[];
    /** Pieces an undo joins in at the start: they show first. */
    readonly atStart?: readonly ShownPiece[];
  };
  /** Called when the text needs a repair to show. */
  readonly onRepair?: () => void;
  /** The item ID and identity of the text's own character at each position. */
  readonly characters?: {
    readonly items: readonly string[];
    readonly ids: readonly (string | null)[];
  };
  /** Called with the shared character behind each character shown, in the order shown. */
  readonly onCharacter?: (character: SharedCharacter | null) => void;
}

/** The inline sequence a shared text holds. `embedOf` resolves an embed's registry node. */
export function decodeItems(
  delta: readonly { readonly insert?: unknown; readonly attributes?: Record<string, unknown> }[],
  embedOf: (logicalId: LogicalId) => OoxmlNode | null,
  limits: DocumentLimits,
  paragraphId: string,
  view: DecodeView = {}
): readonly LinearItem[] {
  const items: LinearItem[] = [];
  const placements: RunPlacement[] = [];
  // The placement nests pieces only as deep as its limit and never in a cycle.
  const show = (piece: ShownPiece): void => {
    for (const entry of piece.entries) {
      for (const inner of entry.slot?.before ?? []) show(inner);
      if (entry.item) {
        items.push(entry.item);
        placements.push(entry.placement);
        if (entry.item.kind === 'char') view.onCharacter?.(entry.character ?? null);
      }
      for (const inner of entry.slot?.after ?? []) show(inner);
    }
  };
  const follow = (position: number, before = false): void => {
    const slot = view.following?.at.get(position);
    for (const piece of (before ? slot?.before : slot?.after) ?? []) show(piece);
  };
  const showEmbed = (embed: unknown, attributes: LinearAttributes, at: number): void => {
    if (view.hidden?.has(at) || !isRecord(embed)) return;
    if (embed.a === 1) {
      items.push({ kind: 'anchor', attributes });
      placements.push(undefined);
      return;
    }
    const id = embed.n;
    if (typeof id !== 'string' || rejectDangerousKey(id)) return;
    const node = embedOf(asLogicalId(id));
    if (!node) return;
    items.push({ kind: 'embed', node, attributes });
    placements.push(embed.r === 1);
  };
  for (const piece of view.following?.atStart ?? []) show(piece);
  let position = 0;
  for (const op of delta) {
    const attributes = decodeAttributes(op.attributes, limits, paragraphId);
    if (typeof op.insert === 'string') {
      for (let at = 0; at < op.insert.length; at += 1, position += 1) {
        if (view.hidden?.has(position)) continue;
        follow(position, true);
        items.push({ kind: 'char', value: op.insert[at]!, attributes });
        placements.push(undefined);
        if (view.onCharacter) {
          const item = view.characters?.items[position];
          view.onCharacter(
            item === undefined ? null : { item, identity: view.characters?.ids[position] ?? null }
          );
        }
        follow(position);
      }
      continue;
    }
    follow(position, true);
    showEmbed(op.insert, attributes, position);
    follow(position);
    position += 1;
  }
  // Text whose place is not shown here still shows, at the end.
  for (const piece of view.following?.atEnd ?? []) show(piece);
  // One wrapper reads as one element, whatever revisions its characters saw around it.
  const empty = emptyControlCopies(items);
  const shown = empty ? items.filter((_, at) => !empty.has(at)) : items;
  const placed = empty ? placements.filter((_, at) => !empty.has(at)) : placements;
  const agreed = agreeControlProperties(shown);
  // The next edit can change which copy of the properties shows, so the session reads again.
  if (agreed !== shown) view.onRepair?.();
  return agreeWrapperRevisions(repairItems(agreed, placed, paragraphId, view.onRepair));
}

/**
 * Give every inline node one ID. A run, text element or wrapper whose characters a
 * concurrent edit separated appears more than once; later occurrences get a suffix.
 * Embedded registry nodes keep theirs, because their IDs are their shared identity.
 * `shownId` gives the ID a shell shows in this paragraph when other paragraphs hold it too, and
 * `freeId` keeps a derived ID apart from the ones they show.
 */
export function uniqueInlineIds(
  paragraph: OoxmlElement,
  embedded: ReadonlySet<string>,
  shownId: (id: string) => string = (id) => id,
  freeId: (id: string) => string = (id) => id
): OoxmlElement {
  const used = new Set<string>();
  const visit = (node: OoxmlNode, renamed: { from: string; to: string } | null): OoxmlNode => {
    if (embedded.has(node.id)) return node;
    // A child's ID derives from its parent's: `~` for a shell part, `/value` for text.
    const derived =
      renamed !== null &&
      node.id.startsWith(renamed.from) &&
      (node.id[renamed.from.length] === '~' || node.id[renamed.from.length] === '/');
    let id = derived
      ? freeId(`${renamed.to}${node.id.slice(renamed.from.length)}`)
      : node === paragraph
        ? node.id
        : shownId(node.id);
    if (used.has(id)) {
      let count = 2;
      while (used.has(freeId(`${id}~${count}`))) count += 1;
      id = freeId(`${id}~${count}`);
    }
    used.add(id);
    if (node.kind === 'textValue') return id === node.id ? node : Object.freeze({ ...node, id });
    const rename = id === node.id ? null : { from: node.id, to: id };
    const children = node.children.map((child) => visit(child, rename));
    const same =
      rename === null && children.every((child, index) => child === node.children[index]);
    return same ? node : Object.freeze(withChildren(node, Object.freeze(children), id));
  };
  return expectElement(visit(paragraph, null));
}

/**
 * Structure that shared text formatting cannot keep by itself.
 *
 * A run and its text element are formatting attributes of each character, and shared text
 * gives a character inserted beside a peer's concurrent insert the formatting in force where
 * it lands. So a character can arrive with no run, a run with no text element, or a break
 * that belongs in a run outside one. Dropping it loses text and leaving it there is invalid
 * WordprocessingML. Each such item takes its run and text element from its nearest neighbor
 * that has them, as typing takes the formatting around it, or from new shells when the
 * paragraph has none. Every replica reads the same text, so every replica repairs it alike;
 * the next local edit of the paragraph writes the repair back to the shared text.
 */

const REPAIRED_TEXT = '~t';

/** The ID of the text element a repair gives a run that has none. */
export function repairedTextId(runId: string): string {
  return `${runId}${REPAIRED_TEXT}`;
}

/** The run a repaired text element was made for, or null for any other ID. */
export function repairedTextRun(id: string): string | null {
  return id.endsWith(REPAIRED_TEXT) ? id.slice(0, -REPAIRED_TEXT.length) : null;
}

/** An embedded node that the shared text records as run content, or as not run content. */
export type RunPlacement = boolean | undefined;

function needsRun(item: LinearItem, placement: RunPlacement): boolean {
  return item.kind === 'char' || (item.kind === 'embed' && placement === true);
}

function needsText(item: LinearItem): boolean {
  return item.kind === 'char';
}

function withoutRun(attributes: LinearAttributes): LinearAttributes {
  return Object.freeze({
    run: null,
    runProperties: null,
    properties: Object.freeze([]),
    text: null,
    textValueId: null,
    wrap: attributes.wrap,
    ...(attributes.wrapSignatures ? { wrapSignatures: attributes.wrapSignatures } : {}),
  });
}

function withRun(
  attributes: LinearAttributes,
  donor: LinearAttributes | null,
  run: ElementShell
): LinearAttributes {
  return Object.freeze({
    ...attributes,
    run: donor?.run ?? run,
    runProperties: donor?.runProperties ?? null,
    properties: donor?.properties ?? Object.freeze([]),
    ...(donor?.runSignature !== undefined ? { runSignature: donor.runSignature } : {}),
  }) as LinearAttributes;
}

/** The item closest to `at` among ascending `places`, the earlier one at equal distance. */
function nearestOf(
  items: readonly LinearItem[],
  places: readonly number[],
  at: number
): LinearItem | null {
  let low = 0;
  let high = places.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (places[middle]! < at) low = middle + 1;
    else high = middle;
  }
  const [before, after] = [places[low - 1], places[low]];
  const place =
    before !== undefined && (after === undefined || at - before <= after - at) ? before : after;
  return place === undefined ? null : items[place]!;
}

/**
 * The items with every run and text element in place. `placements[i]` says whether embed
 * `i` belongs in a run; `fallbackId` names shells the paragraph has no neighbor to lend.
 */
function repairItems(
  items: readonly LinearItem[],
  placements: readonly RunPlacement[],
  fallbackId: string,
  onRepair?: () => void
): readonly LinearItem[] {
  const broken = (item: LinearItem, at: number): boolean =>
    (needsRun(item, placements[at]) && !item.attributes.run) ||
    (item.kind === 'embed' && placements[at] === false && item.attributes.run !== null) ||
    (needsText(item) && item.attributes.run !== null && !item.attributes.text);
  if (!items.some(broken)) return items;
  onRepair?.();

  // Who can lend a run, and who can lend the text element of each run, in order.
  const runLenders: number[] = [];
  const textLenders = new Map<string, number[]>();
  items.forEach((item, at) => {
    const { run, text } = item.attributes;
    if (!run) return;
    if (item.kind !== 'embed' || placements[at] !== false) runLenders.push(at);
    if (item.kind !== 'char' || !text) return;
    const known = textLenders.get(run.id);
    if (known) known.push(at);
    else textLenders.set(run.id, [at]);
  });
  const fallbackRun = emptyWmlElement(`${fallbackId}~r`, 'run', 'r');
  const repaired: LinearItem[] = [];
  items.forEach((item, at) => {
    if (!broken(item, at)) {
      repaired.push(item);
      return;
    }
    // The second half of a surrogate pair goes where its first half went: split between two
    // text elements, neither half is a character XML can hold. Shared text never holds the
    // halves apart, it replaces a pair a format splits, so the first half is repaired too.
    const previous = items[at - 1];
    if (
      item.kind === 'char' &&
      previous?.kind === 'char' &&
      isLowSurrogate(item.value) &&
      isHighSurrogate(previous.value)
    ) {
      repaired.push({ ...item, attributes: repaired[repaired.length - 1]!.attributes });
      return;
    }
    let attributes = item.attributes;
    if (item.kind === 'embed' && placements[at] === false) {
      repaired.push({ ...item, attributes: withoutRun(attributes) });
      return;
    }
    if (!attributes.run) {
      const donor = nearestOf(items, runLenders, at);
      attributes = withRun(attributes, donor?.attributes ?? null, fallbackRun);
    }
    if (needsText(item) && !attributes.text) {
      const run = attributes.run!;
      const donor = nearestOf(items, textLenders.get(run.id) ?? [], at);
      attributes = Object.freeze({
        ...attributes,
        text:
          donor?.attributes.text ??
          emptyWmlElement(repairedTextId(run.id), 'text', 't', [
            Object.freeze({
              kind: 'xmlSpace',
              namespaceUri: XML_NAMESPACE_URI,
              localName: 'space',
              prefix: 'xml',
              value: 'preserve',
            }),
          ]),
        textValueId: donor?.attributes.textValueId ?? null,
      });
    }
    repaired.push({ ...item, attributes } as LinearItem);
  });
  return repaired;
}

function isHighSurrogate(value: string): boolean {
  const code = value.charCodeAt(0);
  return value.length === 1 && code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(value: string): boolean {
  const code = value.charCodeAt(0);
  return value.length === 1 && code >= 0xdc00 && code <= 0xdfff;
}

/**
 * Clear the `w:rPr` shell of text whose shell names properties the text no longer holds.
 * The shell and its property order are one attribute, and each property is another: when two
 * peers format one run and both undo, Yjs can take back the properties and leave the shell,
 * which then shows as an empty `w:rPr` the text never had. A run written with an empty
 * `w:rPr` names no properties, so it keeps its shell. Returns whether it cleared any.
 */
export function clearStaleRunProperties(text: Y.Text): boolean {
  const stale: { index: number; length: number }[] = [];
  let index = 0;
  for (const op of text.toDelta() as { insert: unknown; attributes?: Record<string, unknown> }[]) {
    const length = typeof op.insert === 'string' ? op.insert.length : 1;
    const attributes = op.attributes ?? {};
    const shell = parseJson(attributes[KEY_RUN_PROPERTIES]);
    const order = isRecord(shell) && Array.isArray(shell.o) ? shell.o : [];
    const holds = Object.keys(attributes).some((key) => key.startsWith(PROPERTY_PREFIX));
    if (order.length > 0 && !holds) stale.push({ index, length });
    index += length;
  }
  for (const range of stale) text.format(range.index, range.length, { [KEY_RUN_PROPERTIES]: null });
  return stale.length > 0;
}

/**
 * The attributes of each position of a shared text, hidden positions too, as Yjs stores them:
 * an insert compares its attributes with these and writes a marker for each that differs. A
 * strike a character is left out of (`sharedDelta`) still counts here, so an insert after it
 * carries the strike on in `b` and writes no marker that a peer's decision would not reach.
 */
export function attributesByPosition(text: Y.Text): InlineAttributes[] {
  const out: InlineAttributes[] = [];
  for (const op of text.toDelta() as { insert: unknown; attributes?: InlineAttributes }[]) {
    const attributes = op.attributes ?? {};
    const length = typeof op.insert === 'string' ? op.insert.length : 1;
    for (let at = 0; at < length; at += 1) out.push(attributes);
  }
  return out;
}
