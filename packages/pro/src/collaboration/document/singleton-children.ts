/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Children that OOXML allows once, written twice by concurrent peers.
 *
 * Two people formatting one paragraph at the same moment each give it a `w:pPr` when it had
 * none, or each add a `w:jc` to the `w:pPr` it had. Both writes are valid on their own; merged,
 * the paragraph holds two of an element its schema allows once. Validation then refuses the
 * whole part on every replica in the room, including peers that made no edit, and the
 * session ends for everyone.
 *
 * The rule here decides, from shared state alone, which copy each replica shows: the first
 * live copy in the parent's child order, which Yjs gives every replica identically. A
 * leading properties element also moves to the front, because a concurrent insert at index
 * 0 can land before it. Copies that lose stay in Yjs, exactly as the losing runs of a
 * concurrent split do, so undo still finds them.
 *
 * The materializer and the journal projection both read this one function. The visible
 * child order a local edit addresses is then the order every journal translates back into
 * shared positions, and a later edit lands where its author saw it.
 *
 * Duplicates the source file already held are not a conflict and stay as loaded: the rule
 * acts only on a group that some peer wrote into.
 */

import {
  contentControlPropertyRank,
  orderMergedContentControlProperties,
  orderMergedParagraphProperties,
} from '@docx-editor.dev/core/collaboration/replication';
import { WML_NAMESPACE_URI } from '@docx-editor.dev/core/store';
import { rejectDangerousKey } from './limits.ts';
import { replicaOfLogicalId, type LogicalId } from './identity.ts';
import {
  attributeMapKey,
  childArrayOf,
  isNodeMap,
  namespaceIdOf,
  namespaceUriOf,
  readNodeShell,
  unpackAttributeValue,
} from './schema.ts';
import type { DocumentRegistry } from './registry.ts';
import { W15_NAMESPACE_URI } from './materialize-part-members.ts';
import {
  BODY,
  BODY_SECTION_GROUP,
  SECTION_PROPERTIES,
  isSectionProperties,
  isSectionReference,
  mergesAttributes,
  referenceTypeKey,
  sectionGroupKey,
  orderByRank,
  sectionSchemaOrder,
} from './section-singletons.ts';

/** What the rule needs to know about one child. Null for a child that does not exist. */
export interface ChildShell {
  readonly kind: string;
  readonly namespaceUri: string;
  readonly localName: string;
  /** An element with no children. Absent means it has some, or that nobody asked. */
  readonly empty?: boolean;
  /** What a part holds one entry for, such as a thread entry's `w15:paraId`. */
  readonly key?: string;
  /** A thread entry that marks its comment resolved (`w15:done`). */
  readonly resolved?: boolean;
}

/**
 * A comment's thread entry (`w15:commentEx`), which a part holds once per `w15:paraId`.
 *
 * A comment gets its entry from its first reply or its first resolve. Two peers replying at
 * once each write one for the same paraId, and the thread index then reads the part as
 * malformed: every resolve, reopen and delete in it is refused, on every replica.
 */
export function isThreadEntry(shell: {
  readonly kind: string;
  readonly namespaceUri: string;
  readonly localName: string;
}): boolean {
  return (
    shell.kind === 'generic' &&
    shell.namespaceUri === W15_NAMESPACE_URI &&
    shell.localName === 'commentEx'
  );
}

/** The paraId a thread entry is kept for, read the way the thread index compares it. */
export function threadEntryKey(paraId: string): string {
  return paraId.toUpperCase();
}

/** Whether a thread entry's `w15:done` value resolves its comment, as the thread index reads it. */
export function threadEntryResolved(done: string): boolean {
  return done === '1' || done === 'true' || done === 'on';
}

/** A content control's `w:sdtPr`. Two people who name or clear one control each write in it. */
const CONTENT_CONTROL_PROPERTIES = 'contentControlProperties';

/** Known child kinds that one parent kind holds at most once. */
const SINGLETON_KINDS: ReadonlyMap<string, readonly string[]> = new Map(
  Object.entries({
    paragraph: ['paragraphProperties'],
    run: ['runProperties'],
    paragraphProperties: ['runProperties'],
    table: ['tableProperties', 'tableGrid'],
    // ECMA-376 Part 1 `w:sdt` (`CT_SdtBlock`, `CT_SdtRow`, `CT_SdtCell`, `CT_SdtRun`),
    // §17.5.2.29 to §17.5.2.32.
    contentControl: [
      CONTENT_CONTROL_PROPERTIES,
      'contentControlEndProperties',
      'contentControlContent',
    ],
    // ECMA-376 `CT_Anchor` and `CT_Inline`: a peer that moves, resizes or describes a drawing
    // writes a new child in place of the old one, and two such peers leave two.
    anchoredDrawing: [
      'drawingSimplePos',
      'drawingPositionH',
      'drawingPositionV',
      'drawingExtent',
      'drawingEffectExtent',
      'drawingDocPr',
      'drawingGraphicFramePr',
      'drawingGraphic',
      'drawingSizeRelH',
      'drawingSizeRelV',
    ],
    inlineDrawing: [
      'drawingExtent',
      'drawingEffectExtent',
      'drawingDocPr',
      'drawingGraphicFramePr',
      'drawingGraphic',
    ],
  })
);

const WRAP_KINDS = new Set([
  'drawingWrapNone',
  'drawingWrapSquare',
  'drawingWrapTight',
  'drawingWrapThrough',
  'drawingWrapTopBottom',
]);

/**
 * The children of `wp:anchor` (`CT_Anchor`, ECMA-376 Part 1 §20.4.2.3) in schema order. The
 * children of `wp:inline` (`CT_Inline`, §20.4.2.8) have the same order.
 */
const DRAWING_RANK: ReadonlyMap<string, number> = new Map(
  [
    ['drawingSimplePos'],
    ['drawingPositionH'],
    ['drawingPositionV'],
    ['drawingExtent'],
    ['drawingEffectExtent'],
    [...WRAP_KINDS],
    ['drawingDocPr'],
    ['drawingGraphicFramePr'],
    ['drawingGraphic'],
    ['drawingSizeRelH'],
    ['drawingSizeRelV'],
  ].flatMap((kinds, rank) => kinds.map((kind) => [kind, rank] as const))
);

/** The parents whose children show in schema order when a participant wrote one of them. */
const SCHEMA_ORDERED = new Set([SECTION_PROPERTIES, 'anchoredDrawing', 'inlineDrawing']);

/**
 * Children a parent kind never holds, by the parent's kind. A drawing's placement element is
 * one record whose kind is `wp:inline` or `wp:anchor`: a peer who makes it inline while
 * another gives the anchor a wrap leaves an inline drawing with a wrap element, which the
 * schema refuses, so the whole part stopped applying on every replica.
 */
const NOT_ALLOWED: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  [
    'inlineDrawing',
    new Set([
      'drawingSimplePos',
      'drawingPositionH',
      'drawingPositionV',
      'drawingSizeRelH',
      'drawingSizeRelV',
      ...WRAP_KINDS,
    ]),
  ],
]);

const DRAWINGML_NAMESPACE_URI = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const WPS_NAMESPACE_URI = 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape';
const PIC_NAMESPACE_URI = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
/** The namespaces of the shape property elements whose children are DrawingML (`*:spPr`). */
const SHAPE_PROPERTY_NAMESPACES = new Set([
  DRAWINGML_NAMESPACE_URI,
  WPS_NAMESPACE_URI,
  PIC_NAMESPACE_URI,
]);
/** A text box's autofit (`CT_TextBodyProperties`): two peers who resize it each write one. */
const AUTOFITS = new Set(['noAutofit', 'normAutofit', 'spAutoFit']);
const SHAPE_FILLS = new Set(['noFill', 'solidFill', 'gradFill', 'blipFill', 'pattFill', 'grpFill']);
const LINE_FILLS = new Set(['noFill', 'solidFill', 'gradFill', 'pattFill']);
const GEOMETRIES = new Set(['prstGeom', 'custGeom']);
const DASHES = new Set(['prstDash', 'custDash']);
const JOINS = new Set(['round', 'bevel', 'miter']);
const PICTURE_FILL_MODES = new Set(['stretch', 'tile']);

/**
 * DrawingML children a shape's properties (`CT_ShapeProperties`) and its outline
 * (`CT_LineProperties`) hold once. Two people setting a shape's outline at once each give it an
 * `a:ln` when it had none, and two `a:ln` make the shape invalid.
 *
 * A picture holds its crop (`a:srcRect`, ECMA-376 Part 1 §20.1.8.55) once in `pic:blipFill`
 * (`CT_BlipFillProperties`, §20.2.2.1), and its turn (`a:xfrm`, §20.1.7.6) once in `pic:spPr`
 * (`CT_ShapeProperties`, §20.2.2.6). The first crop or turn of a picture can create the element.
 *
 * `wp:docPr` (`CT_NonVisualDrawingProps`, §20.4.2.5) holds one link, and
 * `wp:cNvGraphicFramePr` (`CT_NonVisualGraphicFrameProperties`, §20.4.2.4) one set of locks.
 */
const UNIQUE_DRAWINGML: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  [
    'shapeProperties',
    new Set(['xfrm', 'ln', 'effectLst', 'effectDag', 'scene3d', 'sp3d', 'extLst']),
  ],
  ['lineProperties', new Set(['headEnd', 'tailEnd', 'extLst'])],
  ['pictureFill', new Set(['blip', 'srcRect'])],
  ['drawingDocPr', new Set(['hlinkClick', 'hlinkHover', 'extLst'])],
  ['drawingGraphicFramePr', new Set(['graphicFrameLocks', 'extLst'])],
]);

/** The rule names of a typed picture's elements. A picture in `mc:Choice` holds generic ones. */
const TYPED_PICTURE_PARENTS: ReadonlyMap<string, string> = new Map([
  ['pictureBlipFill', 'pictureFill'],
  ['pictureShapeProperties', 'shapeProperties'],
]);

const WP_NAMESPACE_URI = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';

/**
 * The typed kind of a generic `wp:` element. A drawing inside `mc:Choice`, as files often store a
 * text box or shape, is stored generic, and two peers who change its wrap or position at once leave
 * two of an element its anchor allows once, as they would in a typed drawing.
 */
const GENERIC_DRAWING_KINDS: ReadonlyMap<string, string> = new Map(
  Object.entries({
    anchor: 'anchoredDrawing',
    inline: 'inlineDrawing',
    simplePos: 'drawingSimplePos',
    positionH: 'drawingPositionH',
    positionV: 'drawingPositionV',
    extent: 'drawingExtent',
    effectExtent: 'drawingEffectExtent',
    docPr: 'drawingDocPr',
    cNvGraphicFramePr: 'drawingGraphicFramePr',
    wrapNone: 'drawingWrapNone',
    wrapSquare: 'drawingWrapSquare',
    wrapTight: 'drawingWrapTight',
    wrapThrough: 'drawingWrapThrough',
    wrapTopAndBottom: 'drawingWrapTopBottom',
  })
);

/** The parents whose generic children take a drawing kind from their element name. */
const DRAWING_PARENTS = new Set(['drawing', 'anchoredDrawing', 'inlineDrawing']);

/** The kind a generic drawing element takes for the rules, or its own kind. */
function drawingRuleKind(
  kind: string,
  namespaceUri: string | undefined,
  localName: string | undefined
): string {
  if (kind !== 'generic' || localName === undefined) return kind;
  if (namespaceUri === WP_NAMESPACE_URI) return GENERIC_DRAWING_KINDS.get(localName) ?? kind;
  if (namespaceUri === DRAWINGML_NAMESPACE_URI && localName === 'graphic') return 'drawingGraphic';
  if (namespaceUri === WML_NAMESPACE_URI && localName === 'drawing') return 'drawing';
  return kind;
}

/**
 * The kind the rules know a parent by. A shape's properties and its outline are generic
 * elements, so they take a rule name from their element name, as does a drawing in `mc:Choice`.
 */
export function singletonParentKind(
  kind: string,
  namespaceUri: string | undefined,
  localName: string | undefined
): string {
  if (kind !== 'generic') return TYPED_PICTURE_PARENTS.get(kind) ?? kind;
  const drawing = drawingRuleKind(kind, namespaceUri, localName);
  if (drawing !== kind) return drawing;
  if (isSectionProperties(kind, namespaceUri, localName)) return SECTION_PROPERTIES;
  if (localName === 'spPr' && SHAPE_PROPERTY_NAMESPACES.has(namespaceUri ?? ''))
    return 'shapeProperties';
  if (localName === 'ln' && namespaceUri === DRAWINGML_NAMESPACE_URI) return 'lineProperties';
  if (
    localName === 'blipFill' &&
    (namespaceUri === PIC_NAMESPACE_URI || namespaceUri === DRAWINGML_NAMESPACE_URI)
  )
    return 'pictureFill';
  if (localName === 'bodyPr' && namespaceUri === WPS_NAMESPACE_URI) return 'bodyProperties';
  if (localName === 'commentsEx' && namespaceUri === W15_NAMESPACE_URI) return 'commentThreads';
  return kind;
}

/** A parent by kind, or by element so a generic parent can take a rule name. */
export type SingletonParent =
  | string
  | null
  | { readonly kind: string; readonly namespaceUri?: string; readonly localName?: string };

function parentKindOf(parent: SingletonParent): string | null {
  if (parent === null) return null;
  if (typeof parent === 'string') return TYPED_PICTURE_PARENTS.get(parent) ?? parent;
  return singletonParentKind(parent.kind, parent.namespaceUri, parent.localName);
}

/** A DrawingML child's name in `names`, or null for any other child. A picture's are typed. */
function drawingMlName(child: ChildShell, names: ReadonlySet<string>): string | null {
  return child.namespaceUri === DRAWINGML_NAMESPACE_URI && names.has(child.localName)
    ? child.localName
    : null;
}

/** Choice groups whose members are worth nothing without their content. */
const CONTENT_GROUPS = new Set(['choice:position']);

/**
 * Parents whose children are one choice: a drawing is inline or anchored, a position holds
 * one of `wp:align`, `wp:posOffset` or a percentage, and an anchor one wrap element.
 */
const CHOICE_GROUPS: ReadonlyMap<string, (child: ChildShell) => string | null> = new Map(
  Object.entries({
    drawing: (child) =>
      child.kind === 'anchoredDrawing' || child.kind === 'inlineDrawing'
        ? 'choice:placement'
        : null,
    drawingPositionH: () => 'choice:position',
    drawingPositionV: () => 'choice:position',
    anchoredDrawing: (child) => (WRAP_KINDS.has(child.kind) ? 'choice:wrap' : null),
    // A shape has one fill and one geometry; an outline one fill, one dash and one join.
    shapeProperties: (child) =>
      drawingMlName(child, SHAPE_FILLS)
        ? 'choice:fill'
        : drawingMlName(child, GEOMETRIES)
          ? 'choice:geometry'
          : null,
    // `EG_FillModeProperties` in `CT_BlipFillProperties`.
    pictureFill: (child) => (drawingMlName(child, PICTURE_FILL_MODES) ? 'choice:mode' : null),
    bodyProperties: (child) => (drawingMlName(child, AUTOFITS) ? 'choice:autofit' : null),
    lineProperties: (child) =>
      drawingMlName(child, LINE_FILLS)
        ? 'choice:fill'
        : drawingMlName(child, DASHES)
          ? 'choice:dash'
          : drawingMlName(child, JOINS)
            ? 'choice:join'
            : null,
  })
);

/** The singleton that has to be its parent's first child. */
const LEADING_KIND: Readonly<Record<string, string>> = {
  paragraph: 'paragraphProperties',
  run: 'runProperties',
};

/**
 * The only `w:pPr` children the paragraph-mark `w:rPr` may precede. The core validator holds
 * the same rule (`validKnownKind`, `paragraphProperties`): `w:jc` after the mark's `w:rPr`
 * refuses the part. One author appending the mark's `w:rPr` while another inserts `w:jc` at the
 * same index can merge in that order, so a replica shows the mark's `w:rPr` after the rest.
 */
const AFTER_MARK_PROPERTIES = new Set(['sectPr', 'pPrChange']);

export function mayFollowMarkProperties(shell: ChildShell): boolean {
  return (
    shell.kind === 'generic' &&
    shell.namespaceUri === WML_NAMESPACE_URI &&
    AFTER_MARK_PROPERTIES.has(shell.localName)
  );
}

/**
 * Property containers whose direct WML children each appear once (ECMA-376 `CT_PPr`,
 * `CT_RPr`, `CT_TblPr`): two `w:jc` in one `w:pPr` make a document that is not valid.
 */
const UNIQUE_PROPERTY_PARENTS = new Set([
  'paragraphProperties',
  'runProperties',
  'tableProperties',
]);

/** Parents that hold one child per key: a thread part, one entry per comment. */
const KEYED_PARENTS = new Set(['commentThreads']);

/** Parents whose rules `section-singletons.ts` holds: the body and a `w:sectPr`. */
const SECTION_PARENTS = new Set([BODY, SECTION_PROPERTIES]);

function groupKey(parentKind: string, child: ChildShell): string | null {
  if (SECTION_PARENTS.has(parentKind)) return sectionGroupKey(parentKind, child);
  if (SINGLETON_KINDS.get(parentKind)?.includes(child.kind)) return `kind:${child.kind}`;
  if (KEYED_PARENTS.has(parentKind)) {
    return child.key !== undefined && isThreadEntry(child) ? `thread:${child.key}` : null;
  }
  if (parentKind === CONTENT_CONTROL_PROPERTIES) {
    if (child.namespaceUri !== WML_NAMESPACE_URI) return null;
    const rank = contentControlPropertyRank(child.localName);
    return rank < 0 ? null : `sdtPr:${rank}`;
  }
  const choice = CHOICE_GROUPS.get(parentKind)?.(child);
  if (choice) return choice;
  const unique = UNIQUE_DRAWINGML.get(parentKind);
  const name = unique ? drawingMlName(child, unique) : null;
  if (name) return `a:${name}`;
  if (
    UNIQUE_PROPERTY_PARENTS.has(parentKind) &&
    child.kind === 'generic' &&
    child.namespaceUri === WML_NAMESPACE_URI
  ) {
    return `wml:${child.localName}`;
  }
  return null;
}

/** True when this parent kind can hold a concurrent singleton conflict at all. */
export function hasSingletonRules(parent: SingletonParent): boolean {
  const parentKind = parentKindOf(parent);
  return (
    parentKind !== null &&
    (SINGLETON_KINDS.has(parentKind) ||
      CHOICE_GROUPS.has(parentKind) ||
      NOT_ALLOWED.has(parentKind) ||
      UNIQUE_DRAWINGML.has(parentKind) ||
      UNIQUE_PROPERTY_PARENTS.has(parentKind) ||
      KEYED_PARENTS.has(parentKind) ||
      parentKind === CONTENT_CONTROL_PROPERTIES ||
      SECTION_PARENTS.has(parentKind))
  );
}

/**
 * The `w14:paraId` of every comment a replica shows, upper-cased (`LiveCommentParaIds`), or
 * null where no materialized tree is known.
 */
export type LiveThreadKeys = ReadonlySet<string> | null;

/** What the thread parts of the last complete pass show, as the journal projection reads it. */
export interface ShownThreadEntries {
  /** The comment paraIds whose thread entries the thread parts show. */
  readonly keys: ReadonlySet<string>;
  /** The thread part roots (`w15:commentsEx`). The rule applies to their children only. */
  readonly roots: ReadonlySet<LogicalId>;
  /**
   * The keys of the entries that the thread parts hide as orphans. Null when shared state may
   * hold an orphan that no complete pass hid yet, so a reader scans shared state instead.
   */
  readonly orphans: ReadonlySet<string> | null;
}

/**
 * Whether a thread entry belongs to no comment, so no replica shows it.
 *
 * A comment (ECMA-376 §17.13.4.2, `CT_Comment`) gets its entry from its first resolve or its
 * first reply. A peer that deletes the comment while offline removes only the entries it saw.
 * An entry that another peer wrote at the same time stays in shared state with no comment.
 * `w15:commentEx` is an extension that ECMA-376 does not define, so no subclause covers it.
 * The rule decides from shared state alone, so every replica hides the same entries, in
 * every merge order. The delete wins over a concurrent resolve, and undo of the delete shows
 * the entry again. An entry the source file held stays as loaded.
 */
export function orphanThreadEntry(
  id: string,
  shell: ChildShell | null,
  live: ReadonlySet<string>
): boolean {
  return (
    shell !== null &&
    shell.key !== undefined &&
    isThreadEntry(shell) &&
    !live.has(shell.key) &&
    replicaOfLogicalId(id) !== null
  );
}

/** What a replica shows of one child list, when a conflict changes it. */
export interface SingletonLayout {
  /** Indexes of `children` a replica shows, in the order it shows them. */
  readonly order: readonly number[];
  /**
   * Each group winner's index, mapped to the indexes of the copies it hides. Deleting a winner
   * has to delete these too, or the next copy would show the value its author just removed.
   */
  readonly companions: ReadonlyMap<number, readonly number[]>;
}

/**
 * The children of one parent as a replica shows them, or null when nothing changes, which is
 * the ordinary case, so callers allocate only for a real conflict.
 *
 * `children` is the parent's shared child array. `shellOf` reads a child's kind and name and
 * returns null for a child the caller already excludes (a tombstone, a split loser): an
 * excluded child neither shows nor wins a group. A repeated id is not a second copy: the
 * caller reports it as a duplicate child and keeps the first listing, so it joins no group.
 * Each shell is read once, because rebuilt paragraphs and runs pass through here per keystroke.
 */
export function singletonLayout<Id extends string>(
  parent: SingletonParent,
  children: readonly Id[],
  shellOf: (id: Id) => ChildShell | null,
  liveThreadKeys: LiveThreadKeys = null,
  mergedParagraph = false
): SingletonLayout | null {
  const kind = parentKindOf(parent);
  if (kind === null || !hasSingletonRules(kind)) return null;
  const keyed = KEYED_PARENTS.has(kind) ? liveThreadKeys : null;
  const groups = new Map<string, number[]>();
  const seen = new Set<string>();
  const shells: (ChildShell | null)[] = [];
  const notAllowed = NOT_ALLOWED.get(kind);
  const drawingParent = DRAWING_PARENTS.has(kind);
  // A generic parent can be one the reader demoted for holding what it may not, so there the
  // rule hides only what a peer wrote: the file's own children stay as loaded.
  const genericParent = typeof parent === 'object' && parent?.kind === 'generic';
  const hidden = new Set<number>();
  let firstShown = -1;
  for (let index = 0; index < children.length; index += 1) {
    const id = children[index]!;
    if (seen.has(id)) continue;
    seen.add(id);
    const own = shellOf(id);
    const shell =
      own && drawingParent && own.kind === 'generic'
        ? { ...own, kind: drawingRuleKind(own.kind, own.namespaceUri, own.localName) }
        : own;
    shells[index] = shell;
    if (!shell) continue;
    if (notAllowed?.has(shell.kind) && (!genericParent || replicaOfLogicalId(id) !== null)) {
      hidden.add(index);
      continue;
    }
    if (keyed && orphanThreadEntry(id, shell, keyed)) {
      hidden.add(index);
      continue;
    }
    // A hidden copy follows its group's winner, except in a preferred-copy group (a position
    // value, a resolved thread entry), which has no leading kind to move.
    if (firstShown < 0) firstShown = index;
    const key = groupKey(kind, shell);
    if (key === null) continue;
    const members = groups.get(key);
    if (members) members.push(index);
    else groups.set(key, [index]);
  }
  const companions = new Map<number, readonly number[]>();
  for (const [key, members] of groups) {
    if (members.length < 2) continue;
    // A group nobody wrote into is the file's own content. Keep it as loaded.
    if (members.every((index) => replicaOfLogicalId(children[index]!) === null)) continue;
    // A position's value is its text: two peers' undos can restore an element whose value
    // one of them took away, so a copy that still holds one wins over an empty one.
    // A comment gets two thread entries when one peer resolves it while another adds its
    // first reply. Each entry is created whole, so the resolved one keeps both intents.
    const preferred = CONTENT_GROUPS.has(key)
      ? (members.find((index) => shells[index]?.empty !== true) ?? members[0]!)
      : key.startsWith('thread:')
        ? (members.find((index) => shells[index]?.resolved === true) ?? members[0]!)
        : members[0]!;
    const losers = members.filter((index) => index !== preferred);
    for (const index of losers) hidden.add(index);
    companions.set(preferred, losers);
  }
  const leadingKey = LEADING_KIND[kind] ? `kind:${LEADING_KIND[kind]}` : null;
  const leading = leadingKey ? groups.get(leadingKey)?.[0] : undefined;
  const moveLeading = leading !== undefined && firstShown !== leading;
  // The paragraph mark's `w:rPr` goes after the last shown sibling it may not precede, and the
  // body's `w:sectPr` after the last block a participant placed after it.
  const trailing =
    kind === 'paragraphProperties'
      ? groups.get('kind:runProperties')?.[0]
      : kind === BODY
        ? groups.get(BODY_SECTION_GROUP)?.[0]
        : undefined;
  let trailAfter = -1;
  if (trailing !== undefined) {
    const written = replicaOfLogicalId(children[trailing]!) !== null;
    for (let index = trailing + 1; index < children.length; index += 1) {
      const shell = shells[index];
      if (!shell || hidden.has(index)) continue;
      if (kind === BODY) {
        if (shell.kind === 'textValue' || groupKey(kind, shell) !== null) continue;
        if (written || replicaOfLogicalId(children[index]!) !== null) trailAfter = index;
      } else if (!mayFollowMarkProperties(shell)) trailAfter = index;
    }
  }
  if (hidden.size === 0 && !moveLeading && trailAfter < 0) {
    if (mergedParagraph || kind === CONTENT_CONTROL_PROPERTIES) {
      const order = mergedOrder(
        kind,
        children.map((_, index) => index),
        shells
      );
      return order ? { order, companions } : null;
    }
    return SCHEMA_ORDERED.has(kind) ? schemaLayout(kind, children, shells) : null;
  }
  // A hidden copy stays hidden at every place its id is listed: an undo or redo can list an
  // id again, and its second listing must not show the copy the rule hid.
  const hiddenIds = new Set<Id>();
  for (const index of hidden) hiddenIds.add(children[index]!);
  const order: number[] = [];
  if (moveLeading) order.push(leading);
  for (let index = 0; index < children.length; index += 1) {
    if (hidden.has(index) || hiddenIds.has(children[index]!)) continue;
    if (moveLeading && index === leading) continue;
    if (trailAfter >= 0 && index === trailing) continue;
    order.push(index);
    if (index === trailAfter) order.push(trailing!);
  }
  const sorted =
    mergedParagraph || kind === CONTENT_CONTROL_PROPERTIES
      ? mergedOrder(kind, order, shells)
      : SCHEMA_ORDERED.has(kind)
        ? writtenSchemaOrder(kind, order, children, shells)
        : null;
  return { order: sorted ?? order, companions };
}

/**
 * A merged w:pPr (CT_PPr, ECMA-376 Part 1 §17.3.1.26) follows the same sequence
 * as a local property write. Otherwise adding an indent reorders the existing
 * alignment and takes ownership of its listing. Unknown children keep their slots.
 *
 * A `w:sdtPr` (`CT_SdtPr`, §17.5.2.38) follows its own sequence. A title and a tag that two
 * people add at once land at one index in either order, and one of the orders is not valid.
 */
function mergedOrder(
  kind: string,
  order: number[],
  shells: readonly (ChildShell | null | undefined)[]
): number[] | null {
  const sort =
    kind === CONTENT_CONTROL_PROPERTIES
      ? orderMergedContentControlProperties
      : orderMergedParagraphProperties;
  const sorted = sort(order, (index) => {
    const shell = shells[index];
    return shell?.namespaceUri === WML_NAMESPACE_URI ? shell.localName : undefined;
  });
  return sorted === order ? null : [...sorted];
}

/**
 * `order` in the schema order of its parent, when a participant wrote one of the children, or
 * null. A wrap change writes a new `wp:anchor` around the children it knows. A child that
 * another participant creates at the same time, such as `wp:effectExtent`, is listed last.
 * A drawing whose file order is not valid shows as listed.
 */
function writtenSchemaOrder(
  kind: string,
  order: readonly number[],
  children: readonly string[],
  shells: readonly (ChildShell | null | undefined)[]
): number[] | null {
  if (!order.some((index) => replicaOfLogicalId(children[index]!) !== null)) return null;
  if (kind === SECTION_PROPERTIES) return sectionSchemaOrder(order, shells);
  const rankOf = (index: number) => DRAWING_RANK.get(shells[index]?.kind ?? '');
  // The author's own tree keeps a file order that is not valid, so every replica keeps it.
  const fromFile = order.filter((index) => replicaOfLogicalId(children[index]!) === null);
  return orderByRank(fromFile, rankOf) ? null : orderByRank(order, rankOf);
}

/** The layout of a `SCHEMA_ORDERED` parent with no conflict, or null when it shows as listed. */
function schemaLayout(
  kind: string,
  children: readonly string[],
  shells: readonly (ChildShell | null | undefined)[]
): SingletonLayout | null {
  const order = writtenSchemaOrder(
    kind,
    children.map((_, index) => index),
    children,
    shells
  );
  return order ? { order, companions: new Map() } : null;
}

/** The indexes of `children` a replica shows, in order, or null when nothing changes. */
function visibleChildOrder<Id extends string>(
  parentKind: SingletonParent,
  children: readonly Id[],
  shellOf: (id: Id) => ChildShell | null,
  liveThreadKeys: LiveThreadKeys
): readonly number[] | null {
  return singletonLayout(parentKind, children, shellOf, liveThreadKeys)?.order ?? null;
}

/** One live child's shell from shared state, or null for a tombstone or an absent record. */
export function sharedChildShell(registry: DocumentRegistry, id: LogicalId): ChildShell | null {
  if (rejectDangerousKey(id) || registry.isTombstoned(id)) return null;
  const record = registry.schema.nodes.get(id);
  if (!isNodeMap(record)) return null;
  const shell = readNodeShell(record);
  const child: ChildShell = {
    kind: shell.kind,
    namespaceUri: namespaceUriOf(registry.schema.namespaces, shell.namespaceId),
    localName: shell.localName,
    ...(childArrayOf(record)?.length === 0 ? { empty: true } : {}),
  };
  if (isSectionReference(child)) {
    const type = registry.schema.attributes.get(
      attributeMapKey(id, namespaceIdOf(WML_NAMESPACE_URI), 'type')
    );
    return {
      ...child,
      key: referenceTypeKey(
        typeof type === 'string' ? unpackAttributeValue(type).value : undefined
      ),
    };
  }
  if (!isThreadEntry(child)) return child;
  const paraId = registry.schema.attributes.get(
    attributeMapKey(id, namespaceIdOf(W15_NAMESPACE_URI), 'paraId')
  );
  // A peer can store any value here; the attribute index skips one that is not a string.
  if (typeof paraId !== 'string') return child;
  const done = registry.schema.attributes.get(
    attributeMapKey(id, namespaceIdOf(W15_NAMESPACE_URI), 'done')
  );
  const resolved =
    typeof done === 'string' && threadEntryResolved(unpackAttributeValue(done).value);
  return {
    ...child,
    key: threadEntryKey(unpackAttributeValue(paraId).value),
    ...(resolved ? { resolved: true } : {}),
  };
}

/** `childIds` split into the ids a replica shows, in order, and the ids a conflict hides. */
export function partitionChildIds<Id extends string>(
  parentKind: SingletonParent,
  childIds: readonly Id[],
  shellOf: (id: Id) => ChildShell | null,
  liveThreadKeys: LiveThreadKeys = null
): { readonly shown: readonly Id[]; readonly hidden: readonly Id[] } {
  const order = visibleChildOrder(parentKind, childIds, shellOf, liveThreadKeys);
  if (!order) return { shown: childIds, hidden: [] };
  const shown = order.map((index) => childIds[index]!);
  // A repeated id stays shown once; only a losing copy is hidden.
  const kept = new Set(shown);
  return { shown, hidden: childIds.filter((id) => !kept.has(id)) };
}

/**
 * Property containers whose copies merge instead of hiding whole. Two people formatting one
 * paragraph at once each mean their own property: an indent from one and an alignment from
 * the other is both. The shown copy keeps its own value of a property both wrote.
 */
export const MERGED_KINDS: ReadonlySet<string> = new Set([
  'paragraphProperties',
  'runProperties',
  'tableProperties',
  CONTENT_CONTROL_PROPERTIES,
]);

/**
 * Whether the copies of this container merge (`MERGED_KINDS`). A `w:sectPr` merges too: each
 * concurrent copy of the body's own holds only what its author wrote. A `w:pgMar` merges its
 * sides (`section-singletons.ts`).
 */
export function mergesCopies(shell: {
  readonly kind: string;
  readonly namespaceUri?: string;
  readonly localName?: string;
}): boolean {
  return (
    MERGED_KINDS.has(shell.kind) ||
    isSectionProperties(shell.kind, shell.namespaceUri, shell.localName) ||
    mergesAttributes({ namespaceUri: '', localName: '', ...shell })
  );
}

/**
 * `partitionChildIds`, plus, for each shown property container that won a concurrent group,
 * the hidden copies whose children it also shows, after its own.
 */
export function partitionWithMerges<Id extends string>(
  parentKind: SingletonParent,
  childIds: readonly Id[],
  shellOf: (id: Id) => ChildShell | null,
  liveThreadKeys: LiveThreadKeys = null,
  mergedParagraph = false
): {
  readonly shown: readonly Id[];
  readonly hidden: readonly Id[];
  readonly merges: ReadonlyMap<Id, readonly Id[]> | null;
} {
  const layout = singletonLayout(parentKind, childIds, shellOf, liveThreadKeys, mergedParagraph);
  if (!layout) return { shown: childIds, hidden: [], merges: null };
  const shown = layout.order.map((index) => childIds[index]!);
  const kept = new Set(shown);
  return {
    shown,
    hidden: childIds.filter((id) => !kept.has(id)),
    merges: containerMerges(layout, childIds, shellOf),
  };
}

/** The hidden copies each winning property container shows the children of. */
function containerMerges<Id extends string>(
  layout: SingletonLayout,
  childIds: readonly Id[],
  shellOf: (id: Id) => ChildShell | null
): Map<Id, readonly Id[]> | null {
  let merges: Map<Id, readonly Id[]> | null = null;
  for (const [winner, losers] of layout.companions) {
    const shell = shellOf(childIds[winner]!);
    if (!shell || !mergesCopies(shell)) continue;
    merges ??= new Map();
    merges.set(
      childIds[winner]!,
      losers.map((index) => childIds[index]!)
    );
  }
  return merges;
}
