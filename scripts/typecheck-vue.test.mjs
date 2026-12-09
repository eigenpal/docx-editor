import { expect, test } from 'bun:test';
import { touchesVue } from './typecheck-vue.mjs';

test('a change to Vue code or the dependency manifests runs the Vue type check', () => {
  for (const file of [
    'examples/vue/src/PerfHud.vue',
    'examples/shared/BrandLogo.vue',
    'packages/vue/src/editor/DocxEditorRoot.ts',
    'packages/nuxt/src/module.ts',
    'packages/pro/src/vue/index.ts',
    'examples/nuxt/nuxt.config.ts',
    'bun.lock',
    'package.json',
  ]) {
    expect(touchesVue([file])).toBe(true);
  }
});

test('a change outside Vue code skips the Vue type check', () => {
  expect(
    touchesVue([
      'packages/core/src/layout/semantic-layout.ts',
      'packages/react/src/index.ts',
      'packages/core/package.json',
      'docs/site/content/index.mdx',
    ])
  ).toBe(false);
});
