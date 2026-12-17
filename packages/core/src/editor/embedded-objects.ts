// Embedded objects for `createDocxEditor`: the `embeddedObjects` and `embeddedObject` reads, the
// selected object the snapshot reports, and the `replaceEmbeddedObject` command (issue 2249).
//
// Reads come from the canonical package. Bytes are copied before they leave, so a host can never
// write into the package through them. The write goes through the surface's guarded commit path.

import type {
  CanResult,
  EditorCommand,
  ExecResult,
  HistoryGroupOptions,
} from '../contracts/editor.ts';
import type {
  EmbeddedObjectContent,
  EmbeddedObjectInfo,
  EmbeddedObjectReplaceDetail,
  EmbeddedObjectReplaceRefusal,
  EmbeddedObjectStory,
} from '../contracts/embedded-object.ts';
import {
  holdsOriginalSize,
  readEmbeddedObjectMarkup,
  type EmbeddedObjectMarkup,
} from '../store/package/embedded-object.ts';
import {
  embeddedObjectParts,
  isEmbeddedObjectData,
} from '../store/package/embedded-object-package.ts';
import { isValidXmlMetadata } from '../store/store/tree-op-drawing-kinds.ts';
import { findNode, parentNodeOf } from '../store/package/ooxml-edit.ts';
import type { OoxmlPackage } from '../store/package/ooxml-package.ts';
import type { StoryScope } from '@docx-editor.dev/core/store';
import type { OoxmlElement, OoxmlNode, OoxmlPart } from '../store/package/ooxml-tree.ts';
import {
  contentControlRefusal,
  embeddedObjectReplaceRefusal,
  trackedCopyRefusal,
  trackedSwapRefusal,
} from '../store/store/tree-package-embedded-objects.ts';
import { LOCKED_FORMAT_REASON } from './content-lock-format-refusal.ts';
import type { ImageIntentResult } from '../store/store/tree-package-images.ts';
import type { DocxEditorInstance } from './docx-editor-types.ts';
import type { EditorHistoryGroups } from './editor-history-groups.ts';
import type { PaginatedSurface } from './paginated-surface-contract.ts';
import { commandProtectionRefusal } from './command-protection.ts';
import { resolveSelectedDrawingRecord } from './selected-drawing-record.ts';
import { currentFieldResultsMode } from '../store/package/field-result-mode.ts';
import {
  CROWDED_PARAGRAPH_REASON,
  FIELD_RESULT_REASON,
  REPLACE_POSITION_REASON,
  storeRefusal,
} from './image-byte-command-gates.ts';
import {
  INSERT_BOUND_REASON,
  INVALID_PREVIEW_REASON,
  MOVE_DESTINATION_REASON,
  PICTURE_CONTROL_REASON,
} from './editor-point-target.ts';
import { MODE_CHANGED_REASON } from './surface-embedded-object-ops.ts';
import {
  partOfNodeId,
  storyScopeOfNodeId,
  storyScopeOfPartName,
  type StoryScopeLookup,
} from './surface-scope.ts';

type ReplaceCommand = Extract<EditorCommand, { type: 'replaceEmbeddedObject' }>;

const STORY_TYPES: readonly [RegExp, EmbeddedObjectStory][] = [
  [/\.header\+xml$/, 'header'],
  [/\.footer\+xml$/, 'footer'],
  [/\.footnotes\+xml$/, 'footnote'],
  [/\.endnotes\+xml$/, 'endnote'],
];
/** The most nodes one story walk visits. A file cannot make a listing unbounded. */
const MAX_WALK = 2_000_000;
/** The largest displayed size a replacement takes, in points: 22 inches. */
const MAX_SIDE_POINTS = 1584;
/** The smallest side: one twip, the unit of `w:dxaOrig` and `w:dyaOrig` (Part 1, 17.3.3.19). */
const MIN_SIDE_POINTS = 0.05;
const SUPPORTED_PREVIEW = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/bmp',
  'image/webp',
]);

/** No story: the fallback that `storyScopeOfPartName` returns for a part it cannot place. */
const NO_STORY: StoryScope = Object.freeze({ kind: 'body' });

/**
 * The story of `part`, or null. A header or footer part that no section references, like a
 * part of another kind, holds no story the editor can write to.
 */
function storyOf(
  session: StoryScopeLookup,
  pkg: OoxmlPackage,
  part: OoxmlPart
): EmbeddedObjectStory | null {
  if (part.name === pkg.mainDocumentPart) return 'body';
  const story = STORY_TYPES.find(([pattern]) => pattern.test(part.contentType))?.[1] ?? null;
  return story && storyScopeOfPartName(session, part.name, NO_STORY) !== NO_STORY ? story : null;
}

let partOrder: Intl.Collator | undefined;

/** The stories in document order: the body, then the other story parts by name. */
function storyParts(
  session: StoryScopeLookup,
  pkg: OoxmlPackage
): readonly [OoxmlPart, EmbeddedObjectStory][] {
  const found: [OoxmlPart, EmbeddedObjectStory][] = [];
  for (const part of pkg.parts.values()) {
    const story = storyOf(session, pkg, part);
    if (story) found.push([part, story]);
  }
  // Numeric order of the part names, so `header2.xml` comes before `header10.xml`.
  return found.sort(([a, x], [b, y]) =>
    x === 'body'
      ? -1
      : y === 'body'
        ? 1
        : (partOrder ??= new Intl.Collator('en', { numeric: true })).compare(a.name, b.name)
  );
}

function isRun(node: OoxmlNode): boolean {
  return node.kind === 'run';
}

interface FoundObject {
  readonly pkg: OoxmlPackage;
  readonly part: OoxmlPart;
  readonly story: EmbeddedObjectStory;
  readonly markup: EmbeddedObjectMarkup;
  readonly revision: EmbeddedObjectInfo['revision'];
}

function refusalKind(refusal: Refusal, linked: boolean): EmbeddedObjectReplaceRefusal {
  return linked
    ? 'linked'
    : refusal.code === 'locked' || refusal.code === 'bound'
      ? 'locked'
      : 'unsupported';
}

/**
 * The detail of each target refusal sentence; a lock without one of its own is `locked`. Built
 * on first use, because the reason constants are declared further down the module.
 */
let refusalDetails: ReadonlyMap<string, EmbeddedObjectReplaceDetail> | null = null;
const detailEntries = (): [string, EmbeddedObjectReplaceDetail][] => [
  ['the document is open for viewing', 'viewing'],
  [LINKED_REASON, 'linked'],
  [NO_PARTS_REASON, 'no-parts'],
  [TRACKED_DELETION_REASON, 'tracked-deletion'],
  [MOVE_SOURCE_REASON, 'move-source'],
  [MOVE_DESTINATION_REASON, 'move-destination'],
  [INSERT_BOUND_REASON, 'bound'],
  [PICTURE_CONTROL_REASON, 'picture-control'],
  [FIELD_RESULT_REASON, 'field-result'],
  [TRACKED_FORM_REASON, 'no-position'],
  [REPLACE_POSITION_REASON, 'no-position'],
  [CROWDED_PARAGRAPH_REASON, 'crowded'],
  [UNRESOLVED_COPY_REASON, 'unresolved-part'],
  [TOO_LARGE_REASON, 'too-large'],
  [OWNER_REASON, 'owner-unsupported'],
];

function refusalDetail(refusal: Refusal): EmbeddedObjectReplaceDetail {
  refusalDetails ??= new Map(detailEntries());
  return refusalDetails.get(refusal.reason) ?? (refusal.code === 'locked' ? 'locked' : 'other');
}

function info(surface: PaginatedSurface | null, found: FoundObject): EmbeddedObjectInfo {
  const { pkg, part, story, markup, revision } = found;
  const parts = embeddedObjectParts(pkg, part.name, markup);
  // The same gate as the command, so the listing and `canExecuteImageCommand` agree.
  const refusal = surface ? targetRefusal(surface, found) : null;
  const linked = !!refusal && refusal.reason === LINKED_REASON;
  const {
    node: _node,
    previewRelationshipId: _p,
    dataRelationshipId: _d,
    previewRelationshipIds: _ps,
    dataRelationshipIds: _ds,
    ...read
  } = markup;
  return Object.freeze({
    drawingNodeId: markup.node.id,
    story,
    ...read,
    type: parts.external ? 'link' : read.type,
    dataStorage: parts.external || read.type === 'link' ? null : parts.dataKind,
    preview: parts.preview
      ? { mime: parts.preview.mime, size: parts.preview.bytes.byteLength }
      : null,
    data: parts.data ? { mime: parts.data.mime, size: parts.data.bytes.byteLength } : null,
    revision,
    replaceable: refusal === null,
    ...(refusal === null
      ? {}
      : { reason: refusalKind(refusal, linked), reasonDetail: refusalDetail(refusal) }),
  });
}

/**
 * The tracked change that `node` is (`w:ins`, `w:del`, `w:moveFrom`, `w:moveTo`; ECMA-376
 * Part 1, 17.13.5.18, 17.13.5.14, 17.13.5.22, and 17.13.5.25), or null.
 */
function revisionOf(node: OoxmlNode): EmbeddedObjectInfo['revision'] {
  switch (node.kind) {
    case 'revisionInsert':
      return 'insert';
    case 'revisionDelete':
      return 'delete';
    case 'revisionMoveFrom':
      return 'moveFrom';
    case 'revisionMoveTo':
      return 'moveTo';
    default:
      return null;
  }
}

/** The weight of each revision: a removal on accept outweighs a move, which outweighs an insertion. */
const REVISION_WEIGHT = { insert: 1, moveTo: 2, delete: 3, moveFrom: 3 } as const;

/**
 * The revision of content inside `outer` and then `inner`. A deletion or a move source
 * (`w:del`, `w:moveFrom`, 17.13.5.14 and 17.13.5.22) removes all its content on accept, so it
 * wins over anything nested in it, as in `w:del > w:ins`. A move destination (`w:moveTo`,
 * 17.13.5.25) wins over an insertion nested in it. Otherwise the inner revision names it.
 */
function nestedRevision(
  outer: EmbeddedObjectInfo['revision'],
  inner: EmbeddedObjectInfo['revision']
): EmbeddedObjectInfo['revision'] {
  if (!outer) return inner;
  if (!inner) return outer;
  return REVISION_WEIGHT[outer] >= REVISION_WEIGHT[inner] ? outer : inner;
}

/** Every embedded object in `part`, in document order. */
function objectsIn(
  surface: PaginatedSurface,
  pkg: OoxmlPackage,
  part: OoxmlPart,
  story: EmbeddedObjectStory,
  into: EmbeddedObjectInfo[]
): void {
  type Frame = { node: OoxmlNode; inRun: boolean; revision: EmbeddedObjectInfo['revision'] };
  const stack: Frame[] = [{ node: part.root, inRun: false, revision: null }];
  let visited = 0;
  while (stack.length > 0 && ++visited <= MAX_WALK) {
    const { node, inRun, revision } = stack.pop()!;
    if (node.kind === 'textValue') continue;
    const markup = inRun ? readEmbeddedObjectMarkup(node) : null;
    if (markup) {
      into.push(info(surface, { pkg, part, story, markup, revision }));
      continue;
    }
    const next = nestedRevision(revision, revisionOf(node));
    for (let i = node.children.length - 1; i >= 0; i -= 1)
      stack.push({ node: node.children[i]!, inRun: isRun(node), revision: next });
  }
}

/** Every embedded object of the document, for the `embeddedObjects` query. */
export function embeddedObjectsOf(surface: PaginatedSurface | null): readonly EmbeddedObjectInfo[] {
  if (!surface) return [];
  const pkg = surface.session.currentPackage();
  const found: EmbeddedObjectInfo[] = [];
  for (const [part, story] of storyParts(surface.session, pkg))
    objectsIn(surface, pkg, part, story, found);
  return Object.freeze(found);
}

/**
 * The object that `nodeId` is or lies inside: the run child that holds it, so an object inside
 * an `mc:AlternateContent` branch resolves to the `mc:AlternateContent` with all its branches.
 */
function objectAt(surface: PaginatedSurface, nodeId: string): FoundObject | null {
  const part = partOfNodeId(surface.session, nodeId);
  let node: OoxmlNode | null = part ? findNode(part, nodeId) : null;
  for (let depth = 0; part && node && depth < 6 && !isRun(node); depth += 1) {
    const parent = parentNodeOf(part, node.id);
    const markup = parent && isRun(parent) ? readEmbeddedObjectMarkup(node) : null;
    if (markup) {
      const pkg = surface.session.currentPackage();
      // Only a story part holds a replaceable object: a comment part, for one, does not.
      const story = storyOf(surface.session, pkg, part);
      if (!story) return null;
      let revision: EmbeddedObjectInfo['revision'] = null;
      // Up to the part root, as the listing walks: a text box in a deleted run is deleted too.
      for (let at = parentNodeOf(part, markup.node.id); at; at = parentNodeOf(part, at.id))
        revision = nestedRevision(revisionOf(at), revision);
      return { pkg, part, story, markup, revision };
    }
    node = parent as OoxmlElement | null;
  }
  return null;
}

/** The id of the selected embedded object, or null. */
export function selectedEmbeddedObjectId(surface: PaginatedSurface | null): string | null {
  const record = surface ? resolveSelectedDrawingRecord(surface) : null;
  if (!surface || !record) return null;
  return objectAt(surface, record.drawingNodeId)?.markup.node.id ?? null;
}

function objectInfo(surface: PaginatedSurface, nodeId: string): EmbeddedObjectInfo | null {
  const found = objectAt(surface, nodeId);
  return found ? info(surface, found) : null;
}

/** One object with copies of its bytes, for the `embeddedObject` query. */
export function embeddedObjectContentOf(
  surface: PaginatedSurface | null,
  drawingNodeId?: string
): EmbeddedObjectContent | null {
  const id = drawingNodeId ?? selectedEmbeddedObjectId(surface);
  const found = surface && id ? objectAt(surface, id) : null;
  // Only a listed id names an object: an id inside one, such as a branch, names none.
  if (!found || found.markup.node.id !== id) return null;
  const summary = info(surface, found);
  const parts = embeddedObjectParts(found.pkg, found.part.name, found.markup);
  const copy = (part: typeof parts.preview) =>
    part ? Object.freeze({ mime: part.mime, bytes: new Uint8Array(part.bytes) }) : null;
  return Object.freeze({ ...summary, preview: copy(parts.preview), data: copy(parts.data) });
}

/**
 * The selected embedded object for the snapshot, reference-stable while the object and the
 * package stay the same.
 */
export function createEmbeddedObjectStateCache(): (
  surface: PaginatedSurface | null
) => EmbeddedObjectInfo | null {
  type Last = { id: string; pkg: OoxmlPackage; key: string; value: EmbeddedObjectInfo };
  let last: Last | null = null;
  return (surface) => {
    const id = selectedEmbeddedObjectId(surface);
    if (!surface || !id) return ((last = null), null);
    const pkg = surface.session.currentPackage();
    // `replaceable` follows the editing mode, the author of a proposal, and the field-result
    // mode, so all three are part of the key. Document protection is in the settings part, so
    // the package identity already covers it.
    const key = [surface.editingMode(), surface.author() ?? '', currentFieldResultsMode()].join(
      '\u0000'
    );
    if (last && last.id === id && last.pkg === pkg && last.key === key) return last.value;
    const value = objectInfo(surface, id);
    last = value ? { id, pkg, key, value } : null;
    return value;
  };
}

type Refusal = Extract<ExecResult, { ok: false }>;
const fail = (code: Refusal['code'], reason: string): Refusal => ({ ok: false, code, reason });

const NO_PARTS_REASON = 'this embedded object has no preview and data to replace';
export const TRACKED_DELETION_REASON = 'this embedded object is a tracked deletion';
/** The source of a tracked move (`w:moveFrom`, 17.13.5.22): accepting the move removes it. */
export const MOVE_SOURCE_REASON = 'this embedded object is the source of a tracked move';
export { MOVE_DESTINATION_REASON };
const OWNER_REASON = 'an object in this part cannot take a new data part';
const TOO_LARGE_REASON =
  'the markup of this embedded object is too large or too deeply nested to rewrite';
export const LINKED_REASON = 'a linked object keeps its external target and cannot be replaced';

/**
 * Why no replacement can write the object `found`, whatever its arguments, or null. The
 * listing's `replaceable` and the command share it. In suggesting mode it runs the tracked
 * swap's own ops as a dry run, so it refuses exactly what the write would.
 */
function targetRefusal(surface: PaginatedSurface, found: FoundObject): Refusal | null {
  if (surface.editingMode() === 'view') return fail('locked', 'the document is open for viewing');
  const protectedWrite = commandProtectionRefusal(PROTECTION_PROBE, surface);
  if (protectedWrite) return protectedWrite;
  const id = found.markup.node.id;
  const parts = embeddedObjectParts(found.pkg, found.part.name, found.markup);
  // Data behind an external relationship is linked, whatever `Type` says: never read or rewritten.
  const refusal = parts.external
    ? 'embedded-object-linked'
    : embeddedObjectReplaceRefusal(found.markup, found.part.name);
  if (refusal === 'embedded-object-linked') return fail('unsupported', LINKED_REASON);
  if (refusal && Object.hasOwn(OBJECT_REFUSALS, refusal)) return OBJECT_REFUSALS[refusal]!;
  if (refusal) return fail('unsupported', NO_PARTS_REASON);
  if (found.revision === 'delete') return fail('unsupported', TRACKED_DELETION_REASON);
  // Accepting the move keeps the `w:moveTo` copy, so a new source would be lost.
  if (found.revision === 'moveFrom') return fail('unsupported', MOVE_SOURCE_REASON);
  const suggesting = surface.editingMode() === 'suggest';
  const control = contentControlRefusal(found.part, id, suggesting);
  if (control === 'locked') return fail('locked', LOCKED_FORMAT_REASON);
  if (control === 'bound') return fail('bound', INSERT_BOUND_REASON);
  if (control) return fail('unsupported', PICTURE_CONTROL_REASON);
  // A proposal inside a tracked move would need a `w:del` and `w:ins` inside the `w:moveTo`.
  if (suggesting && found.revision === 'moveTo')
    return fail('unsupported', MOVE_DESTINATION_REASON);
  // A tracked swap deletes and inserts the object's one-character unit in the text. The
  // DrawingML form of `w:object`, and an object in a field result, have none to propose.
  const swap = suggesting
    ? (trackedCopyRefusal(found.pkg, found.part.name, found.markup) ??
      trackedSwapRefusal(found.part, id, surface.author() ?? ''))
    : null;
  return swap ? storeRefusal(swap, OBJECT_REFUSALS) : null;
}

const PROTECTION_PROBE = { type: 'replaceEmbeddedObject' } as ReplaceCommand;

/** A UTF-16 surrogate without its pair, which no XML text can hold. */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

function validPoints(value: unknown): boolean {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= MIN_SIDE_POINTS &&
    value <= MAX_SIDE_POINTS
  );
}

/**
 * The refusal of a replacement's arguments or target, or the target's id. `dataChecked` skips
 * the data bytes check: the commit guard runs after the surface copied the bytes, so a caller
 * that reuses its buffer during the decode does not change the answer.
 */
function planReplace(
  surface: PaginatedSurface | null,
  command: ReplaceCommand,
  dataChecked = false
) {
  if (!surface) return fail('notFound', 'no document is loaded');
  if (surface.editingMode() === 'view') return fail('locked', 'the document is open for viewing');
  const protectedWrite = commandProtectionRefusal(command, surface);
  if (protectedWrite) return protectedWrite;
  const { preview, data, progId, widthPoints, heightPoints } = command;
  if (!preview || !(preview.data instanceof Uint8Array) || !SUPPORTED_PREVIEW.has(preview.mime))
    return fail('invalidArgs', 'preview must be PNG, JPEG, GIF, BMP, or WebP bytes');
  if (!(data instanceof Uint8Array)) return fail('invalidArgs', 'data must be a Uint8Array');
  if (
    progId !== undefined &&
    (!progId || progId.length > 255 || !isValidXmlMetadata(progId) || LONE_SURROGATE.test(progId))
  )
    return fail('invalidArgs', 'progId must be 1 to 255 characters of XML text');
  if ((widthPoints === undefined) !== (heightPoints === undefined))
    return fail('invalidArgs', 'give both widthPoints and heightPoints, or neither');
  const { originalWidthPoints: ow, originalHeightPoints: oh } = command;
  if ((ow === undefined) !== (oh === undefined))
    return fail(
      'invalidArgs',
      'give both originalWidthPoints and originalHeightPoints, or neither'
    );
  if (ow !== undefined && (!validPoints(ow) || !validPoints(oh)))
    return fail(
      'invalidArgs',
      `the original size must be at least ${MIN_SIDE_POINTS} and at most ${MAX_SIDE_POINTS} points`
    );
  if (widthPoints !== undefined && (!validPoints(widthPoints) || !validPoints(heightPoints)))
    return fail(
      'invalidArgs',
      `the size must be at least ${MIN_SIDE_POINTS} and at most ${MAX_SIDE_POINTS} points`
    );
  const id = command.drawingNodeId ?? selectedEmbeddedObjectId(surface);
  if (!id) return fail('notFound', 'no embedded object is selected');
  const found = objectAt(surface, id);
  if (!found || found.markup.node.id !== id)
    return fail('notFound', 'no embedded object has this id');
  const target = targetRefusal(surface, found);
  if (target) return target;
  if (ow !== undefined && !holdsOriginalSize(found.markup.node))
    return OBJECT_REFUSALS['embedded-object-no-original-size']!;
  // The store needs a size: the command's, or the one the markup states.
  if (
    widthPoints === undefined &&
    (found.markup.widthPoints === null || found.markup.heightPoints === null)
  )
    return OBJECT_REFUSALS['embedded-object-size-unknown']!;
  const parts = embeddedObjectParts(found.pkg, found.part.name, found.markup);
  // The new data keeps the storage of the old: a compound file for an Embedded Object part
  // (Part 1, 15.2.10), a ZIP package for an Embedded Package part (Part 1, 15.2.11).
  if (!dataChecked && !isEmbeddedObjectData(data, parts.dataKind))
    return fail('invalidArgs', parts.dataKind === 'package' ? PACKAGE_DATA_REASON : DATA_REASON);
  if (
    command.expectedPackageRevision !== undefined &&
    surface.session.packageRevision() !== command.expectedPackageRevision
  )
    return fail('notFound', 'stale package revision');
  return { id };
}

/** Whether `replaceEmbeddedObject` can run now: the `canExecuteImageCommand` answer. */
export function canReplaceEmbeddedObject(
  surface: PaginatedSurface | null,
  command: ReplaceCommand
): CanResult {
  const plan = planReplace(surface, command);
  return 'ok' in plan ? plan : { ok: true };
}

const DATA_REASON = 'data must be an OLE compound file of at most 64 MiB, like the current data';
const PACKAGE_DATA_REASON =
  'data must be an embedded package (a ZIP file) of at most 64 MiB, like the current data';
export { PICTURE_CONTROL_REASON };
export const TRACKED_FORM_REASON =
  'this embedded object has no position of its own in the text, so suggesting mode cannot propose its replacement';

/**
 * The reason for a tracked replacement of an object whose markup names a relationship, other
 * than its preview and data, that is external or missing. Its diagnostic code is
 * `edit.tracked-image-replace-unsupported`.
 */
export const UNRESOLVED_COPY_REASON =
  'this embedded object refers to an external or missing part, so suggesting mode cannot propose a copy of it';

/** The stable result of each object store refusal. Exported for the translation test. */
export const OBJECT_REFUSALS: Readonly<Record<string, Extract<ExecResult, { ok: false }>>> = {
  'embedded-object-untracked': fail('unsupported', TRACKED_FORM_REASON),
  'picture-control': fail('unsupported', PICTURE_CONTROL_REASON),
  'invalid-image': fail('invalidArgs', INVALID_PREVIEW_REASON),
  'embedded-object-invalid-data': fail('invalidArgs', DATA_REASON),
  'embedded-object-owner-unsupported': fail('unsupported', OWNER_REASON),
  'embedded-object-too-large': fail('unsupported', TOO_LARGE_REASON),
  'embedded-object-unresolved': fail('unsupported', UNRESOLVED_COPY_REASON),
  'embedded-object-no-part-name': fail(
    'unsupported',
    'the package has no free name for a new data part'
  ),
  'embedded-object-relationship-unwritable': fail(
    'unsupported',
    'the relationships of the part that holds this object cannot be written'
  ),
  'embedded-object-not-found': fail('notFound', 'no embedded object has this id'),
  'editing-mode-changed': fail('notFound', MODE_CHANGED_REASON),
  'embedded-object-linked': fail('unsupported', LINKED_REASON),
  bound: fail('bound', INSERT_BOUND_REASON),
  'invalid-dimensions': fail(
    'invalidArgs',
    'the size must be at least 0.05 and at most 1584 points'
  ),
  'embedded-object-unsupported': fail('unsupported', NO_PARTS_REASON),
  'embedded-object-no-original-size': fail(
    'invalidArgs',
    'this object has no w:object element to hold an original size; leave the original size out'
  ),
  'embedded-object-size-unknown': fail(
    'invalidArgs',
    'the object states no size; give widthPoints and heightPoints'
  ),
};

function resultOf(intent: ImageIntentResult, tracked: boolean): ExecResult {
  if (intent.ok) return { ok: true, changed: intent.change !== null };
  return storeRefusal(intent.detail ?? intent.reason, OBJECT_REFUSALS, tracked);
}

/** Run `replaceEmbeddedObject`, binding its one synchronous write to `options.historyGroup`. */
export async function replaceEmbeddedObject(
  editor: Pick<DocxEditorInstance, 'surface' | 'mountGeneration'>,
  command: ReplaceCommand,
  options: HistoryGroupOptions | undefined,
  groups: EditorHistoryGroups | undefined
): Promise<ExecResult> {
  const surface = editor.surface;
  const plan = planReplace(surface, command);
  if ('ok' in plan) return plan;
  const invalid = groups
    ? groups.validate(options)
    : options?.historyGroup !== undefined
      ? fail('unsupported', 'historyGroup needs the editor that owns it')
      : null;
  if (invalid) return invalid;
  const generation = editor.mountGeneration;
  const tracked = surface!.editingMode() === 'suggest';
  const wasSelected = selectedEmbeddedObjectId(surface) === plan.id;
  const selectionBefore = surface!.state().selection;
  const selectionUnchanged = () => {
    const { anchor, head } = surface!.state().selection;
    return (
      anchor.paragraphId === selectionBefore.anchor.paragraphId &&
      anchor.offset === selectionBefore.anchor.offset &&
      head.paragraphId === selectionBefore.head.paragraphId &&
      head.offset === selectionBefore.head.offset
    );
  };
  let history: ExecResult | null = null;
  // Why the write did not run, when the state moved during the preview decode.
  let moved: Extract<ExecResult, { ok: false }> | null = null;
  const intent = await surface!.replaceEmbeddedObject(
    {
      drawingNodeId: plan.id,
      preview: command.preview,
      data: command.data,
      ...(command.progId !== undefined ? { progId: command.progId } : {}),
      ...(command.widthPoints !== undefined ? { widthPoints: command.widthPoints } : {}),
      ...(command.heightPoints !== undefined ? { heightPoints: command.heightPoints } : {}),
      ...(command.originalWidthPoints !== undefined
        ? { originalWidthPoints: command.originalWidthPoints }
        : {}),
      ...(command.originalHeightPoints !== undefined
        ? { originalHeightPoints: command.originalHeightPoints }
        : {}),
    },
    {
      scope: storyScopeOfNodeId(surface!.session, plan.id, surface!.storyScope()),
      ...(command.expectedPackageRevision !== undefined
        ? { expectedPackageRevision: command.expectedPackageRevision }
        : {}),
      // A proposal for the selected object moves the caret to the copy, inside the commit so
      // undo and redo restore it there. A selection the reader moved during the decode stays.
      selectCopy: () => wasSelected && selectionUnchanged(),
      commitGuard: () => {
        if (editor.surface !== surface || editor.mountGeneration !== generation)
          moved = fail('notFound', 'the editor is no longer attached');
        else {
          const again = planReplace(surface, { ...command, drawingNodeId: plan.id }, true);
          if ('ok' in again) moved = again;
        }
        return moved === null;
      },
      bind: (write) => {
        let written: ImageIntentResult | null = null;
        if (!groups) return write();
        // A group closed during the decode takes no write.
        moved = groups.validate(options);
        if (moved) return { ok: false, reason: 'invalidArgs', detail: moved.reason };
        history = groups.run(surface!, command, options, () =>
          resultOf((written = write()), tracked)
        );
        // `run` always calls the write once; the fallback only satisfies the type.
        return (
          written ?? { ok: false, reason: 'invalidArgs', detail: 'the replacement was refused' }
        );
      },
    }
  );
  if (!intent.ok && moved) return moved;
  const result = resultOf(intent, tracked);
  const outcome = history as ExecResult | null;
  return result.ok && outcome?.ok && outcome.history
    ? { ...result, history: outcome.history }
    : result;
}
