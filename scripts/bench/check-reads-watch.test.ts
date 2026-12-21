// Real file watches for `check:reads --watch`. Each test watches a new temporary folder.
import { afterEach, expect, test } from 'bun:test';
import { closeSync, mkdirSync, mkdtempSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CheckRunner, type Exit } from './check-reads-run.ts';
import { watchInputs } from './check-reads.ts';

const temporary: string[] = [];
afterEach(() => {
  for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true });
});

function project(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), 'check-reads-watch-'));
  temporary.push(dir);
  const write = (name: string, text: string) => {
    mkdirSync(join(dir, name, '..'), { recursive: true });
    writeFileSync(join(dir, name), text);
  };
  for (const [name, text] of Object.entries(files)) write(name, text);
  return { dir, write };
}

test('ignore a redirected log but still watch another log in the same folder', async () => {
  const { dir, write } = project({ 'packages/a.ts': '', 'scripts/a.ts': '' });
  const fd = openSync(join(dir, 'writer.log'), 'w');
  let stop = () => {};
  try {
    const changed = new Promise<string[]>((resolve, reject) => {
      stop = watchInputs(dir, resolve, reject, [fd]);
    });
    writeFileSync(fd, 'output');
    write('other.log', 'input');
    expect(await changed).toEqual(['other.log']);
  } finally {
    stop();
    closeSync(fd);
  }
}, 15000);

test('a missing input directory reports an error to the shutdown handler', async () => {
  const { dir } = project({ 'packages/a.ts': '', 'scripts/a.ts': '' });
  let stop = () => {};
  try {
    const error = new Promise<Error>((resolve) => {
      const observer = watchInputs(dir, () => {}, resolve);
      stop = observer;
      observer.include(['missing/import.ts']);
    });
    expect((await error).message).toContain('Cannot watch input missing/import.ts');
  } finally {
    stop();
  }
});

for (const name of ['x', 'index']) {
  test(`watch a top-level directory that supplies a missing ${name} module`, async () => {
    const file = 'probecr/b.test.ts';
    const { dir, write } = project({
      [file]: `import '../probegen${name === 'x' ? '/x' : ''}'; import '../local/y'; import '../../outside/z';`,
      'packages/a.ts': '',
      'scripts/a.ts': '',
    });
    const changes: string[][] = [];
    let observer: ReturnType<typeof watchInputs> | undefined;
    const errors: Error[] = [];
    const checks = new CheckRunner({
      root: dir,
      files: [file],
      jobs: 1,
      launch: () => ({ done: new Promise<Exit>(() => {}), kill: () => {} }),
      report: () => {},
      observe: (inputs, tops) => observer!.include(inputs, tops),
    });
    const wait = async (path: string) => {
      for (let tries = 0; tries < 100; tries++) {
        const found = changes.find((paths) => paths.includes(path));
        if (found) return found;
        await Bun.sleep(20);
      }
      throw new Error('No watch event for ' + path);
    };
    try {
      observer = watchInputs(
        dir,
        (paths) => changes.push(paths),
        (error) => errors.push(error)
      );
      expect([...checks.graph.possibleRelativeImports(checks.inputs(file))].sort()).toEqual([
        '..',
        'local',
        'probegen',
      ]);
      checks.schedule([file]);
      mkdirSync(join(dir, 'probegen'));
      await wait('probegen');
      // The recursive watcher now reports a file inside the new directory.
      write(`probegen/${name}.ts`, 'export {};');
      expect(checks.affected(await wait(`probegen/${name}.ts`))).toEqual([file]);
      // A deleted and recreated directory gets a new watcher.
      changes.length = 0;
      rmSync(join(dir, 'probegen'), { recursive: true });
      await wait('probegen');
      changes.length = 0;
      mkdirSync(join(dir, 'probegen'));
      await wait('probegen');
      write('probegen/again.ts', '');
      await wait('probegen/again.ts');
      // A skipped directory stays unwatched.
      write('local/y.ts', '');
      await Bun.sleep(200);
      expect(changes.flat().filter((path) => path.startsWith('local'))).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      observer?.();
      checks.close();
    }
  }, 15000);
}
