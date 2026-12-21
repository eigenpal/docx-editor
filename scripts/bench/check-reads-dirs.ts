// The entries of the directories that hold the inputs of a run, for `check:reads`.
//
// A new, deleted or moved file can change the module that an import loads, such as
// `helper.ts` next to `helper.js`, without a change to any input. A watch event for it can
// arrive after the run ends, or never. Each run lists these directories before it starts and
// compares them when it ends. A directory changes its times whenever an entry is added,
// deleted or renamed, so an unchanged stamp proves the same entries and costs one `stat`.
import { readdirSync, statSync } from 'node:fs';
import { posix, resolve } from 'node:path';

/** File times can be this coarse on some file systems. */
const TIME_STEP_MS = 1000;

export interface Listing {
  ino: number;
  mtime: number;
  ctime: number;
  /** When the entries were read. */
  read: number;
  /** Null for a missing directory. */
  names: ReadonlySet<string> | null;
}

/** The directories whose entries can change the modules that `inputs` load. */
export function inputDirectories(inputs: Iterable<string>) {
  const dirs = new Set<string>();
  for (const path of inputs) {
    const dir = posix.dirname(path);
    dirs.add(dir);
    // `./lib` loads `lib/index.ts` until `lib.ts` appears next to the directory.
    if (/^index\.[^/]*$/.test(posix.basename(path))) dirs.add(posix.dirname(dir));
  }
  return dirs;
}

export interface DirectoryChanges {
  /** Added and deleted entries, as repository paths. */
  paths: string[];
  /** Directories whose entries changed, or whose times changed with the same entries. */
  touched: Set<string>;
}

export class Directories {
  private readonly listings = new Map<string, Listing>();
  constructor(private readonly root: string) {}

  private stat(dir: string) {
    return statSync(resolve(this.root, dir), { throwIfNoEntry: false });
  }

  /** The current listing. `fresh` reads the entries again unless the stamp proves them. */
  private list(dir: string, fresh: boolean): Listing {
    const stat = this.stat(dir);
    const known = this.listings.get(dir);
    if (!stat?.isDirectory()) {
      const missing = { ino: 0, mtime: 0, ctime: 0, read: 0, names: null };
      if (known?.names === null) return known;
      this.listings.set(dir, missing);
      return missing;
    }
    if (
      known &&
      known.ino === stat.ino &&
      known.mtime === stat.mtimeMs &&
      known.ctime === stat.ctimeMs &&
      (!fresh || known.ctime < known.read - TIME_STEP_MS)
    )
      return known;
    const read = Date.now();
    let names: Set<string> | null;
    try {
      names = new Set(readdirSync(resolve(this.root, dir)));
    } catch {
      names = null;
    }
    const listing = { ino: stat.ino, mtime: stat.mtimeMs, ctime: stat.ctimeMs, read, names };
    this.listings.set(dir, listing);
    return listing;
  }

  /** List each directory before a run. */
  snapshot(dirs: Iterable<string>) {
    const listings = new Map<string, Listing>();
    for (const dir of dirs) listings.set(dir, this.list(dir, false));
    return listings;
  }

  /** The entries that changed since `snapshot`. */
  changes(snapshot: ReadonlyMap<string, Listing>): DirectoryChanges {
    const paths: string[] = [];
    const touched = new Set<string>();
    for (const [dir, before] of snapshot) {
      const after = this.list(dir, true);
      if (after === before) continue;
      const join = (name: string) => (dir === '.' ? name : dir + '/' + name);
      if (!before.names || !after.names) {
        if (before.names !== after.names) {
          paths.push(dir);
          touched.add(dir);
        }
        continue;
      }
      if (after.ino !== before.ino || after.mtime !== before.mtime || after.ctime !== before.ctime)
        touched.add(dir);
      const count = paths.length;
      for (const name of after.names) if (!before.names.has(name)) paths.push(join(name));
      for (const name of before.names) if (!after.names.has(name)) paths.push(join(name));
      if (paths.length > count) touched.add(dir);
    }
    return { paths, touched };
  }
}
