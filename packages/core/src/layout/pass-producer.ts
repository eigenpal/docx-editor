// Identity-stable producer strings for layout passes.
//
// Document properties and TOC link styles can change measured text without
// changing a paragraph. Keep those inputs compact in the section and break keys.

import { sha256FontBytes } from '../store/package/sha256.ts';
import { noteMarksCacheToken, type NoteMarkContext } from './note-projection.ts';
import {
  DEFAULT_REVISION_DISPLAY_MODE,
  type RevisionAuthorFilter,
  type RevisionDisplayMode,
} from './revision-projection.ts';
import { framedTokenJoin } from './framed-token.ts';
import type { BlockLayoutOptions } from './semantic-layout-options.ts';
import type { StyleCascadeTable } from './style-cascade.ts';
import { hyphenationPatternsRevision } from './hyphenation/hyphenation-languages.ts';

/**
 * A small retained LRU. Strings only — it pins a bounded set of control tokens, never their
 * trees, and keeps concurrently exported documents warm without an unbounded module cache.
 */
interface ControlProducerSlot {
  readonly base: string | undefined;
  readonly token: string;
  readonly producer: string;
}

const MAX_CONTROL_PRODUCER_SLOTS = 8;
const controlProducerSlots: ControlProducerSlot[] = [];
const controlProducerEncoder = new TextEncoder();

function controlProducerDigest(base: string | undefined, token: string): string {
  // Hash the two fields independently, which is an unambiguous framing without constructing a
  // second multi-megabyte concatenation. SHA-256 keeps paragraph keys compact while preserving
  // deterministic identity after the exact-match LRU no longer retains the original token.
  const baseDigest = sha256FontBytes(
    controlProducerEncoder.encode(base === undefined ? 'undefined' : `string:${base}`)
  );
  const tokenDigest = sha256FontBytes(controlProducerEncoder.encode(token));
  return `control-producer:v1:${baseDigest}:${tokenDigest}`;
}

/** The document producer with a projection token folded in, stable across passes. */
export function producerWithControlContext(base: string | undefined, token: string): string {
  const slotIndex = controlProducerSlots.findIndex(
    (candidate) => candidate.base === base && candidate.token === token
  );
  if (slotIndex >= 0) {
    const [slot] = controlProducerSlots.splice(slotIndex, 1);
    controlProducerSlots.push(slot);
    return slot.producer;
  }
  // A long TOC can have a large token. The producer reaches every
  // paragraph cache key (often more than once at different widths), so retain only its compact
  // collision-resistant digest there. The LRU avoids rehashing hot contexts; eviction affects
  // CPU only, never identity or incremental reuse.
  const producer = controlProducerDigest(base, token);
  controlProducerSlots.push({ base, token, producer });
  if (controlProducerSlots.length > MAX_CONTROL_PRODUCER_SLOTS) controlProducerSlots.shift();
  return producer;
}

/**
 * With `w:autoHyphenation` on (ECMA-376 Part 1, §17.15.1.10), each load of hyphenation
 * patterns can move line breaks. The producer reaches every paragraph break key and every
 * memo of a story, so the load revision in it makes each of them lay out again. 0 when the
 * document does not hyphenate, so a load moves nothing in it.
 */
function hyphenationRevisionOf(styleCascade: StyleCascadeTable | undefined): number {
  return styleCascade?.autoHyphenation === true ? hyphenationPatternsRevision() : 0;
}

/** `producer` with the hyphenation pattern revision, for a story laid out without a pass. */
export function withHyphenationProducer(
  producer: string,
  styleCascade: StyleCascadeTable | undefined
): string {
  const revision = hyphenationRevisionOf(styleCascade);
  return revision > 0 ? `${producer}|hyph:${revision}` : producer;
}

interface PassProducerEntry {
  readonly base: string | undefined;
  readonly noteMarks: NoteMarkContext | undefined;
  readonly defaultTabStopPt: number | undefined;
  readonly displayMode: RevisionDisplayMode;
  readonly authorFilter: RevisionAuthorFilter | undefined;
  readonly pageNumberFormat: string | undefined;
  readonly compatibilityMode: number | undefined;
  readonly hyphenation: number;
  readonly producer: string;
}

/**
 * Keyed weakly on the style cascade — the one heavy object among the inputs — so a closed
 * document's cascade, mark context and producer die with it instead of staying pinned in a
 * module slot, and two live editors keep separate entries. A cascade-less caller (bare
 * tests, furniture-only passes) falls back to one strings-and-marks slot, which retains no
 * document tree.
 */
const passProducersByCascade = new WeakMap<StyleCascadeTable, PassProducerEntry>();
let cascadeFreeProducerSlot: PassProducerEntry | null = null;

function passProducerEntryMatches(
  entry: PassProducerEntry | null | undefined,
  base: string | undefined,
  noteMarks: NoteMarkContext | undefined,
  defaultTabStopPt: number | undefined,
  displayMode: RevisionDisplayMode,
  authorFilter: RevisionAuthorFilter | undefined,
  pageNumberFormat: string | undefined,
  compatibilityMode: number | undefined,
  hyphenation: number
): entry is PassProducerEntry {
  return (
    entry != null &&
    entry.base === base &&
    entry.noteMarks === noteMarks &&
    entry.defaultTabStopPt === defaultTabStopPt &&
    entry.displayMode === displayMode &&
    entry.authorFilter === authorFilter &&
    entry.pageNumberFormat === pageNumberFormat &&
    entry.compatibilityMode === compatibilityMode &&
    entry.hyphenation === hyphenation
  );
}

/**
 * The per-pass producer: base plus cascade, note-mark, default-tab, display-mode and
 * page-number-format tokens.
 *
 * `pageNumberFormat` is the section's `w:pgNumType/@w:fmt` as the body flow MEASURES against
 * it, the format the body page-field context carries. Body placeholders and their finalize
 * markers depend only on the field's own switches today, so this is conservative: it keeps a
 * paragraph laid out under one format from serving a pass under another. The context governs
 * session resume; the producer is what reaches `paragraphLayoutKey`, and a cache hit returns
 * the frozen lines before the field walk runs.
 *
 * A multi-section pass derives this once per SECTION; rebuilding a content-equal
 * multi-kilobyte string per section made every downstream `===` a memcmp.
 */
function passProducerOf(
  base: string | undefined,
  styleCascade: StyleCascadeTable | undefined,
  noteMarks: NoteMarkContext | undefined,
  defaultTabStopPt: number | undefined,
  displayMode: RevisionDisplayMode,
  authorFilter?: RevisionAuthorFilter,
  pageNumberFormat?: string,
  compatibilityMode?: number
): string {
  const entry = styleCascade ? passProducersByCascade.get(styleCascade) : cascadeFreeProducerSlot;
  const hyphenation = hyphenationRevisionOf(styleCascade);
  if (
    passProducerEntryMatches(
      entry,
      base,
      noteMarks,
      defaultTabStopPt,
      displayMode,
      authorFilter,
      pageNumberFormat,
      compatibilityMode,
      hyphenation
    )
  ) {
    return entry.producer;
  }
  const producer =
    (base ?? 'unversioned-measurer') +
    (styleCascade ? `|sc:${styleCascade.cacheToken}` : '') +
    (noteMarks ? `|nm:${noteMarksCacheToken(noteMarks)}` : '') +
    (defaultTabStopPt !== undefined ? `|dts:${defaultTabStopPt}` : '') +
    (displayMode === DEFAULT_REVISION_DISPLAY_MODE ? '' : `|rev:${displayMode}`) +
    (authorFilter ? `|reviewers:${authorFilter.cacheKey}` : '') +
    (pageNumberFormat !== undefined ? `|pnf:${pageNumberFormat}` : '') +
    (compatibilityMode !== undefined ? `|compat:${compatibilityMode}` : '') +
    (hyphenation > 0 ? `|hyph:${hyphenation}` : '');
  const fresh: PassProducerEntry = {
    base,
    noteMarks,
    defaultTabStopPt,
    displayMode,
    authorFilter,
    pageNumberFormat,
    compatibilityMode,
    hyphenation,
    producer,
  };
  if (styleCascade) passProducersByCascade.set(styleCascade, fresh);
  else cascadeFreeProducerSlot = fresh;
  return producer;
}

/**
 * The producer of one pass over a section's blocks. It is in the session context, in the break
 * cache key of every paragraph, and in the prepared-block memo.
 *
 * `options.producer` defaults to a constant deliberately NAMED for the risk: fonts resolve
 * asynchronously, so a caller that swaps the measurer without changing it is served the
 * pre-font layout for the rest of the session. The style-cascade token keeps a different styles
 * part from reusing breaks measured under another inheritance table. The default-tab interval
 * moves every default-interval tab. A note mark is measured INTO the broken lines, so keying
 * only the section on it left a warm cache serving `1`-wide slots to roman marks.
 *
 * NOT THE NUMBER OF LIST ITEMS. Folding a COUNT in meant one Enter in a list re-measured every
 * paragraph in the document and rebuilt every page, while two different numbering states with
 * the same count still hashed the same. What a numbering change actually affects is each list
 * paragraph, and each one carries its own `listItem.cacheToken` in its key and in the memo.
 */
export function blockPassProducer(
  options: BlockLayoutOptions,
  styleCascade: StyleCascadeTable | undefined
): string {
  const disabledFrames = options.disabledParagraphFrameIds;
  return passProducerOf(
    disabledFrames?.size
      ? framedTokenJoin([options.producer ?? '', framedTokenJoin([...disabledFrames].sort())])
      : options.producer,
    // Include the section pitch (w:docGrid, CT_DocGrid, ECMA-376 Part 1 §17.6.5) in break keys.
    styleCascade,
    options.noteMarks,
    options.defaultTabStopPt,
    options.displayMode ?? DEFAULT_REVISION_DISPLAY_MODE,
    options.revisionAuthorFilter,
    options.bodyPageNumberFormat,
    options.compatibilityMode
  );
}
