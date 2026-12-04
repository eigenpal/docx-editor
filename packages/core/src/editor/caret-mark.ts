/** A collapsed selection mark at one position: the shape a commit records to restore the caret. */
export function caretMark(position: { paragraphId: string; offset: number }): {
  paragraphId: string;
  start: number;
  end: number;
} {
  return { paragraphId: position.paragraphId, start: position.offset, end: position.offset };
}
