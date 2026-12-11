// Plain-language causes for the codes a package read refuses with, so a caller that shows only
// an error message can tell a resource limit from invalid input.
import type { OoxmlPackageRejection } from './ooxml-package.ts';
import { MAX_XML_DEPTH } from './xml-reader.ts';
import { COMPOUND_FILE_DETAIL } from './zip.ts';

const CAUSES: Readonly<Record<OoxmlPackageRejection | 'no-main-document-tree', string>> = {
  // ZIP archive (ECMA-376 Part 2, 7.3).
  'too-many-entries': 'the package has more entries than the entry limit allows',
  'too-large': 'the package or one of its XML parts exceeds the size limit',
  'bad-name': 'a part name in the package is invalid or repeats another part name',
  'inflate-error': 'the ZIP data is invalid or corrupt',
  // XML parts.
  'dtd-forbidden': 'an XML part declares a DTD, and DTDs are not supported',
  'entity-forbidden':
    'an XML part uses an entity reference, and entity references are not supported',
  'too-deep': `XML nesting exceeds the depth limit of ${MAX_XML_DEPTH} levels`,
  'too-many-elements': 'an XML part has more elements than the element limit allows',
  'invalid-limits': 'the configured package limits are invalid',
  'parse-error': 'an XML part is not well-formed XML',
  'missing-root': 'an XML part has no root element',
  'multiple-roots': 'an XML part has more than one root element',
  'invalid-name': 'an XML part uses an invalid element or attribute name',
  'invalid-namespace': 'an XML part declares an invalid namespace',
  'undeclared-prefix': 'an XML part uses a namespace prefix that it does not declare',
  'duplicate-expanded-attribute': 'an XML element repeats an attribute',
  // Package structure (ECMA-376 Part 2).
  'no-content-types': 'the package has no content types part',
  'bad-content-types': 'the content types part of the package is invalid',
  'no-main-document': 'the package has no main document part',
  'bad-relationship-target': 'a relationship target in the package is invalid',
  'duplicate-relationship-id': 'a relationships part repeats a relationship id',
  'too-many-relationships': 'the package has more relationships than the relationship limit allows',
  'too-many-xml-parts': 'the package has more XML parts than the part limit allows',
  'not-wordprocessingml': 'the main document part is not a WordprocessingML document',
  // A compound file (CFB), not a ZIP package.
  'legacy-binary-format':
    'the file is a compound file (CFB) in a legacy binary format, such as .doc, not a ZIP package',
  'password-protected':
    'the file is a password-protected document, stored as an encrypted compound file (CFB), not a ZIP package',
  'no-main-document-tree': 'the main document part has no document body',
};

const LIMIT_CAUSES: Readonly<Record<string, string>> = {
  'zip.maxTotalBytes': 'the uncompressed package exceeds the size limit',
  'zip.maxRatio': 'the package exceeds the decompression ratio limit',
};

/**
 * Why a DOCX package was refused, in plain words, ending with the code: for example
 * `XML nesting exceeds the depth limit of 256 levels (too-deep): /word/document.xml`. Pass the
 * `reason`, `detail`, and `limit` of a refused read. The text is English and for diagnostics;
 * branch on the code.
 *
 * @public
 */
export function describeDocumentRejection(reason: string, detail?: string, limit?: string): string {
  if (reason === 'inflate-error' && detail === COMPOUND_FILE_DETAIL)
    return 'the file is a compound file (CFB), not a ZIP package: an encrypted or password-protected document, or a legacy binary document (inflate-error)';
  // A ZIP size refusal names its limit in `detail` too, for callers that pass only that.
  const named =
    limit ?? (reason === 'too-large' ? /^limit (zip\.\w+)/.exec(detail ?? '')?.[1] : undefined);
  const cause =
    (named !== undefined && Object.prototype.hasOwnProperty.call(LIMIT_CAUSES, named)
      ? LIMIT_CAUSES[named]
      : undefined) ??
    (Object.prototype.hasOwnProperty.call(CAUSES, reason)
      ? CAUSES[reason as keyof typeof CAUSES]
      : 'the package cannot be read');
  return `${cause} (${reason})${detail ? `: ${detail}` : ''}`;
}
