import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const apps = [
  ['react', '/react/', ['sample.docx']],
  ['vue', '/vue/', ['sample.docx']],
  ['igloo', '/igloo/', ['sample.docx', 'sample-igloo.docx']],
  ['docx-to-markdown', '/docx-to-markdown/', ['sample.docx']],
  [
    'docx-to-pdf',
    '/docx-to-pdf/',
    ['sample.docx', 'icon0.svg', 'icon.png', 'apple-icon.png', 'robots.txt', 'sitemap.xml'],
  ],
];
const hosts = [
  ['igloo.docx-editor.dev', '/igloo/index.html'],
  ['docx-to-markdown.docx-editor.dev', '/docx-to-markdown/index.html'],
  ['docx-to-pdf.docx-editor.dev', '/docx-to-pdf/index.html'],
];

function invariant(condition, message) {
  if (!condition) throw new Error(message);
}

async function fileExists(file) {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

async function checkBuiltApp(distDirectory, base, requiredFiles) {
  invariant(base.startsWith('/') && base.endsWith('/'), `invalid app base: ${base}`);
  const distRoot = path.resolve(distDirectory);
  const html = await readFile(path.join(distRoot, 'index.html'), 'utf8');
  const references = [...html.matchAll(/\b(?:content|href|src)="(\/[^"?#]*(?:[?#][^"]*)?)"/g)].map(
    (match) => match[1]
  );

  invariant(references.length > 0, `${base} index.html has no root-relative build references`);
  for (const reference of references) {
    const pathname = new URL(reference, 'https://demo.invalid').pathname;
    invariant(pathname.startsWith(base), `${base} emitted an out-of-base reference: ${reference}`);
    if (pathname.endsWith('/')) continue;
    const target = path.resolve(distRoot, pathname.slice(base.length));
    invariant(target.startsWith(`${distRoot}${path.sep}`), `${base} reference escaped its output`);
    invariant(await fileExists(target), `${base} references a missing build file: ${reference}`);
  }

  for (const required of requiredFiles) {
    invariant(await fileExists(path.join(distRoot, required)), `${base} is missing ${required}`);
  }
}

function findRewrite(rewrites, source, destination, host) {
  return rewrites.findIndex(
    (rewrite) =>
      rewrite.source === source &&
      rewrite.destination === destination &&
      (host === undefined ||
        rewrite.has?.some((condition) => condition.type === 'host' && condition.value === host))
  );
}

// A missing hashed asset (a stale chunk from an older deploy) must 404. If a SPA
// fallback answered it with index.html, crawlers index the shell under the
// asset URL as a duplicate page, and a stale chunk import fails with a MIME
// error instead of a clean 404.
const hostFallbackSource = (directory) => `/:path((?!${directory}/assets/).*)`;
const pathFallbackSource = (directory) => `/${directory}/((?!assets/).*)`;

// Enough of Vercel's path-to-regexp syntax for the sources in vercel.json:
// literal paths, `/:path*`, and `/:name(<regex>)` / `/prefix/(<regex>)` groups.
function sourceMatches(source, pathname) {
  if (source === '/:path*') return pathname.startsWith('/');
  if (!source.includes('(')) return source === pathname;
  const pattern = source.replace(/:\w+\(/g, '(');
  return new RegExp(`^${pattern}$`).test(pathname);
}

function hostMatches(rewrite, host) {
  const conditions = rewrite.has ?? [];
  return conditions.every((condition) => condition.type !== 'host' || condition.value === host);
}

export function firstRewriteDestination(rewrites, pathname, host) {
  return rewrites.find(
    (rewrite) => sourceMatches(rewrite.source, pathname) && hostMatches(rewrite, host)
  )?.destination;
}

export function assertRoutingContract(rewrites) {
  for (const file of ['robots.txt', 'sitemap.xml']) {
    invariant(
      firstRewriteDestination(rewrites, `/${file}`, 'docx-to-pdf.docx-editor.dev') ===
        `/docx-to-pdf/${file}`,
      `The PDF host must serve /${file} before its SPA fallback`
    );
  }
  const crossAppPaths = apps.map(([directory]) => `/${directory}/deep/link`);
  for (const [host, destination] of hosts) {
    for (const pathname of ['/', '/case/deep-link', ...crossAppPaths]) {
      invariant(
        firstRewriteDestination(rewrites, pathname, host) === destination,
        `${host}${pathname} must first rewrite to ${destination}`
      );
    }
  }

  for (const [directory] of apps) {
    const pathname = `/${directory}/deep/link`;
    invariant(
      firstRewriteDestination(rewrites, pathname, 'preview.docx-editor.dev') ===
        `/${directory}/index.html`,
      `${pathname} must first rewrite to /${directory}/index.html`
    );
  }
  invariant(
    firstRewriteDestination(rewrites, '/', 'preview.docx-editor.dev') === '/react/index.html',
    'the primary deployment root must first rewrite to the React demo'
  );

  for (const [directory] of apps) {
    const pathname = `/${directory}/assets/index-stale000.js`;
    const ownHosts = hosts
      .filter(([, destination]) => destination === `/${directory}/index.html`)
      .map(([name]) => name);
    for (const host of ['preview.docx-editor.dev', ...ownHosts]) {
      const destination = firstRewriteDestination(rewrites, pathname, host);
      invariant(
        destination === undefined,
        `${host}${pathname} must 404, not rewrite to ${destination}`
      );
    }
  }
}

async function checkCombinedDeployment() {
  const deploymentRoot = path.join(repositoryRoot, 'examples/parity/dist');

  for (const [directory, base, required] of apps) {
    await checkBuiltApp(path.join(deploymentRoot, directory), base, required);
  }

  invariant(
    !(await fileExists(path.join(deploymentRoot, 'index.html'))),
    'deployment root index.html would bypass the Vercel root and host rewrites'
  );

  const config = JSON.parse(await readFile(path.join(repositoryRoot, 'vercel.json'), 'utf8'));
  const rewrites = config.rewrites ?? [];

  for (const [host, destination] of hosts) {
    const rootIndex = findRewrite(rewrites, '/', destination, host);
    const directory = destination.split('/')[1];
    const deepLinkIndex = findRewrite(rewrites, hostFallbackSource(directory), destination, host);
    invariant(rootIndex >= 0, `${host} has no root rewrite to ${destination}`);
    invariant(
      deepLinkIndex > rootIndex,
      `${host} has no ordered deep-link fallback to ${destination}`
    );
  }

  for (const [directory] of apps) {
    invariant(
      findRewrite(rewrites, pathFallbackSource(directory), `/${directory}/index.html`) >= 0,
      `/${directory}/ has no path-based SPA fallback`
    );
  }
  invariant(
    findRewrite(rewrites, '/', '/react/index.html') >= 0,
    'the primary deployment root must resolve to the React demo'
  );
  assertRoutingContract(rewrites);

  console.log(
    `✓ combined demo deployment: ${apps.length} apps, base-safe assets, fixtures, and host fallbacks`
  );
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const [mode, distDirectory, base, ...requiredFiles] = process.argv.slice(2);
  if (mode === '--app') {
    invariant(distDirectory && base, 'usage: --app <dist-directory> <base> [required-file...]');
    await checkBuiltApp(path.resolve(distDirectory), base, requiredFiles);
    console.log(`✓ demo build: ${base} references and required files resolve`);
  } else {
    invariant(mode === undefined, `unknown argument: ${mode}`);
    await checkCombinedDeployment();
  }
}
