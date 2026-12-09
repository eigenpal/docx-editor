#!/usr/bin/env node
// Type-check the Vue single-file components (`.vue`) with vue-tsc.
//
//   node scripts/typecheck-vue.mjs [--all] [--base REF] [--project vue|nuxt] [--build-nuxt]
//
// `bun run typecheck` uses `bun check`, which reads only TypeScript files and skips `.vue`
// files. This script checks the two projects that contain them:
//
// - `vue`: `examples/vue`, with an incremental build-info cache. A cold run takes about
//   20 seconds; a run after a small edit takes about 3 seconds.
// - `nuxt`: `examples/nuxt`. `nuxt prepare` generates its TypeScript configuration, and Nuxt
//   loads `@docx-editor.dev/nuxt` from `packages/nuxt/dist`. Without a current build the check
//   is skipped with a notice, or `--build-nuxt` builds the module first (about 25 seconds).
//
// By default a project is checked only when the change touches Vue code: a `.vue` file, the Vue
// or Nuxt adapter, the Vue examples, or the dependency manifests. The change is everything that
// differs from the merge base with main (or `--base REF`): commits, staged and unstaged edits,
// and untracked files. `--all` checks every project without looking at the change. A core change
// that breaks a `.vue` file is not a trigger; CI runs `--all` on every push to main.

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Changed paths, relative to the repository root, that can change a `.vue` type check. */
export const VUE_TRIGGERS = [
  /\.vue$/,
  /^packages\/(vue|nuxt)\//,
  /^packages\/pro\/src\/vue\//,
  /^examples\/(vue|nuxt|shared)\//,
  /^package\.json$/,
  /^bun\.lock$/,
  /^scripts\/typecheck-vue\.mjs$/,
];

/** True when one of `files` can change the result of a `.vue` type check. */
export function touchesVue(files) {
  return files.some((file) => VUE_TRIGGERS.some((pattern) => pattern.test(file)));
}

function git(args) {
  try {
    return execFileSync('git', args, {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return undefined;
  }
}

function mergeBase(base) {
  for (const ref of base ? [base] : ['origin/main', 'main']) {
    const sha = git(['merge-base', 'HEAD', ref])?.trim();
    if (sha) return sha;
  }
  return undefined;
}

/** Changed files since `base`, or undefined when no base can be found. */
function changedFiles(base) {
  const sha = mergeBase(base);
  if (!sha) return undefined;
  const tracked = git(['diff', '--name-only', sha]) ?? '';
  const untracked = git(['ls-files', '--others', '--exclude-standard']) ?? '';
  return `${tracked}\n${untracked}`.split('\n').filter(Boolean);
}

function run(command, args, cwd) {
  console.log(`$ ${[command, ...args].join(' ')}`);
  return spawnSync(command, args, { cwd, stdio: 'inherit' }).status ?? 1;
}

function newestMtime(path) {
  const stat = statSync(path);
  if (!stat.isDirectory()) return stat.mtimeMs;
  let newest = 0;
  for (const entry of readdirSync(path)) newest = Math.max(newest, newestMtime(join(path, entry)));
  return newest;
}

function checkVue() {
  const cwd = join(ROOT, 'examples/vue');
  return run(
    join(cwd, 'node_modules/.bin/vue-tsc'),
    ['--noEmit', '--incremental', '--tsBuildInfoFile', 'node_modules/.cache/vue-tsc/tsbuildinfo'],
    cwd
  );
}

function checkNuxt(buildNuxt) {
  const moduleRoot = join(ROOT, 'packages/nuxt');
  const built = join(moduleRoot, 'dist/module.mjs');
  const current =
    existsSync(built) && statSync(built).mtimeMs >= newestMtime(join(moduleRoot, 'src'));
  if (!current) {
    if (!buildNuxt) {
      console.log(
        'Skipped examples/nuxt: packages/nuxt/dist is missing or older than its sources. ' +
          "Run `bun run --filter '@docx-editor.dev/nuxt' build` to check it here."
      );
      return 0;
    }
    const status = run('bun', ['run', 'build'], moduleRoot);
    if (status !== 0) return status;
  }

  const cwd = join(ROOT, 'examples/nuxt');
  const status = run(join(cwd, 'node_modules/.bin/nuxt'), ['prepare', '--logLevel', 'silent'], cwd);
  if (status !== 0) return status;

  // The generated configuration resolves workspace packages through their export maps, which
  // point at `dist`. Map them to source, as `examples/vue` does, so no package build is needed.
  // TypeScript replaces `paths` as a whole, so the generated entries are copied in.
  const ts = createRequire(join(ROOT, 'package.json'))('typescript');
  const read = (path) => {
    const { config, error } = ts.readConfigFile(path, ts.sys.readFile);
    if (error) throw new Error(ts.flattenDiagnosticMessageText(error.messageText, '\n'));
    return config;
  };
  const absolute = (base, paths) =>
    Object.fromEntries(
      Object.entries(paths).map(([key, targets]) => [key, targets.map((t) => resolve(base, t))])
    );
  const generated = read(join(cwd, '.nuxt/tsconfig.app.json'));
  const workspace = read(join(ROOT, 'examples/vue/tsconfig.json'));
  const config = join(cwd, '.nuxt/tsconfig.typecheck.json');
  writeFileSync(
    config,
    `${JSON.stringify(
      {
        extends: './tsconfig.app.json',
        compilerOptions: {
          // The workspace sources compile without these two Nuxt defaults. With `paths` they
          // are part of this program, so the flags would report errors that are not in app code.
          noUncheckedIndexedAccess: false,
          noImplicitOverride: false,
          incremental: true,
          tsBuildInfoFile: './cache/typecheck/vue-tsc.tsbuildinfo',
          paths: {
            ...absolute(join(cwd, '.nuxt'), generated.compilerOptions?.paths ?? {}),
            ...absolute(join(ROOT, 'examples/vue'), workspace.compilerOptions.paths),
          },
        },
      },
      null,
      2
    )}\n`
  );
  return run(join(cwd, 'node_modules/.bin/vue-tsc'), ['--noEmit', '-p', config], cwd);
}

function main() {
  const args = process.argv.slice(2);
  const value = (flag) => {
    const index = args.indexOf(flag);
    return index === -1 ? undefined : args[index + 1];
  };
  const project = value('--project');
  if (project && project !== 'vue' && project !== 'nuxt') {
    console.error(`Unknown project ${project}. Use vue or nuxt.`);
    process.exit(2);
  }

  if (!args.includes('--all')) {
    const files = changedFiles(value('--base'));
    if (files && !touchesVue(files)) {
      console.log('Skipped the Vue type check: the change does not touch Vue code.');
      return 0;
    }
    if (!files) console.log('No merge base with main, so every Vue project is checked.');
  }

  // Both projects run even when the first fails, so one run reports every error.
  const vue = !project || project === 'vue' ? checkVue() : 0;
  const nuxt = !project || project === 'nuxt' ? checkNuxt(args.includes('--build-nuxt')) : 0;
  return vue || nuxt;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(main());
