import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import type { EditorModule } from '../../contracts/modules.ts';
import { collectReviewItems } from '../../store/index.ts';
import { createDocxEditor } from '../index.ts';
import { createDocumentSearch } from '../document-search.ts';
import { watchHighlights } from '../watch-highlights.ts';
import { beginEditorPreview } from '../editor-preview.ts';
import { linesOf } from '../../layout/semantic-records.ts';
import { docx as withSettings } from './replace-all-matches-fixture.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

function docx(body: string, styles?: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
        (styles
          ? '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>'
          : '') +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`
    ),
    ...(styles
      ? {
          'word/styles.xml': strToU8(`<w:styles xmlns:w="${W}">${styles}</w:styles>`),
          'word/_rels/document.xml.rels': strToU8(
            `<Relationships xmlns="${REL}"><Relationship Id="rStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`
          ),
        }
      : {}),
  });
}

function reviewModule(): EditorModule {
  return {
    id: 'review',
    review: {
      displayModes: ['all-markup', 'proposed', 'original'],
      collectReviewItems,
      revisionItemsOfParagraph: () => [],
    },
  };
}

test('changing display mode restores original formatting without changing document, selection, or history', async () => {
  const container = document.createElement('div');
  const editor = createDocxEditor({
    container,
    modules: [reviewModule()],
    document: docx(
      '<w:p><w:pPr><w:jc w:val="right"/><w:pPrChange w:id="4" w:author="Ada"><w:pPr><w:jc w:val="left"/></w:pPr></w:pPrChange></w:pPr><w:r><w:rPr><w:b/><w:sz w:val="28"/><w:rPrChange w:id="1" w:author="Ada"><w:rPr><w:sz w:val="24"/></w:rPr>' +
        '</w:rPrChange></w:rPr><w:t>Base</w:t></w:r>' +
        '<w:ins w:id="2" w:author="Ada"><w:r><w:t>Added</w:t></w:r></w:ins>' +
        '<w:del w:id="3" w:author="Grace"><w:r><w:delText>Deleted</w:delText></w:r></w:del></w:p>'
    ),
  });
  try {
    const surface = editor.surface!;
    const before = new Uint8Array(await editor.save());
    const revision = editor.getDocumentHandle().revision;
    const position = { paragraphId: surface.session.paragraphIds()[0]!, offset: 2 };
    surface.setSelection({ anchor: position, head: position });
    const spans = () => linesOf(surface.layout()).flatMap((line) => line.spans);
    const text = () =>
      spans()
        .map((span) => span.text)
        .join('');
    expect(text()).toBe('BaseAddedDeleted');
    expect(spans()[0]!.style.bold).toBe(true);

    surface.setRevisionDisplayMode('original');
    expect(surface.revisionDisplayMode()).toBe('original');
    expect(text()).toBe('BaseDeleted');
    expect(spans()[0]!.style.bold).toBe(false);
    expect(editor.snapshot().formatting).toMatchObject({
      bold: false,
      fontSizePt: 12,
      alignment: 'left',
    });
    expect(surface.state().selection).toEqual({ anchor: position, head: position });
    surface.setRevisionDisplayMode('proposed');
    expect(text()).toBe('BaseAdded');
    expect(spans()[0]!.style.bold).toBe(true);
    expect(editor.snapshot().formatting).toMatchObject({
      bold: true,
      fontSizePt: 14,
      alignment: 'right',
    });
    surface.setRevisionDisplayMode('all-markup');
    expect(text()).toBe('BaseAddedDeleted');
    expect(surface.state().selection).toEqual({ anchor: position, head: position });
    expect(editor.getDocumentHandle().revision).toBe(revision);
    expect(editor.snapshot().canUndo).toBe(false);
    expect(new Uint8Array(await editor.save())).toEqual(before);

    surface.setRevisionAuthorVisible('Grace', false);
    editor.setTrackedChangesFilter((item) => item.author !== 'Ada', 'reject');
    surface.setRevisionDisplayMode('original');
    expect(text()).toBe('Base');
    expect(spans()[0]!.style.bold).toBe(false);
    surface.setRevisionDisplayMode('proposed');
    expect(text()).toBe('Base');
    expect(spans()[0]!.style.bold).toBe(false);
    expect([...surface.hiddenRevisionAuthors()]).toEqual(['Grace']);
    expect(new Uint8Array(await editor.save())).toEqual(before);
    editor.destroy();
    surface.setRevisionDisplayMode('original');
    expect(surface.revisionDisplayMode()).toBe('proposed');
  } finally {
    editor.destroy();
  }
});

for (const inCell of [false, true]) {
  test(`empty ${inCell ? 'cell' : 'body'} paragraphs report the displayed mark formatting`, () => {
    const paragraph =
      '<w:p><w:pPr><w:rPr><w:b/><w:sz w:val="28"/>' +
      '<w:rPrChange w:id="1" w:author="Ada"><w:rPr><w:sz w:val="24"/></w:rPr></w:rPrChange>' +
      '</w:rPr></w:pPr></w:p>';
    const body = inCell
      ? '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="6000"/></w:tblGrid><w:tr><w:tc><w:tcPr/>' +
        paragraph +
        '</w:tc></w:tr></w:tbl>'
      : paragraph;
    const editor = createDocxEditor({
      container: document.createElement('div'),
      document: docx(body),
      modules: [reviewModule()],
    });
    try {
      const surface = editor.surface!;
      const position = { paragraphId: surface.session.paragraphIds()[0]!, offset: 0 };
      surface.setSelection({ anchor: position, head: position });
      expect(editor.snapshot().formatting).toMatchObject({ bold: true, fontSizePt: 14 });
      surface.setRevisionDisplayMode('original');
      expect(editor.snapshot().formatting).toMatchObject({ bold: false, fontSizePt: 12 });
      surface.setRevisionDisplayMode('proposed');
      expect(editor.snapshot().formatting).toMatchObject({ bold: true, fontSizePt: 14 });
    } finally {
      editor.destroy();
    }
  });
}

test('empty paragraphs follow their displayed paragraph style and report mixed selected sizes', () => {
  const styles =
    '<w:style w:type="paragraph" w:styleId="Small"><w:name w:val="Small"/>' +
    '<w:rPr><w:i/><w:sz w:val="24"/></w:rPr></w:style>' +
    '<w:style w:type="paragraph" w:styleId="Large"><w:name w:val="Large"/>' +
    '<w:rPr><w:b/><w:sz w:val="40"/></w:rPr></w:style>';
  const body =
    '<w:p><w:pPr><w:pStyle w:val="Large"/><w:pPrChange w:id="1" w:author="Ada">' +
    '<w:pPr><w:pStyle w:val="Small"/></w:pPr></w:pPrChange></w:pPr></w:p>' +
    '<w:p><w:pPr><w:rPr><w:sz w:val="28"/></w:rPr></w:pPr></w:p>';
  const editor = createDocxEditor({
    container: document.createElement('div'),
    document: docx(body, styles),
    modules: [reviewModule()],
  });
  try {
    const surface = editor.surface!;
    const ids = surface.session.paragraphIds();
    const position = { paragraphId: ids[0]!, offset: 0 };
    surface.setSelection({ anchor: position, head: position });
    expect(editor.snapshot().formatting).toMatchObject({
      bold: true,
      italic: false,
      fontSizePt: 20,
      styleId: 'Large',
    });
    surface.setRevisionDisplayMode('original');
    expect(editor.snapshot().formatting).toMatchObject({
      bold: false,
      italic: true,
      fontSizePt: 12,
      styleId: 'Small',
    });
    surface.setRevisionDisplayMode('proposed');
    expect(editor.snapshot().formatting).toMatchObject({
      bold: true,
      italic: false,
      fontSizePt: 20,
      styleId: 'Large',
    });
    surface.setSelection({ anchor: position, head: { paragraphId: ids[1]!, offset: 0 } });
    expect(surface.formatting().fontSizeHalfPoints).toBeNull();
  } finally {
    editor.destroy();
  }
});

const change =
  '<w:p><w:r><w:t xml:space="preserve">At </w:t></w:r>' +
  '<w:del w:id="1" w:author="Jo"><w:r><w:delText>nine</w:delText></w:r></w:del>' +
  '<w:ins w:id="2" w:author="Jo"><w:r><w:t>ten</w:t></w:r></w:ins></w:p>';
const hidden = withSettings(change, '<w:revisionView w:insDel="off"/>');

test('each document supplies its opening view until a reader chooses a mode', async () => {
  const editor = createDocxEditor({
    container: document.createElement('div'),
    modules: [reviewModule()],
    document: hidden,
  });
  try {
    const text = () =>
      linesOf(editor.surface!.layout())
        .flatMap((line) => line.spans)
        .map((span) => span.text)
        .join('');
    const assertMode = (mode: 'original' | 'all-markup' | 'proposed', expected: string) => {
      expect(editor.snapshot().reviewDisplayMode).toBe(mode);
      expect(editor.isActive({ type: 'setReviewDisplayMode', mode })).toBe(true);
      expect(text()).toBe(expected);
    };
    assertMode('proposed', 'At ten');
    expect(editor.getReviewItems({ placement: false, pairReplacements: false })).toHaveLength(2);
    editor.load(withSettings(change, '<w:revisionView w:markup="false"/>'));
    assertMode('all-markup', 'At nineten');
    editor.load(withSettings(change, '<w:revisionView w:markup="true" w:insDel="0"/>'));
    assertMode('proposed', 'At ten');
    const before = new Uint8Array(await editor.save());
    expect(editor.exec({ type: 'setReviewDisplayMode', mode: 'original' }).ok).toBe(true);
    assertMode('original', 'At nine');
    expect(editor.snapshot().canUndo).toBe(false);
    expect(new Uint8Array(await editor.save())).toEqual(before);
    editor.load(hidden);
    assertMode('original', 'At nine');
    expect(editor.exec({ type: 'setReviewDisplayMode', mode: 'all-markup' }).ok).toBe(true);
    assertMode('all-markup', 'At nineten');
  } finally {
    editor.destroy();
  }
});

test('an explicit host setting wins over saved content revision visibility', () => {
  const editor = createDocxEditor({
    container: document.createElement('div'),
    document: hidden,
    modules: [reviewModule()],
    reviewDisplayMode: 'all-markup',
  });
  try {
    expect(editor.surface!.revisionDisplayMode()).toBe('all-markup');
    expect(editor.snapshot().reviewDisplayMode).toBe('all-markup');
    expect(
      linesOf(editor.surface!.layout())
        .flatMap((line) => line.spans)
        .some((span) => span.text === 'nine')
    ).toBe(true);
  } finally {
    editor.destroy();
  }
});

test('without a review module, hidden insertions paint as ordinary text', () => {
  const editor = createDocxEditor({ container: document.createElement('div'), document: hidden });
  try {
    const insertion = () =>
      linesOf(editor.surface!.layout())
        .flatMap((line) => line.spans)
        .find((span) => span.text === 'ten')!;
    expect(insertion().revisions?.length ?? 0).toBe(0);
    editor.load(withSettings(change, '<w:revisionView w:insDel="true"/>'));
    expect(insertion().revisions?.length).toBe(1);
    expect(editor.snapshot().reviewDisplayMode).toBe('proposed');
  } finally {
    editor.destroy();
  }
});

const mixed = change.replace(
  '<w:r><w:t',
  '<w:r><w:rPr><w:b/><w:rPrChange w:id="4" w:author="Jo"><w:rPr/></w:rPrChange></w:rPr><w:t'
);

function openMixed(flags: string) {
  const container = document.createElement('div');
  const editor = createDocxEditor({
    container,
    modules: [reviewModule()],
    document: withSettings(mixed, '<w:revisionView ' + flags + '/>'),
  });
  const spans = () => linesOf(editor.surface!.layout()).flatMap((line) => line.spans);
  const markup = () =>
    Array.from(container.querySelectorAll('[data-revision-kind]'), (mark) =>
      mark.getAttribute('data-revision-kind')
    );
  return {
    editor,
    container,
    markup,
    spans,
    shown: () =>
      spans()
        .map((span) => span.text)
        .join(''),
  };
}

test('a saved content filter leaves formatting revisions visible until the reader switches modes', () => {
  for (const flags of ['w:insDel="0" w:formatting="1"', 'w:insDel="false"']) {
    const { editor, markup, shown } = openMixed(flags);
    try {
      expect(shown()).toBe('At ten');
      expect(markup()).toEqual(['format']);
      expect(editor.getReviewItems({ placement: false, pairReplacements: false })).toHaveLength(3);
      expect(editor.exec({ type: 'setReviewDisplayMode', mode: 'all-markup' }).ok).toBe(true);
      expect(shown()).toBe('At nineten');
      expect(markup()).toEqual(['format', 'delete', 'insert']);
      expect(editor.exec({ type: 'setReviewDisplayMode', mode: 'proposed' }).ok).toBe(true);
      expect(markup()).toEqual([]);
      expect(shown()).toBe('At ten');
    } finally {
      editor.destroy();
    }
  }
});

test('a saved formatting filter keeps the applied style and respects author filters', () => {
  const { editor, markup, spans, shown } = openMixed('w:formatting="off"');
  try {
    expect(shown()).toBe('At nineten');
    expect(spans()[0]!.style.bold).toBe(true);
    expect(markup()).toEqual(['delete', 'insert']);
    editor.surface!.setRevisionAuthorVisible('Jo', false);
    expect(shown()).toBe('At ten');
    expect(markup()).toEqual([]);
    editor.surface!.showAllRevisionAuthors();
    expect(markup()).toEqual(['delete', 'insert']);
    editor.load(withSettings(mixed, '<w:revisionView w:formatting="off" w:insDel="false"/>'));
    expect(shown()).toBe('At ten');
    expect(markup()).toEqual([]);
    expect(editor.snapshot().reviewDisplayMode).toBe('proposed');
  } finally {
    editor.destroy();
  }
});

test('search follows content visibility when formatting changes remain visible', () => {
  const { editor } = openMixed('w:insDel="0"');
  try {
    expect(editor.findMatches('nine')).toHaveLength(0);
    const matches = editor.findMatches('At ten');
    expect(matches).toHaveLength(1);
    expect(editor.selectMatch(matches[0]!).ok).toBe(true);
    expect(editor.exec({ type: 'setReviewDisplayMode', mode: 'all-markup' }).ok).toBe(true);
    expect(editor.findMatches('nine')).toHaveLength(1);
  } finally {
    editor.destroy();
  }
});

test.each(['command', 'surface'] as const)(
  'preview and reload keep All Markup chosen by %s',
  (method) => {
    const { editor, container } = openMixed('w:insDel="0"');
    const root = document.createElement('div');
    root.append(container);
    function check(text: string) {
      const preview = beginEditorPreview(editor);
      if (!preview.ok) throw new Error(preview.reason);
      try {
        expect(preview.fork.show()).toBe(true);
        expect(root.querySelector('[data-docx-preview] .docx-pages')?.textContent).toContain(text);
      } finally {
        preview.fork.end();
      }
    }
    try {
      check('At ten');
      if (method === 'surface') editor.surface!.setRevisionDisplayMode('all-markup');
      else expect(editor.exec({ type: 'setReviewDisplayMode', mode: 'all-markup' }).ok).toBe(true);
      check('At nineten');
      editor.load(withSettings(mixed, '<w:revisionView w:insDel="0"/>'));
      expect(container.querySelector('.docx-pages')?.textContent).toContain('At nineten');
    } finally {
      editor.destroy();
    }
  }
);

test.each(['command', 'surface', 'reject'] as const)(
  'Find and highlights refresh on a %s change that reveals deleted text',
  (action) => {
    const { editor, shown } = openMixed('w:insDel="0"');
    const search = createDocumentSearch(editor);
    const watch = watchHighlights(editor, 'terms', (e) => e.findMatches('nine'));
    try {
      expect(shown()).toBe('At ten');
      expect(search.find('nine')).toHaveLength(0);
      expect(watch.result.applied).toBe(0);
      if (action === 'reject') editor.setTrackedChangesFilter(() => false, 'reject');
      else if (action === 'surface') editor.surface!.setRevisionDisplayMode('all-markup');
      else expect(editor.exec({ type: 'setReviewDisplayMode', mode: 'all-markup' }).ok).toBe(true);
      expect(shown()).toBe(action === 'reject' ? 'At nine' : 'At nineten');
      expect(editor.findMatches('nine')).toHaveLength(1);
      expect(search.getState().matches).toHaveLength(1);
      expect(watch.result.applied).toBe(1);
      if (action === 'reject') {
        editor.setTrackedChangesFilter(null);
        expect(shown()).toBe('At ten');
        expect(search.getState().matches).toHaveLength(0);
        expect(watch.result.applied).toBe(0);
      }
    } finally {
      watch.stop();
      editor.destroy();
    }
  }
);
