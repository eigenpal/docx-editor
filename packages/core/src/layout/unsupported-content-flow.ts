import type { FieldAwarePiece } from './field-pieces.ts';
import type { PendingLine } from './pending-line.ts';
import type { StyleSpanRecord, TextMeasurer } from './semantic-records.ts';
import { segmentGraphemes } from './grapheme.ts';
import type { UnsupportedContentRecord } from './unsupported-content.ts';
import { displayText } from './run-style.ts';
import { paragraphSpanMetadata } from './paragraph-span-metadata.ts';

type ComponentPiece = FieldAwarePiece & {
  readonly unsupported: UnsupportedContentRecord;
  readonly baseline?: number;
};

// Cap the number of laid lines as well as the size of the source. Never lose a suffix
// silently. A fragment that does not fit within this budget gets one omission notice.
export function componentRows(
  piece: FieldAwarePiece,
  measurer: TextMeasurer,
  available: number
): readonly ComponentPiece[] {
  const box = piece.unsupported!;
  if (box.ink === null) return [];
  if (!box.preview && !box.notice) return [piece as ComponentPiece];
  if (box.preview) {
    const rows: ComponentPiece[] = [];
    for (const paragraph of box.preview) {
      const style = { ...piece.style, ...paragraph.style };
      // w:readModeInkLockDown (CT_ReadingModeInkLockDown, §17.15.1.66).
      // An inherited size already includes the reading scale.
      if (paragraph.style.fontSizePt !== undefined && piece.style.readingScale)
        style.fontSizePt = paragraph.style.fontSizePt * piece.style.readingScale;
      const measure = (text: string) => measurer.measure(displayText(text, style), style);
      let rest = paragraph.text;
      do {
        if (rows.length >= 32) return [noticePiece(piece, measurer, available)];
        let text = rest;
        if (measure(rest) > available && rest) {
          const clusters = segmentGraphemes(rest);
          let low = 0,
            high = clusters.length;
          while (low < high) {
            const middle = Math.floor((low + high) / 2);
            if (measure(rest.slice(0, clusters[middle]!.utf16To)) <= available) low = middle + 1;
            else high = middle;
          }
          if (!low) return [noticePiece(piece, measurer, available)];
          let end = clusters[low - 1]!.utf16To;
          for (let index = low - 1; index > 0; index--) {
            const cluster = clusters[index]!;
            if (cluster.text === ' ') {
              end = cluster.utf16To;
              break;
            }
          }
          text = rest.slice(0, end);
        }
        const { height, baseline } = measurer.lineMetrics(style, text);
        rows.push({
          ...piece,
          style,
          text,
          baseline,
          unsupported: {
            ...box,
            width: measure(text),
            height,
            paragraphBreakBefore: rows.length > 0 && rest === paragraph.text,
          },
        });
        rest = rest.slice(text.length);
      } while (rest);
    }
    return rows;
  }
  return [noticePiece(piece, measurer, available)];
}

function noticePiece(
  piece: FieldAwarePiece,
  measurer: TextMeasurer,
  available: number
): ComponentPiece {
  const box = piece.unsupported!;
  const text = box.element.label;
  const { height, baseline } = measurer.lineMetrics(piece.style, text);
  return {
    ...piece,
    text,
    baseline,
    unsupported: {
      ...box,
      notice: box.notice ?? 'altChunk',
      preview: undefined,
      width: box.display === 'block' ? available : measurer.measure(text, piece.style),
      height,
    },
  };
}

/** Publish a component's reserved box without inventing model characters. */
export function appendUnsupportedContent(
  line: PendingLine,
  piece: ComponentPiece,
  paragraphId: string,
  x: number,
  atomWidth: number
): void {
  const unsupported = piece.unsupported;
  const baseline = piece.baseline ?? unsupported.height;
  const descent = Math.max(0, line.height - line.baseline, unsupported.height - baseline);
  line.baseline = Math.max(line.baseline, baseline);
  line.height = line.baseline + descent;
  line.spans.push({
    range: { paragraphId, start: piece.start, end: piece.end },
    text: unsupported.notice || unsupported.preview ? piece.text : '\uFFFC',
    props: piece.props,
    style: piece.style,
    projected: true,
    unsupported,
    box: { x: x, y: 0, width: atomWidth, height: unsupported.height },
    ...paragraphSpanMetadata(piece),
  });
  line.width += atomWidth;
  line.end = piece.end;
}

/** Publish an equation or phonetic guide on the line's baseline. The caller makes room for it first. */
export function appendInlineGroup(
  line: PendingLine,
  piece: FieldAwarePiece,
  group: NonNullable<StyleSpanRecord['equation' | 'ruby']>,
  paragraphId: string,
  x: number
): void {
  const { box, baseline } = group.geometry;
  const priorDescent = Math.max(0, line.height - line.baseline);
  line.baseline = Math.max(line.baseline, baseline);
  line.height = line.baseline + Math.max(priorDescent, Math.max(0, box.height - baseline));
  line.spans.push({
    range: { paragraphId, start: piece.start, end: piece.end },
    text: 'guideText' in group ? piece.text : '\uFFFC',
    props: piece.props,
    style: piece.style,
    box: { x, y: 0, width: box.width, height: box.height },
    projected: true,
    ...('guideText' in group
      ? { ruby: group, ...(piece.link ? { link: piece.link } : {}) }
      : { equation: group }),
    ...paragraphSpanMetadata(piece),
  });
  line.width += box.width;
  line.end = piece.end;
}

/** Publish a zero-width break span and keep its model offset on the line. */
export function appendBreakSpan(
  line: PendingLine,
  piece: FieldAwarePiece,
  paragraphId: string,
  x: number,
  height: number
): void {
  line.spans.push({
    range: { paragraphId, start: piece.start, end: piece.end },
    text: piece.text,
    props: piece.props,
    style: piece.style,
    // A break that adds no box to a sized line spans that line, for paint and the caret.
    box: { x, y: 0, width: 0, height: height > 0 ? height : line.height },
    ...(piece.link ? { link: piece.link } : {}),
    ...paragraphSpanMetadata(piece),
  });
  line.end = piece.end;
}
