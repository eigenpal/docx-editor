// The bound of the shaped-width cache (`shaped-measurer.ts`).

/**
 * How many widths one measurer keeps.
 *
 * A table with automatic layout (`w:tblLayout`, `CT_TblLayoutType`, ECMA-376 Part 1 §17.4.52)
 * is measured twice: every cell for the column widths, then every cell for its lines. A table
 * of some thousand cells holds more than 4,096 different texts, so a smaller cache dropped
 * each width before its second use and shaped the text again.
 */
export const MAX_CACHED_SHAPED_WIDTHS = 32_768;

/** The text that the kept widths hold in all, in UTF-16 code units. */
export const MAX_CACHED_WIDTH_CHARACTERS = 1_048_576;

interface KeptWidth {
  readonly cache: Map<string, number>;
  readonly text: string;
}

/**
 * Keeps the most recent widths of all styles of one measurer, by entry count and by the text
 * they hold, and drops the oldest first.
 */
export function createShapedWidthClock(
  maxEntries: number = MAX_CACHED_SHAPED_WIDTHS,
  maxCharacters: number = MAX_CACHED_WIDTH_CHARACTERS
): (cache: Map<string, number>, text: string, advance: number) => void {
  // A ring that grows to `maxEntries`. `oldest` and `count` mark the entries in use.
  const ring: (KeptWidth | undefined)[] = [];
  let oldest = 0;
  let count = 0;
  let characters = 0;
  const dropOldest = (): void => {
    const dropped = ring[oldest]!;
    dropped.cache.delete(dropped.text);
    characters -= dropped.text.length;
    ring[oldest] = undefined;
    oldest = (oldest + 1) % maxEntries;
    count -= 1;
  };
  return (cache, text, advance) => {
    // One text longer than the whole budget would drop every other width for itself.
    if (text.length > maxCharacters) return;
    while (count > 0 && (count >= maxEntries || characters + text.length > maxCharacters))
      dropOldest();
    cache.set(text, advance);
    ring[(oldest + count) % maxEntries] = { cache, text };
    count += 1;
    characters += text.length;
  };
}
