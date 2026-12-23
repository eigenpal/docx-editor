import { expect, test } from 'bun:test';
import { classicJsx } from './bun-plugin-jsx.ts';
import { vueLines, sourceMapper } from './helpers/action-location.ts';

test('compiled TSX call locations identify the actual selector, listener, and query', () => {
  const text = [
    "import {useEditorState} from './useEditorState';",
    'type Theme = {id:string};',
    '// The comment and type disappear during compilation.',
    'export function component(editor: Editor) {',
    '  const a = useEditorState(one);',
    '  const b = useEditorState(two);',
    "  editor.on('selectionChange', callback);",
    "  const x = editor.query({type: 'selectedText'});",
    '  return <div>{a}{x}{b}</div>;',
    '}',
  ].join('\n');
  const compiled = classicJsx(text).split('\n');
  const lines = vueLines(text);
  const at = (part: string) => compiled.findIndex((line) => line.includes(part)) + 1;
  expect(at('useEditorState(one)')).not.toBe(5);
  expect(lines.get(at('useEditorState(one)'))).toBe(5);
  expect(lines.get(at('useEditorState(two)'))).toBe(6);
  expect(lines.get(at('editor.on('))).toBe(7);
  expect(lines.get(at('editor.query('))).toBe(8);
});

test('missing or ambiguous locations cannot earn evidence', () => {
  const map = sourceMapper();
  expect(map('packages/vue/src/editor/DocxEditorRulers.tsx:100000')).toBeUndefined();
  expect(map('packages/vue/src/editor/../other.tsx:2')).toBeUndefined();
  expect(vueLines('useEditorState(useEditorState(first));').size).toBe(0);
  expect(vueLines('const __actionLine_2 = useEditorState(select);').size).toBe(0);
});

test('named hook calls map to their source line, and declarations stay untagged', () => {
  const text = [
    'export function useVisible() {',
    '  return useEditorState((s) => s.table != null);',
    '}',
    'export function Row() {',
    '  const visible = useVisible();',
    '  return <div>{visible}</div>;',
    '}',
  ].join('\n');
  const compiled = classicJsx(text).split('\n');
  const at = (part: string) => compiled.findIndex((line) => line.includes(part)) + 1;
  const lines = vueLines(text, ['useVisible']);
  expect(lines.get(at('= useVisible('))).toBe(5);
  expect(lines.get(at('useEditorState('))).toBe(2);
  expect(lines.has(at('function useVisible('))).toBe(false);
  expect(vueLines(text).has(at('= useVisible('))).toBe(false);
  expect(vueLines(text, ['notAHook']).size).toBe(0);
});
