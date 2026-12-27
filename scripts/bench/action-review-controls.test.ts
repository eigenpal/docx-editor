// The review queue asks after each edit whether the paragraph holds a control that changed.
// The edit moves the node index to the new document, so a lookup by ID in the old document
// indexes all of it again. Mount the review module: without it, nothing asks this question.
//
// A check here must not import a module that reads files, such as the fixture loaders of the
// collaboration tests. The watcher would run it again after every save, in any package.
import { afterEach, expect, spyOn, test } from 'bun:test';
import {
  nodeIndexTestRecorder,
  parentNodeOf,
} from '../../packages/core/src/store/package/ooxml-edit.ts';
import { partIndexes } from '../../packages/core/src/store/package/ooxml-index-storage.ts';
import { docx } from '../../packages/core/src/editor/__tests__/paginated-surface-fixtures.ts';
import {
  createDocxEditor,
  type DocxEditorInstance,
} from '../../packages/core/src/editor/docx-editor.ts';
import {
  cellAddressAt,
  cellSelectionBetween,
} from '../../packages/core/src/layout/semantic-cell-selection.ts';
import { collaborationModule, reviewModule } from '../../packages/pro/src/index.ts';
import { openRoomPair } from '../../packages/pro/src/collaboration/__tests__/document-room-pair.ts';
import { checked } from './action-evidence.ts';
import { recordProblem, sourceLocations } from './action-triage.ts';
import { reads } from './read-registry.ts';

// ECMA-376 Part 1: an inline w:sdt (CT_SdtRun, §17.5.2.31) in a w:p (CT_P, §17.3.1.22), and
// w:ins around runs (CT_RunTrackChange, §17.13.5.18).
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const control = `<w:sdt><w:sdtPr><w:text/></w:sdtPr><w:sdtContent>${run('Ann')}</w:sdtContent></w:sdt>`;
const inserted = (id: number, text: string) =>
  `<w:ins w:id="${id}" w:author="Ada" w:date="2026-03-01T10:00:00Z">${run(text)}</w:ins>`;
// Two rows of one cell (CT_Row §17.4.78, CT_Tc §17.4.65), to merge them.
const row = (text: string) =>
  `<w:tr><w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr><w:p>${run(text)}</w:p></w:tc></w:tr>`;
const table = `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid>${row('Top')}${row('Under')}</w:tbl>`;
/** A populated queue has one insertion beside the control and one in another paragraph. */
type Queue = 'empty' | 'populated';
function fixture(size: number, queue: Queue, before = '') {
  const tracked = queue === 'populated';
  const rows = Array<string>(size).fill(`<w:p>${run('Text')}</w:p>`);
  if (tracked) rows[1] = `<w:p>${run('Text')}${inserted(77, ' more')}</w:p>`;
  rows[0] = before + rows[0]!;
  rows[size / 2] =
    `<w:p>${run('Name: ')}${control}${tracked ? inserted(901, ' new') : ''}${run(' end')}</w:p>`;
  return docx(rows.join(''));
}

interface Person {
  readonly editor: DocxEditorInstance;
  readonly flush: () => void;
}
const closers: (() => void)[] = [];
afterEach(() => {
  for (const close of closers.splice(0)) close();
});

/** The work that one edit can cost. Each limit is zero unless a check names another one. */
const COUNTERS = {
  /** Node indexes built to find the earlier controls of the edited paragraph. */
  controlIndexes: { read: 'binding.changedControls', counter: 'indexBuilds' },
  /** Node indexes built for any other question. */
  otherIndexes: { read: 'store.node', counter: 'indexBuilds' },
  /** Reads of the complete review list. A needless answer "changed" is one cause of them. */
  completeReads: { read: 'binding.changedControls', counter: 'completeReads' },
} as const;
type Counter = keyof typeof COUNTERS;
type Limits = Partial<Record<Counter, number>>;
const counters = Object.keys(COUNTERS) as Counter[];
/** The number of times, and the source lines that asked. */
const work = Object.fromEntries(
  counters.map((counter) => [counter, { observed: 0, callers: new Set<string>() }])
) as Record<Counter, { observed: number; callers: Set<string> }>;
const asksControls = new RegExp(`\\b${reads['binding.changedControls'].owner.split('#')[1]}\\b`);

function count(counter: 'index' | 'completeReads') {
  const limit = Error.stackTraceLimit;
  Error.stackTraceLimit = 40;
  const frames = (new Error().stack ?? '').split('\n');
  Error.stackTraceLimit = limit;
  // Every index is built in these two modules. Name the code that asked for it.
  const asked = frames.filter((frame) => !/\/ooxml-(?:edit|index-storage)\.ts:/.test(frame));
  const index = asked.some((frame) => asksControls.test(frame)) ? 'controlIndexes' : 'otherIndexes';
  const entry = work[counter === 'index' ? index : counter];
  entry.observed += 1;
  const chain = sourceLocations(asked).join(' < ');
  if (chain) entry.callers.add(chain);
}

/** The review module, with a count of complete reads of the review list. */
function countedReview(): ReturnType<typeof reviewModule> {
  const module = reviewModule();
  const { review } = module;
  if (!review) throw new Error('The review module has no review reads.');
  return {
    ...module,
    review: {
      ...review,
      collectReviewItems: (...input) => {
        count('completeReads');
        return review.collectReviewItems(...input);
      },
    },
  };
}

function mount(
  document_: Uint8Array,
  session?: Parameters<typeof collaborationModule>[0]['session']
) {
  const container = document.body.appendChild(document.createElement('div'));
  const modules = [countedReview(), ...(session ? [collaborationModule({ session })] : [])];
  const editor = createDocxEditor({ container, document: document_, fonts: [], modules });
  closers.push(() => {
    editor.destroy();
    container.remove();
  });
  return { editor, flush: () => session?.flushPendingJournals() };
}

async function open(
  peers: 1 | 2,
  bytes: Uint8Array,
  clientIds: readonly [number, number] = [1, 2]
): Promise<Person[]> {
  if (peers === 1) return [mount(bytes)];
  const pair = await openRoomPair(bytes, clientIds);
  closers.push(pair.close);
  const people = pair.rooms.map((room) => mount(room.document, room.session));
  closers.reverse();
  await deliver(people);
  return people;
}

async function deliver(people: Person[]) {
  for (let round = 0; round < 3; round += 1) {
    for (const person of people) person.flush();
    await Bun.sleep(1);
  }
}

const rootOf = ({ editor }: Person) => editor.surface!.session.part().root;
const recorder = nodeIndexTestRecorder();

/** Do one edit, deliver it, and read each queue. Fail when a count is above its limit. */
async function limited(
  action: string,
  size: number,
  people: Person[],
  edit: () => void,
  limits: Limits = {}
) {
  const roots = people.map(rootOf);
  for (const person of people) person.editor.getReviewItems();
  for (const counter of counters) {
    work[counter].observed = 0;
    work[counter].callers.clear();
  }
  // Each build stores its index, so this sees a build through any lookup, not only `findNode`.
  let { completeBuilds } = recorder;
  const store = partIndexes.set.bind(partIndexes);
  const stored = spyOn(partIndexes, 'set').mockImplementation((root, index) => {
    if (recorder.completeBuilds > completeBuilds) count('index');
    ({ completeBuilds } = recorder);
    return store(root, index);
  });
  try {
    edit();
    await deliver(people);
    for (const person of people) person.editor.getReviewItems();
  } finally {
    stored.mockRestore();
  }
  // A build that the spy did not see still counts, without a caller.
  work.otherIndexes.observed += recorder.completeBuilds - completeBuilds;
  const problems = counters.flatMap((name) => {
    const { observed, callers } = work[name];
    const limit = limits[name] ?? 0;
    if (observed <= limit) return [];
    const { read, counter } = COUNTERS[name];
    const { owner, test: registered } = reads[read];
    const found = [...callers].slice(0, 4);
    recordProblem({
      kind: 'limit',
      action,
      size,
      unit: 'paragraphs',
      read,
      owner,
      counter,
      observed,
      limit,
      callers: found,
    });
    return [
      `${read}.${counter} = ${observed} (limit ${limit})`,
      ...(found.length ? found : ['no source line']).map((chain) => `  from ${chain}`),
      `  owner packages/core/src/${owner}`,
      `  test bun test ./packages/core/src/${registered}`,
    ];
  });
  if (problems.length)
    throw new Error(
      [`Unexpected work during ${action} (${size} paragraphs)`, ...problems].join('\n')
    );
  for (const [index, person] of people.entries()) {
    expect(rootOf(person)).not.toBe(roots[index]!);
    // The counts cannot see an index that another path leaves on the old document.
    if (!limits.controlIndexes && !limits.otherIndexes)
      expect(partIndexes.has(roots[index]!), `an index left behind by ${action}`).toBe(false);
  }
}

const text = ({ editor }: Person, size: number) =>
  editor.surface!.session.bodyText().split('\n')[size / 2];

async function verifyTyping(peers: 1 | 2, size: number, queue: Queue) {
  const count = queue === 'populated' ? 2 : 0;
  const tail = queue === 'populated' ? ' new end' : ' end';
  // Yjs orders concurrent inserts by client ID, so the larger pair joins with the smaller one.
  const people = await open(peers, fixture(size, queue), size === 16 ? [1, 2] : [2, 1]);
  const paragraphId = people[0]!.editor.surface!.session.paragraphIds()[size / 2]!;
  const type = async (action: string, offset: number, data: string, expected: string) => {
    const { editor } = people[0]!;
    const at = { paragraphId, offset };
    editor.surface!.setSelection({ anchor: at, head: at });
    // Only a key inside the control changes it. Then each editor can read its queue again.
    const completeReads = action.endsWith('in a control') ? peers : 0;
    await limited(
      action,
      size,
      people,
      () =>
        expect(editor.exec({ type: 'insertText', text: data })).toMatchObject({ changed: true }),
      { completeReads }
    );
    for (const person of people) {
      expect(text(person, size)).toBe(expected + tail);
      expect(person.editor.getReviewItems()).toHaveLength(count);
    }
  };
  await type('typing in a control', 8, 'a', 'Name: Anan');
  await type('typing again in a control', 9, 'b', 'Name: Anabn');
  await type('typing beside a control', 2, 'c', 'Nacme: Anabn');
  await type('typing again beside a control', 3, 'd', 'Nacdme: Anabn');
  checked(`review-control-typing-${queue}-${peers}-${size}`, [
    'command:insertText',
    'read:getReviewItems',
  ]);
}

for (const [peers, size, queue] of [
  [1, 16, 'empty'],
  [1, 128, 'empty'],
  [2, 16, 'empty'],
  [2, 128, 'empty'],
  [1, 128, 'populated'],
  [2, 16, 'populated'],
] as const)
  test(`typing near a control read limits with ${size} paragraphs, ${peers} editor(s), ${queue} queue`, () =>
    verifyTyping(peers, size, queue));

async function verifyDecision(
  type: 'acceptRevision' | 'rejectRevision',
  peers: 1 | 2,
  size: number
) {
  const people = await open(peers, fixture(size, 'populated'), size === 16 ? [1, 2] : [2, 1]);
  const { editor } = people[0]!;
  const step = async (action: string, command: () => unknown, line: string, count: number) => {
    // With two editors, a decision and its Undo also place remote carets and can read each queue
    // again. Those reads are not about controls, so only their number is limited here.
    const limits = peers === 2 ? { otherIndexes: 2 * peers, completeReads: peers } : {};
    const edit = () => expect(command()).toMatchObject({ changed: true });
    await limited(action, size, people, edit, limits);
    for (const person of people) {
      expect(text(person, size)).toBe(line);
      expect(person.editor.getReviewItems()).toHaveLength(count);
    }
  };
  const decided = type === 'acceptRevision' ? 'Name: Ann new end' : 'Name: Ann end';
  await step(type, () => editor.exec({ type, id: 901 }), decided, 1);
  await step('undo ' + type, () => editor.exec({ type: 'undo' }), 'Name: Ann new end', 2);
  await step('redo ' + type, () => editor.exec({ type: 'redo' }), decided, 1);
  checked(`review-control-${type}-${peers}-${size}`, [
    `command:${type}`,
    'command:undo',
    'command:redo',
    'read:getReviewItems',
  ]);
}

for (const type of ['acceptRevision', 'rejectRevision'] as const)
  for (const [peers, size] of [
    [1, 16],
    [1, 128],
    [2, 16],
  ] as const)
    test(`${type} near a control read limits with ${size} paragraphs and ${peers} editor(s)`, () =>
      verifyDecision(type, peers, size));

// The counts do not depend on the size, so `check:reads` leaves these out by name. The test
// suite runs them. Each decision has its own test, because a long document takes time to open.
test('typing near a control on 1024 paragraphs, empty queue', () => verifyTyping(1, 1024, 'empty'));
test('typing near a control on 1024 paragraphs, populated queue', () =>
  verifyTyping(1, 1024, 'populated'));
test('acceptRevision near a control on 1024 paragraphs', () =>
  verifyDecision('acceptRevision', 1, 1024));
test('rejectRevision near a control on 1024 paragraphs', () =>
  verifyDecision('rejectRevision', 1, 1024));

// A vertical cell merge moves content to an earlier branch. The index then drops its mark that
// IDs are unique, and Undo and Redo keep it dropped. An edit beside a control must not answer
// that with a read of the complete review list, which costs more than one lookup.
for (const size of [16, 256])
  test(`typing beside a control after a cell merge read limits with ${size} paragraphs`, async () => {
    const people = await open(1, fixture(size, 'empty', table));
    const { editor } = people[0]!;
    const surface = editor.surface!;
    const ids = surface.session.paragraphIds();
    const paragraphId = ids[size / 2 + 2]!;
    const layout = surface.layout();
    const [top, under] = [ids[0]!, ids[1]!].map((id) => cellAddressAt(layout, id)!);
    surface.setCellSelection(cellSelectionBetween(layout, top!, under!));
    const history = (type: 'mergeCells' | 'undo' | 'redo') =>
      expect(editor.exec({ type })).toMatchObject({ changed: true });
    const typed = () => !surface.session.bodyText().split('\n').includes('Name: Ann end');
    const type = async (after: string) => {
      // The second key shows that the first one leaves no work for the next edit.
      for (const [offset, data] of ['a', 'b'].entries()) {
        const at = { paragraphId, offset };
        surface.setSelection({ anchor: at, head: at });
        const edit = () =>
          expect(editor.exec({ type: 'insertText', text: data })).toMatchObject({ changed: true });
        await limited(`typing beside a control after ${after}`, size, people, edit, {
          controlIndexes: 1,
        });
        expect(editor.getReviewItems()).toEqual([]);
      }
      expect(surface.session.bodyText()).toContain('abName: Ann end');
      // Both keys can share one history entry.
      while (typed()) history('undo');
    };
    history('mergeCells');
    await type('mergeCells');
    history('undo');
    history('redo');
    await type('redo');
    history('undo');
    await type('undo');
    checked(`review-control-merge-${size}`, ['command:insertText', 'read:getReviewItems']);
  });

test('the review control limits fail on extra work and name its source', async () => {
  const people = await open(1, fixture(16, 'empty'));
  const [person] = people;
  const { session } = person!.editor.surface!;
  const paragraphId = session.paragraphIds()[8]!;
  const key = () => {
    const at = { paragraphId, offset: 2 };
    person!.editor.surface!.setSelection({ anchor: at, head: at });
    person!.editor.exec({ type: 'insertText', text: 'x' });
  };
  const failure = (extra: () => void) =>
    limited('a planted read', 16, people, extra).then(
      () => 'no failure',
      (error: Error) => error.message
    );
  expect(await failure(key)).toBe('no failure');

  // A build through another lookup than `findNode`, on the document before the edit.
  const before = session.part();
  const build = await failure(() => {
    key();
    parentNodeOf(before, paragraphId);
  });
  expect(build).toContain('during a planted read (16 paragraphs)\nstore.node.indexBuilds = 1');
  expect(build).toContain('owner packages/core/src/' + reads['store.node'].owner);

  // A save of the review list from the complete document names the engine line that asked.
  const { collectReviewItems } = countedReview().review!;
  const list = await failure(() => {
    key();
    collectReviewItems({ storyPart: session.part(), furnitureParts: [] });
  });
  expect(list).toContain('binding.changedControls.completeReads = 1 (limit 0)');
  expect(list).toContain('owner packages/core/src/' + reads['binding.changedControls'].owner);
});
