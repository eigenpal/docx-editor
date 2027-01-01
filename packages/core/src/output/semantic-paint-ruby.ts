import type { StyleSpanRecord } from '../layout/semantic-records.ts';
import { baselineShiftPtOf, displayText } from '../layout/run-style.ts';
import type { PaintContext } from './semantic-paint.ts';
import { applyRunFaceStyle, applyRunProofing } from './semantic-paint-run-face.ts';
import { paragraphMarkOf } from '../layout/paragraph-markup-metadata.ts';
import { setSavedProofingMark } from './screen-markup.ts';
import { mountRunText } from './semantic-paint-run-decoration.ts';
import { applyRevisionPresentation } from './semantic-paint-revisions.ts';

/** Draw w:ruby (CT_Ruby, ECMA-376 Part 1 §17.3.3.25) as a single selectable object. */
export function paintRuby(
  document: Document,
  span: StyleSpanRecord,
  ctx: PaintContext
): HTMLElement {
  const { geometry, runs } = span.ruby!;
  const host = document.createElement('ruby');
  host.className = 'layout-run docx-ruby';
  host.dataset.docxRuby = '';
  host.dataset.docxField = '';
  if (!ctx.unbound) {
    host.dataset.paragraphId = span.range.paragraphId;
    host.dataset.start = String(span.range.start);
    host.dataset.end = String(span.range.end);
  }
  host.setAttribute('contenteditable', 'false');
  const px = (value: number) => String(value * ctx.scale) + 'px';
  const css = host.style;
  css.position = 'relative';
  css.display = 'inline-block';
  css.lineHeight = '0';
  css.width = px(geometry.box.width);
  css.height = px(geometry.box.height);
  // Only absolutely positioned children. The host's bottom edge is the CSS baseline.
  css.verticalAlign = px(geometry.baseline - geometry.box.height);
  applyRevisionPresentation(host, span, ctx);
  const mark = paragraphMarkOf(span);
  const rt = document.createElement('rt');
  rt.style.display = 'contents';
  for (const run of runs) {
    const piece = document.createElement('span');
    piece.dataset.rubyRole = run.level;
    applyRunFaceStyle(piece, run.style, ctx, run.text);
    applyRunProofing(piece, run);
    // An enclosing w:proofErr (CT_ProofErr, §17.13.8.1) marks the word in
    // w:rubyBase, not w:rt (CT_RubyContent, §§17.3.3.27, 17.3.3.24).
    // Respect each base run's w:noProof (CT_OnOff, §17.3.2.21).
    if (run.level === 'base' && typeof mark === 'string' && !run.style.noProof)
      setSavedProofingMark(piece, mark);
    const style = piece.style;
    style.position = 'absolute';
    style.whiteSpace = 'pre';
    style.left = px(run.box.x + (run.rotated ? run.box.width : 0));
    style.top = px(run.box.y - (run.rotated ? 0 : baselineShiftPtOf(run.style)));
    style.lineHeight = px(run.rotated ? run.box.width : run.box.height);
    if (run.rotated) {
      style.transformOrigin = 'top left';
      style.transform = ('rotate(90deg) ' + style.transform).trim();
    }
    style.pointerEvents = 'none';
    // Paint w:u (CT_Underline, §17.3.2.40) and w:strike / w:dstrike
    // (CT_OnOff, §§17.3.2.37, 17.3.2.9) on each level.
    mountRunText(
      document,
      piece,
      displayText(run.text, run.style),
      run.style,
      ctx.scale,
      !!host.dataset.revisionKind
    );
    // Absolutely positioned children do not inherit text decoration from
    // w:ins / w:del (CT_RunTrackChange, §§17.13.5.18, 17.13.5.14).
    // Only the group owns the revision id and background.
    if (host.dataset.revisionKind) {
      if (css.backgroundColor) style.backgroundColor = 'transparent';
      if (css.color) style.color = css.color;
      if (css.fontWeight) style.fontWeight = css.fontWeight;
      if (css.fontStyle) style.fontStyle = css.fontStyle;
      if (css.textDecorationLine) {
        style.textDecorationLine = css.textDecorationLine;
        style.textDecorationStyle = css.textDecorationStyle;
        style.textDecorationColor = css.textDecorationColor;
        style.textDecorationThickness = css.textDecorationThickness;
        style.textUnderlineOffset = css.textUnderlineOffset;
      }
    }
    (run.level === 'guide' ? rt : host).append(piece);
  }
  if (rt.childNodes.length) host.append(rt);
  return host;
}
