// The list and table case credits a call site only from a stack frame that
// can come from that call. These checks cover the source rules it relies on.
import { expect, test } from 'bun:test';
import {
  locateRole,
  properTailCalls,
  tailCallers,
  watchListTable,
} from './action-list-table-case.ts';

const helper = {
  file: 'menu.tsx',
  anchor: 'export function useVisible',
  kind: 'selector' as const,
  helper: 'useVisible',
};
const sources: Record<string, string> = {
  'menu.tsx': [
    'export function useVisible() {',
    '  return useEditorState((s) => s.table != null);',
    '}',
  ].join('\n'),
  'row.tsx': ['function Row() {', '  const visible = useVisible();', '}'].join('\n'),
};
const source = (file: string) => sources[file]!;

test('a role resolves to the call after its unique anchor', () => {
  expect(locateRole(sources['menu.tsx']!, helper)).toBe(2);
  const query = { file: 'a.tsx', anchor: 'opened', kind: 'query' as const };
  expect(locateRole('const opened = 1;\nconst x = editor.query({});', query)).toBe(2);
  expect(() => locateRole('opened\nopened\neditor.query()', query)).toThrow('a.tsx:1 and a.tsx:2');
  expect(() => locateRole('opened only', query)).toThrow('No query');
});

test('a tail-called helper earns a caller line only when nothing else can call there', () => {
  expect(tailCallers(['menu.tsx', 'row.tsx'], source, helper, 2)).toEqual(['row.tsx:2']);
  sources['two.tsx'] = 'const both = useVisible() && useOther();';
  expect(() => tailCallers(['menu.tsx', 'two.tsx'], source, helper, 2)).toThrow(
    'Cannot attribute useVisible at two.tsx:1'
  );
  sources['body.tsx'] =
    'export function useVisible() {\n  const v = useEditorState(f);\n  return v;\n}';
  expect(() => tailCallers(['body.tsx'], source, { ...helper, file: 'body.tsx' }, 2)).toThrow(
    'one return'
  );
  expect(() => tailCallers(['menu.tsx'], source, helper, 2)).toThrow('No callers');
});

test('the tail call probe matches the runtime option', () => {
  expect(properTailCalls).toBe(process.env.BUN_JSC_useTailCalls !== '0');
});

test('a selector without a caller cannot pass as an inactive menu', async () => {
  const state = { useEditorState: (select: (snapshot: never) => unknown) => select({} as never) };
  const recorder = watchListTable('react', state, () => ({}));
  try {
    await expect(
      recorder.step(
        'open',
        async () => {
          state.useEditorState(() => {});
        },
        {}
      )
    ).rejects.toThrow('useEditorState from unattributed');
  } finally {
    recorder.restore();
  }
});
