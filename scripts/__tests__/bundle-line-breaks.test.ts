// The server-path bundles break minified output into short lines. When an error escapes to the
// top level, Node prints the source line of the throwing frame before the stack. Without a line
// limit, the editor-api entry is one line of about 150 KB, and the console shows all of it.

import { expect, test } from 'bun:test';
import type { Options } from 'tsup';
import coreConfig from '../../packages/core/tsup.config.ts';
import editorApiConfig from '../../packages/editor-api/tsup.config.ts';

// `withDeclarations` wraps a config in a function of the CLI flags; `dts: false` skips its hooks.
type BuildOptions = Parameters<NonNullable<Options['esbuildOptions']>>[0];

const builds = (config: unknown): Options[] => {
  const resolved = typeof config === 'function' ? config({ dts: false }) : config;
  return Array.isArray(resolved) ? resolved : [resolved];
};

test.each([
  ['@docx-editor.dev/core', coreConfig],
  ['@docx-editor.dev/editor-api', editorApiConfig],
])('%s limits the length of minified lines', (_name, config) => {
  const all = builds(config);
  expect(all.length).toBeGreaterThan(0);
  for (const build of all) {
    expect(build.minify).toBe(true);
    const options: BuildOptions = {};
    build.esbuildOptions?.(options, { format: 'esm' });
    expect(options.lineLimit).toBeGreaterThan(0);
    expect(options.lineLimit).toBeLessThanOrEqual(500);
  }
});
