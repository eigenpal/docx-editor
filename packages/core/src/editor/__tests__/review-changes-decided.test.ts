// `reviewChangesDecided`: one event per accept or reject decision, whichever route made it, and
// one more when an undo or a redo moves that decision.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { collectReviewItems, findNode, revisionItemsOf } from '../../store/index.ts';
import {
  reviewTableGroupingCases,
  reviewTableGroupingParts,
} from '../../store/__tests__/fixtures/review-table-grouping-cases.ts';
import type { EditorModule } from '../../contracts/modules.ts';
import type { EditorCommand, ReviewChangesDecidedEvent } from '../../contracts/editor.ts';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

const at = (id: number, author: string) =>
  `w:id="${id}" w:author="${author}" w:date="2026-01-02T03:04:05Z"`;
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const struck = (text: string) => `<w:r><w:delText xml:space="preserve">${text}</w:delText></w:r>`;
const ins = (id: number, author: string, content: string) =>
  `<w:ins ${at(id, author)}>${content}</w:ins>`;
const del = (id: number, author: string, content: string) =>
  `<w:del ${at(id, author)}>${content}</w:del>`;
const p = (content: string, mark = '') =>
  `<w:p>${mark ? `<w:pPr><w:rPr>${mark}</w:rPr></w:pPr>` : ''}${content}</w:p>`;

const INSERT = p(run('The garden opens at ') + ins(1, 'Ada', run('nine')) + run('.'));
const REPLACE = p(
  run('Bring a ') + del(2, 'Ben', struck('hat')) + ins(3, 'Ben', run('coat')) + run('.')
);

function docx(body: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`
    ),
  });
}

const fixture = (name: string): Uint8Array =>
  zipSync(
    Object.fromEntries(
      Object.entries(
        reviewTableGroupingParts(reviewTableGroupingCases.find((entry) => entry.name === name)!)
      ).map(([path, xml]) => [path, strToU8(xml)])
    )
  );

const reviewModule = (): EditorModule => ({
  id: 'review',
  review: {
    displayModes: ['all-markup', 'proposed', 'original'],
    collectReviewItems,
    revisionItemsOfParagraph: (part, paragraphId) => {
      const paragraph = findNode(part, paragraphId);
      if (!paragraph || paragraph.kind !== 'paragraph') return [];
      return revisionItemsOf({ ...part, root: paragraph });
    },
  },
});

interface Mounted {
  readonly editor: DocxEditorInstance;
  readonly events: ReviewChangesDecidedEvent[];
}

function withDocument(document_: string | Uint8Array, check: (mounted: Mounted) => void) {
  return () => {
    const container = document.createElement('div');
    document.body.append(container);
    const editor = createDocxEditor({
      container,
      document: typeof document_ === 'string' ? docx(document_) : document_,
      author: 'Reviewer',
      modules: [reviewModule()],
    });
    const events: ReviewChangesDecidedEvent[] = [];
    editor.on('reviewChangesDecided', (event) => events.push(event));
    try {
      if (!editor.surface) throw new Error('surface failed to mount');
      check({ editor, events });
    } finally {
      editor.destroy();
      container.remove();
    }
  };
}

const keyOf = (editor: DocxEditorInstance, kind: string, author?: string): string =>
  editor
    .getReviewItems({ placement: false })
    .find(
      ({ item }) =>
        item.kind === 'revision' &&
        item.revisionKind === kind &&
        (author === undefined || item.author === author)
    )!.key;

/** `author kind "text" outcome`, with a leading `+` for a change that went as a consequence. */
const lines = (event: ReviewChangesDecidedEvent | undefined): string[] =>
  (event?.changes ?? []).map(
    ({ item, outcome, requested }) =>
      `${requested ? '' : '+'}${item.author} ${item.revisionKind} "${item.text}" ${outcome}`
  );
const phases = (events: readonly ReviewChangesDecidedEvent[]) => events.map(({ phase }) => phase);

function select(editor: DocxEditorInstance, paragraph: number, start: number, end = start) {
  const id = editor.surface!.session.paragraphIds()[paragraph]!;
  editor.surface!.setSelection({
    anchor: { paragraphId: id, offset: start },
    head: { paragraphId: id, offset: end },
  });
}

describe('one event per decision, whatever the route', () => {
  const routes: Record<
    string,
    { decide: (editor: DocxEditorInstance, key: string) => unknown; outcome: string }
  > = {
    acceptReviewItem: {
      decide: (editor, key) => editor.acceptReviewItem(key),
      outcome: 'accepted',
    },
    rejectReviewItem: {
      decide: (editor, key) => editor.rejectReviewItem(key),
      outcome: 'rejected',
    },
    deleteReviewItem: {
      decide: (editor, key) => editor.deleteReviewItem(key),
      outcome: 'rejected',
    },
    ...Object.fromEntries(
      (
        [
          [{ type: 'acceptRevision', id: 'ID' }, 'accepted'],
          [{ type: 'rejectRevision', id: 'ID' }, 'rejected'],
          [{ type: 'resolveAllReviewChanges', action: 'accept' }, 'accepted'],
          [{ type: 'resolveAllReviewChanges', action: 'reject', scope: 'document' }, 'rejected'],
          [{ type: 'resolveAllReviewChanges', action: 'accept', keys: ['KEY'] }, 'accepted'],
          [{ type: 'acceptAllRevisions' }, 'accepted'],
          [{ type: 'rejectAllRevisions' }, 'rejected'],
        ] as const
      ).map(([command, outcome]) => [
        JSON.stringify(command),
        {
          outcome,
          decide: (editor: DocxEditorInstance, key: string) => {
            const filled = JSON.stringify(command).replace('"KEY"', JSON.stringify(key));
            return editor.exec(JSON.parse(filled.replace('"ID"', '1')) as EditorCommand);
          },
        },
      ])
    ),
  };
  for (const [name, { decide, outcome }] of Object.entries(routes))
    test(
      name,
      withDocument(INSERT, ({ editor, events }) => {
        const [placed] = editor.getReviewItems({ placement: false });
        expect(decide(editor, placed!.key)).toMatchObject({ ok: true });
        expect(events).toHaveLength(1);
        const [event] = events;
        expect(event!.phase).toBe('decided');
        expect(event!.decisionId).not.toBe('');
        expect(lines(event)).toEqual([`Ada insert "nine" ${outcome}`]);
        expect(event!.changes[0]).toMatchObject({ key: placed!.key, requested: true });
        expect(event!.changes[0]!.item.addresses).toEqual([
          { id: '1', author: 'Ada', date: '2026-01-02T03:04:05Z' },
        ]);
        expect(Object.isFrozen(event) && Object.isFrozen(event!.changes[0])).toBe(true);
      })
    );

  test(
    'a bulk decision is one event that names every change, beside reviewChangesResolved',
    withDocument(INSERT + REPLACE, ({ editor, events }) => {
      const order: string[] = [];
      editor.on('change', () => order.push('change'));
      editor.on('reviewChangesDecided', () => order.push('decided'));
      editor.on('reviewChangesResolved', ({ resolvedCount }) =>
        order.push(`resolved ${resolvedCount}`)
      );
      expect(editor.exec({ type: 'acceptAllRevisions' }).ok).toBe(true);
      expect(events).toHaveLength(1);
      expect(lines(events[0])).toEqual([
        'Ada insert "nine" accepted',
        'Ben replace "coat" accepted',
      ]);
      expect(order).toEqual(['change', 'decided', 'resolved 3']);
    })
  );

  test(
    'a refused decision and an ordinary edit report nothing',
    withDocument(INSERT, ({ editor, events }) => {
      const { key } = editor.getReviewItems({ placement: false })[0]!;
      expect(editor.acceptReviewItem('revision-missing').ok).toBe(false);
      expect(
        editor.exec({ type: 'resolveAllReviewChanges', action: 'accept', keys: ['nope'] }).ok
      ).toBe(false);
      select(editor, 0, 0);
      expect(editor.exec({ type: 'insertText', text: 'Today ' }).ok).toBe(true);
      select(editor, 0, 0, 5);
      expect(editor.addComment('Why nine?').ok).toBe(true);
      editor.exec({ type: 'undo' });
      expect(editor.exec({ type: 'setEditingMode', mode: 'viewing' }).ok).toBe(true);
      expect(editor.acceptReviewItem(key).ok).toBe(false);
      expect(editor.exec({ type: 'acceptAllRevisions' }).ok).toBe(false);
      expect(events).toEqual([]);
    })
  );

  test(
    'a listener that throws does not break the decision or its undo entry',
    withDocument(INSERT, ({ editor, events }) => {
      const off = editor.on('reviewChangesDecided', () => {
        throw new Error('listener failed');
      });
      expect(() => editor.acceptReviewItem(keyOf(editor, 'insert'))).toThrow('listener failed');
      expect(editor.getReviewItems({ placement: false })).toEqual([]);
      expect(editor.surface!.session.bodyText()).toContain('nine');
      expect(phases(events)).toEqual(['decided']);
      off();
      expect(editor.exec({ type: 'undo' }).ok).toBe(true);
      expect(phases(events)).toEqual(['decided', 'undone']);
    })
  );
});

describe('what a decision lists', () => {
  test(
    'a replacement is one change with both texts',
    withDocument(REPLACE, ({ editor, events }) => {
      const key = keyOf(editor, 'replace');
      expect(editor.rejectReviewItem(key).ok).toBe(true);
      expect(lines(events[0])).toEqual(['Ben replace "coat" rejected']);
      expect(events[0]!.changes[0]).toMatchObject({ key, pairKey: key });
      expect(events[0]!.changes[0]!.item.replacedText).toBe('hat');
    })
  );

  test(
    'one half of a replacement is listed alone, and the other half stays pending',
    withDocument(REPLACE, ({ editor, events }) => {
      const pairKey = keyOf(editor, 'replace');
      const half = editor
        .getReviewItems({ placement: false, pairReplacements: false })
        .find(({ item }) => item.kind === 'revision' && item.revisionKind === 'delete')!;
      expect(editor.acceptReviewItem(half.key).ok).toBe(true);
      expect(lines(events[0])).toEqual(['Ben delete "hat" accepted']);
      expect(events[0]!.changes[0]).toMatchObject({ key: half.key, pairKey, requested: true });
    })
  );

  const NESTED = p(
    run('Tea at ') +
      ins(1, 'Ada', run('four ') + del(2, 'Ben', struck('sharp')) + run(' daily')) +
      run('.')
  );
  test(
    'a suggestion inside a rejected insertion goes with it, as a consequence',
    withDocument(NESTED, ({ editor, events }) => {
      expect(editor.rejectReviewItem(keyOf(editor, 'insert', 'Ada')).ok).toBe(true);
      expect(editor.getReviewItems({ placement: false })).toEqual([]);
      expect(lines(events[0]).sort()).toEqual([
        '+Ben delete "sharp" rejected',
        expect.stringContaining('Ada insert'),
      ]);
    })
  );

  test(
    'a suggestion inside an accepted deletion counts as rejected',
    withDocument(
      p(run('Tea at ') + del(1, 'Ada', struck('four ') + ins(2, 'Ben', run('sharp'))) + run('.')),
      ({ editor, events }) => {
        expect(editor.acceptReviewItem(keyOf(editor, 'delete', 'Ada')).ok).toBe(true);
        expect(editor.getReviewItems({ placement: false })).toEqual([]);
        expect(lines(events[0])).toContain('+Ben insert "sharp" rejected');
        expect(lines(events[0])).toContain('Ada delete "four sharp" accepted');
      }
    )
  );

  test(
    'deciding the inner change leaves the outer one pending and unlisted',
    withDocument(NESTED, ({ editor, events }) => {
      expect(editor.acceptReviewItem(keyOf(editor, 'delete', 'Ben')).ok).toBe(true);
      expect(lines(events[0])).toEqual(['Ben delete "sharp" accepted']);
      expect(editor.getReviewItems({ placement: false })).toHaveLength(1);
    })
  );

  test(
    'one card of an insertion that other text split leaves the other card pending and unlisted',
    withDocument(
      p(ins(1, 'Ada', run('First')) + ins(2, 'Ben', run(' and ')) + ins(1, 'Ada', run('last'))),
      ({ editor, events }) => {
        const [first, ...rest] = editor.getReviewItems({ placement: false });
        expect(first!.item).toMatchObject({ author: 'Ada', text: 'First' });
        expect(rest).toHaveLength(2);
        expect(editor.acceptReviewItem(first!.key).ok).toBe(true);
        expect(editor.getReviewItems({ placement: false })).toHaveLength(2);
        editor.exec({ type: 'undo' });
        editor.exec({ type: 'redo' });
        expect(phases(events)).toEqual(['decided', 'undone', 'redone']);
        for (const event of events) expect(lines(event)).toEqual(['Ada insert "First" accepted']);
      }
    )
  );

  const FORMATS =
    `<w:p><w:pPr><w:jc w:val="center"/><w:pPrChange ${at(7, 'Ada')}><w:pPr/></w:pPrChange></w:pPr>` +
    `<w:r><w:rPr><w:b/><w:rPrChange ${at(7, 'Ada')}><w:rPr/></w:rPrChange></w:rPr><w:t>Title</w:t></w:r></w:p>`;
  test(
    'two formatting changes that share one Word address are told apart',
    withDocument(FORMATS, ({ editor, events }) => {
      const listed = editor.getReviewItems({ placement: false });
      expect(listed).toHaveLength(2);
      expect(editor.acceptReviewItem(listed[1]!.key).ok).toBe(true);
      expect(editor.getReviewItems({ placement: false })).toHaveLength(1);
      editor.exec({ type: 'undo' });
      expect(phases(events)).toEqual(['decided', 'undone']);
      for (const event of events)
        expect(event.changes.map(({ key }) => key)).toEqual([listed[1]!.key]);
    })
  );

  test(
    'formatting changes',
    withDocument(fixture('adjacent-format-authors'), ({ editor, events }) => {
      expect(editor.rejectReviewItem(keyOf(editor, 'format', 'Bob')).ok).toBe(true);
      expect(lines(events[0])).toEqual(['Bob format "" rejected']);
      expect(events[0]!.changes[0]!.item.formattingKind).toBe('rPrChange');
      expect(editor.exec({ type: 'acceptAllRevisions' }).ok).toBe(true);
      expect(lines(events[1])).toEqual(['Ada format "" accepted']);
    })
  );

  test(
    'a paragraph break',
    withDocument(
      p(run('One'), `<w:ins ${at(1, 'Ada')}/>`) + p(run('Two')),
      ({ editor, events }) => {
        expect(editor.rejectReviewItem(keyOf(editor, 'paragraphMark')).ok).toBe(true);
        expect(lines(events[0])).toEqual([
          expect.stringMatching(/^Ada paragraphMark ".*" rejected$/),
        ]);
        expect(events[0]!.changes[0]!.item.markDirection).toBe('insert');
        expect(editor.surface!.session.paragraphIds()).toHaveLength(1);
      }
    )
  );

  for (const [name, change] of [
    ['one-row-ins', 'rowInsert'],
    ['one-row-del', 'rowDelete'],
    ['cell-markers-ins', 'cellInsert'],
  ] as const)
    test(
      `table structure: ${name}`,
      withDocument(fixture(name), ({ editor, events }) => {
        const listed = editor.getReviewItems({ placement: false });
        expect(editor.exec({ type: 'acceptAllRevisions' }).ok).toBe(true);
        expect(events).toHaveLength(1);
        expect(events[0]!.changes.map(({ key }) => key)).toEqual(listed.map(({ key }) => key));
        expect(events[0]!.changes.flatMap(({ item }) => item.structuralChanges ?? [])).toContain(
          change
        );
      })
    );

  test(
    'the other half of a move goes along, as a consequence',
    withDocument(fixture('move-range-pair'), ({ editor, events }) => {
      const before = editor.getReviewItems({ placement: false });
      expect(editor.acceptReviewItem(keyOf(editor, 'moveTo')).ok).toBe(true);
      const left = new Set(editor.getReviewItems({ placement: false }).map(({ key }) => key));
      const [event] = events;
      expect(event!.changes).toHaveLength(before.length - left.size);
      expect(event!.changes.filter(({ requested }) => requested)).toHaveLength(1);
      expect(event!.changes.find(({ requested }) => requested)!.item.revisionKind).toBe('moveTo');
      expect(event!.changes.map(({ item }) => item.revisionKind)).toContain('moveFrom');
      expect(event!.changes.every(({ outcome }) => outcome === 'accepted')).toBe(true);
    })
  );
});

describe('undo and redo', () => {
  test(
    'carry the id of the decision they move',
    withDocument(INSERT, ({ editor, events }) => {
      editor.acceptReviewItem(keyOf(editor, 'insert'));
      for (const type of ['undo', 'redo', 'undo'] as const)
        expect(editor.exec({ type }).ok).toBe(true);
      expect(phases(events)).toEqual(['decided', 'undone', 'redone', 'undone']);
      expect(new Set(events.map(({ decisionId }) => decisionId)).size).toBe(1);
      for (const event of events) expect(event.changes).toEqual(events[0]!.changes);
    })
  );

  test(
    'move a bulk decision in one step',
    withDocument(INSERT + REPLACE, ({ editor, events }) => {
      editor.exec({ type: 'rejectAllRevisions' });
      editor.exec({ type: 'undo' });
      editor.exec({ type: 'redo' });
      expect(phases(events)).toEqual(['decided', 'undone', 'redone']);
      expect(events.map((event) => event.changes.length)).toEqual([2, 2, 2]);
    })
  );

  test(
    'move several decisions one at a time, and decisions made later get their own id',
    withDocument(INSERT + REPLACE, ({ editor, events }) => {
      editor.acceptReviewItem(keyOf(editor, 'insert'));
      editor.rejectReviewItem(keyOf(editor, 'replace'));
      const [first, second] = events.map(({ decisionId }) => decisionId);
      expect(first).not.toBe(second);
      for (const type of ['undo', 'undo', 'redo'] as const) editor.exec({ type });
      expect(events.slice(2).map(({ phase, decisionId }) => [phase, decisionId])).toEqual([
        ['undone', second!],
        ['undone', first!],
        ['redone', first!],
      ]);
      // A new decision clears the redo stack, so the second one never comes back.
      editor.acceptReviewItem(keyOf(editor, 'replace'));
      editor.exec({ type: 'redo' });
      expect(events).toHaveLength(6);
      expect(events[5]).toMatchObject({ phase: 'decided' });
      expect([first, second]).not.toContain(events[5]!.decisionId);
    })
  );

  test(
    'report nothing for steps that hold no decision',
    withDocument(INSERT, ({ editor, events }) => {
      editor.acceptReviewItem(keyOf(editor, 'insert'));
      select(editor, 0, 0);
      editor.exec({ type: 'insertText', text: 'Today ' });
      editor.exec({ type: 'undo' });
      editor.exec({ type: 'redo' });
      expect(phases(events)).toEqual(['decided']);
      editor.exec({ type: 'undo' });
      editor.exec({ type: 'undo' });
      expect(phases(events)).toEqual(['decided', 'undone']);
    })
  );

  test(
    'move every decision of a history group that also holds other edits',
    withDocument(INSERT + REPLACE, ({ editor, events }) => {
      const historyGroup = editor.beginHistoryGroup();
      editor.acceptReviewItem(keyOf(editor, 'insert'), { historyGroup });
      select(editor, 0, 0);
      editor.exec({ type: 'insertText', text: 'Today ' }, { historyGroup });
      editor.rejectReviewItem(keyOf(editor, 'replace'), { historyGroup });
      select(editor, 1, 0);
      editor.exec({ type: 'insertText', text: 'Please: ' }, { historyGroup });
      historyGroup.end();
      const [first, second] = events.map(({ decisionId }) => decisionId);
      editor.exec({ type: 'undo' });
      expect(editor.snapshot().canUndo).toBe(false);
      editor.exec({ type: 'redo' });
      expect(events.slice(2).map(({ phase, decisionId }) => [phase, decisionId])).toEqual([
        ['undone', second!],
        ['undone', first!],
        ['redone', first!],
        ['redone', second!],
      ]);
      expect(events.slice(2).map(lines)).toEqual([
        ['Ben replace "coat" rejected'],
        ['Ada insert "nine" accepted'],
        ['Ada insert "nine" accepted'],
        ['Ben replace "coat" rejected'],
      ]);
    })
  );

  test(
    'report an undo of a decision only when something listened while it was made',
    withDocument(INSERT, ({ editor }) => {
      const container = document.createElement('div');
      const quiet = createDocxEditor({
        container,
        document: docx(INSERT),
        author: 'Reviewer',
        modules: [reviewModule()],
      });
      try {
        quiet.acceptReviewItem(keyOf(quiet, 'insert'));
        const heard: ReviewChangesDecidedEvent[] = [];
        quiet.on('reviewChangesDecided', (event) => heard.push(event));
        quiet.exec({ type: 'undo' });
        expect(heard).toEqual([]);
        expect(editor.getReviewItems({ placement: false })).toHaveLength(1);
      } finally {
        quiet.destroy();
      }
    })
  );
});

const movedRow = (half: 'moveFrom' | 'moveTo', id: number) => {
  const insertion = half === 'moveFrom' ? ins(20, 'Ben', run('Extra')) : '';
  const range = `<w:${half}RangeStart ${at(id, 'Ada')} w:name="move1"/>`;
  const content = `<w:${half} ${at(id + 1, 'Ada')}>${run('Moved')}</w:${half}>`;
  const mark = `<w:${half} ${at(id + 2, 'Ada')}/>`;
  return `<w:tr><w:tc>${p(insertion + range + content, mark)}</w:tc></w:tr><w:${half}RangeEnd w:id="${id}"/>`;
};
const movedTable = `<w:tbl><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid>${movedRow('moveTo', 1)}<w:tr><w:tc>${p(run('Fixed'))}</w:tc></w:tr>${movedRow('moveFrom', 5)}</w:tbl>${p('')}`;
for (const bulk of [false, true])
  test(
    `rejecting a row move accepts the source insertion (bulk=${bulk})`,
    withDocument(movedTable, ({ editor, events }) => {
      const result = bulk
        ? editor.exec({ type: 'rejectAllRevisions' })
        : editor.rejectReviewItem(keyOf(editor, 'moveTo'));
      expect(result.ok).toBe(true);
      expect(editor.surface!.session.bodyText()).toContain('Extra');
      expect(lines(events[0])).toContain(`${bulk ? '' : '+'}Ben insert "Extra" accepted`);
    })
  );

test(
  'a throwing listener cannot hide the rest of a grouped undo',
  withDocument(INSERT + REPLACE, ({ editor, events }) => {
    const historyGroup = editor.beginHistoryGroup();
    editor.acceptReviewItem(keyOf(editor, 'insert'), { historyGroup });
    editor.rejectReviewItem(keyOf(editor, 'replace'), { historyGroup });
    historyGroup.end();
    editor.on('reviewChangesDecided', () => {
      throw new Error('undo listener');
    });
    expect(() => editor.exec({ type: 'undo' })).toThrow('undo listener');
    expect(phases(events)).toEqual(['decided', 'decided', 'undone', 'undone']);
  })
);

for (const outer of [ins, del]) {
  for (const inner of [ins, del]) {
    for (const bulk of [false, true]) {
      const nested = inner(7, 'Ada', inner === ins ? run('inside') : struck('inside'));
      const text = outer === ins ? run('outside') : struck('outside');
      test(
        `removing ${outer.name} rejects nested ${inner.name} (bulk=${bulk})`,
        withDocument(
          p(run('A') + outer(6, 'Ben', text + nested) + run('B')),
          ({ editor, events }) => {
            const key = keyOf(editor, outer === ins ? 'insert' : 'delete', 'Ben');
            const result = bulk
              ? editor.exec({ type: outer === ins ? 'rejectAllRevisions' : 'acceptAllRevisions' })
              : outer === ins
                ? editor.rejectReviewItem(key)
                : editor.acceptReviewItem(key);
            expect(result.ok).toBe(true);
            expect(editor.surface!.session.bodyText()).toBe('AB');
            editor.exec({ type: 'undo' });
            editor.exec({ type: 'redo' });
            expect(phases(events)).toEqual(['decided', 'undone', 'redone']);
            for (const event of events)
              expect(event.changes.find((c) => c.item.author === 'Ada')).toMatchObject({
                requested: bulk,
                outcome: 'rejected',
              });
          }
        )
      );
    }
  }
}

test(
  'listeners cannot mutate another listener’s snapshot or the undo record',
  withDocument(INSERT, ({ editor, events }) => {
    editor.on('reviewChangesDecided', ({ changes }) => {
      const item = changes[0]!.item;
      expect(Reflect.set(item, 'text', 'changed')).toBe(false);
      expect(Reflect.set(item.ranges[0]!.start, 'offset', -1)).toBe(false);
    });
    const logged: string[] = [];
    editor.on('reviewChangesDecided', ({ changes }) => logged.push(changes[0]!.item.text));
    editor.acceptReviewItem(keyOf(editor, 'insert'));
    editor.exec({ type: 'undo' });
    editor.exec({ type: 'redo' });
    expect(logged).toEqual(['nine', 'nine', 'nine']);
    expect(events[0]!.changes[0]!.item.text).toBe('nine');
  })
);

test(
  'a refused second operation discards every staged decision',
  withDocument(INSERT, ({ editor, events }) => {
    const result = editor.surface!.applyAutomationOps(() => [
      { op: 'acceptAllRevisions' },
      { op: 'rejectAllRevisions', siteNodeIds: ['absent'] },
    ]);
    expect(result.committed).toBe(false);
    expect(editor.getReviewItems({ placement: false })).toHaveLength(1);
    expect(editor.snapshot().canUndo).toBe(false);
    expect(events).toEqual([]);
    editor.rejectReviewItem(keyOf(editor, 'insert'));
    expect(lines(events[0])).toEqual(['Ada insert "nine" rejected']);
  })
);

test(
  'joining adjacent pieces leaves their suggestion pending',
  withDocument(
    p(ins(1, 'Ada', run('Left')) + ins(2, 'Ben', run(' between ')) + ins(1, 'Ada', run('Right'))),
    ({ editor, events }) => {
      expect(editor.rejectReviewItem(keyOf(editor, 'insert', 'Ben')).ok).toBe(true);
      expect(editor.getReviewItems({ placement: false })).toMatchObject([
        { item: { text: 'LeftRight' } },
      ]);
      editor.exec({ type: 'undo' });
      editor.exec({ type: 'redo' });
      for (const event of events) expect(lines(event)).toEqual(['Ben insert " between " rejected']);
    }
  )
);

test(
  'a new decision abandons the previous redo branch',
  withDocument(INSERT, ({ editor, events }) => {
    editor.acceptReviewItem(keyOf(editor, 'insert'));
    editor.exec({ type: 'undo' });
    editor.rejectReviewItem(keyOf(editor, 'insert'));
    expect(editor.snapshot().canRedo).toBe(false);
    editor.exec({ type: 'undo' });
    editor.exec({ type: 'redo' });
    const [first, , second] = events;
    expect(first!.decisionId).not.toBe(second!.decisionId);
    expect(events.slice(2).map((e) => e.decisionId)).toEqual(Array(3).fill(second!.decisionId));
    expect(phases(events)).toEqual(['decided', 'undone', 'decided', 'undone', 'redone']);
  })
);

const history = (id: number, author: string) =>
  `<w:pPrChange ${at(id, author)}><w:pPr/></w:pPrChange>`;

test(
  'a join reports the formatting suggestion of the paragraph that went away',
  withDocument(
    `<w:p><w:pPr><w:jc w:val="center"/><w:rPr><w:del ${at(9, 'Ada')}/></w:rPr>` +
      `${history(5, 'Cyd')}</w:pPr>${run('First')}</w:p>${p(run('Second'))}${p(run('Third'))}`,
    ({ editor, events }) => {
      const ada = editor
        .getReviewItems({ placement: false })
        .find(({ item }) => item.kind === 'revision' && item.author === 'Ada')!.key;
      expect(editor.acceptReviewItem(ada).ok).toBe(true);
      expect(editor.getReviewItems({ placement: false })).toEqual([]);
      editor.exec({ type: 'undo' });
      expect(editor.getReviewItems({ placement: false })).toHaveLength(2);
      editor.exec({ type: 'redo' });
      expect(phases(events)).toEqual(['decided', 'undone', 'redone']);
      for (const event of events)
        expect(
          event.changes.map(({ item, outcome, requested }) => [item.author, outcome, requested])
        ).toEqual([
          ['Ada', 'accepted', true],
          ['Cyd', 'rejected', false],
        ]);
    }
  )
);

for (const accept of [true, false])
  test(
    `${accept ? 'accepting' : 'rejecting'} paragraph formatting reports only the list change it drops`,
    withDocument(
      `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/><w:ins ${at(7, 'Dee')}/>` +
        `</w:numPr>${history(6, 'Cyd')}</w:pPr>${run('Item')}</w:p>${p(run('End'))}`,
      ({ editor, events }) => {
        const key = editor
          .getReviewItems({ placement: false })
          .find(({ item }) => item.kind === 'revision' && item.author === 'Cyd')!.key;
        const decided = accept ? editor.acceptReviewItem(key) : editor.rejectReviewItem(key);
        expect(decided.ok).toBe(true);
        expect(editor.getReviewItems({ placement: false })).toHaveLength(accept ? 1 : 0);
        editor.exec({ type: 'undo' });
        editor.exec({ type: 'redo' });
        for (const event of events)
          expect(event.changes.map(({ item }) => item.author).sort()).toEqual(
            accept ? ['Cyd'] : ['Cyd', 'Dee']
          );
        expect(events).toHaveLength(3);
      }
    )
  );
