// Compiler options for the package declaration builds (scripts/build-declarations.mjs).
//
// Each package's tsconfig maps its sibling packages (`@docx-editor.dev/*`) to their
// sources, for `bun run typecheck`. The declaration builds drop those mappings and read
// the siblings' built `dist/*.d.ts` instead, which `build:packages` builds first: compiling
// the sibling sources again multiplied the memory of every declaration build.
//
// The siblings are exactly the ones scripts/check-built-siblings.mjs checks for a current
// build. Every other path stays: local aliases such as react's `@/*`, the package's own
// name, and packages it uses only in tests.

import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { packageName } from './lib/declaration-files.mjs';
import { siblingsOf } from './check-built-siblings.mjs';

/** @param {string | URL} configUrl the calling tsup config's `import.meta.url` */
export function declarationCompilerOptions(configUrl, extra = {}) {
  const file = join(dirname(fileURLToPath(configUrl)), 'tsconfig.json');
  const { config, error } = ts.readConfigFile(file, ts.sys.readFile);
  if (error) throw new Error(ts.flattenDiagnosticMessageText(error.messageText, '\n'));
  // The effective paths, including any that an `extends` base defines.
  const { options } = ts.parseJsonConfigFileContent(config, ts.sys, dirname(file));
  const siblings = siblingsOf(dirname(file));
  const paths = Object.fromEntries(
    Object.entries(options.paths ?? {}).filter(
      ([specifier]) => !siblings.has(packageName(specifier))
    )
  );
  // Infer component declarations against the oldest supported Vue minor. Vue 3.5
  // adds type parameters that Vue 3.3 and 3.4 cannot read. Only declaration builds
  // use this alias. Use the last 3.3 patch for its type fixes and test the packed
  // result on 3.3.0. The bundles and emitted imports still use the host's Vue.
  if ((extra.jsxImportSource ?? options.jsxImportSource) === 'vue') {
    const dom = fileURLToPath(import.meta.resolve('vue-declaration-runtime/dist/runtime-dom.d.ts'));
    const core = createRequire(dom).resolve('@vue/runtime-core/dist/runtime-core.d.ts');
    const fromCore = createRequire(core);
    paths.vue = [dom];
    // Vue's JSX types import runtime-dom directly. Resolve the whole declaration
    // graph together. For example, 3.3 expects Awaited from its own @vue/shared.
    paths['@vue/runtime-dom'] = [dom];
    paths['@vue/runtime-core'] = [core];
    paths['@vue/reactivity'] = [fromCore.resolve('@vue/reactivity/dist/reactivity.d.ts')];
    paths['@vue/shared'] = [fromCore.resolve('@vue/shared/dist/shared.d.ts')];
  }
  // `paths` targets are relative to the config that defines them, which an `extends` base
  // can move away from the package: TypeScript records that directory as `pathsBasePath`.
  return { ...extra, paths, pathsBase: options.pathsBasePath ?? dirname(file) };
}
