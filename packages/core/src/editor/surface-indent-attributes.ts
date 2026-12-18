/**
 * The `w:ind` attributes that state a new LEFT indent, written in the spellings the
 * paragraph already uses.
 *
 * `CT_Ind` spells the left indent twice: `w:left` and, in the direction-relative vocabulary
 * ISO 29500 kept, `w:start` (17.3.1.12) — and the type carries BOTH, so a paragraph authored
 * with one and rewritten with the other ends up stating two different indents in one element.
 * That is not a tidiness problem: nothing makes the two readers agree about which of the pair
 * governs, and this engine's own is `left ?? start`, so `<w:ind w:start="720" w:left="1440"/>`
 * is a paragraph that moved here and did not move elsewhere. Rewriting what is there keeps the
 * element saying one thing.
 */
export function leftIndentAttributes(
  authored: Readonly<Record<string, string>> | undefined,
  value: string
): Record<string, string> {
  const attributes: Record<string, string> = { ...(authored ?? {}) };
  // The character-unit twin supersedes the twips (§17.3.1.12), so the step has to clear it
  // or the paragraph does not move. BOTH spellings: `CT_Ind` declares `w:startChars` too,
  // and ISO Strict declares only that one.
  delete attributes.leftChars;
  delete attributes.startChars;
  if (authored?.start !== undefined) attributes.start = value;
  if (authored?.start === undefined || authored.left !== undefined) attributes.left = value;
  return attributes;
}

/**
 * The same rule as {@link leftIndentAttributes}, for either side, plus removal.
 *
 * `null` drops BOTH spellings, which is how "clear this back to the style" differs from
 * "set it to zero" — a zero blocks the cascade, a missing attribute lets the style through.
 */
export function writeIndentSide(
  authored: Readonly<Record<string, string>>,
  physical: 'left' | 'right',
  relative: 'start' | 'end',
  value: number | null
): Record<string, string> {
  const attributes: Record<string, string> = { ...authored };
  // The CHARACTER-unit twin goes with the measurement either way, because it SUPERSEDES it
  // (§17.3.1.12): `w:leftChars` measures the same indent in hundredths of a character, so a
  // merging write that left it in place wrote twips the file then ignored. Both spellings —
  // `w:startChars`/`w:endChars` are the direction-relative names, and the only ones ISO
  // Strict declares.
  delete attributes[`${physical}Chars`];
  delete attributes[`${relative}Chars`];
  if (value === null) {
    delete attributes[physical];
    delete attributes[relative];
    return attributes;
  }
  const text = String(value);
  // Tested against the AUTHORED set, not the copy being built, so the second branch cannot
  // observe the write the first one just made.
  const hadRelative = authored[relative] !== undefined;
  if (hadRelative) attributes[relative] = text;
  if (!hadRelative || authored[physical] !== undefined) attributes[physical] = text;
  return attributes;
}

/**
 * One SIGNED first-line offset written as the two attributes OOXML spells it with.
 *
 * BOTH are always written, the unused one as an explicit `"0"` — never dropped. `w:ind`
 * cascades attribute by attribute, so dropping the direct `w:hanging` on a paragraph whose
 * STYLE sets one leaves the style's value in the cascade; hanging then WINS (§17.3.1.12)
 * and the edit silently does nothing. `adjustIndent` writes its zero for the same reason.
 */
export function writeFirstLine(
  authored: Readonly<Record<string, string>>,
  value: number | null
): Record<string, string> {
  const attributes: Record<string, string> = { ...authored };
  // Both character-unit twins go too: either supersedes the twips beside it.
  delete attributes.firstLineChars;
  delete attributes.hangingChars;
  if (value === null) {
    delete attributes.firstLine;
    delete attributes.hanging;
    return attributes;
  }
  if (value >= 0) {
    attributes.firstLine = String(value);
    attributes.hanging = '0';
  } else {
    attributes.hanging = String(-value);
    attributes.firstLine = '0';
  }
  return attributes;
}
