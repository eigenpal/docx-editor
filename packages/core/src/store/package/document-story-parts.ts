// A custom XML item can have the same root as a document. Only the main
// document and its internal header, footer and note relationships own stories.
import type { OoxmlPackage } from './ooxml-package.ts';
import { resolveInternalTarget } from './opc-names.ts';

const OFFICE_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const STORY_RELS = new Set([
  `${OFFICE_REL}/header`,
  `${OFFICE_REL}/footer`,
  `${OFFICE_REL}/footnotes`,
  `${OFFICE_REL}/endnotes`,
]);

export function documentStoryPartNames(pkg: OoxmlPackage): readonly string[] {
  const names = new Set([pkg.mainDocumentPart]);
  for (const rel of pkg.relationships.get(pkg.mainDocumentPart) ?? []) {
    if (!STORY_RELS.has(rel.type) || rel.targetMode === 'External') continue;
    const target = resolveInternalTarget(pkg.mainDocumentPart, rel.rawTarget);
    if (target.ok) names.add(target.partName);
  }
  return [...names];
}
