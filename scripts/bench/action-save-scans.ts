// Count the element visits of a save before and after an edit inside a large table cell.
//
// A cell can hold most of a document: CT_Row, CT_Tc, and CT_Tbl,
// ECMA-376 Part 1, 17.4.78, 17.4.65, and 17.4.37. An edit in it gives the outer row a new
// identity, so a save that reuses no answer visits all of that row again. The flat lifecycle
// documents cannot show this work.
//
// The package opens with elements that count the reads of their children. One visit is a run of
// reads of the same element in one call: a loop that reads `node.children[at]` for each child is
// one visit. A read of another element ends the run. So a recursive walk that reads
// `node.children[at]` again after it returns from a child counts the parent again. In a scan, that
// also adds to `repeatVisits`. A walk that keeps `node.children` in a variable counts it once.
// Each owner call and each save step starts its own run, so two scans of one element are two
// visits. When a call returns, its caller continues the run it had. A visit belongs to
// the innermost owner that runs. An edit replaces the elements around it with ordinary ones, so
// the counts cover the elements that the edit kept. A loop that reads only the direct children of
// a replaced element therefore counts as zero. This check does not mount an editor.
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, spyOn } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import * as scans from '../../packages/core/src/store/package/block-scan-summary.ts';
import {
  readOoxmlPackage,
  writeOoxmlPackageSteps,
  type OoxmlPackage,
} from '../../packages/core/src/store/package/ooxml-package.ts';
import * as markup from '../../packages/core/src/store/package/ooxml-serialize-steps.ts';
import type {
  OoxmlElement,
  OoxmlNode,
  OoxmlPart,
} from '../../packages/core/src/store/package/ooxml-tree.ts';
import { TreePackageStore } from '../../packages/core/src/store/store/tree-package-store.ts';
import { docx } from '../../packages/core/src/editor/__tests__/paginated-surface-fixtures.ts';
import {
  SAVE_WRAPPERS,
  saveElements,
  saveLimits,
  saveRows,
  type SaveAction,
  type SaveKind,
  type SaveWork,
} from './action-report.ts';
import { recordProblem, sourceLocations } from './action-triage.ts';
import { reads } from './read-registry.ts';

const paragraph = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const row = (content: string) => `<w:tr><w:tc><w:tcPr/>${content}</w:tc></w:tr>`;
const table = (rows: string) =>
  `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>${rows}</w:tbl>`;

/** The body with one item for each text. The saved body must be this same markup. */
function bodyOf(action: SaveAction, items: readonly string[]) {
  const content =
    action === 'save after nested row edit'
      ? table(items.map((text) => row(paragraph(text))).join('')) + paragraph('End')
      : items.map(paragraph).join('');
  return table(row(content)) + paragraph('After');
}

/** Replacements for one measured save. Only the fault tests supply them. */
export interface SaveFaults {
  write?: (pkg: OoxmlPackage) => Generator<void, Uint8Array>;
  scan?: (original: typeof scans.blockScanSummary) => typeof scans.blockScanSummary;
}

/** At most this many elements lie on the path from the document to one edited text. */
const EDIT_PATH = 12;

interface Call {
  owner?: 'scan' | 'markup';
  /** The product line that called the scan. A scan inside a scan keeps the outer one. */
  caller?: () => string;
  /** The element of the current run of reads. */
  last?: readonly OoxmlNode[];
}

/** The nearest product line on the current stack, or an empty string. Read it only when needed. */
function lineHere(): () => string {
  const at = new Error();
  let line: string | undefined;
  return () => (line ??= sourceLocations([at.stack ?? ''])[0] ?? '');
}

type Tally<K> = Map<K, number>;
const add = <K>(tally: Tally<K>, key: K) => void tally.set(key, (tally.get(key) ?? 0) + 1);
const ranked = <K>(tally: Tally<K>) => [...tally].sort((a, b) => b[1] - a[1]).map(([key]) => key);
const lines = (tally: Tally<string>) => ranked(tally).filter(Boolean);

/** A generated package with counted elements, one edit, and its measured saves. */
export function openSave(action: SaveAction, size: number, counted = true) {
  let work: SaveWork | undefined;
  let step: 0 | 1 = 0;
  let call: Call = {};
  /** Each scanned element, with the caller that read it first. */
  let scanned = new Map<readonly OoxmlNode[], string>();
  let scanLines: [Tally<string>, Tally<string>] = [new Map(), new Map()];
  /** By caller, and then by the caller that read the same elements first. */
  let repeatLines: Tally<string> = new Map();
  let otherLines: Tally<string> = new Map();
  let elements = 0;

  function visit(children: readonly OoxmlNode[]) {
    if (!work || call.last === children) return;
    call.last = children;
    if (!call.owner) {
      work.other += 1;
      add(otherLines, lineHere()());
      return;
    }
    work[call.owner][step] += 1;
    if (call.owner !== 'scan') return;
    const caller = call.caller?.() ?? '';
    add(scanLines[step], caller);
    const first = scanned.get(children);
    if (first === undefined) return void scanned.set(children, caller);
    work.repeats += 1;
    add(repeatLines, caller + '\n' + first);
  }
  function countable(node: OoxmlNode): OoxmlNode {
    if (node.kind === 'textValue') return node;
    elements += 1;
    const { children: own, ...rest } = node as OoxmlElement;
    const children = Object.freeze(own.map(countable));
    return Object.freeze(
      Object.defineProperty(rest, 'children', {
        enumerable: true,
        get() {
          visit(children);
          return children;
        },
      })
    ) as unknown as OoxmlNode;
  }

  const items = Array.from({ length: size }, (_, at) => `Item ${at}`);
  const opened = readOoxmlPackage(docx(bodyOf(action, items)));
  if (!opened.ok) throw new Error(opened.reason);
  const name = opened.package.mainDocumentPart;
  const part = opened.package.parts.get(name)!;
  const main = counted ? { ...part, root: countable(part.root) as OoxmlPart['root'] } : part;
  const parts = new Map(opened.package.parts).set(name, main);
  const store = new TreePackageStore({ ...opened.package, parts }, main);

  /** Run one call with a run of reads of its own. */
  function within<T>(owner: Call['owner'], run: () => T): T {
    const outer = call;
    // The scan calls itself for nested blocks. Name the line outside of it.
    const caller = outer.owner === 'scan' ? outer.caller : lineHere();
    call = owner === 'scan' ? { owner, caller } : { owner };
    try {
      return run();
    } finally {
      call = outer;
    }
  }
  function watchOwners(fault: SaveFaults['scan']) {
    const scan = fault?.(scans.blockScanSummary) ?? scans.blockScanSummary;
    const serialize = markup.serializeOoxmlPartSteps;
    const scanSpy = spyOn(scans, 'blockScanSummary').mockImplementation((block) =>
      within('scan', () => scan(block))
    );
    const markupSpy = spyOn(markup, 'serializeOoxmlPartSteps').mockImplementation((target) => {
      // Keep the generator itself, so its steps, its result, and an early end stay the same.
      const steps = serialize(target);
      const next = steps.next.bind(steps);
      steps.next = () => within('markup', next);
      return steps;
    });
    return () => {
      scanSpy.mockRestore();
      markupSpy.mockRestore();
    };
  }
  /** Elements of the package that still count their reads. */
  function observed(node: OoxmlNode): number {
    if (node.kind === 'textValue') return 0;
    const own = Object.getOwnPropertyDescriptor(node, 'children')?.get ? 1 : 0;
    return node.children.reduce((sum, child) => sum + observed(child), own);
  }

  return {
    /** Elements in the opened document part. */
    elements,
    currentPackage: () => store.currentPackage(),
    edit(at: number, text: string) {
      const paragraphs: OoxmlElement[] = [];
      const collect = (node: OoxmlNode) => {
        if (node.kind === 'textValue') return;
        if (node.kind === 'paragraph') paragraphs.push(node);
        else node.children.forEach(collect);
      };
      collect(store.bodyStore().part.root);
      const op = {
        op: 'insertText' as const,
        paragraphId: paragraphs[at]!.id,
        offset: 0,
        text,
      };
      const result = store.transact({ kind: 'body' }, (change) => void change.apply(op));
      if (!result.ok) throw new Error(result.reason);
      items[at] = text + items[at];
    },
    undo(at: number, text: string) {
      expect(store.undo()).not.toBeNull();
      items[at] = items[at]!.slice(text.length);
    },
    redo(at: number, text: string) {
      expect(store.redo()).not.toBeNull();
      items[at] = text + items[at];
    },
    /** Save in steps, check the saved markup, and return the counts of this save only. */
    save({ write = writeOoxmlPackageSteps, scan }: SaveFaults = {}) {
      const pkg = store.currentPackage();
      // Replaced elements read as zero work. Reject them before they reach a report.
      if (counted && observed(pkg.parts.get(name)!.root) < elements - EDIT_PATH)
        throw new Error(`${action} lost its counted elements. A count of zero proves nothing.`);
      const counts: SaveWork = {
        scan: [0, 0],
        repeats: 0,
        markup: [0, 0],
        other: 0,
        scanCallers: [[], []],
        repeatCallers: [],
        otherCallers: [],
      };
      const restore = watchOwners(scan);
      let bytes: Uint8Array;
      let yields = 0;
      step = 0;
      scanned = new Map();
      scanLines = [new Map(), new Map()];
      repeatLines = new Map();
      otherLines = new Map();
      work = counts;
      try {
        const steps = write(pkg);
        for (;;) {
          const next = within(undefined, () => steps.next());
          step = 1;
          if (next.done) {
            bytes = next.value;
            break;
          }
          yields += 1;
        }
      } finally {
        work = undefined;
        restore();
      }
      counts.scanCallers = [lines(scanLines[0]), lines(scanLines[1])];
      const [repeater, first] = ranked(repeatLines)[0]?.split('\n') ?? [];
      if (repeater) counts.repeatCallers = [...new Set([repeater, first!])].filter(Boolean);
      if (counts.other > SAVE_WRAPPERS) counts.otherCallers = lines(otherLines);
      const xml = strFromU8(unzipSync(bytes)['word/document.xml']!);
      expect(xml.slice(xml.indexOf('<w:body>')), 'saved body').toBe(
        `<w:body>${bodyOf(action, items)}</w:body></w:document>`
      );
      return { bytes, yields, work: counts };
    },
  };
}

/** Fail on work above the limits of this kind of save, and on a first save that is not counted. */
export function checkSaveWork(
  action: SaveAction,
  size: number,
  work: SaveWork,
  { kind = 'changed' as SaveKind, emit = recordProblem } = {}
) {
  const label =
    kind === 'changed'
      ? action
      : kind + ' ' + (kind === 'first' ? action.replace(' after ', ' before ') : action);
  const limits = saveLimits(action, size, kind);
  const scan = work.scan[0] + work.scan[1];
  const markup = work.markup[0] + work.markup[1];
  const problems: string[] = [];
  // A first save has no answers to reuse. A probe that misses an owner sees less than this. The
  // scan starts at the paragraphs and rows, so it skips up to eight elements around them.
  const elements = saveElements(action, size);
  if (kind === 'first' && (scan < elements - 8 || markup < elements))
    problems.push(`The probe missed reads: ${scan} scans and ${markup} for ${elements} elements.`);
  for (const [read, counter, observed, limit, callers] of [
    ['store.blockScan', 'visits', scan, limits.scan, work.scanCallers.flat()],
    ['store.blockScan', 'repeatVisits', work.repeats, 0, work.repeatCallers],
    ['store.markup', 'visits', markup, limits.markup, []],
    ['store.save', 'otherVisits', work.other, SAVE_WRAPPERS, work.otherCallers],
  ] as const) {
    if (observed <= limit) continue;
    const { owner } = reads[read];
    const shown = [...new Set(callers)].slice(0, 4);
    emit({
      kind: 'limit',
      action: label,
      size,
      unit: 'paragraphs',
      read,
      owner,
      counter,
      observed,
      limit,
      callers: shown,
    });
    const between = counter === 'repeatVisits' ? ', first read by ' : ', ';
    const from = shown.length ? ' from ' + shown.join(between) : '';
    problems.push(`${read}.${counter} = ${observed} (limit ${limit})${from}. See ${owner}.`);
  }
  if (problems.length)
    throw new Error(
      [
        `Unexpected work during ${label} (${size} paragraphs, first step then later steps: ` +
          `scan ${work.scan.join(' + ')}, markup ${work.markup.join(' + ')})`,
        ...problems,
        "Reproduce with bun run check:reads -t 'cell save read limits'. See bun run bench:reads --list.",
      ].join('\n')
    );
}

/** One generated case: a first save, no edit, one edit, Undo, and Redo. */
export function verifySaveReads(action: SaveAction, size: number) {
  const { elements, edit, undo, redo, save } = openSave(action, size);
  expect(elements, 'generated elements').toBe(saveElements(action, size));
  const first = save();
  checkSaveWork(action, size, first.work, { kind: 'first' });
  const checkRepeated = (work: SaveWork) => checkSaveWork(action, size, work, { kind: 'repeated' });
  checkRepeated(save().work);
  const at = size >> 1;
  edit(at, 'New ');
  const changed = save();
  checkSaveWork(action, size, changed.work);
  checkRepeated(save().work);
  undo(at, 'New ');
  const undone = save();
  checkRepeated(undone.work);
  expect(undone.bytes).toEqual(first.bytes);
  redo(at, 'New ');
  const redone = save();
  checkRepeated(redone.work);
  expect(redone.bytes).toEqual(changed.bytes);
  const directory = process.env.ACTION_EVIDENCE_DIR;
  if (directory && process.env.ACTION_WORK === '1')
    appendFileSync(
      join(directory, 'work'),
      JSON.stringify(saveRows(action, size, changed.work)) + '\n'
    );
}
