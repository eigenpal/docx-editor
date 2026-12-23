// Find registry entries that name no live owner or test. Such an entry still appears in
// reports, but nothing checks the read. An existing test does not prove that it runs the owner.
// A repeated read ID is not visible here, because the last entry replaces the first. The type
// check in `check-reads-registry.test.ts` finds it.
import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import { inspect } from 'node:util';

const REGISTRY = 'scripts/bench/read-registry.ts';
const SOURCE = 'packages/core/src/';
const repository = resolve(import.meta.dir, '../..');

/** A file or directory name that the watcher can follow, but not `.` or `..`. */
const PART = String.raw`(?!\.{1,2}/)[\w.-]+`;
/** The same forms as the `Read` type. No type check covers the registry while you edit. */
const OWNER = new RegExp(
  String.raw`^(?:store|binding|layout|output|editor)/(?:${PART}/)*[\w.-]+\.ts#[\w$]+$`
);
const TEST = new RegExp(String.raw`^(?:${PART}/)+__tests__/(?:${PART}/)*[\w.-]+\.test\.ts$`);

function matches(value: unknown, form: RegExp): value is string {
  return typeof value === 'string' && form.test(value);
}

const shown = (value: unknown) => inspect(value, { depth: 0, breakLength: Infinity });

function isFile(path: string) {
  return !!statSync(path, { throwIfNoEntry: false })?.isFile();
}

/** Tell the `check:reads` runner that this process found a test. See `check-reads-loaded.ts`. */
function found(path: string) {
  (globalThis as { checkReadsFound?: (path: string) => void }).checkReadsFound?.(path);
}

/** Say why `owner` is not an exported function, or return undefined. */
async function ownerProblem(owner: string, root: string) {
  const [file, name] = owner.split('#') as [string, string];
  const path = SOURCE + file;
  if (!isFile(resolve(root, path)))
    return `${path} does not exist. Name the file that now exports ${name}.`;
  let module: Record<string, unknown>;
  try {
    module = await import(resolve(root, path));
  } catch (error) {
    return `${path} does not load, so ${name} cannot be checked. ${error}`;
  }
  if (!(name in module))
    return `${path} has no runtime export ${name}. Export the function, or name its exported owner. A private function or a type is not enough.`;
  const type = typeof module[name];
  if (type === 'function') return undefined;
  return `${path} exports ${name} as ${type}, not as a function. Name the function that reads.`;
}

/** One line for each problem, with the read ID, the exact path and the fix. */
export async function registryProblems(
  reads: Readonly<Record<string, unknown>>,
  root = repository
) {
  const problems: string[] = [];
  const ids = new Map<string, string>();
  for (const [id, entry] of Object.entries(reads)) {
    const { owner, test } = (entry ?? {}) as { owner?: unknown; test?: unknown };
    const first = matches(owner, OWNER) ? ids.get(owner) : undefined;
    if (!matches(owner, OWNER))
      problems.push(
        `${id}: owner ${shown(owner)} is not valid. Name a source file and one export below ${SOURCE}, such as layout/file.ts#functionName.`
      );
    else if (first)
      problems.push(`${id}: ${SOURCE}${owner} already owns ${first}. Keep one entry per owner.`);
    else {
      ids.set(owner, id);
      const problem = await ownerProblem(owner, root);
      if (problem) problems.push(`${id}: ${problem}`);
    }
    if (!matches(test, TEST))
      problems.push(
        `${id}: test ${shown(test)} is not valid. Name a test file below ${SOURCE}, such as layout/__tests__/file.test.ts.`
      );
    else if (!isFile(resolve(root, SOURCE + test)))
      problems.push(
        `${id}: ${SOURCE}${test} does not exist. Restore the test, or name the test that covers the owner.`
      );
    else found(resolve(root, SOURCE + test));
  }
  return problems;
}

/** Throw one error that lists every problem in the registry. */
export async function checkRegistry(
  reads: Parameters<typeof registryProblems>[0],
  root = repository
) {
  const problems = await registryProblems(reads, root);
  if (problems.length)
    throw new Error(`Correct ${REGISTRY} or the named files.\n` + problems.join('\n'));
}
