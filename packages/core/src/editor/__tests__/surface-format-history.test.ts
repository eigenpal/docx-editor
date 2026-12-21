import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { createDocxEditor } from '../docx-editor.ts';
import { docx, paragraph } from './paginated-surface-fixtures.ts';
import {
  collectDisposedSurfaces,
  mountTestSurface,
  testViewportHost,
} from './large-surface-cleanup.ts';

// Select All and Bold must still span every w:p (CT_P, ECMA-376
// Part 1 §17.3.1.22), including w:b (CT_OnOff, §17.3.2.1) outside the viewport.
const source = docx(
  Array.from({ length: 4096 }, (_, index) => paragraph('Line' + index)).join('') + '<w:sectPr/>'
);

afterEach(collectDisposedSurfaces);

function open() {
  const { scroller, container } = testViewportHost();
  return mountTestSurface(scroller, (own) => {
    const editor = createDocxEditor({ container, document: source, fonts: [] });
    own(editor);
    expect(editor.exec({ type: 'setEditingMode', mode: 'editing' }).ok).toBe(true);
    const surface = editor.surface!;
    surface.flushPendingInput();
    const key = (key: string) => {
      const event = new KeyboardEvent('keydown', {
        key,
        ctrlKey: key.length === 1,
        bubbles: true,
        cancelable: true,
      });
      container.querySelector('.docx-pages')!.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
    };
    const type = (data: string) => {
      const event = new InputEvent('beforeinput', {
        data,
        inputType: 'insertText',
        bubbles: true,
        cancelable: true,
      });
      container.querySelector('.docx-pages')!.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
    };
    key('a');
    key('b');
    expect(surface.session.packageRevision()).toBe(0);
    return { editor, scroller, surface, session: surface.session, key, type };
  });
}

for (const settle of [false, true]) {
  test('Redo of Backspace ignores Select All after Undo, prior input published ' + settle, () => {
    using fixture = open();
    const { surface, session, key, type } = fixture;
    type('ABC');
    key('Backspace');
    key('z');
    key('a');
    if (settle) surface.flushPendingInput();
    key('y');
    surface.flushPendingInput();
    expect(session.bodyText()).toBe('AB');
    surface.undo();
    expect(session.bodyText()).toBe('ABC');
    surface.redo();
    expect(session.bodyText()).toBe('AB');
  });

  test('two Redos retain the original split after a move, prior input published ' + settle, () => {
    using fixture = open();
    const { surface, session, key, type } = fixture;
    type('ABC');
    key('Enter');
    type('DEF');
    key('z');
    key('z');
    key('ArrowLeft');
    if (settle) surface.flushPendingInput();
    key('y');
    key('y');
    surface.flushPendingInput();
    expect(session.bodyText()).toBe('ABC\nDEF');
  });

  test('Redo restores the caret at the split, later navigation published ' + settle, () => {
    using fixture = open();
    const { surface, session, key, type } = fixture;
    type('ABC');
    key('Enter');
    type('DEF');
    key('z');
    key('ArrowLeft');
    key('z');
    key('y');
    if (settle) surface.flushPendingInput();
    type('N');
    surface.flushPendingInput();
    expect(session.bodyText()).toBe('ABC\nN');
  });

  test('Redo preserves the move before a later edit, split published ' + settle, () => {
    using fixture = open();
    const { surface, session, key, type } = fixture;
    type('ABC');
    key('Enter');
    key('ArrowLeft');
    type('N');
    key('z');
    key('z');
    key('y');
    key('ArrowLeft');
    key('ArrowLeft');
    if (settle) surface.flushPendingInput();
    key('y');
    surface.flushPendingInput();
    expect(session.bodyText()).toBe('ABCN\n');
  });
}

test('the next word toggle reads the caret after the queued replacement and move', () => {
  using fixture = open();
  const { surface, session, key, type } = fixture;
  type('ABC');
  key('ArrowLeft');
  key('b');
  expect(session.packageRevision()).toBe(0);
  expect(surface.formatting().bold).toBe(false);
  type('Z');
  surface.flushPendingInput();
  expect(session.bodyText()).toBe('ABZC');
  expect(serializeOoxmlPart(session.part())).toContain('<w:b w:val="0"/>');
});

test('a toggle at the end of replacement text styles the next keys without waiting for pagination', () => {
  using fixture = open();
  const { surface, session, key, type } = fixture;
  type('ABC');
  key('i');
  expect(session.packageRevision()).toBe(0);
  expect(surface.formatting().italic).toBe(true);
  type('D');
  type('E');
  expect(surface.formatting().italic).toBe(true);
  expect(session.packageRevision()).toBe(0);
  surface.flushPendingInput();
  expect(session.bodyText()).toBe('ABCDE');
  expect(surface.formatting().italic).toBe(true);
  expect(serializeOoxmlPart(session.part())).toContain('<w:i/>');
});

test('a second toggle at the replacement caret disarms the first one', () => {
  using fixture = open();
  const { surface, session, key, type } = fixture;
  type('ABC');
  key('i');
  key('i');
  expect(surface.formatting().italic).toBe(false);
  type('D');
  expect(session.packageRevision()).toBe(0);
  surface.flushPendingInput();
  expect(session.bodyText()).toBe('ABCD');
  expect(serializeOoxmlPart(session.part())).not.toContain('<w:i');
});

for (const settle of [false, true]) {
  test('Undo of styled typing does not rearm the style, published ' + settle, () => {
    using fixture = open();
    const { surface, session, key, type } = fixture;
    type('ABC');
    key('i');
    expect(surface.formatting().italic).toBe(true);
    type('D');
    key('z');
    expect(surface.formatting().italic).toBe(false);
    if (settle) surface.flushPendingInput();
    type('E');
    surface.flushPendingInput();
    expect(session.bodyText()).toBe('ABCE');
    expect(serializeOoxmlPart(session.part())).not.toContain('<w:i/>');
  });

  test('Redo of styled typing keeps its original style, published ' + settle, () => {
    using fixture = open();
    const { surface, session, key, type } = fixture;
    type('ABC');
    key('i');
    type('D');
    key('z');
    if (settle) surface.flushPendingInput();
    key('y');
    surface.flushPendingInput();
    expect(session.bodyText()).toBe('ABCD');
    expect(serializeOoxmlPart(session.part())).toMatch(/<w:i\/>.*?<w:t>D<\/w:t>/);
  });
}

test('a repeated alignment press keeps the earlier command pending and adds no undo step', () => {
  using fixture = open();
  const { surface, session, key, type } = fixture;
  type('ABC');
  key('e');
  key('e');
  expect(session.packageRevision()).toBe(0);
  key('z');
  surface.flushPendingInput();
  expect(session.bodyText()).toBe('ABC');
  expect(serializeOoxmlPart(session.part())).not.toContain('<w:jc');
});

for (const save of [false, true]) {
  test(`Undo restores the range after moving away from a pending format (save ${save})`, async () => {
    using fixture = open();
    const { editor, surface, session, key, type } = fixture;
    const range = surface.state().selection;
    surface.navigate('documentStart');
    surface.navigate('right');
    expect(surface.state().selection.head.offset).toBe(1);
    const bytes = save && editor.save();
    key('z');
    expect(session.packageRevision()).toBe(0);
    expect(surface.state().selection).toEqual(range);
    type('X');
    surface.flushPendingInput();
    if (bytes) expect((await bytes).byteLength).toBeGreaterThan(0);
    expect(session.bodyText()).toBe('X');
    surface.undo();
    expect(surface.state().selection).toEqual(range);
  });
}

test('Save and Undo after a caret toggle keep the preceding replacement intact', async () => {
  using fixture = open();
  const { editor, surface, session, key, type } = fixture;
  type('ABC');
  key('i');
  const saved = editor.save();
  key('z');
  expect(session.packageRevision()).toBe(0);
  expect(surface.formatting().italic).toBe(false);
  surface.flushPendingInput();
  expect((await saved).byteLength).toBeGreaterThan(0);
  expect(session.bodyText()).toBe('ABC');
  expect(surface.formatting().italic).toBe(false);
  surface.redo();
  expect(surface.formatting().italic).toBe(true);
});

test('a partial formatting selection in the replacement survives Undo and Redo', () => {
  using fixture = open();
  const { surface, session, key, type } = fixture;
  type('ABC');
  surface.navigate('left', true);
  key('i');
  expect(session.packageRevision()).toBe(0);
  expect(surface.formatting().italic).toBe(true);
  key('z');
  expect(surface.formatting().italic).toBe(false);
  key('y');
  surface.flushPendingInput();
  expect(session.bodyText()).toBe('ABC');
  expect(serializeOoxmlPart(session.part())).toMatch(/<w:i\/>.*?<w:t>C<\/w:t>/);
});

for (const revision of [1, 2]) {
  test(
    'a change listener at revision ' + revision + ' cannot redirect earlier typing',
    async () => {
      using fixture = open();
      const { editor, scroller, surface, session, key, type } = fixture;
      let called = false;
      editor.on('change', () => {
        if (called || session.packageRevision() !== revision) return;
        called = true;
        editor.exec({ type: 'selectAll' });
      });
      key('ArrowLeft');
      type('Z');
      key('Enter');
      type('more');
      const saved = editor.save();
      surface.flushPendingInput();
      expect(called).toBe(true);
      const reopened = createDocxEditor({ document: await saved, fonts: [] });
      const target = document.createElement('div');
      scroller.append(target);
      try {
        reopened.attach(target);
        expect(reopened.exec({ type: 'setEditingMode', mode: 'editing' }).ok).toBe(true);
        const result = reopened.surface!.session;
        expect(result.paragraphIds()).toHaveLength(4097);
        expect(result.bodyText().startsWith('Z\nmoreLine0\nLine1')).toBe(true);
        expect(result.bodyText().endsWith('Line4095')).toBe(true);
      } finally {
        reopened.destroy();
      }
    }
  );
}

for (const command of ['insertText', 'undo'] as const) {
  test(
    'an editor change listener can ' + command + ' only after earlier typing and Save',
    async () => {
      using fixture = open();
      const { editor, scroller, surface, session, key, type } = fixture;
      let called = false;
      editor.on('change', () => {
        if (called) return;
        called = true;
        const result =
          command === 'insertText'
            ? editor.exec({ type: 'insertText', text: '!' })
            : editor.exec({ type: 'undo' });
        expect(result).toMatchObject({ ok: true, changed: true });
      });
      type('ABC');
      key('Enter');
      type('DEF');
      const saved = editor.save();
      surface.flushPendingInput();
      expect(called).toBe(true);
      expect(session.bodyText()).toBe(command === 'insertText' ? 'ABC\nDEF!' : 'ABC\n');
      const target = document.createElement('div');
      scroller.append(target);
      const reopened = createDocxEditor({ container: target, document: await saved, fonts: [] });
      try {
        expect(reopened.exec({ type: 'setEditingMode', mode: 'editing' }).ok).toBe(true);
        expect(reopened.surface!.session.bodyText()).toBe('ABC\nDEF');
      } finally {
        reopened.destroy();
      }
    }
  );
}

test('Redo keeps moves made before a split and drops only the moves after Undo', () => {
  using fixture = open();
  const { surface, session, key, type } = fixture;
  type('ABCD');
  key('ArrowLeft');
  key('Enter');
  key('z');
  key('ArrowLeft');
  key('y');
  type('X');
  surface.flushPendingInput();
  expect(session.bodyText()).toBe('ABC\nXD');
});

test('typing after Undo uses the new selection and cancels the queued Redo', () => {
  using fixture = open();
  const { surface, session, key, type } = fixture;
  type('ABC');
  key('Backspace');
  key('z');
  key('a');
  type('next');
  surface.flushPendingInput();
  expect(session.bodyText()).toBe('next');
  expect(surface.state().canRedo).toBe(false);
});

test('Find can select a word in a provisional split and type over the live match', () => {
  using fixture = open();
  const { editor, surface, session, key, type } = fixture;
  type('ABC');
  key('Enter');
  type('red red');
  expect(editor.findMatches('Line')).toHaveLength(0);
  const hits = editor.findMatches('red');
  expect(hits).toHaveLength(2);
  expect(editor.selectMatch(hits[1]!).ok).toBe(true);
  type('blue');
  expect(session.packageRevision()).toBe(0);
  surface.flushPendingInput();
  expect(session.bodyText()).toBe('ABC\nred blue');
  expect(surface.state().selection.head).toEqual({
    paragraphId: session.paragraphIds().at(-1)!,
    offset: 8,
  });
  surface.undo();
  expect(session.bodyText()).toBe('ABC\nred red');
});

test('Find rejects a stale match before selecting text in a queued replacement', () => {
  using fixture = open();
  const { editor, surface, session, type } = fixture;
  const old = editor.findMatches('Line4095')[0]!;
  type('updated');
  expect(editor.selectMatch(old).ok).toBe(false);
  type('!');
  expect(session.packageRevision()).toBe(0);
  surface.flushPendingInput();
  expect(session.bodyText()).toBe('updated!');
  expect(surface.state().lastRejection).toBeFalsy();
});

test('Find keeps the address of a match when more typing joins the same undo step', () => {
  using fixture = open();
  const { editor, surface, session, key, type } = fixture;
  type('ABC');
  key('Enter');
  type('fox');
  const match = editor.findMatches('fox')[0]!;
  type('!');
  const second = editor.findMatches('fox!')[0]!;
  type('?');
  expect(session.packageRevision()).toBe(0);
  surface.flushPendingInput();
  expect(editor.selectMatch(match).ok).toBe(true);
  expect(surface.selectedText()).toBe('fox');
  expect(editor.selectMatch(second).ok).toBe(true);
  expect(surface.selectedText()).toBe('fox!');
  surface.undo();
  expect(session.bodyText()).toBe('ABC\n');
});

test('Find results in a new paragraph still address that paragraph after publication', () => {
  using fixture = open();
  const { editor, surface, session, key, type } = fixture;
  type('ABC');
  key('Enter');
  type('fox');
  const match = editor.findMatches('fox')[0]!;
  expect(match).toBeDefined();
  const command = { type: 'replaceMatch', match, text: 'cat' } as const;
  expect(editor.can(command).ok).toBe(true);
  expect(session.packageRevision()).toBe(0);
  surface.flushPendingInput();
  expect(editor.selectMatch(match).ok).toBe(true);
  expect(editor.exec(command).ok).toBe(true);
  expect(session.bodyText()).toBe('ABC\ncat');
});

test('a serialized Find result survives a split, more typing and publication', () => {
  using fixture = open();
  const { editor, surface, session, key, type } = fixture;
  type('fox');
  key('Enter');
  type('fox');
  const found = editor.findMatches('fox')[1]!;
  const match = JSON.parse(JSON.stringify(found)) as typeof found;
  type('!');
  const command = { type: 'replaceMatch', match, text: 'cat' } as const;
  expect(editor.can(command).ok).toBe(true);
  expect(session.packageRevision()).toBe(0);
  surface.flushPendingInput();
  expect(editor.selectMatch({ ...match }).ok).toBe(true);
  expect(surface.state().selection.head.paragraphId).toBe(session.paragraphIds()[1]!);
  expect(editor.exec(command).ok).toBe(true);
  expect(session.bodyText()).toBe('fox\ncat!');
  expect(editor.exec(command)).toMatchObject({ ok: false, code: 'notFound' });
});

test('a Find result cannot target an identical split after undoing the replacement', () => {
  using fixture = open();
  const { editor, surface, session, key, type } = fixture;
  function split() {
    type('ABC');
    key('Enter');
    type('fox');
    return editor.findMatches('fox')[0]!;
  }
  const first = split();
  key('z');
  key('z');
  key('z');
  const next = split();
  expect(session.packageRevision()).toBe(0);
  expect(next.blockId).not.toBe(first.blockId);
  expect(editor.selectMatch(first).ok).toBe(false);
  surface.flushPendingInput();
  expect(editor.exec({ type: 'replaceMatch', match: { ...first }, text: 'wrong' })).toMatchObject({
    ok: false,
    code: 'notFound',
  });
  expect(editor.selectMatch({ ...next }).ok).toBe(true);
  expect(session.bodyText()).toBe('ABC\nfox');
});
