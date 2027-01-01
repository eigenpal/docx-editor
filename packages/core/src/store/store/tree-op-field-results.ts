import { applySetLegacyDropdown } from './legacy-dropdown-fields.ts';
import { validLocale } from './text-form-date-locale.ts';
import {
  validTextFormOptions,
  formatTextFormValue,
  formatTextFormDefault,
  textFormInputLength,
} from './text-form-field-options.ts';
import { paragraphOffsetIndex, splitsSurrogate } from './tree-op-segments.ts';
import { namedOwnerRefusal } from './tree-op-validate.ts';
import type { TextFormFieldRange } from './text-form-fields.ts';
import { namedFormResult, textFormFieldsOf, textFormFieldForEdit } from './text-form-fields.ts';
import { applySetLegacyCheckbox } from './legacy-checkbox-fields.ts';
// Field-result refresh TreeDocOp — rewrite a field's cached RESULT runs in place.
//
// The op carries the paragraph, the field anchor (the run holding the `begin` fldChar, or
// the `w:fldSimple` element) and the new result text; the INSTRUCTION is never modified.
// The rewrite is fail-closed per field: it re-locates the anchor at apply time and touches
// only a result made of plain runs (`w:rPr` / `w:t` / `w:tab`). A result carrying revision
// markup, nested fields, bookmarks or any other structure is left exactly as it was — a
// stale cached value is recoverable by a field update; a corrupted revision is not.

import { locatePlainFields, plainRunText, type LocatedField } from './tree-op-field-locate.ts';
import {
  createNodeIdAllocator,
  findNode,
  replaceChildren,
  replaceNode,
  type EditOptions,
} from '../package/ooxml-edit.ts';
import { WML_NAMESPACE_URI } from '../package/ooxml-shared.ts';
import type { OoxmlElement, OoxmlNode, OoxmlPart } from '../package/ooxml-tree.ts';
import { isValidXmlText } from '../package/sinks.ts';
import { withFreshIds } from '../package/hf-lifecycle-shell.ts';
import { simpleElement } from './tree-op-inline-elements.ts';
import { effectiveContentLockAt, isBoundAt, ok, parentOf } from './tree-op-nodes.ts';
import type { TreeDocOp, TreeOpRejection, TreeOpResult } from './tree-op-types.ts';

export {
  locateFieldForResultWrite,
  locateFieldResults,
  type LocatedField,
  type LocatedFieldResult,
} from './tree-op-field-locate.ts';

export type RefreshFieldResultsOp = Extract<TreeDocOp, { op: 'refreshFieldResults' }>;

/** Ceiling on updates per op — mirrors the layout-side cap on live-resolved fields. */
export const MAX_FIELD_RESULT_UPDATES = 512;
/** Length cap on one rewritten result — a computed value must not inflate the tree. */
export const MAX_FIELD_RESULT_TEXT_CHARS = 2048;
/**
 * Why a paragraph's field results may not be rewritten, or null when they may.
 *
 * ONE statement of the content-control rules, shared by validation below and by the
 * save-time PLANNER: validation rejects the WHOLE op (all-or-nothing is the transaction
 * contract), so the planner must exclude these paragraphs up front or one locked field
 * would silently starve every other stale field in the part.
 */
export function fieldResultUpdateRefusal(
  part: OoxmlPart,
  paragraphId: string
): 'bound' | 'locked' | null {
  if (isBoundAt(part, paragraphId)) return 'bound';
  if (effectiveContentLockAt(part, paragraphId).content) return 'locked';
  return null;
}

export function validateRefreshFieldResults(
  part: OoxmlPart,
  op: RefreshFieldResultsOp
): TreeOpRejection | null {
  if (!Array.isArray(op.updates) || op.updates.length > MAX_FIELD_RESULT_UPDATES) {
    return 'invalidArgs';
  }
  for (const update of op.updates) {
    if (
      typeof update.paragraphId !== 'string' ||
      update.paragraphId.length === 0 ||
      typeof update.fieldNodeId !== 'string' ||
      update.fieldNodeId.length === 0 ||
      typeof update.text !== 'string' ||
      update.text.length > MAX_FIELD_RESULT_TEXT_CHARS ||
      !isValidXmlText(update.text) ||
      // The rewrite expresses a tab as `w:tab` and a newline as `w:br`; a carriage return
      // has no single form, so it is refused.
      update.text.includes('\r')
    ) {
      return 'invalidArgs';
    }
    const paragraph = findNode(part, update.paragraphId);
    if (!paragraph || paragraph.kind !== 'paragraph') return 'unknown-paragraph';
    const refusal = fieldResultUpdateRefusal(part, update.paragraphId);
    if (refusal) return refusal;
  }
  return null;
}

/** Fresh `w:t` / `w:tab` / `w:br` children for one rewritten result run. */
function resultRunContent(text: string, mint: () => string): OoxmlNode[] {
  const content: OoxmlNode[] = [];
  // Bounded by the op's text length cap; a capturing split keeps each separator.
  for (const piece of text.split(/([\t\n])/)) {
    if (piece === '\t') content.push(simpleElement(mint, 'tab'));
    else if (piece === '\n') content.push(simpleElement(mint, 'br'));
    else if (piece.length > 0) {
      content.push({
        id: mint(),
        kind: 'text',
        namespaceUri: WML_NAMESPACE_URI,
        localName: 't',
        prefix: 'w',
        namespaceBindings: [],
        // `xml:space` is not set here: the serializer owns lexical form and adds
        // `preserve` when boundary whitespace requires it.
        attributes: [],
        children: [{ id: mint(), kind: 'textValue', value: piece }],
      } as unknown as OoxmlNode);
    }
  }
  return content;
}

/**
 * Rewrite one located field's result inside an immutable paragraph rebuild: the first
 * result run keeps its `w:rPr` and receives the new text; surplus result runs keep their
 * `w:rPr` and lose their `w:t` / `w:tab` children. Nothing else in the paragraph moves.
 */
export function rewriteFieldResult(
  paragraph: OoxmlElement,
  field: LocatedField,
  text: string,
  mint: () => string
): OoxmlElement {
  const firstRunId = field.resultRunIds[0];
  const surplus = new Set(field.resultRunIds.slice(1));
  const rewrite = (node: OoxmlNode): OoxmlNode => {
    if (node.kind === 'textValue') return node;
    // An empty fldSimple (CT_SimpleField, ECMA-376 Part 1 §17.16.19) has
    // no end marker. Insert its first r (CT_R §17.3.2.25) inside the field.
    if (
      !firstRunId &&
      node.id === field.fieldNodeId &&
      node.id === field.containerId &&
      node.children.length === 0
    ) {
      const run = {
        id: mint(),
        kind: 'run',
        namespaceUri: WML_NAMESPACE_URI,
        localName: 'r',
        prefix: 'w',
        namespaceBindings: [],
        attributes: [],
        children: resultRunContent(text, mint),
      } as OoxmlNode;
      return { ...node, children: [run] } as OoxmlNode;
    }
    if (node.id === firstRunId || surplus.has(node.id)) {
      const properties = node.children.filter((child) => child.kind === 'runProperties');
      const content = node.id === firstRunId ? resultRunContent(text, mint) : [];
      return { ...node, children: [...properties, ...content] } as OoxmlNode;
    }
    const children = node.children.flatMap((child) => {
      if (child.id === field.emptyResultEndRunId && child.kind === 'run') {
        const separator: OoxmlNode[] = field.needsSeparator
          ? [
              {
                ...child,
                id: mint(),
                children: [
                  {
                    id: mint(),
                    kind: 'fldChar',
                    namespaceUri: WML_NAMESPACE_URI,
                    prefix: 'w',
                    localName: 'fldChar',
                    namespaceBindings: [],
                    attributes: [
                      {
                        kind: 'genericExtension',
                        namespaceUri: WML_NAMESPACE_URI,
                        prefix: 'w',
                        localName: 'fldCharType',
                        value: 'separate',
                      },
                    ],
                    children: [],
                  },
                ],
              } as OoxmlNode,
            ]
          : [];
        // The minted result run keeps the end run's formatting, so the result shows in the
        // face the field's own runs carry.
        const properties = child.children
          .filter((entry) => entry.kind === 'runProperties')
          .map((entry) => withFreshIds(entry, mint));
        return [
          ...separator,
          {
            ...child,
            id: mint(),
            children: [...properties, ...resultRunContent(text, mint)],
          } as OoxmlNode,
          child,
        ];
      }
      return [rewrite(child)];
    });
    return children.some((child, index) => child !== node.children[index])
      ? ({ ...node, children } as OoxmlNode)
      : node;
  };
  return rewrite(paragraph) as OoxmlElement;
}

/**
 * Apply the refresh: every update re-locates its field in the CURRENT paragraph and skips —
 * without failing the op — when the field is gone, not rewritable, or already carries the
 * text. An op whose every update skips commits no change (`dirty` empty, same part).
 */
export function applyRefreshFieldResults(
  part: OoxmlPart,
  op: RefreshFieldResultsOp,
  options?: EditOptions
): TreeOpResult {
  return applyFieldResults(part, op, options);
}

export function applyFieldResults(
  part: OoxmlPart,
  op: RefreshFieldResultsOp,
  options?: EditOptions,
  allowInstructionBookmarks = false
): TreeOpResult {
  let current = part;
  const dirty: string[] = [];
  for (const update of op.updates) {
    const paragraph = findNode(current, update.paragraphId);
    if (!paragraph || paragraph.kind !== 'paragraph') continue;
    const located = locatePlainFields(
      paragraph,
      allowInstructionBookmarks,
      false,
      !allowInstructionBookmarks
    );
    const field = located.find((entry) => entry.fieldNodeId === update.fieldNodeId);
    if (!field || !field.rewritable || field.cachedText === update.text) continue;
    const mint = createNodeIdAllocator(current);
    const rewritten = rewriteFieldResult(paragraph, field, update.text, mint);
    const parent = parentOf(current, paragraph.id);
    if (!parent) return { ok: false, reason: 'unknown-paragraph' };
    const siblings = parent.children.map((child) =>
      child.id === paragraph.id ? rewritten : child
    );
    const replaced = replaceChildren(current, parent.id, siblings, options);
    if (!replaced.ok) return { ok: false, reason: 'tree-invariant' };
    current = replaced.part;
    dirty.push(update.paragraphId);
  }
  return ok(current, {
    dirty,
    created: [],
    deleted: [],
    dependencyKeys: dirty,
    impact: 'text-local',
  });
}

export function validateTextFormFieldDefault(
  part: OoxmlPart,
  op: Extract<TreeDocOp, { op: 'setTextFormFieldDefault' }>
): TreeOpRejection | null {
  if (!validLocale(op.locale)) return 'invalidArgs';
  if (typeof op.text !== 'string' || !isValidXmlText(op.text) || /[\r\n\t]/.test(op.text))
    return 'invalidArgs';
  if (op.options !== undefined && !validTextFormOptions(op.options)) return 'invalidArgs';
  const refusal = fieldResultUpdateRefusal(part, op.fieldNodeId);
  if (refusal) return refusal;
  const paragraph = findNode(part, op.paragraphId);
  if (!paragraph || paragraph.kind !== 'paragraph') return 'unknown-paragraph';
  const field = textFormFieldsOf(paragraph).find((f) => f.fieldNodeId === op.fieldNodeId);
  if (!field) return 'invalidArgs';
  const config = op.options ?? field;
  // A saved date or numeric picture can be longer than its original input limit.
  // Reopening unchanged options must not reject the value that we wrote.
  const unchangedFormattedDefault =
    (field.type === 'date' || (field.type === 'number' && field.format !== '')) &&
    config.type === field.type &&
    (field.type === 'date' || config.format === field.format) &&
    (config.maxLength === field.maxLength ||
      (field.type === 'date' && field.maxLength > 0 && config.maxLength >= field.maxLength)) &&
    op.text === field.defaultText;
  if (
    (config.maxLength > 0 &&
      [...op.text].length > config.maxLength &&
      !unchangedFormattedDefault) ||
    formatTextFormDefault(op.text, config, field, op.locale) === null
  )
    return 'invalidArgs';
  return locatePlainFields(paragraph, true).some(
    (f) => f.fieldNodeId === op.fieldNodeId && f.rewritable
  )
    ? null
    : 'invalidArgs';
}

export function applyTextFormFieldDefault(
  part: OoxmlPart,
  op: Extract<TreeDocOp, { op: 'setTextFormFieldDefault' }>,
  options?: EditOptions
): TreeOpResult {
  const refusal = validateTextFormFieldDefault(part, op);
  if (refusal) return { ok: false, reason: refusal };
  const p = findNode(part, op.paragraphId)!;
  if (p.kind !== 'paragraph') return { ok: false, reason: 'unknown-paragraph' };
  const previous = textFormFieldsOf(p).find((f) => f.fieldNodeId === op.fieldNodeId)!;
  const config = op.options ?? previous;
  const text = formatTextFormDefault(op.text, config, previous, op.locale)!;
  const result = applyFieldResults(
    part,
    { op: 'refreshFieldResults', updates: [{ ...op, text }] },
    options,
    true
  );
  if (!result.ok) return result;
  const field = findNode(result.part, op.fieldNodeId);
  if (!field || field.kind === 'textValue') return { ok: false, reason: 'invalidArgs' };
  const data = field.children.find(
    (n) =>
      n.kind !== 'textValue' && n.namespaceUri === WML_NAMESPACE_URI && n.localName === 'ffData'
  );
  if (!data || data.kind === 'textValue') return { ok: false, reason: 'invalidArgs' };
  const input = data.children.find(
    (n) =>
      n.kind !== 'textValue' && n.namespaceUri === WML_NAMESPACE_URI && n.localName === 'textInput'
  );
  if (!input || input.kind === 'textValue') return { ok: false, reason: 'invalidArgs' };
  const mint = createNodeIdAllocator(result.part);
  const property = (localName: string, value: string): OoxmlNode => {
    const existing = (localName === 'enabled' ? data : input).children.find(
      (n) =>
        n.kind !== 'textValue' && n.namespaceUri === WML_NAMESPACE_URI && n.localName === localName
    );
    return {
      ...(existing && existing.kind !== 'textValue'
        ? existing
        : {
            id: mint(),
            kind: 'generic',
            namespaceUri: WML_NAMESPACE_URI,
            prefix: 'w',
            localName,
            namespaceBindings: [],
            children: [],
          }),
      attributes: [
        ...(existing && existing.kind !== 'textValue'
          ? existing.attributes.filter(
              (a) => a.namespaceUri !== WML_NAMESPACE_URI || a.localName !== 'val'
            )
          : []),
        {
          kind: 'genericExtension',
          namespaceUri: WML_NAMESPACE_URI,
          prefix: 'w',
          localName: 'val',
          value,
        },
      ],
    } as OoxmlNode;
  };
  const defaultText =
    (config.type === 'number' || config.type === 'date') && config.format ? text : op.text;
  const edits = new Map<string, string | null>([['default', defaultText]]);
  if (op.options) {
    edits.set('type', op.options.type);
    // OOXML represents unlimited input by omitting maxLength, not by writing zero.
    edits.set('maxLength', op.options.maxLength === 0 ? null : String(op.options.maxLength));
    edits.set('format', op.options.format);
  }
  const children = input.children.filter(
    (n) => n.kind === 'textValue' || n.namespaceUri !== WML_NAMESPACE_URI || !edits.has(n.localName)
  );
  for (const [name, value] of edits) {
    if (value !== null) children.push(property(name, value));
  }
  const order = ['type', 'default', 'maxLength', 'format'];
  children.sort((a, b) => {
    const rank = (n: OoxmlNode) =>
      n.kind !== 'textValue' && n.namespaceUri === WML_NAMESPACE_URI && order.includes(n.localName)
        ? order.indexOf(n.localName)
        : 4;
    return rank(a) - rank(b);
  });
  let edited = replaceChildren(result.part, input.id, children, options);
  if (!edited.ok) return { ok: false, reason: 'tree-invariant' };
  if (op.options) {
    const latestData = findNode(edited.part, data.id)!;
    if (latestData.kind === 'textValue') return { ok: false, reason: 'tree-invariant' };
    const enabled = latestData.children.find(
      (n) =>
        n.kind !== 'textValue' && n.namespaceUri === WML_NAMESPACE_URI && n.localName === 'enabled'
    );
    edited = enabled
      ? replaceNode(
          edited.part,
          enabled.id,
          property('enabled', op.options.enabled ? '1' : '0'),
          options
        )
      : replaceChildren(
          edited.part,
          data.id,
          [property('enabled', op.options.enabled ? '1' : '0'), ...latestData.children],
          options
        );
  }
  if (!edited.ok) return { ok: false, reason: 'tree-invariant' };
  return ok(edited.part, {
    dirty: [op.paragraphId],
    created: [],
    deleted: [],
    dependencyKeys: [op.paragraphId],
    impact: 'text-local',
  });
}

/** The ops this seam applies: the legacy form-field family plus result refreshes. */
export type FieldResultOp = Extract<
  TreeDocOp,
  {
    op:
      | 'commitTextFormField'
      | 'setTextFormFieldDefault'
      | 'refreshFieldResults'
      | 'setLegacyCheckbox'
      | 'setLegacyDropdown';
  }
>;

/** A type guard, so the apply dispatcher keeps narrowing `op` past this seam's ops. */
export function isFieldResultOp(op: TreeDocOp): op is FieldResultOp {
  return (
    op.op === 'commitTextFormField' ||
    op.op === 'setTextFormFieldDefault' ||
    op.op === 'refreshFieldResults' ||
    op.op === 'setLegacyCheckbox' ||
    op.op === 'setLegacyDropdown'
  );
}

/**
 * Apply one of {@link FieldResultOp}.
 *
 * One entry for the apply dispatcher, so the legacy form-field family (text default, commit,
 * checkbox toggle) and result refreshes stay together instead of each adding a line to the
 * composition root.
 */
export function applyFieldResultOp(
  part: OoxmlPart,
  op: FieldResultOp,
  options?: EditOptions
): TreeOpResult {
  if (op.op === 'commitTextFormField') return applyCommitTextFormField(part, op, options);
  if (op.op === 'setTextFormFieldDefault') return applyTextFormFieldDefault(part, op, options);
  if (op.op === 'setLegacyCheckbox') return applySetLegacyCheckbox(part, op, options);
  if (op.op === 'setLegacyDropdown') return applySetLegacyDropdown(part, op, options);
  return applyRefreshFieldResults(part, op, options);
}

export function protectedTextFormEditRefusal(
  part: OoxmlPart,
  op: TreeDocOp,
  field: TextFormFieldRange,
  /** Admission only: the end of text replaced before insertion. Commit checks each op. */
  replacementEnd?: number
): TreeOpRejection | null {
  if (textFormFieldForEdit(part, op, field.fieldNodeId)?.fieldNodeId !== field.fieldNodeId)
    return 'invalidArgs';
  return formResultRefusal(part, op, field, replacementEnd);
}

function formResultRefusal(
  part: OoxmlPart,
  op: TreeDocOp,
  field: TextFormFieldRange,
  replacementEnd?: number
): TreeOpRejection | null {
  if (op.op !== 'insertText' && op.op !== 'deleteText') return 'invalidArgs';
  const paragraph = findNode(part, op.paragraphId);
  if (!paragraph || paragraph.kind !== 'paragraph') return 'unknown-paragraph';
  const start = op.op === 'insertText' ? op.offset : op.start;
  const end = op.op === 'insertText' ? op.offset : op.end;
  if (op.op === 'deleteText' && start >= end) return 'invalid-range';
  if (splitsSurrogate(paragraph, start) || splitsSurrogate(paragraph, end))
    return 'splits-surrogate-pair';
  if (op.op === 'insertText') {
    if (typeof op.text !== 'string' || !isValidXmlText(op.text)) return 'invalid-text';
    if (op.bias !== undefined && op.bias !== 'left' && op.bias !== 'right') return 'invalidArgs';
    if (op.inside !== undefined) {
      const owner = namedOwnerRefusal(part, op.paragraphId, op.offset, op.inside);
      if (owner) return owner;
      let ancestor = parentOf(part, field.fieldNodeId);
      while (ancestor && ancestor.id !== op.inside) ancestor = parentOf(part, ancestor.id);
      if (!ancestor) return 'invalidArgs';
    }
  }

  const located = locatePlainFields(paragraph, true).find(
    (f) => f.fieldNodeId === field.fieldNodeId
  );
  if (!located?.rewritable) return 'invalidArgs';
  if (op.op === 'insertText') {
    if (/[\r\n\t]/.test(op.text)) return 'invalidArgs';
    if (op.textFormRunId !== undefined) {
      if (op.textFormFieldId === undefined || !located.resultRunIds.includes(op.textFormRunId))
        return 'invalidArgs';
      const span = paragraphOffsetIndex(paragraph).spanOf(op.textFormRunId);
      if (!span || op.offset < span.start || op.offset > span.end) return 'invalidArgs';
    }
  }
  // w:maxLength (CT_DecimalNumber §17.16.26) limits the unformatted input.
  if (
    op.op === 'insertText' &&
    field.maxLength > 0 &&
    textFormInputLength(
      located.cachedText.slice(0, op.offset - field.start) +
        op.text +
        located.cachedText.slice((replacementEnd ?? op.offset) - field.start),
      field,
      located.cachedText
    ) > field.maxLength
  )
    return 'invalidArgs';
  return fieldResultUpdateRefusal(part, field.fieldNodeId);
}

export function applyProtectedTextFormEdit(
  part: OoxmlPart,
  op: TreeDocOp,
  field: TextFormFieldRange,
  options?: EditOptions
): TreeOpResult {
  const refusal = protectedTextFormEditRefusal(part, op, field);
  if (refusal) return { ok: false, reason: refusal };
  return writeFormResult(part, op, field, options);
}

/** Validate explicit field and run identities before any text or marker changes. */
export function namedFormResultRefusal(part: OoxmlPart, op: TreeDocOp): TreeOpRejection | null {
  if (op.op !== 'insertText' && op.op !== 'deleteText') return null;
  if (op.textFormFieldId === undefined)
    return op.op === 'insertText' && op.textFormRunId !== undefined ? 'invalidArgs' : null;
  const field = namedFormResult(part, op);
  return field ? formResultRefusal(part, op, field) : 'invalidArgs';
}

/** Apply an explicit result edit after validateTreeOp checks the field and the enclosing controls. */
export function applyNamedFormResult(
  part: OoxmlPart,
  op: TreeDocOp,
  options?: EditOptions
): TreeOpResult {
  const field = namedFormResult(part, op);
  if (!field) return { ok: false, reason: 'invalidArgs' };
  return writeFormResult(part, op, field, options);
}

function writeFormResult(
  part: OoxmlPart,
  op: TreeDocOp,
  field: TextFormFieldRange,
  options?: EditOptions
): TreeOpResult {
  if (op.op !== 'insertText' && op.op !== 'deleteText') return { ok: false, reason: 'invalidArgs' };
  const paragraph = findNode(part, op.paragraphId);
  if (!paragraph || paragraph.kind !== 'paragraph')
    return { ok: false, reason: 'unknown-paragraph' };
  const located = locatePlainFields(paragraph, true).find(
    (f) => f.fieldNodeId === field.fieldNodeId
  )!;
  const start = (op.op === 'insertText' ? op.offset : op.start) - field.start;
  const end = (op.op === 'insertText' ? op.offset : op.end) - field.start;
  const locked = fieldResultUpdateRefusal(part, field.fieldNodeId);
  if (locked) return { ok: false, reason: locked };
  if (op.op === 'insertText' && /[\r\n]/.test(op.text)) return { ok: false, reason: 'invalidArgs' };
  if (!located.resultRunIds.length && op.op === 'insertText') {
    return applyFieldResults(
      part,
      {
        op: 'refreshFieldResults',
        updates: [{ paragraphId: op.paragraphId, fieldNodeId: field.fieldNodeId, text: op.text }],
      },
      options,
      true
    );
  }
  let current = part;
  let offset = 0;
  let inserted = false;
  const mint = createNodeIdAllocator(part);
  for (const runId of located.resultRunIds) {
    const run = findNode(current, runId);
    if (!run || run.kind !== 'run') return { ok: false, reason: 'tree-invariant' };
    const oldText = plainRunText(run);
    const runEnd = offset + oldText.length;
    let text = oldText;
    if (op.op === 'insertText') {
      const target = op.textFormRunId === undefined || op.textFormRunId === runId;
      if (target && !inserted && start >= offset && start <= runEnd) {
        text = oldText.slice(0, start - offset) + op.text + oldText.slice(start - offset);
        inserted = true;
      }
    } else if (start < runEnd && end > offset) {
      text =
        oldText.slice(0, Math.max(0, start - offset)) +
        oldText.slice(Math.min(oldText.length, end - offset));
    }
    offset = runEnd;
    if (text === oldText) continue;
    const edited = replaceChildren(
      current,
      runId,
      [
        ...run.children.filter((child) => child.kind === 'runProperties'),
        ...resultRunContent(text, mint),
      ],
      options
    );
    if (!edited.ok) return { ok: false, reason: 'tree-invariant' };
    current = edited.part;
  }
  if (op.op === 'insertText' && !inserted) return { ok: false, reason: 'invalidArgs' };
  return ok(current, {
    dirty: [op.paragraphId],
    created: [],
    deleted: [],
    dependencyKeys: [op.paragraphId],
    impact: 'text-local',
  });
}

export function validateCommitTextFormField(
  part: OoxmlPart,
  op: Extract<TreeDocOp, { op: 'commitTextFormField' }>
): TreeOpRejection | null {
  if (!validLocale(op.locale)) return 'invalidArgs';
  const p = findNode(part, op.paragraphId);
  if (!p || p.kind !== 'paragraph') return 'unknown-paragraph';
  const field = textFormFieldsOf(p).find((f) => f.fieldNodeId === op.fieldNodeId);
  const located = locatePlainFields(p, true).find((f) => f.fieldNodeId === op.fieldNodeId);
  if (!field || !field.enabled || !located?.rewritable) return 'invalidArgs';
  if (formatTextFormValue(located.cachedText, field, 'fill', op.locale) === null)
    return 'invalidArgs';
  return fieldResultUpdateRefusal(part, op.fieldNodeId);
}

export function applyCommitTextFormField(
  part: OoxmlPart,
  op: Extract<TreeDocOp, { op: 'commitTextFormField' }>,
  options?: EditOptions
): TreeOpResult {
  const refusal = validateCommitTextFormField(part, op);
  if (refusal) return { ok: false, reason: refusal };
  const p = findNode(part, op.paragraphId)!;
  if (p.kind !== 'paragraph') return { ok: false, reason: 'unknown-paragraph' };
  const field = textFormFieldsOf(p).find((f) => f.fieldNodeId === op.fieldNodeId)!;
  const located = locatePlainFields(p, true).find((f) => f.fieldNodeId === op.fieldNodeId)!;
  const text = formatTextFormValue(located.cachedText, field, 'fill', op.locale)!;
  return applyFieldResults(
    part,
    {
      op: 'refreshFieldResults',
      updates: [{ paragraphId: op.paragraphId, fieldNodeId: op.fieldNodeId, text }],
    },
    options,
    true
  );
}
