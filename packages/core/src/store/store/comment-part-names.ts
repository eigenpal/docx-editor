// The names of the comment parts a story writes to and reads from.
//
// The Comments part is ECMA-376 Part 1, 11.3.2 (`w:comments`, `CT_Comments`, 17.13.4.6). The
// thread part (`w15:commentsEx`) is an extension outside ISO/IEC 29500. Each name comes from a
// relationship whose target declares the right content type, or else from the conventional
// name. Writers and readers use the same functions, so a write is always read back.

import { relationshipsOf, resolveContentTypeOf } from '../package/package-edit.ts';
import { resolveInternalTarget } from '../package/opc-names.ts';
import type { OoxmlPackage } from '../package/ooxml-package.ts';
import {
  commentsPartNameForStory,
  metadataPartNamesFor,
} from '../package/comment-lifecycle-scan.ts';

export const COMMENTS_PART = '/word/comments.xml';
export const COMMENTS_EXTENDED_PART = '/word/commentsExtended.xml';
export const COMMENTS_TYPE =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml';
export const COMMENTS_EXTENDED_TYPE =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.commentsExtended+xml';
export const COMMENTS_EXTENDED_TYPES = [
  COMMENTS_EXTENDED_TYPE,
  'application/vnd.ms-word.commentsExtended+xml',
] as const;
export const COMMENTS_REL =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments';
export const COMMENTS_EXTENDED_REL =
  'http://schemas.microsoft.com/office/2011/relationships/commentsExtended';
export const W15_NAMESPACE_URI = 'http://schemas.microsoft.com/office/word/2012/wordml';

/**
 * The part a relationship of `type` names, when the package agrees it is that kind of part.
 *
 * The relationship alone is not enough. `Type` is an attacker-controlled attribute in a file
 * an attacker wrote, so a crafted package can declare a comments relationship pointing at
 * `settings.xml`, `document.xml`, or any other part it wants a comment write to land in.
 * Requiring the target's declared CONTENT TYPE to be the comments type as well means a
 * redirect can only ever aim at a part that already is what it claims — and a name the
 * package does not hold yet is fine, because this write is the thing that will create it with
 * the right type.
 */
function relatedPartName(
  pkg: OoxmlPackage,
  storyPartName: string,
  relationshipType: string,
  contentType: string | readonly string[],
  conventional: string
): string {
  // The story first, then the MAIN document, because that is where producers keep the comments
  // relationship and where this lane now mints it. A story that names its own part still wins.
  const owners =
    storyPartName === pkg.mainDocumentPart
      ? [storyPartName]
      : [storyPartName, pkg.mainDocumentPart];
  for (const owner of owners) {
    for (const record of relationshipsOf(pkg, owner)) {
      if (record.type !== relationshipType) continue;
      const resolved = resolveInternalTarget(owner, record.rawTarget);
      if (!resolved.ok) continue;
      if (!pkg.parts.has(resolved.partName)) return resolved.partName;
      const actual = resolveContentTypeOf(pkg, resolved.partName);
      if (
        actual !== null &&
        (typeof contentType === 'string' ? actual === contentType : contentType.includes(actual))
      ) {
        return resolved.partName;
      }
    }
  }
  return conventional;
}

/** The comment part this story points at, or the conventional name when it has none yet. */
export function commentsPartNameFor(pkg: OoxmlPackage, storyPartName: string): string {
  const named = relatedPartName(pkg, storyPartName, COMMENTS_REL, COMMENTS_TYPE, COMMENTS_PART);
  if (named !== COMMENTS_PART) return named;
  // The conventional name is the Comments part (ECMA-376 Part 1, 11.3.2) only when the package
  // declares that content type for it, as `commentsPartNameForStory` reads it. A part of any
  // other type there is not one, so a new Comments part goes beside it under a free name.
  const held = partNamed(pkg, named);
  if (held === null) return named;
  return resolveContentTypeOf(pkg, held) === COMMENTS_TYPE
    ? held
    : freePartName(pkg, '/word/comments', '.xml');
}

export function extendedPartNameFor(pkg: OoxmlPackage, storyPartName: string): string {
  const commentsPart = commentsPartNameForStory(pkg, storyPartName);
  const existing = metadataPartNamesFor(pkg, storyPartName, commentsPart).extended;
  if (existing !== null) return existing;
  const named = relatedPartName(
    pkg,
    storyPartName,
    COMMENTS_EXTENDED_REL,
    COMMENTS_EXTENDED_TYPES,
    COMMENTS_EXTENDED_PART
  );
  // A part at the conventional name that no relationship reaches is not this story's thread
  // part. No reader follows it, so its records are stale or belong to something else, and its
  // type can be anything. A new thread part goes beside it under a free name.
  return named === COMMENTS_EXTENDED_PART && partNamed(pkg, named) !== null
    ? freePartName(pkg, '/word/commentsExtended', '.xml')
    : named;
}

/** The name under which the package holds `name`, or null. OPC part names compare without case. */
function partNamed(pkg: OoxmlPackage, name: string): string | null {
  if (pkg.parts.has(name)) return name;
  const wanted = name.toLowerCase();
  for (const existing of pkg.parts.keys()) if (existing.toLowerCase() === wanted) return existing;
  return null;
}

/** `stem` plus the first number that names no part, plus `extension`. */
function freePartName(pkg: OoxmlPackage, stem: string, extension: string): string {
  const used = new Set([...pkg.parts.keys()].map((name) => name.toLowerCase()));
  // One more candidate than there are parts always contains a free name.
  for (let n = 1; n <= used.size + 1; n += 1) {
    const candidate = `${stem}${n}${extension}`;
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
  return `${stem}${used.size + 2}${extension}`;
}
