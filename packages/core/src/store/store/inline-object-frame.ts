import { createWalkState, walkElementsBounded } from '../package/drawing-projection-walk.ts';
import { MAX_XML_DEPTH, XML_DEFAULT_MAX_ELEMENTS } from '../package/xml-reader.ts';
import { isStandardVmlTemplate } from '../package/legacy-vml-templates.ts';
import { boundedVml } from '../package/legacy-vml-values.ts';
import { contentControlRefusal, unitOf } from './tree-package-embedded-objects.ts';
import { findNode, parentNodeOf } from '../package/ooxml-edit.ts';
import { projectLegacyVml } from '../package/legacy-vml-projection.ts';
import { legacyTemplateOf } from '../package/legacy-vml-textbox-geometry.ts';
import { attribute, children, named, off, OFFICE, VML } from '../package/legacy-vml-values.ts';
import { WML_NAMESPACE_URI, type OoxmlElement, type OoxmlPart } from '../package/ooxml-tree.ts';

// ECMA-376 Part 4 §19.2.2.18, o:lock (CT_Lock, ST_TrueFalse). The shape overrides
// its v:shapetype (CT_Shapetype, §19.1.2.20) one attribute at a time.
function lock(node: OoxmlElement | undefined, key: string): boolean | undefined {
  if (!node) return undefined;
  const values = children(node)
    .filter((c) => named(c, OFFICE, 'lock'))
    .map((c) => attribute(c, key))
    .filter((v) => v !== undefined);
  return values.length ? values.some((v) => !off(v)) : undefined;
}

// Writers can declare the standard picture template once for the whole story.
// Cache the first declaration on the immutable part root, including a missing declaration.
const sharedTemplates = new WeakMap<OoxmlElement, OoxmlElement | null>();
function sharedPictureTemplate(root: OoxmlElement) {
  if (sharedTemplates.has(root)) return sharedTemplates.get(root) ?? undefined;
  let found: OoxmlElement | undefined;
  walkElementsBounded(
    [root],
    createWalkState(),
    {
      maxDrawingDepth: MAX_XML_DEPTH,
      maxVisitedElements: XML_DEFAULT_MAX_ELEMENTS,
      maxCompatibilityBranches: 0,
    },
    (node) => {
      if (!named(node, VML, 'shapetype') || attribute(node, 'id') !== '_x0000_t75')
        return 'continue';
      if (boundedVml(node) && isStandardVmlTemplate(node)) found = node;
      return 'stop';
    }
  );
  sharedTemplates.set(root, found ?? null);
  return found;
}

// Only a direct run child can resize independently of compatibility branches.
// ECMA-376 Part 1 §17.3.3.19 w:object (CT_Object), Part 4 §14.3.2.2 w:pict
// (CT_Picture). The projection validates the preview and o:OLEObject (CT_OLEObject,
// §19.2.2.20). A control or a preview without an object keeps its original locks.
export function inlineObjectFrame(part: OoxmlPart, id: string) {
  const pict = findNode(part, id);
  if (
    !pict ||
    pict.kind === 'textValue' ||
    pict.namespaceUri !== WML_NAMESPACE_URI ||
    !['object', 'pict'].includes(pict.localName) ||
    parentNodeOf(part, id)?.kind !== 'run'
  )
    return null;
  const projection = projectLegacyVml(pict, part.name);
  if (projection?.kind !== 'inline' || !projection.legacyGraphic || projection.hidden) return null;
  const list = children(pict);
  const ole = list.find((c) => named(c, OFFICE, 'OLEObject'));
  const shape = list.find((c) => named(c, VML, 'shape'));
  if (!ole || !shape || attribute(ole, 'Type') !== 'Embed') return null;
  const template = legacyTemplateOf(pict, shape) ?? sharedPictureTemplate(part.root);
  const locked = (key: string) => lock(shape, key) ?? lock(template, key) ?? false;
  const select = locked('selection');
  // o:LockedField (ST_TrueFalseBlank, Part 4 §19.2.2.19) protects the displayed object.
  const protectedField = children(ole).some(
    (c) =>
      named(c, OFFICE, 'LockedField') &&
      !c.children.some((t) => t.kind === 'textValue' && off(t.value.trim()))
  );
  // Reuse object placement checks for w:del and w:moveFrom (CT_RunTrackChange,
  // ECMA-376 Part 1 §§17.13.5.14, 17.13.5.22), fields (w:fldChar, CT_FldChar,
  // §17.16.18), w:lock (CT_Lock, §17.5.2.23) and w:dataBinding (CT_DataBinding, §17.5.2.6).
  const locks = {
    select,
    move: true,
    resize:
      select || protectedField || !!contentControlRefusal(part, id, false) || !unitOf(part, id, ''),
    changeAspect: locked('aspectratio'),
  };
  return { pict, shape, projection, locks };
}
