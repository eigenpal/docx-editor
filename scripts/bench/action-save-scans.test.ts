// Injected faults for the cell save checks. The generated cases are in action-lifecycle.test.ts.
import { expect, test } from 'bun:test';
import * as scans from '../../packages/core/src/store/package/block-scan-summary.ts';
import {
  singlePartPackage,
  writeOoxmlPackageSteps,
  type OoxmlPackage,
} from '../../packages/core/src/store/package/ooxml-package.ts';
import { canonicalOoxmlFingerprint } from '../../packages/core/src/store/package/ooxml-serialize.ts';
import * as markup from '../../packages/core/src/store/package/ooxml-serialize-steps.ts';
import type { OoxmlElement, OoxmlNode } from '../../packages/core/src/store/package/ooxml-tree.ts';
import { withoutRowlessTables } from '../../packages/core/src/store/package/rowless-table-export.ts';
import { shapeFormatExportPackage } from '../../packages/core/src/store/package/shape-format-export.ts';
import { renderWork } from './action-report-comment.mjs';
import {
  saveRows,
  workReport,
  type SaveAction,
  type SaveKind,
  type SaveWork,
} from './action-report.ts';
import { checkSaveWork, openSave, type SaveFaults } from './action-save-scans.ts';
import { compareWork, type checkedProblem } from './action-triage.ts';

const NESTED = 'save after nested row edit';
const WIDE = 'save after wide cell edit';
const actions = [NESTED, WIDE] as const;
const SIZE = 64;
type Problem = Parameters<typeof checkedProblem>[0];
// The functions without a counter, as another module could hold them.
const { blockScanSummary } = scans;
const { serializeOoxmlPartSteps } = markup;

function afterEdit(action: SaveAction, size = SIZE) {
  const opened = openSave(action, size);
  opened.save();
  opened.edit(size >> 1, 'New ');
  return opened;
}
const changed = (action: SaveAction, faults?: SaveFaults) => afterEdit(action).save(faults).work;
function failure(action: SaveAction, work: SaveWork, kind: SaveKind = 'changed', size = SIZE) {
  const problems: Problem[] = [];
  let message = '';
  try {
    checkSaveWork(action, size, work, {
      kind,
      emit: (problem) => void problems.push(problem),
    });
  } catch (error) {
    message = (error as Error).message;
  }
  return { message, counters: problems.map(({ read, counter }) => read + '.' + counter) };
}
const report = (rows: ReturnType<typeof saveRows>) => ({
  schema: 1,
  fixture: 'generated-actions-v1',
  runtime: 'test',
  rows,
});
const mainOf = (pkg: OoxmlPackage) => pkg.parts.get(pkg.mainDocumentPart)!;
const rootOf = (pkg: OoxmlPackage) => mainOf(pkg).root;
/** The same counted element, with no cached answer. Its children keep theirs. */
const copyOf = (node: OoxmlNode) => {
  const { children, ...rest } = Object.getOwnPropertyDescriptors(node as OoxmlElement);
  return Object.defineProperties(
    {},
    {
      ...rest,
      children: { ...children, configurable: true },
    }
  ) as OoxmlElement;
};
/** The same counted elements, with no cached answer for any of them. */
function forgotten(node: OoxmlNode): OoxmlNode {
  if (node.kind === 'textValue') return node;
  return Object.defineProperty(copyOf(node), 'children', {
    get: () => node.children.map(forgotten),
  });
}
/** Elements with this name that still count their reads. */
function counted(node: OoxmlNode, name: string): OoxmlElement[] {
  if (node.kind === 'textValue') return [];
  const own = Object.getOwnPropertyDescriptor(node, 'children')?.get && node.localName === name;
  return [...(own ? [node] : []), ...node.children.flatMap((child) => counted(child, name))];
}

/** What extra reads add to the counts of one save. Each function is one save step. */
function added(prepare: (root: OoxmlNode) => (() => void)[]) {
  const plain = changed(NESTED);
  const opened = afterEdit(NESTED);
  const extra = prepare(rootOf(opened.currentPackage()));
  const { work } = opened.save({
    *write(pkg) {
      for (const read of extra) {
        read();
        yield;
      }
      return yield* writeOoxmlPackageSteps(pkg);
    },
  });
  const sum = ({ scan, markup: written }: SaveWork) => [scan[0] + scan[1], written[0] + written[1]];
  const [scan, written] = sum(work).map((value, at) => value - sum(plain)[at]!);
  return {
    scan,
    markup: written,
    other: work.other - plain.other,
    repeats: work.repeats - plain.repeats,
  };
}

test('one loop over the children of an element is one visit', () => {
  const none = { scan: 0, markup: 0, other: 0, repeats: 0 };
  expect(added(() => [])).toEqual(none);
  const looped = added((root) => {
    const row = counted(root, 'tr')[0]!;
    return [
      () => {
        for (let at = 0; at < 4; at += 1) void row.children[at];
      },
    ];
  });
  expect(looped).toEqual({ ...none, other: 1 });
  // A scan inside the loop does not split the run of the caller.
  expect(
    added((root) => {
      const row = counted(root, 'tr')[0]!;
      const leaf = counted(row, 'tcPr')[0]!;
      return [
        () => {
          for (let at = 0; at < 4; at += 1) {
            void row.children;
            if (at === 2) scans.blockScanSummary(copyOf(leaf));
          }
        },
      ];
    })
  ).toMatchObject({ scan: 1, other: 1 });
});

test('separate calls, owners, and steps never share a visit', () => {
  // w:tcPr has no children here, so each scan of it reads one element.
  const leaf = (root: OoxmlNode) => counted(root, 'tcPr')[1]!;
  const scan = (node: OoxmlNode) => scans.blockScanSummary(copyOf(node));
  const once = added((root) => {
    const node = leaf(root);
    return [() => scan(node)];
  });
  expect(once).toMatchObject({ scan: 1, markup: 0, other: 0 });
  const twice = added((root) => {
    const node = leaf(root);
    return [
      () => {
        scan(node);
        scan(node);
      },
    ];
  });
  expect(twice).toEqual({ ...once, scan: 2, repeats: once.repeats + 1 });
  const later = added((root) => {
    const node = leaf(root);
    return [() => scan(node), () => scan(node)];
  });
  expect(later).toEqual(twice);
  // The caller reads the element before and after the scan does.
  const around = added((root) => {
    const node = leaf(root);
    return [
      () => {
        void node.children;
        scan(node);
        void node.children;
      },
    ];
  });
  expect(around).toEqual({ ...once, other: 1 });
  const steps = added((root) => {
    const node = leaf(root);
    return [() => void node.children, () => void node.children];
  });
  expect(steps).toEqual({ scan: 0, markup: 0, other: 2, repeats: 0 });
});

test('a scan that the serializer calls belongs to the scan', () => {
  const work = added((root) => {
    const node = counted(root, 'tcPr')[1]!;
    const part = {
      get root() {
        scans.blockScanSummary(copyOf(node));
        throw new Error('stop');
      },
    } as unknown as Parameters<typeof serializeOoxmlPartSteps>[0];
    return [() => expect(() => markup.serializeOoxmlPartSteps(part).next()).toThrow('stop')];
  });
  expect(work).toMatchObject({ scan: 1, markup: 0, other: 0 });
});

for (const action of actions) {
  test(action + ': a repeated scan names its owner, caller, and command', () => {
    expect(failure(action, changed(action)).message).toBe('');
    const faults: SaveFaults = {
      scan: (original) => (block) => {
        original(copyOf(block));
        return original(block);
      },
    };
    const work = changed(action, faults);
    const { message, counters } = failure(action, work);
    expect(counters).toContain('store.blockScan.repeatVisits');
    expect(message).toMatch(/store\.blockScan\.repeatVisits = \d+ \(limit 0\) from packages\//);
    expect(message).toContain('store/package/block-scan-summary.ts#blockScanSummary');
    expect(message).toContain("bun run check:reads -t 'cell save read limits'");
    expect(message).not.toContain(process.cwd());
    // Without an edit, one more scan is already too much.
    const opened = openSave(action, SIZE);
    opened.save();
    expect(failure(action, opened.save().work, 'repeated').message).toBe('');
    const again = failure(action, opened.save(faults).work, 'repeated');
    expect(again.counters).toContain('store.blockScan.visits');
    expect(again.message).toMatch(/ during repeated save after .*\n.* \(limit 0\) from packages\//);
  });

  test(action + ': a scan that moves to a later step stays in the report', () => {
    const before = changed(action);
    const after = changed(action, {
      *write(pkg) {
        yield;
        return yield* writeOoxmlPackageSteps(pkg);
      },
    });
    expect(before.scan[0]).toBeGreaterThan(0);
    expect(after.scan).toEqual([0, before.scan[0]]);
    const { changes } = compareWork(
      report(saveRows(action, SIZE, after)),
      report(saveRows(action, SIZE, before))
    );
    expect(changes.map(({ row }) => [row.read, row.counter, row.phase, row.peak])).toEqual([
      ['store.blockScan', 'visits', 'later steps', before.scan[0]],
    ]);
    expect(changes[0]!.row.callers.length).toBeGreaterThan(0);
  });

  test(action + ': an edit that loses the answers fails', () => {
    // The small wide cell is within the 1,024 nodes that a scan can read.
    const size = 512;
    const kept = afterEdit(action, size).save().work;
    expect(failure(action, kept, 'changed', size).message).toBe('');
    const lost = afterEdit(action, size).save({
      scan: (original) => (block) => original(forgotten(block) as OoxmlElement),
    });
    const { message, counters } = failure(action, lost.work, 'changed', size);
    expect(counters).toContain('store.blockScan.visits');
    expect(message).toMatch(
      /store\.blockScan\.visits = \d+ \(limit (64|1024)\) from packages\/core\//
    );
    // The scan calls itself for nested blocks. That line is not a caller.
    for (const { work } of [{ work: kept }, lost])
      expect(work.scanCallers.flat().join()).not.toContain('block-scan-summary.ts');
  });

  test(action + ': extra work in the first save alone fails', () => {
    const scanTwice: SaveFaults = {
      scan: (original) => (block) => {
        original(copyOf(block));
        return original(block);
      },
    };
    const markupTwice: SaveFaults = {
      *write(pkg) {
        const part = mainOf(pkg);
        yield* markup.serializeOoxmlPartSteps({
          ...part,
          root: forgotten(part.root) as OoxmlElement,
        });
        return yield* writeOoxmlPackageSteps(pkg);
      },
    };
    for (const [faults, counter] of [
      [scanTwice, 'store.blockScan.repeatVisits'],
      [markupTwice, 'store.markup.visits'],
    ] as const) {
      const opened = openSave(action, SIZE);
      const { message, counters } = failure(action, opened.save(faults).work, 'first');
      expect(counters).toContain(counter);
      expect(message).toContain('Unexpected work during first save before ');
      // The later saves stay within their limits, so only the first one can show this.
      expect(failure(action, opened.save().work, 'repeated').message).toBe('');
    }
  });

  test(action + ': a first save that looks cheap is a lost counter', () => {
    // This scan reads the elements without their counters.
    const plain = (node: OoxmlNode): OoxmlNode =>
      node.kind === 'textValue'
        ? node
        : ({ ...node, children: node.children.map(plain) } as OoxmlNode);
    const hidden = new Map<OoxmlElement, OoxmlElement>();
    const opened = openSave(action, SIZE);
    for (const name of ['tr', 'p'])
      for (const block of counted(rootOf(opened.currentPackage()), name))
        hidden.set(block, plain(block) as OoxmlElement);
    const { work } = opened.save({
      scan: (original) => (block) => original(hidden.get(block) ?? block),
    });
    const { message, counters } = failure(action, work, 'first');
    expect(work.scan).toEqual([0, 0]);
    expect(counters).toEqual([]);
    expect(message).toContain('The probe missed reads: 0 scans');
  });

  test(action + ': a reader outside both owners is not lost', () => {
    const { message, counters } = failure(
      action,
      changed(action, {
        *write(pkg) {
          canonicalOoxmlFingerprint(rootOf(pkg));
          return yield* writeOoxmlPackageSteps(pkg);
        },
      })
    );
    expect(counters).toEqual(['store.save.otherVisits']);
    expect(message).toMatch(/from packages\/core\/src\/store\/package\/ooxml-serialize\.ts:\d+/);
    expect(message).toContain('store/package/ooxml-package.ts#writeOoxmlPackageSteps');
  });

  test(action + ': counting changes neither the steps nor the bytes, and leaves nothing', () => {
    // This size also divides the outer row when its markup is written.
    const run = () => {
      const opened = openSave(action, 256);
      const first = opened.save();
      opened.edit(3, 'New ');
      return { opened, saves: [first, opened.save()] };
    };
    const { opened, saves } = run();
    const plain = openSave(action, 256, false);
    for (const [at, { bytes, yields }] of saves.entries()) {
      if (at) plain.edit(3, 'New ');
      // This save has no counter at all.
      const steps = writeOoxmlPackageSteps(plain.currentPackage());
      let count = 0;
      let next = steps.next();
      for (; !next.done; next = steps.next()) count += 1;
      expect(yields).toBe(count);
      expect(bytes).toEqual(next.value);
    }
    expect(() =>
      opened.save({
        write: () => {
          throw new Error('stop');
        },
      })
    ).toThrow('stop');
    expect(scans.blockScanSummary).toBe(blockScanSummary);
    expect(markup.serializeOoxmlPartSteps).toBe(serializeOoxmlPartSteps);
  });
}

const ROWLESS = 'packages/core/src/store/package/rowless-table-export.ts';
const SHAPES = 'packages/core/src/store/package/shape-format-export.ts';
const site = (line = '') => line.replace(/:\d+$/, '');

test('a repeat names the caller that repeats, not the larger valid scan', () => {
  let forget = false;
  const { work } = afterEdit(WIDE).save({
    scan: (original) => (block) =>
      original(forget && block.kind === 'tableRow' ? (forgotten(block) as OoxmlElement) : block),
    *write(pkg) {
      withoutRowlessTables(pkg);
      forget = true;
      shapeFormatExportPackage(pkg);
      forget = false;
      return yield* writeOoxmlPackageSteps(pkg);
    },
  });
  // Both callers scan the row. The valid scan comes first, and no caller has more visits.
  expect(work.scanCallers[0].map(site)).toEqual([ROWLESS, SHAPES]);
  expect(work.repeatCallers.map(site)).toEqual([SHAPES, ROWLESS]);
  const { message } = failure(WIDE, work);
  expect(message).toMatch(
    /repeatVisits = \d+ \(limit 0\) from \S+shape-format-export\.ts:\d+, first read by \S+rowless-table-export\.ts:\d+\. See /
  );
  const row = saveRows(WIDE, SIZE, work).find(({ counter }) => counter === 'repeatVisits')!;
  expect(row.callers).toEqual(work.repeatCallers);
});

test('a cheap first read is named beside the scan that has to repeat it', () => {
  const opened = afterEdit(WIDE);
  const part = mainOf(opened.currentPackage());
  const children = [counted(part.root, 'p')[0]!];
  const small = singlePartPackage({ ...part, root: { ...part.root, children } as OoxmlElement });
  const { work } = opened.save({
    *write(pkg) {
      // One extra caller reads one paragraph. The row scan of the save then reads it again.
      shapeFormatExportPackage(small);
      return yield* writeOoxmlPackageSteps(pkg);
    },
  });
  expect(work.repeats).toBe(3);
  expect(work.repeatCallers.map(site)).toEqual([ROWLESS, SHAPES]);
  expect(failure(WIDE, work).counters).toEqual(['store.blockScan.repeatVisits']);
});

test('wrong markup and lost observations fail instead of reporting a count', () => {
  const opened = openSave(NESTED, SIZE);
  const stale = opened.currentPackage();
  opened.edit(1, 'New ');
  expect(() => opened.save({ write: () => writeOoxmlPackageSteps(stale) })).toThrow('saved body');
  // Each edit replaces counted elements. Too many replacements hide the work.
  for (const at of [2, 3, 4, 5]) opened.edit(at, 'New ');
  expect(() => opened.save()).toThrow('lost its counted elements');
});

// Example counts of one save after an edit. The last value has a scan that reuses no answer. In the
// nested table, that scan reads the edited row twice.
const work = (scan: number, markup: number, other: number, repeats = 0): SaveWork => ({
  scan: [scan, 0],
  repeats,
  markup: [0, markup],
  other,
  scanCallers: [['packages/core/src/store/package/rowless-table-export.ts:40'], []],
  repeatCallers: [],
  otherCallers: [],
});
// This list repeats the cases on purpose. See workReport().
const cases = [
  [NESTED, 512, work(5, 3100, 15), work(3075, 3100, 15, 1)],
  [NESTED, 1024, work(5, 6172, 15), work(6147, 6172, 15, 1)],
  [WIDE, 512, work(769, 1556, 10), work(1534, 1556, 10)],
  [WIDE, 1024, work(769, 3092, 10), work(3070, 3092, 10)],
] as const;

test('a lost answer is a new warning, and the current work is within its targets', () => {
  const now = report(cases.flatMap(([action, size, current]) => saveRows(action, size, current)));
  const lost = report(cases.flatMap(([action, size, , next]) => saveRows(action, size, next)));
  for (const { peak, limit } of now.rows) expect(peak).toBeLessThanOrEqual(limit);
  expect(compareWork(now, now).changes).toEqual([]);
  expect(compareWork(now, lost).changes).toEqual([]);
  const { changes } = compareWork(lost, now);
  for (const [action, size, current, next] of cases)
    expect(changes).toContainEqual({
      row: expect.objectContaining({
        action,
        size,
        read: 'store.blockScan',
        phase: 'first step',
        peak: next.scan[0],
      }),
      previous: current.scan[0],
    });
  const comment = renderWork(lost, now).join('\n');
  expect(comment).toContain('`store.blockScan.visits` peak 5 → 3075, target 64');
  expect(comment).toContain('`packages/core/src/store/package/rowless-table-export.ts:40`');
});

test('the report names each cell save case that did not run', () => {
  const rows = cases.flatMap(([action, size, current]) => saveRows(action, size, current));
  // The other generated actions are missing here. The cell saves are complete.
  expect(() => workReport(rows)).toThrow(/^Missing measurements: (?!.*save after)/);
  for (const [action, size] of cases) {
    const rest = rows.filter((row) => row.action !== action || row.size !== size);
    expect(() => workReport(rest)).toThrow(`["${action}",${size},1,"first step"`);
  }
  const [first] = rows;
  for (const site of ['/home/me/packages/core/src/store/a.ts:1', 'scripts/bench/a.ts:1'])
    expect(() => workReport([{ ...first!, callers: [site] }])).toThrow(
      'Invalid action measurement'
    );
});
