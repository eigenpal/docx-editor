// Find reuse across several edits between two refreshes.
//
// The Find panel refreshes after typing pauses, so one refresh can follow several
// keystrokes in one w:p (CT_P, ECMA-376 Part 1 §17.3.1.22). Each case compares the
// session's answer with a complete recomputation over the current part. The bodies mix
// w:t (CT_Text, §17.3.3.31), tracked w:ins (CT_RunTrackChange, §17.13.5.18) and w:del
// (CT_RunTrackChange, §17.13.5.14), table cells w:tc (CT_Tc, §17.4.65) and block
// controls w:sdt (CT_SdtBlock, §17.5.2.29).

import { describe, expect, spyOn, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import type { OoxmlPackage, TreeModelChange } from '@docx-editor.dev/core/store';
import { openTreeSession, type TreeDocxSession } from '../index.ts';
import { collectTextMatches, type DocumentSearchOptions } from '../document-search.ts';
import * as incremental from '../incremental-search.ts';
import * as search from '../document-search.ts';
import * as frames from '../document-search-frames.ts';
import * as runs from '../search-edit-run.ts';
import { extendSearchEditRun } from '../search-edit-run.ts';
import { bodyStoryRoot, storyParagraphs } from '../../store/package/story-blocks.ts';
import { withFieldResultsMode } from '../../store/package/field-result-mode.ts';
import { paragraphModelTextOf } from '../../store/store/paragraph-model-text.ts';
import type { OoxmlParagraphNode } from '../../store/package/ooxml-tree.ts';
import { DEPENDENCY_KEY_IDS } from '../../store/registry/frozen-ids.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

function docx(body: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
        '</Relationships>'
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}<w:sectPr/></w:body></w:document>`
    ),
  });
}

function open(bytes: Uint8Array): TreeDocxSession {
  const result = openTreeSession(bytes);
  if (!result.ok) throw new Error(`${result.reason}: ${result.detail ?? ''}`);
  return result.session;
}

const plain = (value: string) => `<w:r><w:t xml:space="preserve">${value}</w:t></w:r>`;
const para = (value: string) => `<w:p>${plain(value)}</w:p>`;
const insert = (session: TreeDocxSession, paragraphId: string, offset = 0, text = 'x') =>
  expect(session.applyTreeOps([{ op: 'insertText', paragraphId, offset, text }]).committed).toBe(
    true
  );

function paragraphs(session: TreeDocxSession): OoxmlParagraphNode[] {
  const root = bodyStoryRoot(session.part());
  if (!root) throw new Error('body missing');
  return storyParagraphs(root).filter(
    (node): node is OoxmlParagraphNode => node.kind === 'paragraph'
  );
}

function fresh(session: TreeDocxSession, query: string, options: DocumentSearchOptions = {}) {
  return collectTextMatches(session.part(), query, options);
}

/** Count complete story walks and scanned paragraph positions while `body` runs. */
function reads<T>(body: () => T): { value: T; walks: number; visits: number[] } {
  const walks = spyOn(frames, 'searchStoryParagraphs');
  const scans = spyOn(search, 'scanSearchParagraph');
  try {
    const value = body();
    return {
      value,
      walks: walks.mock.calls.length,
      visits: scans.mock.calls.map((call) => call[1]),
    };
  } finally {
    walks.mockRestore();
    scans.mockRestore();
  }
}

/** Two replicas. The first install between them replaces the whole package. */
function pair(bytes: Uint8Array): [TreeDocxSession, TreeDocxSession] {
  const a = open(bytes);
  const b = open(bytes);
  insert(b, b.paragraphIds().at(-1)!, 0, ' ');
  sync(b, a, -1);
  return [a, b];
}

function sync(from: TreeDocxSession, to: TreeDocxSession, operation: number) {
  to.collaborationPort('doc').applyRemotePackage(from.currentPackage(), {
    origin: 'remote',
    actorId: 'peer',
    operationId: `op-${operation}`,
  });
}

describe('extendSearchEditRun', () => {
  const pkg = {} as OoxmlPackage;
  const later = {} as OoxmlPackage;
  const edit = (over: Partial<TreeModelChange> = {}): TreeModelChange => ({
    change: 'model-change',
    fromRevision: 7,
    toRevision: 8,
    commitId: 'c',
    origin: 'test',
    dirty: ['p1'],
    created: [],
    deleted: [],
    splitJoin: [],
    dependencyKeys: [DEPENDENCY_KEY_IDS.story],
    impact: 'text-local',
    story: { kind: 'body', partName: '/word/document.xml' },
    ...over,
  });

  test('a scoped match cannot be carried as a body paragraph', () => {
    const session = open(docx(para('key') + para('tail')));
    const body = bodyStoryRoot(session.part());
    if (!body || body.kind === 'textValue') throw new Error('No body');
    const [first, second] = paragraphs(session);
    const result = session.findText('key');
    const scoped = { ...result.matches[0]!, scope: { kind: 'headerFooter' as const, rId: 'rId1' } };
    const prior = {
      key: 'key',
      revision: 7,
      slots: new Map([
        [first!.id, 0],
        [second!.id, 1],
      ]),
      plain: 2,
      direct: 2,
      partial: false,
      childCount: body.children.length,
      result: { ...result, matches: [scoped] },
    };
    expect(
      incremental.updateBodySearch(
        prior,
        edit({ dirty: [second!.id] }),
        8,
        body,
        'key',
        {},
        session.part().root
      )
    ).toBeUndefined();
  });

  test('folds contiguous edits of one paragraph into package revisions', () => {
    // Package revision 3 was searched. The body story is at revision 7.
    let run = extendSearchEditRun(undefined, edit(), 3, 4, pkg);
    run = extendSearchEditRun(run, edit({ fromRevision: 8, toRevision: 9 }), 3, 5, pkg);
    run = extendSearchEditRun(run, edit({ fromRevision: 9, toRevision: 10 }), 3, 6, later);
    expect(run?.change).toMatchObject({ fromRevision: 3, toRevision: 6, dirty: ['p1'] });
    expect(run?.storyRevision).toBe(10);
    expect(run?.pkg).toBe(later);
  });

  test('ends the run on each change that it cannot prove safe', () => {
    const started = extendSearchEditRun(undefined, edit(), 3, 4, pkg);
    const next = { fromRevision: 8, toRevision: 9 };
    const faults: [string, TreeModelChange, number][] = [
      ['another paragraph', edit({ ...next, dirty: ['p2'] }), 5],
      ['two paragraphs', edit({ ...next, dirty: ['p1', 'p2'] }), 5],
      ['a package write without a body change', edit(next), 6],
      ['an unpublished story write', edit({ fromRevision: 9, toRevision: 10 }), 5],
      ['a split', edit({ ...next, splitJoin: [{ split: { from: 'p1', tail: 'p3' } }] }), 5],
      ['a created node', edit({ ...next, created: ['r9'] }), 5],
      ['a deleted node', edit({ ...next, deleted: ['r1'] }), 5],
      ['a paragraph property', edit({ ...next, impact: 'paragraph-local' }), 5],
      ['a style dependency', edit({ ...next, dependencyKeys: ['styles'] }), 5],
      [
        'a header story',
        edit({ ...next, story: { kind: 'headerFooter', partName: '/word/header1.xml', rId: 'r' } }),
        5,
      ],
    ];
    expect(started).toBeDefined();
    for (const [label, change, revision] of faults) {
      expect(extendSearchEditRun(started, change, 3, revision, pkg), label).toBeUndefined();
    }
    // Without a run, only the first change after the search can start one.
    expect(extendSearchEditRun(undefined, edit(next), 3, 5, pkg)).toBeUndefined();
  });
});

describe('Find after a burst of edits', () => {
  // w:p (CT_P, §17.3.1.22) positions near the end stay the same distance apart as the
  // unrelated prefix grows, so the visits do not depend on the document size.
  for (const size of [16, 512]) {
    for (const capped of [false, true]) {
      test(`reads one paragraph after five keystrokes in ${size} paragraphs (capped=${capped})`, () => {
        const changed = size - 8;
        const body = Array.from({ length: size }, (_, i) =>
          para(
            i === size - 4 ? 'needle needle' : i === changed || i === size - 1 ? 'needle' : 'other'
          )
        ).join('');
        const options = capped ? { limit: 2 } : {};
        const burst = open(docx(body));
        const single = open(docx(body));
        const id = burst.paragraphIds()[changed]!;
        burst.findText('needle', options);
        single.findText('needle', options);
        const typed = reads(() => {
          for (let key = 0; key < 5; key++) insert(burst, id, 0);
          return burst.findText('needle', options);
        });
        // One edit with the same final text is the reference for the visits.
        const pasted = reads(() => {
          insert(single, id, 0, 'xxxxx');
          return single.findText('needle', options);
        });
        expect(typed.value).toEqual(fresh(burst, 'needle', options));
        expect(typed.value).toEqual(pasted.value);
        expect(typed.walks, 'binding.search: a burst must not walk the story').toBe(0);
        expect(typed.visits, 'binding.search: a burst reads what one edit reads').toEqual(
          pasted.visits
        );
        expect(typed.visits[0]).toBe(changed);
        expect(typed.visits.length).toBeLessThanOrEqual(capped ? 5 : 1);
      });
    }
  }

  test('does no run work when no query is active', () => {
    const session = open(docx(Array.from({ length: 8 }, () => para('needle')).join('')));
    const id = session.paragraphIds()[3]!;
    const extend = spyOn(runs, 'extendSearchEditRun');
    try {
      for (let key = 0; key < 4; key++) insert(session, id);
      expect(extend).toHaveBeenCalledTimes(0);
      session.findText('needle');
      insert(session, id);
      expect(extend).toHaveBeenCalledTimes(1);
    } finally {
      extend.mockRestore();
    }
  });

  // Each fault falls between keystrokes in paragraph 3. The search must read the whole
  // story once and agree with a complete recomputation.
  const faults: [string, (a: TreeDocxSession, b: TreeDocxSession) => void][] = [
    ['an edit of another paragraph', (a) => insert(a, a.paragraphIds()[6]!)],
    [
      'a split',
      (a) =>
        a.applyTreeOps([{ op: 'splitParagraph', paragraphId: a.paragraphIds()[1]!, offset: 2 }]),
    ],
    [
      'a join',
      (a) =>
        a.applyTreeOps([
          { op: 'joinParagraphs', firstId: a.paragraphIds()[6]!, secondId: a.paragraphIds()[7]! },
        ]),
    ],
    [
      'a remote edit of another paragraph',
      (a, b) => {
        insert(b, b.paragraphIds()[6]!, 0, 'needle ');
        sync(b, a, 1);
      },
    ],
    [
      'a property change',
      (a) =>
        a.applyTreeOps([
          {
            op: 'setRunProperties',
            paragraphId: a.paragraphIds()[6]!,
            start: 0,
            end: 2,
            properties: [{ localName: 'b' }],
          },
        ]),
    ],
  ];
  for (const [label, fault] of faults) {
    test(`reads the whole story after ${label} within the burst`, () => {
      const [a, b] = pair(docx(Array.from({ length: 10 }, (_, i) => para(`needle ${i}`)).join('')));
      const id = a.paragraphIds()[3]!;
      a.findText('needle');
      const result = reads(() => {
        insert(a, id);
        fault(a, b);
        insert(a, id);
        insert(a, id);
        return a.findText('needle');
      });
      expect(result.value).toEqual(fresh(a, 'needle'));
      expect(result.walks).toBe(1);
      // The run starts again after the full read.
      const next = reads(() => {
        insert(a, id);
        insert(a, id);
        return a.findText('needle');
      });
      expect(next.value).toEqual(fresh(a, 'needle'));
      expect(next.walks).toBe(0);
    });
  }

  test('reuses after a remote burst in one paragraph and agrees after Undo and Redo', () => {
    const [a, b] = pair(docx(Array.from({ length: 12 }, (_, i) => para(`needle ${i}`)).join('')));
    const id = a.paragraphIds()[4]!;
    a.findText('needle');
    const remote = reads(() => {
      for (let key = 0; key < 3; key++) {
        insert(b, id, 0, 'needle ');
        sync(b, a, key);
      }
      return a.findText('needle');
    });
    expect(remote.value).toEqual(fresh(a, 'needle'));
    expect(remote.value.matches).toHaveLength(15);
    expect(remote.walks).toBe(0);
    for (let key = 0; key < 3; key++) insert(a, id, 3);
    expect(a.findText('needle')).toEqual(fresh(a, 'needle'));
    a.undo();
    a.undo();
    expect(a.findText('needle')).toEqual(fresh(a, 'needle'));
    a.redo();
    insert(a, id, 1);
    expect(a.findText('needle')).toEqual(fresh(a, 'needle'));
  });

  test('agrees inside and after a table cell and a block control', () => {
    const cell = `<w:tbl><w:tr><w:tc>${para('needle cell')}${para('cell')}</w:tc></w:tr></w:tbl>`;
    const control = `<w:sdt><w:sdtPr/><w:sdtContent>${para('needle sdt')}</w:sdtContent></w:sdt>`;
    for (const limit of [undefined, 1, 2, 3]) {
      const session = open(
        docx(para('needle a') + cell + para('needle b') + control + para('needle c'))
      );
      const options = { limit };
      const all = paragraphs(session);
      session.findText('needle', options);
      for (const target of all) {
        for (let key = 0; key < 3; key++) insert(session, target.id, key, 'needle'[key]!);
        expect(session.findText('needle', options), `${limit} ${target.id}`).toEqual(
          fresh(session, 'needle', options)
        );
      }
    }
  });
});

/** Deterministic generator, so a failure names a reproducible seed. */
function random(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    int: (max: number) => Math.floor(next() * max),
    pick: <T>(items: readonly T[]) => items[Math.floor(next() * items.length)]!,
    chance: (p: number) => next() < p,
  };
}
type Random = ReturnType<typeof random>;

const PIECES = ['a', 'aa', 'A', ' ', 'é', 'b', '-'];
const QUERIES = ['a', 'aa', 'A', 'a a', 'aé'];
const OPTIONS: readonly DocumentSearchOptions[] = [
  {},
  { limit: 1 },
  { limit: 3, matchCase: true },
  { wholeWord: true },
  { limit: 2, stories: 'body' },
];
const text = (rng: Random) => {
  let out = '';
  for (let index = 1 + rng.int(3); index > 0; index--) out += rng.pick(PIECES);
  return out;
};

function body(rng: Random): string {
  const attribution = 'w:author="Tester" w:date="2026-01-01T00:00:00Z"';
  let id = 1;
  const paragraph = () => {
    const value = text(rng);
    const kind = rng.int(5);
    if (kind === 0)
      return `<w:p><w:ins w:id="${id++}" ${attribution}>${plain(value)}</w:ins></w:p>`;
    if (kind === 1)
      return `<w:p>${plain(value)}<w:del w:id="${id++}" ${attribution}><w:r><w:delText>${value}</w:delText></w:r></w:del></w:p>`;
    return `<w:p>${plain(value)}</w:p>`;
  };
  const blocks: string[] = [];
  for (let index = 6 + rng.int(8); index > 0; index--) blocks.push(paragraph());
  if (rng.chance(0.6))
    blocks.splice(
      rng.int(blocks.length + 1),
      0,
      rng.chance(0.5)
        ? `<w:tbl><w:tr><w:tc>${paragraph()}${paragraph()}</w:tc></w:tr></w:tbl>`
        : `<w:sdt><w:sdtPr/><w:sdtContent>${paragraph()}</w:sdtContent></w:sdt>`
    );
  return blocks.join('');
}

function keystroke(session: TreeDocxSession, rng: Random, target: string): void {
  const node = paragraphs(session).find((paragraph) => paragraph.id === target);
  if (!node) return;
  const length = paragraphModelTextOf(node).length;
  const revision = rng.chance(0.25) ? { revision: { author: 'Tester' } } : {};
  if (length === 0 || rng.chance(0.7)) {
    session.applyTreeOps([
      {
        op: 'insertText',
        paragraphId: target,
        offset: rng.int(length + 1),
        text: text(rng),
        ...revision,
      },
    ]);
    return;
  }
  const start = rng.int(length);
  session.applyTreeOps([
    { op: 'deleteText', paragraphId: target, start, end: start + 1, ...revision },
  ]);
}

/** A change that is not a keystroke in the burst's paragraph. */
function fault(a: TreeDocxSession, b: TreeDocxSession, rng: Random, operation: number): void {
  const all = paragraphs(a);
  const target = rng.pick(all);
  const choice = rng.int(6);
  if (choice === 0) a.undo();
  else if (choice === 1) a.redo();
  else if (choice === 2)
    a.applyTreeOps([{ op: 'splitParagraph', paragraphId: target.id, offset: 0 }]);
  else if (choice === 3 && all.length > 3)
    a.applyTreeOps([{ op: 'deleteBlock', blockId: target.id }]);
  else if (choice === 4) {
    keystroke(b, rng, rng.pick(paragraphs(b)).id);
    sync(b, a, operation);
  } else keystroke(a, rng, target.id);
}

describe('Find after random bursts against a complete recomputation', () => {
  test('agrees for local and remote bursts with faults, Undo and Redo', () => {
    const update = spyOn(incremental, 'updateBodySearch');
    let reusedBursts = 0;
    let operation = 0;
    try {
      for (let seed = 1; seed <= Number(process.env.FIND_SEEDS ?? 60); seed++) {
        const rng = random(seed * 7919);
        const [a, b] = pair(docx(body(rng)));
        let query = rng.pick(QUERIES);
        let options = rng.pick(OPTIONS);
        for (let step = 0; step < 25; step++) {
          if (rng.chance(0.1)) {
            query = rng.pick(QUERIES);
            options = rng.pick(OPTIONS);
          }
          const remote = rng.chance(0.25);
          const [writer, reader] = remote ? [b, a] : [a, b];
          const target = rng.pick(paragraphs(writer)).id;
          const length = 1 + rng.int(6);
          let faulted = false;
          for (let key = 0; key < length; key++) {
            if (rng.chance(0.08)) {
              fault(a, b, rng, operation++);
              faulted = true;
            }
            keystroke(writer, rng, target);
            if (remote) sync(b, a, operation++);
          }
          if (!remote && rng.chance(0.5)) sync(a, b, operation++);
          const label = `seed ${seed} step ${step} ${JSON.stringify(query)} ${JSON.stringify(options)}`;
          const mode = rng.chance(0.15) ? 'editable' : 'atomic';
          const calls = update.mock.results.length;
          withFieldResultsMode(mode, () => {
            for (const session of [a, reader]) {
              expect(session.findText(query, options), label).toEqual(
                fresh(session, query, options)
              );
            }
          });
          const reused = update.mock.results
            .slice(calls)
            .some((r) => r.type === 'return' && r.value);
          if (reused && length > 1 && !faulted) reusedBursts += 1;
        }
      }
    } finally {
      update.mockRestore();
    }
    // The fixtures must exercise the multi-keystroke path, not only the complete one.
    expect(reusedBursts).toBeGreaterThan(100);
  }, 120_000);
});
