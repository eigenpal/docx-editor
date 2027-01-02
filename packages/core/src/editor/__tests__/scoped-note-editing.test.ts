// Scoped footnote/endnote editing on the paginated surface.
//
// Entering a painted note binds EditorScope { kind: 'note', id: 'footnote:N' },
// routes the body input path through notesPart, and Escape restores body selection.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { zipSync, strToU8, strFromU8, unzipSync } from 'fflate';
import {
  CT,
  mockPagesRect,
  mount,
  noteDoc,
  noteRef,
  press,
  R,
  REL,
  W,
} from './note-surface-fixture.ts';
import { createDocxEditor } from '../docx-editor.ts';
import { MAX_NOTE_PREVIEW_CHARS } from '../surface-note-state.ts';

describe('scoped note editing', () => {
  test('painted notes are not HF furniture and carry scope attrs', () => {
    const { container, surface } = mount(noteDoc());
    const note = container.querySelector(
      '[data-docx-note][data-docx-note-scope="footnote:1"]'
    ) as HTMLElement;
    expect(note).toBeTruthy();
    expect(note.closest('[data-docx-hf]')).toBeNull();
    expect(note.getAttribute('role')).toBe('doc-footnote');
    const sep = container.querySelector('[data-docx-note-separator]');
    expect(sep?.getAttribute('contenteditable')).toBe('false');
    const ref = container.querySelector('[data-docx-note-ref]') as HTMLElement;
    expect(ref?.dataset.docxNoteScope).toBe('footnote:1');
    surface.destroy();
  });

  test('enterNote opens notesPart scope; typing stays in the note', () => {
    const { surface } = mount(noteDoc());
    expect(surface.enterNote('footnote:1')).toBe(true);
    expect(surface.activeScope()).toEqual({ kind: 'note', id: 'footnote:1' });
    // The generated noteRef atom occupies offset 0; editing starts after the mark.
    expect(surface.state().selection).toEqual({
      anchor: { paragraphId: '/word/footnotes.xml#0.2.0', offset: 1 },
      head: { paragraphId: '/word/footnotes.xml#0.2.0', offset: 1 },
    });
    surface.type('!');
    const noteText = surface.session.storyText({ kind: 'notesPart', noteKind: 'footnote' });
    expect(noteText).toContain('!');
    expect(surface.session.bodyText()).toContain('Body');
    expect(surface.session.bodyText()).not.toContain('!');
    surface.destroy();
  });

  test('note caret is parented into the note story instead of body page content', () => {
    const { container, surface } = mount(noteDoc());
    const pages = container.querySelector<HTMLElement>('.docx-pages')!;
    pages.focus();
    expect(surface.enterNote('footnote:1')).toBe(true);
    const caret = container.querySelector<HTMLElement>('[data-docx-caret]');
    expect(caret).toBeTruthy();
    expect(caret?.parentElement?.dataset.docxNoteScope).toBe('footnote:1');
    expect(caret?.parentElement?.matches('[data-docx-note]')).toBe(true);
    surface.destroy();
  });

  test('Escape / exitNote restores prior body selection', () => {
    const { surface } = mount(noteDoc());
    const bodyIds = surface.session.paragraphIds();
    const first = bodyIds[0]!;
    surface.setSelection({
      anchor: { paragraphId: first, offset: 0 },
      head: { paragraphId: first, offset: 4 },
    });
    const saved = surface.state().selection;
    expect(surface.enterNote('footnote:1')).toBe(true);
    surface.exitNote();
    expect(surface.activeScope()).toEqual({ kind: 'body' });
    expect(surface.state().selection).toEqual(saved);
    surface.destroy();
  });

  test('select-all stays inside the open note story', () => {
    const { surface } = mount(noteDoc());
    expect(surface.enterNote('footnote:1')).toBe(true);
    surface.selectAll();
    const { anchor, head } = surface.state().selection;
    // Layout-scoped order (not whole notesPart) keeps separator notes out.
    const note = surface
      .layout()
      .pages.flatMap((p) => p.footnotes?.notes ?? [])
      .find((n) => n.scopeId === 'footnote:1');
    const noteIds = new Set(
      (note?.fragments ?? []).filter((f) => f.kind === 'paragraph').map((f) => f.paragraphId)
    );
    expect(noteIds.has(anchor.paragraphId)).toBe(true);
    expect(noteIds.has(head.paragraphId)).toBe(true);
    surface.destroy();
  });

  test('arrow navigation stays inside the open note story', () => {
    const { surface } = mount(noteDoc());
    expect(surface.enterNote('footnote:1')).toBe(true);
    const before = surface.state().selection.head;
    surface.navigate('right');
    const after = surface.state().selection.head;
    expect(after.paragraphId).toBe(before.paragraphId);
    expect(after.offset).toBe(before.offset + 1);
    surface.destroy();
  });

  test('formatting applies inside the note scope', () => {
    const { surface } = mount(noteDoc());
    expect(surface.enterNote('footnote:1')).toBe(true);
    const note = surface
      .layout()
      .pages.flatMap((p) => p.footnotes?.notes ?? [])
      .find((n) => n.scopeId === 'footnote:1');
    const fragment = note?.fragments.find((f) => f.kind === 'paragraph');
    expect(fragment).toBeTruthy();
    if (!fragment || fragment.kind !== 'paragraph') throw new Error('missing note paragraph');
    // Skip projected noteRef span; format the authored text run.
    const textSpan = fragment.lines
      .flatMap((line) => line.spans)
      .find((span) => span.text.includes('Note') && !span.projected);
    expect(textSpan).toBeTruthy();
    surface.setSelection({
      anchor: { paragraphId: fragment.paragraphId, offset: textSpan!.range.start },
      head: { paragraphId: fragment.paragraphId, offset: textSpan!.range.end },
    });
    surface.toggleRunProperty('b');
    expect(surface.formatting().bold).toBe(true);
    surface.destroy();
  });

  test('insertNote / deleteNote wire through Editor facade', () => {
    const bytes = noteDoc();
    const editor = createDocxEditor({ document: bytes });
    const host = document.createElement('div');
    document.body.append(host);
    editor.attach(host);
    expect(editor.can({ type: 'insertNote', noteKind: 'endnote' }).ok).toBe(true);
    expect(editor.exec({ type: 'insertNote', noteKind: 'endnote' }).ok).toBe(true);
    const snap = editor.snapshot();
    expect(snap).toBeTruthy();
    editor.detach();
  });

  test('note preview text is bounded before React hover chrome receives it', () => {
    const editor = createDocxEditor({ document: noteDoc('x'.repeat(MAX_NOTE_PREVIEW_CHARS * 3)) });
    const host = document.createElement('div');
    document.body.append(host);
    editor.attach(host);
    const preview = editor.getNotePreviewText('footnote:1');
    expect(preview).not.toBeNull();
    expect(preview!.length).toBe(MAX_NOTE_PREVIEW_CHARS);
    editor.detach();
  });

  // A new note is the reference mark (`w:footnoteRef`, ECMA-376 Part 1, 17.11.13;
  // `w:endnoteRef`, 17.11.6) and one space, and the caret goes after the space.
  for (const noteKind of ['footnote', 'endnote'] as const) {
    test(`insertNote opens the new ${noteKind} after its mark and a space`, () => {
      const { surface } = mount(noteDoc());
      expect(surface.insertNote(noteKind)).toBe(true);
      const scope = surface.activeScope();
      expect(scope.kind).toBe('note');
      if (scope.kind !== 'note') throw new Error('new note did not open');
      expect(scope.id).toMatch(new RegExp(`^${noteKind}:\\d+$`));
      expect(surface.state().selection.anchor.offset).toBe(2);
      surface.type('New note');
      // U+FFFC stands for the mark in story text. The new note is the last one.
      const text = surface.session.storyText({ kind: 'notesPart', noteKind });
      expect(text.split('\n').at(-1)).toBe('\uFFFC New note');
      surface.destroy();
    });
  }

  test('a new note opened again before typing keeps the caret after its space', () => {
    const { surface } = mount(noteDoc());
    expect(surface.insertNote('footnote')).toBe(true);
    const scope = surface.activeScope();
    if (scope.kind !== 'note') throw new Error('new note did not open');
    surface.exitNote();
    expect(surface.enterNote(scope.id)).toBe(true);
    expect(surface.state().selection.anchor.offset).toBe(2);
    surface.type('Later');
    const text = surface.session.storyText({ kind: 'notesPart', noteKind: 'footnote' });
    expect(text.split('\n').at(-1)).toBe('\uFFFC Later');
    surface.destroy();
  });

  test('a note whose first paragraph holds only a space opens before the space', () => {
    const { surface } = mount(noteDoc(' </w:t></w:r></w:p><w:p><w:r><w:t>Second'));
    expect(surface.enterNote('footnote:1')).toBe(true);
    expect(surface.state().selection.anchor.offset).toBe(1);
    surface.destroy();
  });

  // The caret moves past the space only when the space is all of the note text.
  for (const [noteText, offset] of [
    ['Note text', 1],
    [' Note text', 1],
    [' ', 2],
  ] as const) {
    test(`a note that holds ${JSON.stringify(noteText)} opens with the caret at ${offset}`, () => {
      const { surface } = mount(noteDoc(noteText));
      expect(surface.enterNote('footnote:1')).toBe(true);
      expect(surface.state().selection.anchor.offset).toBe(offset);
      surface.destroy();
    });
  }

  test('undo reverts a note-scoped type in one step', () => {
    const { surface } = mount(noteDoc());
    expect(surface.enterNote('footnote:1')).toBe(true);
    const before = surface.session.storyText({ kind: 'notesPart', noteKind: 'footnote' });
    surface.type('Z');
    expect(surface.session.storyText({ kind: 'notesPart', noteKind: 'footnote' })).not.toBe(before);
    surface.undo();
    expect(surface.session.storyText({ kind: 'notesPart', noteKind: 'footnote' })).toBe(before);
    surface.destroy();
  });

  test('one press on a body note reference keeps the caret in the body', () => {
    const { container, surface } = mount(noteDoc());
    mockPagesRect(container);
    const ref = container.querySelector('[data-docx-note-ref]') as HTMLElement;
    expect(ref?.dataset.docxNoteScope).toBe('footnote:1');
    press(ref);
    expect(surface.activeScope()).toEqual({ kind: 'body' });
    const notesBefore = surface.session.storyText({ kind: 'notesPart', noteKind: 'footnote' });
    surface.type('X');
    expect(surface.session.storyText({ kind: 'notesPart', noteKind: 'footnote' })).toBe(
      notesBefore
    );
    expect(surface.session.storyText({ kind: 'body' })).toContain('X');
    surface.destroy();
  });

  test('root listener: double press on a note reference enters the note; Escape returns body', () => {
    const { container, surface } = mount(noteDoc());
    const pages = mockPagesRect(container);
    const ref = container.querySelector('[data-docx-note-ref]') as HTMLElement;
    press(ref);
    const second = press(container.querySelector('[data-docx-note-ref]') as HTMLElement);
    expect(second.defaultPrevented).toBe(true);
    expect(surface.activeScope()).toEqual({ kind: 'note', id: 'footnote:1' });
    pages.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    );
    expect(surface.activeScope()).toEqual({ kind: 'body' });
    surface.destroy();
  });

  test('a press beside a note reference, then one on it, does not open the note', () => {
    const { container, surface } = mount(noteDoc());
    const pages = mockPagesRect(container);
    press(pages);
    press(container.querySelector('[data-docx-note-ref]') as HTMLElement);
    expect(surface.activeScope()).toEqual({ kind: 'body' });
    surface.destroy();
  });

  test('a triple or quadruple press on a note reference keeps the note open', () => {
    for (const presses of [3, 4]) {
      const { container, surface } = mount(noteDoc());
      mockPagesRect(container);
      const events = Array.from({ length: presses }, () => press(noteRef(container)));
      expect(surface.activeScope()).toEqual({ kind: 'note', id: 'footnote:1' });
      // The presses after the navigation are swallowed, not passed to the text below.
      expect(events.slice(2).every((event) => event.defaultPrevented)).toBe(true);
      surface.destroy();
    }
  });

  test('viewing mode: a double press on a note reference selects the word', () => {
    const { container, surface } = mount(noteDoc());
    const pages = mockPagesRect(container);
    surface.setEditingMode('view');
    // Aim at the superscript w:footnoteReference (CT_FtnEdnRef, ECMA-376 Part 1 §17.11.14).
    const page = surface.layout().pages[0]!;
    const paragraph = page.fragments.find((block) => block.kind === 'paragraph')!;
    const mark = paragraph.lines[0]!.spans.find((span) => span.noteNav?.scopeId === 'footnote:1')!;
    const point = {
      clientX: page.contentBox.x + mark.box.x + mark.box.width / 2,
      clientY: page.contentBox.y + mark.box.y + mark.box.height / 2,
    };
    press(noteRef(container), point);
    press(noteRef(container), point);
    expect(surface.activeScope()).toEqual({ kind: 'body' });
    expect(surface.selectedText()).toBe('Body1');

    // Beside the reference, the same gesture leaves a caret after the word.
    const beside = { ...point, clientX: point.clientX + 24 };
    press(pages, beside);
    press(pages, beside);
    expect(surface.activeScope()).toEqual({ kind: 'body' });
    const end = { paragraphId: paragraph.paragraphId, offset: 'Body1'.length };
    expect(surface.state().selection).toEqual({ anchor: end, head: end });
    surface.destroy();
  });

  test('a press on one reference, then on the next one, opens neither note', () => {
    const { container, surface } = mount(noteDoc('Note text', 2));
    mockPagesRect(container);
    press(noteRef(container, 'footnote:1'));
    press(noteRef(container, 'footnote:2'));
    expect(surface.activeScope()).toEqual({ kind: 'body' });
    surface.destroy();
  });

  test('a Shift press on a note reference extends the selection and does not open the note', () => {
    const { container, surface } = mount(noteDoc());
    mockPagesRect(container);
    press(noteRef(container));
    press(noteRef(container), { shiftKey: true });
    expect(surface.activeScope()).toEqual({ kind: 'body' });
    surface.destroy();
  });

  test('a secondary press between two presses on a reference ends the double click', () => {
    const { container, surface } = mount(noteDoc());
    mockPagesRect(container);
    press(noteRef(container));
    press(noteRef(container), { button: 2 });
    press(noteRef(container));
    expect(surface.activeScope()).toEqual({ kind: 'body' });
    surface.destroy();
  });

  test('a fast third press after a slow double click keeps the caret in the open note', () => {
    const { container, surface } = mount(noteDoc());
    mockPagesRect(container);
    const realNow = Date.now;
    let now = realNow();
    Date.now = () => now;
    try {
      // Two presses past the engine window, so the adapter's `dblclick` opens the note.
      press(noteRef(container));
      now += 800;
      press(noteRef(container));
      expect(surface.enterNote('footnote:1')).toBe(true);
      surface.navigate('right');
      const caret = surface.state().selection.head;
      now += 100;
      const third = press(noteRef(container));
      expect(third.defaultPrevented).toBe(true);
      expect(surface.activeScope()).toEqual({ kind: 'note', id: 'footnote:1' });
      expect(surface.state().selection.head).toEqual(caret);
    } finally {
      Date.now = realNow;
    }
    surface.destroy();
  });

  test('note mark: one press stays in the note, a double press returns to the body', () => {
    const { container, surface } = mount(noteDoc());
    mockPagesRect(container);
    expect(surface.enterNote('footnote:1')).toBe(true);
    const mark = container.querySelector('[data-docx-note-mark-back]') as HTMLElement;
    expect(mark).toBeTruthy();
    // A point off the body text, so the first press does not leave the note on its own.
    const offBody = { clientX: 10, clientY: 10 };
    press(mark, offBody);
    expect(surface.activeScope()).toEqual({ kind: 'note', id: 'footnote:1' });
    press(container.querySelector('[data-docx-note-mark-back]') as HTMLElement, offBody);
    expect(surface.activeScope()).toEqual({ kind: 'body' });
    surface.destroy();
  });

  test('a click or double click on the open note reference keeps the note and its caret', () => {
    const { container, surface } = mount(noteDoc());
    mockPagesRect(container);
    const realNow = Date.now;
    let now = realNow();
    Date.now = () => now;
    try {
      expect(surface.enterNote('footnote:1')).toBe(true);
      surface.navigate('right');
      const caret = surface.state().selection.head;
      for (const presses of [1, 2]) {
        now += 2_000;
        const events = Array.from({ length: presses }, () => press(noteRef(container)));
        expect(events.every((event) => event.defaultPrevented)).toBe(true);
        expect(surface.activeScope()).toEqual({ kind: 'note', id: 'footnote:1' });
        expect(surface.state().selection.head).toEqual(caret);
      }
      // A press on the body text still leaves the note.
      now += 2_000;
      press(container.querySelector<HTMLElement>('.docx-pages')!);
      expect(surface.activeScope()).toEqual({ kind: 'body' });
    } finally {
      Date.now = realNow;
    }
    surface.destroy();
  });

  test('entering a citation reveals its note instead of leaving an off-screen scope open', () => {
    const scroller = document.createElement('div');
    scroller.className = 'docx-editor__scroll-container';
    document.body.append(scroller);
    const { container, surface } = mount(noteDoc());
    scroller.append(container);
    Object.defineProperty(scroller, 'clientHeight', { value: 200, configurable: true });
    Object.defineProperty(scroller, 'scrollHeight', { value: 10_000, configurable: true });
    let revealedTop: number | null = null;
    scroller.scrollTo = ((options: ScrollToOptions) => {
      revealedTop = options.top ?? null;
    }) as typeof scroller.scrollTo;

    expect(surface.enterNote('footnote:1')).toBe(true);
    expect(revealedTop).not.toBeNull();
    expect(revealedTop!).toBeGreaterThan(0);
    expect(surface.activeScope()).toEqual({ kind: 'note', id: 'footnote:1' });

    surface.destroy();
    scroller.remove();
  });

  test('note hyperlink owns footnotes rels; undo restores; no stray body relationship', () => {
    const { surface } = mount(noteDoc('Note text'));
    expect(surface.enterNote('footnote:1')).toBe(true);
    const paragraphId = surface.state().selection.head.paragraphId;
    // Skip the projected noteRef atom at offset 0; wrap "Note".
    surface.setSelection({
      anchor: { paragraphId, offset: 1 },
      head: { paragraphId, offset: 5 },
    });
    expect(surface.hyperlinks.applyHyperlink({ url: 'https://example.com/note' })).toBe(true);

    const pkg = surface.session.currentPackage();
    const notesPart = surface.session.partFor({ kind: 'notesPart', noteKind: 'footnote' })!;
    expect(
      pkg.externalTargets.some(
        (entry) =>
          entry.ownerPart === notesPart.name && entry.rawTarget === 'https://example.com/note'
      )
    ).toBe(true);
    expect(
      pkg.externalTargets.some(
        (entry) =>
          entry.ownerPart === pkg.mainDocumentPart && entry.rawTarget === 'https://example.com/note'
      )
    ).toBe(false);
    expect(JSON.stringify(notesPart.root)).toContain('"kind":"hyperlink"');
    // Place the caret inside the wrapped range so linkAtCaret does not depend on the
    // post-insert boundary the commit lands on.
    surface.setSelection({
      anchor: { paragraphId, offset: 2 },
      head: { paragraphId, offset: 2 },
    });
    expect(surface.hyperlinks.linkAtCaret()?.href).toBe('https://example.com/note');

    surface.undo();
    expect(surface.hyperlinks.linkAtCaret()).toBeNull();
    expect(
      JSON.stringify(surface.session.partFor({ kind: 'notesPart', noteKind: 'footnote' })!.root)
    ).not.toContain('"kind":"hyperlink"');
    expect(
      surface.session
        .currentPackage()
        .externalTargets.some(
          (entry) =>
            entry.ownerPart === pkg.mainDocumentPart &&
            entry.rawTarget === 'https://example.com/note'
        )
    ).toBe(false);
    surface.destroy();
  });

  test('arrow navigation across note continuations retargets caret host page', () => {
    const noteParas = Array.from(
      { length: 40 },
      (_, i) => `<w:p><w:r><w:t>Note line ${i} ${'x'.repeat(40)}</w:t></w:r></w:p>`
    ).join('');
    const bytes = zipSync({
      '[Content_Types].xml': strToU8(
        `<Types xmlns="${CT}">` +
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
          '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
          '<Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/>' +
          '</Types>'
      ),
      '_rels/.rels': strToU8(
        `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
      ),
      'word/_rels/document.xml.rels': strToU8(
        `<Relationships xmlns="${REL}"><Relationship Id="rIdFn" Type="${R}/footnotes" Target="footnotes.xml"/></Relationships>`
      ),
      'word/document.xml': strToU8(
        `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>` +
          `<w:p><w:r><w:t>Body</w:t></w:r>` +
          `<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr>` +
          `<w:footnoteReference w:id="1"/></w:r></w:p>` +
          '<w:sectPr><w:pgSz w:w="12240" w:h="7200"/><w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720"/></w:sectPr>' +
          '</w:body></w:document>'
      ),
      'word/footnotes.xml': strToU8(
        `<w:footnotes xmlns:w="${W}">` +
          `<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>` +
          `<w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>` +
          `<w:footnote w:id="1">${noteParas}</w:footnote>` +
          '</w:footnotes>'
      ),
    });
    const { surface, container } = mount(bytes);
    const pages = container.querySelector<HTMLElement>('.docx-pages')!;
    pages.focus();

    const occurrences = surface
      .layout()
      .pages.flatMap((page) =>
        (page.footnotes?.notes ?? [])
          .filter((note) => note.scopeId === 'footnote:1')
          .map((note) => ({ pageIndex: page.index, continuation: !!note.continuation }))
      );
    expect(occurrences.length).toBeGreaterThan(1);
    expect(occurrences.some((entry) => entry.continuation)).toBe(true);

    const firstPage = occurrences[0]!.pageIndex;
    expect(surface.enterNote('footnote:1', undefined, firstPage)).toBe(true);
    expect(surface.activeScope()).toEqual({ kind: 'note', id: 'footnote:1' });

    const caretPage = () => {
      const caret = container.querySelector<HTMLElement>('[data-docx-caret]');
      expect(caret).toBeTruthy();
      return Number(caret!.closest<HTMLElement>('[data-page-index]')?.dataset.pageIndex);
    };
    expect(caretPage()).toBe(firstPage);

    let crossed = false;
    for (let step = 0; step < 400; step += 1) {
      const before = surface.state().selection.head;
      surface.navigate('down');
      const after = surface.state().selection.head;
      if (after.paragraphId === before.paragraphId && after.offset === before.offset) break;
      const hostPage = caretPage();
      if (hostPage !== firstPage) {
        crossed = true;
        expect(surface.activeScope()).toEqual({ kind: 'note', id: 'footnote:1' });
        expect(hostPage).toBeGreaterThan(firstPage);
        break;
      }
    }
    expect(crossed).toBe(true);
    surface.destroy();
  });
});

test('the caret after a footnote number uses the empty text run, including its bold setting', () => {
  const files = unzipSync(noteDoc(''));
  const name = 'word/footnotes.xml';
  files[name] = strToU8(
    strFromU8(files[name]!).replace(
      '<w:footnoteRef/>',
      '<w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteRef/></w:r><w:r><w:rPr><w:b/></w:rPr>'
    )
  );
  const { surface, container } = mount(zipSync(files));
  try {
    expect(surface.enterNote('footnote:1')).toBe(true);
    expect(surface.formatting().superscript).toBe(false);
    expect(surface.formatting().bold).toBe(true);
    surface.type('Again');
    expect(surface.formatting().bold).toBe(true);
    expect(surface.formatting().superscript).toBe(false);
    expect(surface.session.storyText({ kind: 'notesPart', noteKind: 'footnote' })).toContain(
      'Again'
    );
  } finally {
    surface.destroy();
    container.remove();
  }
});
