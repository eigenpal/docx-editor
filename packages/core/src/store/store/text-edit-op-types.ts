import type { RevisionAttributionInput } from './tree-op-types.ts';

/** An insertion that can ask to be shown beside hidden text. */
export interface ShownInsertion {
  /**
   * Show the inserted content when the run it joins is hidden text (`w:vanish`, `CT_OnOff`,
   * ECMA-376 Part 1 §17.3.2.41). The content keeps the other formatting of that run. The list names,
   * in lowercase, the character styles (`w:rStyle`, §17.3.2.29) that hide text in this document.
   * Omitted: the content takes the hidden property with the other formatting.
   */
  readonly shown?: readonly string[];
}

/** A tab or a line break (`w:tab`, `w:br`) at one offset of a paragraph. */
export interface InsertInlineUnitOp<Kind extends string> extends ShownInsertion {
  readonly op: Kind;
  readonly paragraphId: string;
  readonly offset: number;
  /** `'left'` keeps a leading prompt outside the insertion, `{ before }` or `{ after }` the named control. */
  readonly bias?: InlineInsertionBias;
  /** Write this as a TRACKED insertion, on the same terms as `insertText`. */
  readonly revision?: RevisionAttributionInput;
}

export type InsertTextOp = ShownInsertion & {
  readonly op: 'insertText';
  readonly paragraphId: string;
  /** Identifies the legacy text form result to edit, including at a shared boundary. */
  readonly textFormFieldId?: string;
  /**
   * The original result run at this offset. Requires textFormFieldId. Use it
   * when a replacement first empties a run and several runs share the offset.
   */
  readonly textFormRunId?: string;
  readonly offset: number;
  readonly text: string;
  /**
   * Write this as a TRACKED insertion, attributed here.
   *
   * On the op rather than on the store, so suggesting stays a decision the surface makes
   * per edit and the write vocabulary stays explicit — a global "everything is tracked
   * now" flag is exactly what `DocEdits` refuses, because it makes the meaning of an op
   * depend on state the op does not carry.
   */
  readonly revision?: RevisionAttributionInput;
  /**
   * When set, the text belongs INSIDE this content control, whatever sits at the offset.
   *
   * A boundary offset is owned by the run that starts there, which at a control's trailing
   * edge is the run after the control — so an offset alone cannot say "append to this field",
   * the way it cannot say which run of a field result to format (see `targetRunIds`). A
   * caller that names the control gets the text in the control; one that does not gets the
   * plain offset rule, which is what a keystroke beside a field means.
   */
  readonly inside?: string;
  /**
   * Which side of a run BOUNDARY the text joins. Omitted: the standard typing rule, as
   * `'left'`, where the next character takes the formatting of the character before the
   * caret, except that an omitted bias may fill a placeholder.
   *
   * `'right'` is for a caller that is not typing but placing text inside the run that
   * STARTS at the offset — the hyperlink editor rewriting a link's display text, where
   * landing left of the boundary would put the new text outside the link. Ignored when
   * the offset falls strictly inside a run, which has no boundary to choose.
   * Explicit `'left'` keeps an inline control outside the write at its leading edge, when the
   * control shows its placeholder or holds one value, for example a plain text control.
   * `'right'` likewise keeps a placeholder outside the write at its trailing edge.
   * An omitted bias retains the ordinary placeholder-filling rule. A named owner takes precedence.
   *
   * `'preceding'` joins the run that ENDS at the offset, inside every inline wrapper that
   * holds it: a hyperlink (`w:hyperlink`, `CT_Hyperlink`, ECMA-376 Part 1 §17.16.22), a
   * field result, or a content control (`w:sdt`, `CT_SdtRun`, §17.5.2.31). It is the rule
   * for text that continues a keystroke that landed there, for example the next letters
   * after the first one that replaced the end of a link. The default rule puts text
   * typed at a wrapper's end after the wrapper. When no text run ends at the offset, or
   * that run is struck or ends in field chrome, `'preceding'` acts as the default rule.
   * The run's revision wrappers come with it: untracked text that joins another author's
   * pending insertion (`w:ins`, §17.13.5.18) becomes part of that insertion.
   *
   * {@link BeforeControlBias} puts the text directly before the named control. The store refuses
   * the operation when that control does not start at the offset (`offset-out-of-range`), when the
   * operation also names `inside` (`invalidArgs`), and when the id names no node
   * (`unknown-content-control`) or another kind of node (`not-a-content-control`).
   * {@link AfterControlBias} is the same for the named control that ends at the offset.
   */
  readonly bias?: TextInsertionBias;
};

/** Which run an `insertText` at a run boundary joins; see {@link InsertTextOp.bias}. */
export type TextInsertionBias =
  'left' | 'right' | 'preceding' | BeforeControlBias | AfterControlBias;

/**
 * Puts an insertion before the content control (`w:sdt`, `CT_SdtRun`, ECMA-376 Part 1 §17.5.2.31)
 * with this id, and outside it. A rich text control takes an insertion at its start with
 * `bias: 'left'`, so this name is the only one that keeps each kind of control unchanged.
 */
export type BeforeControlBias = { readonly before: string };

/**
 * Puts an insertion after the content control (`w:sdt`, `CT_SdtRun`, ECMA-376 Part 1 §17.5.2.31)
 * with this id, and outside it. Without it, text at the end of a placeholder
 * (`w:showingPlcHdr`, §17.5.2.39) fills that placeholder.
 */
export type AfterControlBias = { readonly after: string };

/** Which side an inserted tab or break (`w:tab`, `w:br`) takes at a control's edge. */
export type InlineInsertionBias = 'left' | 'right' | BeforeControlBias | AfterControlBias;

export type DeleteTextOp = {
  readonly op: 'deleteText';
  readonly paragraphId: string;
  /** Identifies the legacy text form result to edit, including at a shared boundary. */
  readonly textFormFieldId?: string;
  readonly start: number;
  readonly end: number;
  /** Write this as a TRACKED deletion — the characters stay, wrapped in `w:del`. */
  readonly revision?: RevisionAttributionInput;
  /**
   * The deletion this op is one piece of continues before `start` / after `end`, across a
   * paragraph mark. A tracked deletion then reads a control at that edge as reached past its
   * boundary there, and proposes the control whole when it is reached past both.
   */
  readonly continuesBefore?: boolean;
  readonly continuesAfter?: boolean;
  /**
   * Positional tabs (`w:ptab`, `CT_PTab`, ECMA-376 Part 1 §17.3.3.23) of the paragraph that go
   * with this deletion, by node id. A positional tab takes no offset. One strictly inside
   * `start`..`end` always goes; one at an edge goes only when it is named here, because the
   * offsets cannot tell which side of the edge it is on. With names, `start` may equal `end`.
   */
  readonly positionalTabIds?: readonly string[];
};
