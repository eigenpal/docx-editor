import { $ } from 'bun';
import { join } from 'node:path';

const packages = ['bun', '@oven/bun-linux-x64', '@types/bun', 'bun-types'];
const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const week = 7 * 24 * 60 * 60;

// The runtime, preview binary and type packages can ship hours apart.
// Check publication times independently of any temporary install exceptions.
export async function selectVersion(current, releases, now, minimumAge, lookup = metadata) {
  if (!stable.test(current)) throw new Error('Invalid .bun-version');
  if (!Number.isSafeInteger(minimumAge)) throw new Error('Invalid minimumReleaseAge');
  const cutoff = now - Math.max(week, minimumAge) * 1000;
  const candidates = releases
    .filter(
      (r) =>
        !r.draft &&
        !r.prerelease &&
        r.tag_name.startsWith('bun-v') &&
        Date.parse(r.published_at) <= cutoff
    )
    .map((r) => r.tag_name.slice(5))
    .filter((v) => stable.test(v) && Bun.semver.order(v, current) > 0)
    .sort((a, b) => Bun.semver.order(b, a));
  if (!candidates.length) return null;

  const registry = Object.fromEntries(await Promise.all(packages.map(lookup)));
  for (const version of candidates) {
    const ready = packages.every((name) => {
      const { time, versions } = registry[name];
      return (
        versions[version] && !versions[version].deprecated && Date.parse(time[version]) <= cutoff
      );
    });
    if (ready && registry['@types/bun'].versions[version].dependencies?.['bun-types'] === version) {
      return version;
    }
  }
  return null;
}

async function metadata(name) {
  const response = await fetch('https://registry.npmjs.org/' + encodeURIComponent(name), {
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) throw new Error(`${name} registry request failed (${response.status})`);
  return [name, await response.json()];
}

const readLock = async () => Bun.JSONC.parse(await Bun.file('bun.lock').text());

export async function updateManifests(version, workspaces, root = '.') {
  if (!stable.test(version) || !workspaces['']?.devDependencies?.['@types/bun']) {
    throw new Error('Expected a stable version and a root @types/bun dependency');
  }
  for (const [dir, entry] of Object.entries(workspaces)) {
    if (!entry.devDependencies?.['@types/bun']) continue;
    const path = join(root, dir, 'package.json');
    const manifest = await Bun.file(path).json();
    manifest.devDependencies['@types/bun'] = version;
    await Bun.write(path, JSON.stringify(manifest, null, 2) + '\n');
  }
  await Bun.write(join(root, '.bun-version'), version + '\n');
}

if (import.meta.main) {
  const current = (await Bun.file('.bun-version').text()).trim();
  const { install } = Bun.TOML.parse(await Bun.file('bunfig.toml').text());
  const releases = await $`gh api "repos/oven-sh/bun/releases?per_page=100"`.json();
  const version = await selectVersion(current, releases, Date.now(), install.minimumReleaseAge);
  if (!version) {
    console.log(`No eligible Bun release after ${current}.`);
  } else {
    console.log(`Eligible Bun update: ${current} -> ${version}`);
    if (process.argv.includes('--write')) {
      await updateManifests(version, (await readLock()).workspaces);
      // Only CI on the resulting PR runs the candidate runtime.
      await $`bun install --lockfile-only --ignore-scripts`;
      const lock = await readLock();
      for (const name of ['@types/bun', 'bun-types']) {
        if (lock.packages[name]?.[0] !== `${name}@${version}`) {
          throw new Error(`Expected ${name}@${version} in bun.lock`);
        }
      }
    }
  }
}
