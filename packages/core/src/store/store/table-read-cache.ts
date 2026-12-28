import type { TableTopologyLimits } from './table-constraints.ts';

/**
 * One validated answer per immutable owner, with explicit resource-limit identity. `read` gets
 * the answer that the same limits gave for the owner's last source, if there is one.
 */
export function createTableReadCache<Key extends object, Value>() {
  const entries = new WeakMap<Key, { source: object; limits: TableTopologyLimits; value: Value }>();
  return (
    owner: Key,
    source: object,
    limits: TableTopologyLimits,
    read: (earlier: Value | undefined) => Value
  ): Value => {
    const entry = entries.get(owner);
    const sameLimits =
      entry?.limits.maxRows === limits.maxRows &&
      entry.limits.maxColumns === limits.maxColumns &&
      entry.limits.maxTraversalNodes === limits.maxTraversalNodes;
    if (sameLimits && entry.source === source) return entry.value;
    const value = read(sameLimits ? entry.value : undefined);
    entries.set(owner, { source, limits: { ...limits }, value });
    return value;
  };
}
