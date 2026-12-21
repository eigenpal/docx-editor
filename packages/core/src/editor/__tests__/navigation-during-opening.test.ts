import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { expect, test } from 'bun:test';
import { leadingBreakTextStarts } from '../../layout/paragraph-start-page.ts';
import { mountPaginatedSurface } from '../paginated-surface.ts';
import { completeProgressiveOpen, progressiveOpenPending } from '../surface-progressive-open.ts';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { docx, paragraph, formatDefaultsDocx, trackedDocx } from './paginated-surface-fixtures.ts';

// ECMA-376 Part 1: w:bookmarkStart (CT_Bookmark, §17.13.6.2), w:bookmarkEnd
// (CT_MarkupRange, §17.13.6.1), w:br (CT_Br, §17.3.3.1) in w:p (CT_P, §17.3.1.22).
function open(kind: 'column' | 'page', before = 120, gap = '') {
  const scroller = document.createElement('div');
  scroller.className = 'docx-editor__scroll-container';
  const host = scroller.appendChild(document.createElement('div'));
  const br = '<w:br w:type="' + kind + '"/>';
  const bytes = docx(
    paragraph('before').repeat(before) +
      '<w:p><w:bookmarkStart w:id="1" w:name="Far"/><w:r>' +
      br +
      '</w:r></w:p>' +
      gap +
      '<w:p><w:r>' +
      br +
      '<w:t>Target</w:t></w:r><w:bookmarkEnd w:id="1"/></w:p>' +
      paragraph('after').repeat(100)
  );
  const mounted = mountPaginatedSurface(host, bytes, {
    progressiveOpen: true,
  } as Parameters<typeof mountPaginatedSurface>[2]);
  if (!mounted.ok) throw new Error(mounted.reason);
  return mounted.surface;
}

for (const kind of ['page', 'column'] as const) {
  for (const before of [3, 63, 120]) {
    test(`${kind} link after ${before} paragraphs accepts the next key at the text`, () => {
      const surface = open(kind, before);
      try {
        const paragraphId = surface.session.paragraphIds()[before + 1]!;
        expect(progressiveOpenPending(surface)).toBe(true);
        expect(surface.navigation.goToBookmark('Far')).toBe(true);
        expect(progressiveOpenPending(surface)).toBe(true);
        const point = { paragraphId, offset: 1 };
        expect(surface.state().selection).toMatchObject({ anchor: point, head: point });
        surface.type('Z');
        completeProgressiveOpen(surface);
        expect(surface.session.storyText({ kind: 'body' })).toContain('ZTarget');
        expect(surface.state().selection.head).toMatchObject({ paragraphId, offset: 2 });
      } finally {
        surface.destroy();
      }
    });
  }
}
test('an authored empty paragraph is a valid destination', () => {
  const surface = open('column', 2, '<w:p/>');
  try {
    completeProgressiveOpen(surface);
    expect(surface.navigation.goToBookmark('Far')).toBe(true);
    expect(surface.state().selection.head).toEqual({
      paragraphId: surface.session.paragraphIds()[3]!,
      offset: 0,
    });
  } finally {
    surface.destroy();
  }
});
test('revealing a bookmark range during opening preserves the range', () => {
  const surface = open('page');
  try {
    expect(surface.bookmarkEditing.goTo('Far')).toBe(true);
    const selection = surface.state().selection;
    expect(selection.anchor.paragraphId).not.toBe(selection.head.paragraphId);
    completeProgressiveOpen(surface);
    expect(surface.state().selection).toEqual(selection);
  } finally {
    surface.destroy();
  }
});

// Hidden runs keep model offsets. They contribute no painted w:br (CT_Br,
// §17.3.3.1). Test both sides of the opening prefix.
const pageBreak = '<w:br w:type="page"/>';
const columnBreak = '<w:br w:type="column"/>';
const target = '<w:r><w:t>Target</w:t></w:r>';
const hidden = (xml: string) => '<w:r><w:rPr><w:vanish/></w:rPr>' + xml + '</w:r>';

function openTarget(
  xml: string,
  before: number,
  revisionDisplayMode: 'all-markup' | 'proposed' | 'original' = 'all-markup',
  properties = ''
) {
  const scroller = document.createElement('div');
  scroller.className = 'docx-editor__scroll-container';
  const host = scroller.appendChild(document.createElement('div'));
  const bytes = docx(
    paragraph('before').repeat(before) +
      '<w:p>' +
      properties +
      '<w:bookmarkStart w:id="1" w:name="T"/>' +
      xml +
      '<w:bookmarkEnd w:id="1"/></w:p>' +
      paragraph('after').repeat(70)
  );
  const mounted = mountPaginatedSurface(host, bytes, {
    progressiveOpen: true,
    revisionDisplayMode,
  } as Parameters<typeof mountPaginatedSurface>[2]);
  if (!mounted.ok) throw new Error(mounted.reason);
  return mounted.surface;
}
for (const before of [3, 67]) {
  for (const [label, xml, delta, offset] of [
    ['hidden break', hidden(pageBreak), 0, 0],
    ['hidden break and text', hidden(columnBreak) + target, 0, 0],
    ['leading hidden text', hidden('<w:t>X</w:t>') + '<w:r>' + pageBreak + '</w:r>' + target, 0, 2],
    ['hidden tail', '<w:r>' + columnBreak + '</w:r>' + hidden('<w:t>X</w:t>'), 1, 0],
    [
      'between breaks',
      '<w:r>' +
        pageBreak +
        '</w:r>' +
        hidden('<w:t>X</w:t>') +
        '<w:r>' +
        columnBreak +
        '</w:r>' +
        target,
      0,
      3,
    ],
    [
      'explicitly visible break',
      '<w:r><w:rPr><w:vanish w:val="0"/></w:rPr>' + pageBreak + '</w:r>' + target,
      0,
      1,
    ],
  ] as const) {
    test(
      label + ' at paragraph ' + before + ' keeps the same target before and after opening',
      () => {
        const surface = openTarget(xml, before);
        try {
          const point = { paragraphId: surface.session.paragraphIds()[before + delta]!, offset };
          const check = () => {
            expect(surface.navigation.goToBookmark('T')).toBe(true);
            expect(surface.state().selection.head).toEqual(point);
          };
          check();
          expect(progressiveOpenPending(surface)).toBe(true);
          if (label === 'hidden break') {
            surface.type('Z');
            completeProgressiveOpen(surface);
            expect(surface.session.storyText({ kind: 'body' })).toContain('Z\f');
          } else {
            completeProgressiveOpen(surface);
            check();
          }
        } finally {
          surface.destroy();
        }
      }
    );
  }
}

// A SEQ caption (§17.16.5.56) can use w:fldSimple (CT_SimpleField, §17.16.19)
// or w:fldChar (CT_FldChar, §17.16.18). A later w:tab (CT_Empty, §17.3.3.32)
// or w:rPrChange (CT_RPrChange, §17.13.5.31) cannot move the first text.
for (const [label, xml, offset, properties] of [
  [
    'simple caption',
    target + '<w:fldSimple w:instr=" SEQ Figure "><w:r><w:t>1</w:t></w:r></w:fldSimple>',
    0,
  ],
  [
    'complex caption',
    target +
      '<w:r><w:fldChar w:fldCharType="begin"/><w:instrText> SEQ Figure </w:instrText><w:fldChar w:fldCharType="separate"/><w:t>1</w:t><w:fldChar w:fldCharType="end"/></w:r>',
    0,
  ],
  ['styled mark', target, 0, '<w:pPr><w:rPr><w:rStyle w:val="Caption"/></w:rPr></w:pPr>'],
  ['tab after heading', '<w:r>' + pageBreak + '<w:t>Target</w:t><w:tab/><w:t>tail</w:t></w:r>', 1],
  [
    'revision after heading',
    '<w:r>' +
      columnBreak +
      '</w:r>' +
      target +
      '<w:r><w:rPr><w:rPrChange w:id="7" w:author="A"><w:rPr/></w:rPrChange></w:rPr><w:t>tail</w:t></w:r>',
    1,
  ],
] as const) {
  test(label + ' accepts input without completing the opening layout', () => {
    const surface = openTarget(xml, 67, 'all-markup', properties);
    try {
      expect(progressiveOpenPending(surface)).toBe(true);
      expect(surface.navigation.goToBookmark('T')).toBe(true);
      expect(progressiveOpenPending(surface)).toBe(true);
      expect(surface.state().selection.head).toEqual({
        paragraphId: surface.session.paragraphIds()[67]!,
        offset,
      });
      surface.type('Z');
      completeProgressiveOpen(surface);
      expect(surface.session.storyText({ kind: 'body' })).toContain('ZTarget');
    } finally {
      surface.destroy();
    }
  });
}

test('a table or a field can change the first displayed offset after an unplaced break', () => {
  for (const [xml, delta, offset] of [
    [
      '<w:r>' +
        pageBreak +
        '</w:r><w:fldSimple w:instr=" DATE "/><w:r>' +
        columnBreak +
        '</w:r>' +
        target,
      0,
      3,
    ],
    [
      '<w:r>' +
        pageBreak +
        '</w:r></w:p><w:tbl><w:tr><w:tc><w:p>' +
        target +
        '</w:p></w:tc></w:tr></w:tbl><w:p>',
      1,
      0,
    ],
  ] as const) {
    const surface = openTarget(xml, 67);
    try {
      expect(progressiveOpenPending(surface)).toBe(true);
      expect(surface.navigation.goToBookmark('T')).toBe(true);
      expect(progressiveOpenPending(surface)).toBe(false);
      expect(surface.state().selection.head).toEqual({
        paragraphId: surface.session.paragraphIds()[67 + delta]!,
        offset,
      });
      surface.type('Z');
      completeProgressiveOpen(surface);
      expect(surface.session.storyText({ kind: 'body' })).toContain('ZTarget');
    } finally {
      surface.destroy();
    }
  }
});

test('both bookmark routes resolve the current offset after buffered typing', () => {
  for (const link of [true, false]) {
    const host = document.createElement('div');
    const bytes = docx(
      '<w:p><w:r><w:t>abc</w:t></w:r><w:bookmarkStart w:id="1" w:name="T"/>' +
        target +
        '<w:bookmarkEnd w:id="1"/></w:p>'
    );
    const mounted = mountPaginatedSurface(host, bytes, {});
    if (!mounted.ok) throw new Error(mounted.reason);
    const surface = mounted.surface;
    try {
      const paragraphId = surface.session.paragraphIds()[0]!;
      const point = { paragraphId, offset: 0 };
      surface.setSelection({ anchor: point, head: point });
      surface.enqueueType('ZZ');
      expect(link ? surface.navigation.goToBookmark('T') : surface.bookmarkEditing.goTo('T')).toBe(
        true
      );
      expect(surface.state().selection).toEqual({
        anchor: { paragraphId, offset: 5 },
        head: { paragraphId, offset: link ? 5 : 11 },
      });
    } finally {
      surface.destroy();
    }
  }
});

test('an unplaced break follows the same review view as the finished layout', () => {
  for (const [revisionDisplayMode, xml, delta] of [
    ['proposed', '<w:del w:author="A" w:id="1"><w:r>' + pageBreak + '</w:r></w:del>', 0],
    ['original', '<w:ins w:author="A" w:id="1"><w:r>' + columnBreak + '</w:r></w:ins>', 0],
    [
      'proposed',
      '<w:r>' +
        pageBreak +
        '</w:r></w:p><w:p><w:pPr><w:rPr><w:del w:author="A" w:id="1"/></w:rPr></w:pPr>',
      2,
    ],
    [
      'all-markup',
      '<w:r>' + columnBreak + '</w:r></w:p><w:p><w:pPr><w:rPr><w:vanish/></w:rPr></w:pPr>',
      2,
    ],
  ] as const) {
    for (const before of [3, 67]) {
      const surface = openTarget(xml, before, revisionDisplayMode);
      // A TOC read can precede this jump on the same prefix.
      if (before === 3 && delta === 0) leadingBreakTextStarts(surface.layout().pages);
      try {
        expect(surface.navigation.goToBookmark('T')).toBe(true);
        const point = { paragraphId: surface.session.paragraphIds()[before + delta]!, offset: 0 };
        expect(surface.state().selection.head).toEqual(point);
        if (before === 3) expect(progressiveOpenPending(surface)).toBe(true);
        completeProgressiveOpen(surface);
        expect(surface.navigation.goToBookmark('T')).toBe(true);
        expect(surface.state().selection.head).toEqual(point);
      } finally {
        surface.destroy();
      }
    }
  }
});

// A leading page break can have no page effect. Check w:br (CT_Br,
// §17.3.3.1) before w:cr (CT_Empty, §17.3.3.4) and in w:framePr
// (CT_FramePr, §17.3.1.11), direct or via w:pStyle (CT_String, §17.3.1.27).
const frame =
  '<w:framePr w:h="2000" w:hRule="exact" w:x="200" w:y="400" w:hAnchor="page" w:vAnchor="page" w:wrap="notBeside"/>';
for (const [label, properties, suffix] of [
  ['manual break', '', '<w:r><w:br/></w:r>' + target],
  ['text wrapping', '', '<w:r><w:br w:type="textWrapping"/></w:r>' + target],
  ['carriage return', '', '<w:r><w:cr/></w:r>' + target],
  ['empty frame', frame, ''],
  ['frame with text', frame, target],
  ['style frame', '<w:pStyle w:val="Positioned"/>', target],
] as const) {
  test(label + ' gives the same first edit during and after opening', () => {
    const before = 67;
    const body =
      paragraph('before').repeat(before) +
      '<w:p>' +
      (properties ? '<w:pPr>' + properties + '</w:pPr>' : '') +
      '<w:bookmarkStart w:id="1" w:name="T"/><w:r>' +
      pageBreak +
      '</w:r>' +
      suffix +
      '<w:bookmarkEnd w:id="1"/></w:p>' +
      paragraph('after').repeat(70);
    const files = unzipSync(formatDefaultsDocx(body));
    if (label === 'style frame') {
      files['word/styles.xml'] = strToU8(
        strFromU8(files['word/styles.xml']!).replace(
          '</w:styles>',
          '<w:style w:type="paragraph" w:styleId="Positioned"><w:name w:val="Positioned"/>' +
            '<w:pPr>' +
            frame +
            '</w:pPr></w:style></w:styles>'
        )
      );
    }
    const bytes = zipSync(files);
    const late = firstEdit(bytes, false, before, 0);
    expect(late).toContain('Z\f');
    expect(firstEdit(bytes, true, before, 0)).toEqual(late);
  });
}

function firstEdit(
  bytes: Uint8Array,
  early: boolean,
  index: number,
  offset: number,
  revisionDisplayMode: 'all-markup' | 'proposed' | 'original' = 'all-markup',
  customContent = false
) {
  const scroller = document.createElement('div');
  scroller.className = 'docx-editor__scroll-container';
  const mounted = mountPaginatedSurface(
    scroller.appendChild(document.createElement('div')),
    bytes,
    {
      progressiveOpen: true,
      revisionDisplayMode,
      ...(customContent
        ? { unsupportedElementRules: [{ layout: { width: 40, height: 30 } }] }
        : {}),
    } as Parameters<typeof mountPaginatedSurface>[2]
  );
  if (!mounted.ok) throw new Error(mounted.reason);
  const surface = mounted.surface;
  try {
    if (!early) completeProgressiveOpen(surface);
    expect(progressiveOpenPending(surface)).toBe(early);
    expect(surface.navigation.goToBookmark('T')).toBe(true);
    const point = surface.state().selection.head;
    expect(point).toEqual({ paragraphId: surface.session.paragraphIds()[index]!, offset });
    surface.type('Z');
    completeProgressiveOpen(surface);
    const text = surface.session.storyText({ kind: 'body' });

    return text;
  } finally {
    surface.destroy();
  }
}

// Marks can join paragraphs in the selected review view. ECMA-376 Part 1,
// w:ins and w:del (CT_TrackChange, §§17.13.5.20, 17.13.5.15).
for (const kind of ['page', 'column']) {
  const br = '<w:br w:type="' + kind + '"/>';
  const before = 67;
  const start = '<w:p><w:bookmarkStart w:id="1" w:name="T"/>';
  const end = target + '<w:bookmarkEnd w:id="1"/></w:p>' + paragraph('after').repeat(70);
  for (const [mode, mark] of [
    ['proposed', 'del'],
    ['original', 'ins'],
  ] as const) {
    test(kind + ' after a joined mark in ' + mode + ' keeps the first key before the break', () => {
      const prev =
        '<w:p><w:pPr><w:rPr><w:' +
        mark +
        ' w:author="A" w:id="1"/></w:rPr></w:pPr><w:r><w:t>Prev</w:t></w:r></w:p>';
      const bytes = docx(
        paragraph('before').repeat(before - 1) + prev + start + '<w:r>' + br + '</w:r>' + end
      );
      expect(firstEdit(bytes, false, before, 0, mode)).toEqual(
        firstEdit(bytes, true, before, 0, mode)
      );
    });
  }

  test(kind + ' before a styled hidden mark skips the hidden paragraph', () => {
    const gap = '<w:p><w:pPr><w:rPr><w:rStyle w:val="Hide"/></w:rPr></w:pPr></w:p>';
    const files = unzipSync(
      formatDefaultsDocx(
        paragraph('before').repeat(before) +
          start +
          '<w:r>' +
          br +
          '</w:r></w:p>' +
          gap +
          '<w:p>' +
          end
      )
    );
    files['word/styles.xml'] = strToU8(
      strFromU8(files['word/styles.xml']!).replace(
        '</w:styles>',
        '<w:style w:type="character" w:styleId="Hide"><w:rPr><w:vanish/></w:rPr></w:style></w:styles>'
      )
    );
    const bytes = zipSync(files);
    const late = firstEdit(bytes, false, before + 2, 0);
    expect(late).toContain('ZTarget');
    expect(firstEdit(bytes, true, before + 2, 0)).toEqual(late);
  });

  test(kind + ' in the original view uses the original run visibility', () => {
    const change =
      '<w:rPr><w:rPrChange w:id="3" w:author="Ada"><w:rPr><w:vanish/></w:rPr></w:rPrChange></w:rPr>';
    const bytes = docx(
      paragraph('before').repeat(before) + start + '<w:r>' + change + br + '</w:r>' + end
    );
    expect(firstEdit(bytes, false, before, 0, 'original')).toEqual(
      firstEdit(bytes, true, before, 0, 'original')
    );
  });
}

test('original view uses a tracked paragraph frame before the first edit', () => {
  const change =
    '<w:pPr><w:pPrChange w:id="4" w:author="Ada"><w:pPr>' +
    frame +
    '</w:pPr></w:pPrChange></w:pPr>';
  const bytes = docx(
    paragraph('before').repeat(67) +
      '<w:p>' +
      change +
      '<w:bookmarkStart w:id="1" w:name="T"/><w:r>' +
      pageBreak +
      '</w:r><w:bookmarkEnd w:id="1"/></w:p>' +
      paragraph('after').repeat(70)
  );
  expect(firstEdit(bytes, false, 67, 0, 'original')).toEqual(
    firstEdit(bytes, true, 67, 0, 'original')
  );
});

// A real mark on the next page remains editable. w:splitPgBreakAndParaMark
// (CT_OnOff, ECMA-376 Part 4 §14.8.3.38) moves the paragraph end there.
for (const [kind, br] of [
  ['column', columnBreak],
  ['page', pageBreak],
] as const) {
  for (const after of [false, true]) {
    test(
      kind + ' bookmark ' + (after ? 'after' : 'before') + ' a break keeps the authored mark',
      () => {
        const mark = '<w:bookmarkStart w:id="1" w:name="T"/><w:bookmarkEnd w:id="1"/>';
        const content = '<w:r>' + br + '</w:r>';
        const body =
          paragraph('before').repeat(67) +
          '<w:p>' +
          (after ? content + mark : mark + content) +
          '</w:p>' +
          paragraph('Target') +
          paragraph('after').repeat(70);
        const files = unzipSync(trackedDocx('<w:compat><w:splitPgBreakAndParaMark/></w:compat>'));
        files['word/document.xml'] = unzipSync(docx(body))['word/document.xml']!;
        const bytes = zipSync(files);
        const skip = kind === 'column' && !after;
        const edit = (early: boolean) => firstEdit(bytes, early, skip ? 68 : 67, skip ? 0 : 1);
        const late = edit(false);
        expect(late).toContain(skip ? 'ZTarget' : 'Z\nTarget');
        expect(edit(true)).toEqual(late);
      }
    );
  }
}

// An IF field (§17.16.5.26) can spread its instruction over paragraphs.
// The first visible run can follow w:fldChar (CT_FldChar, §17.16.18)
// in a different paragraph from w:instrText (CT_Text, §17.16.23).
for (const kind of ['page', 'column']) {
  test(kind + ' before a split field reaches the first visible result', () => {
    for (const before of [3, 63, 67]) {
      const body =
        paragraph('before').repeat(before) +
        `<w:p><w:bookmarkStart w:id="1" w:name="T"/><w:r><w:br w:type="${kind}"/></w:r></w:p>` +
        '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
        '<w:r><w:instrText xml:space="preserve"> IF "a" = "a" "T" "F" </w:instrText></w:r></w:p>' +
        '<w:p><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>A</w:t></w:r>' +
        '<w:r><w:fldChar w:fldCharType="end"/></w:r>' +
        target +
        '<w:bookmarkEnd w:id="1"/></w:p>' +
        paragraph('after').repeat(70);
      const bytes = docx(body);
      const late = firstEdit(bytes, false, before + 2, 0, 'proposed');
      expect(late).toContain('ZATarget');
      expect(firstEdit(bytes, true, before + 2, 0, 'proposed')).toEqual(late);
    }
  });
}

// A w:ptab (CT_PTab, §17.3.3.23) occupies space even when the text
// projection gives it no offset. Its line determines the destination.
for (const kind of ['page', 'column']) {
  const br = `<w:r><w:br w:type="${kind}"/></w:r>`;
  const tab = '<w:r><w:ptab w:alignment="right" w:relativeTo="margin" w:leader="dot"/></w:r>';
  for (const [label, body, offset] of [
    ['before', tab + br + target, 0],
    ['after', br + tab + '</w:p><w:p>' + target, 1],
    ['between', br + tab + br + target, 1],
  ] as const) {
    test('positioned tab ' + label + ' ' + kind + ' breaks keeps its line', () => {
      const bytes = docx(
        paragraph('before').repeat(67) +
          '<w:p><w:bookmarkStart w:id="1" w:name="T"/>' +
          body +
          '<w:bookmarkEnd w:id="1"/></w:p>' +
          paragraph('after').repeat(70)
      );
      expect(firstEdit(bytes, false, 67, offset)).toEqual(firstEdit(bytes, true, 67, offset));
    });
  }
}

// A host can give custom XML visible width even when it occupies no
// model offsets. Check a custom child in w:p and w:r (CT_P, §17.3.1.22
// and CT_R, §17.3.2.25).
test('host content before a break stays on the first editable line', () => {
  const chip = '<x:chip xmlns:x="urn:custom"/>';
  for (const element of [chip, '<w:r>' + chip + '</w:r>']) {
    for (const br of [pageBreak, columnBreak]) {
      const bytes = docx(
        paragraph('before').repeat(67) +
          '<w:p><w:bookmarkStart w:id="1" w:name="T"/>' +
          element +
          '<w:r>' +
          br +
          '</w:r>' +
          target +
          '<w:bookmarkEnd w:id="1"/></w:p>' +
          paragraph('after').repeat(70)
      );
      const edit = (early: boolean) => firstEdit(bytes, early, 67, 0, 'all-markup', true);
      expect(edit(false)).toEqual(edit(true));
    }
  }
});

// A focused w:hyperlink (CT_Hyperlink, ECMA-376 Part 1 §17.16.22)
// can disappear before its w:bookmarkStart (CT_Bookmark, §17.13.6.2) is visible.
for (const kind of ['page', 'column'] as const) {
  test(kind + ' link keeps keyboard input on the editor when its source page disappears', () => {
    const scroller = document.body.appendChild(document.createElement('div'));
    scroller.className = 'docx-editor__scroll-container';
    const host = scroller.appendChild(document.createElement('div'));
    const control = document.body.appendChild(document.createElement('input'));
    const br = '<w:br w:type="' + kind + '"/>';
    const mounted = mountPaginatedSurface(
      host,
      docx(
        '<w:p><w:hyperlink w:anchor="Far"><w:r><w:t>Link</w:t></w:r></w:hyperlink></w:p>' +
          paragraph('before').repeat(120) +
          '<w:p><w:bookmarkStart w:id="1" w:name="Far"/><w:r>' +
          br +
          '</w:r></w:p>' +
          '<w:p><w:r>' +
          br +
          '<w:t>Target</w:t></w:r><w:bookmarkEnd w:id="1"/></w:p>'
      ),
      { progressiveOpen: true } as Parameters<typeof mountPaginatedSurface>[2]
    );
    try {
      if (!mounted.ok) throw new Error(mounted.reason);
      const { surface } = mounted;
      const pages = host.querySelector<HTMLElement>('.docx-pages')!;
      const link = host.querySelector<HTMLAnchorElement>('a.docx-hyperlink')!;
      control.focus();
      expect(surface.navigation.goToBookmark('Far')).toBe(true);
      expect(document.activeElement === control).toBe(true);
      link.focus();
      expect(document.activeElement === link).toBe(true);
      link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      expect(progressiveOpenPending(surface)).toBe(true);
      expect(document.activeElement === pages).toBe(true);
      link.remove();
      expect(document.activeElement === pages).toBe(true);
      const event = new InputEvent('beforeinput', {
        inputType: 'insertText',
        data: 'Z',
        bubbles: true,
        cancelable: true,
      });
      document.activeElement!.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
      surface.flushPendingInput();
      completeProgressiveOpen(surface);
      expect(surface.session.storyText({ kind: 'body' })).toContain('ZTarget');
    } finally {
      if (mounted.ok) mounted.surface.destroy();
      control.remove();
      scroller.remove();
    }
  });
}

// Undo and redo restore the selection of the step. A destination after the laid-out prefix
// is still a body w:p (CT_P, §17.3.1.22), so the caret stays there: past the leading w:br
// (CT_Br, §17.3.3.1), not at the start of the document.
test('undo and redo during opening keep the caret at a far destination', () => {
  const surface = open('column', 120);
  try {
    const paragraphId = surface.session.paragraphIds()[121]!;
    const at = (offset: number) => ({
      anchor: { paragraphId, offset },
      head: { paragraphId, offset },
    });
    expect(surface.navigation.goToBookmark('Far')).toBe(true);
    surface.type('Z');
    surface.undo();
    expect(progressiveOpenPending(surface)).toBe(true);
    expect(surface.state().selection).toEqual(at(1));
    surface.redo();
    expect(surface.state().selection).toEqual(at(2));
    surface.undo();
    // The next key lands at the restored caret.
    surface.type('K');
    expect(progressiveOpenPending(surface)).toBe(true);
    expect(surface.state().selection).toEqual(at(2));
    completeProgressiveOpen(surface);
    const text = surface.session.storyText({ kind: 'body' })!;
    expect(text).toContain('\nKTarget');
    expect(text).not.toContain('Z');
    expect(text.startsWith('before')).toBe(true);
  } finally {
    surface.destroy();
  }
});
