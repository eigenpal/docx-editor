// Undo keeps old root objects alive. A complete index for every root would
// duplicate all the shared subtrees in the collaboration test process.
import { expect, test } from 'bun:test';
import type { OoxmlNode } from '@docx-editor.dev/core/store';
import { elements, findNode, parentOf } from './scenario-tree.ts';

function group(id: string, children: readonly OoxmlNode[]): OoxmlNode {
  return {
    id,
    kind: 'generic',
    namespaceUri: 'urn:test',
    localName: 'group',
    namespaceBindings: [],
    attributes: [],
    children,
  };
}

test('recent replicas share one index and old history entries release theirs', () => {
  let visits = 0;
  const first: OoxmlNode = { id: 'value', kind: 'textValue', value: 'first' };
  const left = group('left', [first]);
  const right = group('right', [{ ...first, value: 'second' }]);
  const root = new Proxy(group('old', [left, right]), {
    get(target, key, receiver) {
      if (key === 'children') visits += 1;
      return Reflect.get(target, key, receiver);
    },
  });
  const check = () => {
    expect(findNode(root, 'value')).toBe(first);
    expect(parentOf(root, 'value')).toBe(left);
    const ordered = elements(root, 'group');
    expect(ordered).toHaveLength(3);
    expect(ordered[0]).toBe(root);
    expect(ordered.slice(1)).toEqual([left, right]);
  };
  check();
  const indexed = visits;
  expect(indexed).toBeGreaterThan(0);
  check();
  expect(visits).toBe(indexed);

  // The replicas share one subtree. Each root still needs its own lookup maps.
  const children = Array.from({ length: 12_500 }, (_, i): OoxmlNode => ({
    kind: 'textValue',
    id: String(i),
    value: '',
  }));
  const history = Array.from({ length: 22 }, (_, i) => group('version-' + i, children));
  for (const version of history.slice(0, 10)) findNode(version, '0');
  check();
  expect(visits).toBe(indexed);

  for (const version of history.slice(10)) findNode(version, '0');
  check();
  expect(visits).toBeGreaterThan(indexed);
  expect(findNode(history[0]!, '0')).toBe(children[0]!);
});
