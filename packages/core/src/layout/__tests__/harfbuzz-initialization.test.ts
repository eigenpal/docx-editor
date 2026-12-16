import { expect, test } from 'bun:test';
import {
  createHarfBuzzTextShaper,
  initializeHarfBuzz,
  isHarfBuzzInitialized,
} from '../harfbuzz-shaper.ts';

test('HarfBuzz is loaded only through explicit async initialization', async () => {
  const moduleUrl = new URL('../harfbuzz-shaper.ts', import.meta.url).href;
  const probe = Bun.spawn([
    process.execPath,
    '--eval',
    `import(${JSON.stringify(moduleUrl)}).then((m) => process.stdout.write(String(m.isHarfBuzzInitialized())))`,
  ]);
  expect(await new Response(probe.stdout).text()).toBe('false');
  expect(await probe.exited).toBe(0);

  if (!isHarfBuzzInitialized()) {
    expect(() => createHarfBuzzTextShaper()).toThrow(/notInitialized/);
  }

  await initializeHarfBuzz();

  expect(isHarfBuzzInitialized()).toBe(true);
  expect(createHarfBuzzTextShaper()).toBeDefined();
});

test('a missing shaper script identifies the script and omits the signed URL parameters', async () => {
  // Isolate the failed import from the process-wide runtime used by other tests.
  const shaper = new URL('../harfbuzz-text-shaper.ts', import.meta.url).href;
  const entry = new URL('../harfbuzz-shaper.ts', import.meta.url).href;
  const probe = Bun.spawn([
    process.execPath,
    '--eval',
    `import { mock } from 'bun:test';
      await import(${JSON.stringify(import.meta.resolve('harfbuzzjs'))});
      mock.module(${JSON.stringify(shaper)}, () => {
        throw new Error('Failed to fetch https://app.example/shaper.js?key=private-value');
      });
      const runtime = await import(${JSON.stringify(entry)});
      try {
        await runtime.initializeHarfBuzz();
        process.exitCode = 1;
      } catch (error) {
        process.stdout.write(JSON.stringify([error.code, error.diagnostic, runtime.isHarfBuzzInitialized()]));
      }`,
  ]);
  const output = await new Response(probe.stdout).text();
  expect(await probe.exited).toBe(0);
  const [code, diagnostic, initialized] = JSON.parse(output);
  expect(initialized).toBe(false);
  expect(code).toBe('notInitialized');
  expect(diagnostic).toContain('text shaper JavaScript');
  expect(diagnostic).toContain('shaper.js');
  expect(diagnostic).not.toContain('private-value');
  expect(diagnostic).not.toContain('setHarfBuzzWasmUrl');
});
