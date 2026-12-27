import type { OoxmlElement, OoxmlPart } from '../package/ooxml-tree.ts';
import { namespaceBindingsAt } from '../package/wml-namespace.ts';
import {
  isMcPrefixListAttribute,
  isQNameValuedAttribute,
} from '../package/ooxml-serialize-namespaces.ts';

// A prefix in mc:Choice/@Requires can occur only in the attribute value.
// Keep its source meaning even when the target binds that prefix differently.
// ECMA-376 Part 3 §§7.2–7.6 also defines prefix lists and qualified names
// on the elements surrounding the choice.
export function bindAttributeValues(
  node: OoxmlElement,
  source: OoxmlPart | ReadonlyMap<string, string>
): OoxmlElement {
  let prefixes: Set<string> | undefined;
  for (const attribute of node.attributes) {
    const list = isMcPrefixListAttribute(attribute, node);
    if (!list && !isQNameValuedAttribute(attribute)) continue;
    for (const token of attribute.value.trim().split(/\s+/)) {
      const separator = token.indexOf(':');
      if (!list && separator < 0) continue;
      const prefix = list ? token : token.slice(0, separator);
      if (prefix) (prefixes ??= new Set()).add(prefix);
    }
  }
  if (!prefixes) return node;
  for (const binding of node.namespaceBindings) prefixes.delete(binding.prefix);
  if (!prefixes.size) return node;
  // Extraction can unwrap a table cell (w:tc, CT_Tc, ECMA-376 Part 1
  // §17.4.65) or control (w:sdt, CT_SdtBlock, §17.5.2.29). Resolve
  // against the original ancestors only for a value that names a prefix.
  // On paste the sanitizer already has the scope for this node.
  const scope = 'root' in source ? namespaceBindingsAt(source, node) : source;
  const inherited = [];
  for (const prefix of prefixes) {
    const namespaceUri = scope.get(prefix);
    if (namespaceUri !== undefined) inherited.push({ prefix, namespaceUri });
  }
  if (!inherited.length) return node;
  return { ...node, namespaceBindings: [...node.namespaceBindings, ...inherited] };
}
