import { expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { assertRoutingContract } from '../check-demo-deployment.mjs';

const config = JSON.parse(
  readFileSync(join(import.meta.dir, '..', '..', 'vercel.json'), 'utf8')
) as { rewrites: Array<Record<string, unknown>> };

test('Vercel builds use the workspace Bun version and frozen lockfile', () => {
  const root = join(import.meta.dir, '..', '..');
  const examples = join(root, 'examples');
  const deployments = readdirSync(examples)
    .map((name) => join(examples, name, 'vercel.json'))
    .filter((file) => existsSync(file));

  for (const file of [join(root, 'vercel.json'), ...deployments]) {
    const { installCommand, buildCommand } = JSON.parse(readFileSync(file, 'utf8'));
    expect(installCommand, file).toContain('sh scripts/preview-bun.sh install --frozen-lockfile');
    expect(buildCommand, file).toContain('sh scripts/preview-bun.sh run build:');
    if (deployments.includes(file)) {
      expect(buildCommand, file).toContain('sh ../../scripts/preview-bun.sh run build');
    }
  }
});

test('the current rewrite order satisfies every host and path route', () => {
  expect(() => assertRoutingContract(config.rewrites)).not.toThrow();
});

test('a generic root before host roots is rejected', () => {
  const genericRoot = config.rewrites.find(
    (rewrite) => rewrite.source === '/' && rewrite.has === undefined
  )!;
  const reordered = [genericRoot, ...config.rewrites.filter((rewrite) => rewrite !== genericRoot)];

  expect(() => assertRoutingContract(reordered)).toThrow('igloo.docx-editor.dev/');
});

test('an app fallback before host fallbacks is rejected for cross-app paths', () => {
  const reactFallback = config.rewrites.find(
    (rewrite) => rewrite.source === '/react/((?!assets/).*)'
  )!;
  const reordered = [
    reactFallback,
    ...config.rewrites.filter((rewrite) => rewrite !== reactFallback),
  ];

  expect(() => assertRoutingContract(reordered)).toThrow('igloo.docx-editor.dev/react/deep/link');
});

test('a SPA fallback that also answers missing hashed assets is rejected', () => {
  const greedy = config.rewrites.map((rewrite) =>
    rewrite.source === '/igloo/((?!assets/).*)' ? { ...rewrite, source: '/igloo/(.*)' } : rewrite
  );

  expect(() => assertRoutingContract(greedy)).toThrow(
    'preview.docx-editor.dev/igloo/assets/index-stale000.js must 404'
  );
});
