import { RELATIONSHIPS_NAMESPACE_URI, type OoxmlAttribute } from '../package/ooxml-tree.ts';

/** An unqualified attribute, as DrawingML elements declare theirs. */
export function attr(localName: string, value: string): OoxmlAttribute {
  return { kind: 'genericExtension', namespaceUri: '', localName, value };
}

/** `attributes` with the unqualified `localName` set to `value`, or removed when undefined. */
export function setSchemaAttribute(
  attributes: readonly OoxmlAttribute[],
  localName: string,
  value: string | undefined
): OoxmlAttribute[] {
  const next = attributes.filter(
    (attribute) => !(attribute.localName === localName && attribute.namespaceUri === '')
  );
  if (value !== undefined) next.push(attr(localName, value));
  return next;
}

/** A relationship reference (`r:embed`, `r:link`, `r:id`). */
export function relAttr(
  localName: 'embed' | 'link' | 'id',
  value: string,
  prefix = 'r'
): OoxmlAttribute {
  return {
    kind: 'genericExtension',
    namespaceUri: RELATIONSHIPS_NAMESPACE_URI,
    localName,
    prefix,
    value,
  };
}

/**
 * `attributes` with the reference `localName` set to `value`, or removed when undefined. A new
 * reference keeps the prefix of a reference that is there, because a document can bind any.
 */
export function setRelationshipAttribute(
  attributes: readonly OoxmlAttribute[],
  localName: 'embed' | 'link' | 'id',
  value: string | undefined
): OoxmlAttribute[] {
  const bound = attributes.find(
    ({ namespaceUri }) => namespaceUri === RELATIONSHIPS_NAMESPACE_URI
  )?.prefix;
  const filtered = attributes.filter(
    (attribute) =>
      !(attribute.localName === localName && attribute.namespaceUri === RELATIONSHIPS_NAMESPACE_URI)
  );
  if (value !== undefined) filtered.push(relAttr(localName, value, bound));
  return filtered;
}
