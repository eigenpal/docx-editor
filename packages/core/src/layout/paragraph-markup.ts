import type { OoxmlElement, OoxmlNode } from '@docx-editor.dev/core/store';
import { settingsAttributeValue } from '../store/package/settings-onoff.ts';
import { paragraphCues, proofType } from './story-markup.ts';
import type { DisplayWalkInput } from './field-display-input.ts';
import type { FieldAwarePiece } from './field-pieces.ts';
import { resolveLayoutRunStyle } from './run-style.ts';
import { hasRun, isCustomXml, xmlLabels, type XmlLabel } from './screen-markup.ts';
import {
  mark,
  type InlineCommentOrder,
  type Mark,
  type ProofError,
} from './paragraph-markup-metadata.ts';

// w:proofErr (CT_ProofErr, ECMA-376 Part 1 §17.13.8.1). Pair starts and
// ends of each ST_ProofErr kind (§17.18.70) in order. Never extend an unmatched
// start to the end of the paragraph. Merge overlapping ranges in a single pass.
class ProofRanges {
  constructor(private incoming = 0) {}
  private starts: number[] = [];
  private matched = 0;
  private first = 0;
  private ranges: { from: number; to: number }[] = [];

  add(start: boolean, at: number) {
    if (start) {
      this.starts.push(at);
      return;
    }
    const from = this.incoming ? 0 : this.starts[this.matched];
    if (from === undefined) return;
    if (this.incoming) this.incoming--;
    else this.matched++;
    const last = this.ranges.at(-1);
    if (last && last.to >= from) last.to = at;
    else if (at > from) this.ranges.push({ from, to: at });
  }

  covers(index: number) {
    while (this.first < this.ranges.length && this.ranges[this.first]!.to <= index) this.first++;
    const range = this.ranges[this.first];
    return !!range && range.from <= index;
  }
}

// The inline walk already knows field, revision and SDT boundaries. Use its
// positions, including a zero-length placement for an empty w:customXml.
// A marker is never a text character, an editable range or a field result.
export function paragraphMarkup(
  input: DisplayWalkInput,
  paragraph: OoxmlElement,
  pieces: FieldAwarePiece[]
) {
  if (!input.markup) return;
  const settings = input.markup;
  const noteLabel = settings.noteLabel;
  const edges = paragraphCues(paragraph);
  let spelling = edges?.spelling?.incoming ? new ProofRanges(edges.spelling.incoming) : undefined;
  let grammar = edges?.grammar?.incoming ? new ProofRanges(edges.grammar.incoming) : undefined;
  let labels: FieldAwarePiece[] | undefined;
  // An inline tag can sit between a comment marker and a block tag
  // at the same offset. Keep their source order in this projection only.
  const blockTags = settings.tags && (edges?.before.length || edges?.after.length);
  let inlineComments: Map<string, InlineCommentOrder> | undefined;
  let ordinal = 0;
  const props = input.inheritedRunProperties ?? [];
  function push(cue: XmlLabel, at: number) {
    const order = input.nextXmlOrdinal?.() ?? ordinal;
    ordinal = order + 1;
    if (order < (input.placedXml ?? 0)) return;
    const base = resolveLayoutRunStyle(props, input.themeFonts);
    if (base.hidden) return;
    const prompt = cue.kind === 'placeholder';
    const style = {
      ...resolveLayoutRunStyle([], input.themeFonts),
      // w:readModeInkLockDown (CT_ReadingModeInkLockDown, §17.15.1.66)
      // scales the label cap as well as the surrounding paragraph.
      fontSizePt: Math.min(base.fontSizePt, (prompt ? 11 : 9) * (base.readingScale ?? 1)),
      italic: prompt,
    };
    const label = (name: string) =>
      prompt ? name : (cue.kind === 'start' ? '<' : '</') + name + '>';
    let text = label(cue.text);
    const padded = (name: string) => '\u00a0' + name + '\u00a0';
    const width = input.markupWidth;
    const measurer = input.markupMeasurer;
    if (measurer && width !== undefined && measurer.measure(padded(text), style) > width) {
      // A label has no offset at which a continuation can resume. Fit a single
      // box instead of making a long name push real text out of a narrow cell.
      const letters = Array.from(cue.text);
      let low = 0,
        high = letters.length;
      while (low < high) {
        const mid = Math.ceil((low + high) / 2);
        if (measurer.measure(padded(label(letters.slice(0, mid).join('') + '…')), style) <= width)
          low = mid;
        else high = mid - 1;
      }
      text = low ? label(letters.slice(0, low).join('') + '…') : '…';
    }
    const box: FieldAwarePiece & { [mark]: Mark } = {
      text: '\u200b',
      measureText: padded(text),
      props: [],
      style,
      start: at,
      end: at,
      projected: true,
      [mark]: {
        ...cue,
        text,
        ordinal: order,
        block: edges?.block,
        inlineComments:
          blockTags && cue.xmlDepth === undefined ? (inlineComments ??= new Map()) : undefined,
      },
    };
    noteLabel();
    (labels ??= []).push(box);
  }
  for (const cue of edges?.before ?? []) push(cue, 0);
  function anchor(node: OoxmlNode, at: number) {
    if (blockTags && (node.kind === 'commentRangeStart' || node.kind === 'commentRangeEnd')) {
      const id = settingsAttributeValue(node, 'id');
      if (id !== undefined) {
        const markers = (inlineComments ??= new Map());
        const pair = markers.get(id) ?? {};
        if (node.kind === 'commentRangeStart') pair.start = ordinal;
        else pair.end = ordinal;
        markers.set(id, pair);
      }
    }
    const type = proofType(node);
    if (settings.spelling && (type === 'spellStart' || type === 'spellEnd'))
      (spelling ??= new ProofRanges()).add(type === 'spellStart', at);
    if (settings.grammar && (type === 'gramStart' || type === 'gramEnd'))
      (grammar ??= new ProofRanges()).add(type === 'gramStart', at);
  }
  // w:customXml (CT_CustomXmlRun, §17.5.1.3). Even a hidden run
  // prevents an empty prompt. A run in nested markup does too.
  function enter(node: OoxmlNode, at: number) {
    if (!isCustomXml(node)) return;
    const { name, text } = xmlLabels(node, settings, !hasRun(node));
    if (name) push({ kind: 'start', text: name }, at);
    return (end: number) => {
      if (text) push({ kind: 'placeholder', text }, end);
      if (name) push({ kind: 'end', text: name }, end);
    };
  }
  return {
    anchor,
    enter,
    // Atomic w:fldSimple (CT_SimpleField, §17.16.19) reserves one position.
    // Editable saved results already use the ordinary inline walk.
    field(start: number) {
      return (node: OoxmlNode, hasText: boolean) => {
        const at = start + Number(hasText);
        anchor(node, at);
        const leave = enter(node, at);
        return leave && ((after: boolean) => leave(start + Number(after)));
      };
    },
    finish(end: number) {
      for (const cue of edges?.after ?? []) push(cue, end);
      // A paired start in this paragraph continues through its last character.
      // All such ranges overlap, so the first open range covers the rest.
      if (edges?.spelling?.outgoing) spelling?.add(false, end);
      if (edges?.grammar?.outgoing) grammar?.add(false, end);
      if (spelling || grammar)
        for (let i = 0; i < pieces.length; i++) {
          const piece = pieces[i]!;
          if (
            // Each w:rubyBase run can override inherited w:noProof. Defer that
            // decision to the base run's resolved style (CT_OnOff, §17.3.2.21).
            (piece.style.noProof && !piece.ruby) ||
            piece.end <= piece.start ||
            piece.breakKind ||
            piece.inlineDrawing ||
            piece.equation
          )
            continue;
          const s = spelling?.covers(piece.start);
          const g = grammar?.covers(piece.start);
          if (!s && !g) continue;
          const error: ProofError = s ? (g ? 'spelling grammar' : 'spelling') : 'grammar';
          const annotated = { ...piece, [mark]: error };
          pieces[i] = annotated;
        }
      // A complex field can buffer its result until the closing w:fldChar
      // (CT_FldChar, §17.16.18). Its offsets already advanced. Merge labels
      // by those offsets only after the buffered text has reached the output.
      if (!labels) return pieces;
      const out: FieldAwarePiece[] = [];
      let at = 0;
      for (const piece of pieces) {
        while (at < labels.length && labels[at]!.start <= piece.start) out.push(labels[at++]!);
        out.push(piece);
      }
      while (at < labels.length) out.push(labels[at++]!);
      return out;
    },
  };
}
