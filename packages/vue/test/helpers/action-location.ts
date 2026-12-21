import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { classicJsx } from '../bun-plugin-jsx.ts';

// The test loader compiles TSX before the runtime records stack locations.
// Tag a second copy, never executable code. Accept its map only if removing
// the tags gives the exact output from the ordinary test loader. `calls` adds
// hook names whose own frame a proper tail call can remove.
export function vueLines(source: string, calls: readonly string[] = []): Map<number, number> {
  const marker = '__actionLine_';
  const lines = new Map<number, number>();
  if (calls.some((name) => !/^use[A-Z]\w*$/.test(name))) return lines;
  // Skip declarations: only a call can produce a stack frame.
  const names = ['useEditorState', ...calls].join('|');
  const hooks = new RegExp('(?<!function\\s+)\\b(?:' + names + ')(?=\\s*[<(])', 'g');
  if (source.includes(marker)) return lines;
  const labeled = source
    .split('\n')
    .map((line, i) =>
      line
        .replace(hooks, (name) => marker + (i + 1) + '(' + name + ')')
        .replace(/\.(on|query)(?=\s*\()/g, '.' + marker + (i + 1) + '_$1')
    )
    .join('\n');
  const compiled = classicJsx(labeled);
  const tag = /__actionLine_(\d+)(?:\((use[A-Z]\w*)\)|_(on|query))/g;
  if (compiled.replace(tag, '$2$3') !== classicJsx(source)) return lines;
  compiled.split('\n').forEach((line, i) => {
    const matches = [...line.matchAll(tag)];
    if (matches.length === 1) lines.set(i + 1, Number(matches[0]![1]));
  });
  return lines;
}

export function sourceMapper(calls: readonly string[] = []) {
  const maps = new Map<string, Map<number, number>>();
  return (site: string) => {
    const [file, line] = site.split(':');
    if (!file?.endsWith('.tsx')) return site;
    if (!file.startsWith('packages/vue/src/editor/') || file.includes('..')) return undefined;
    if (!maps.has(file))
      maps.set(
        file,
        vueLines(readFileSync(resolve(import.meta.dir, '../../../..', file), 'utf8'), calls)
      );
    const original = maps.get(file)!.get(Number(line));
    return original ? file + ':' + original : undefined;
  };
}
