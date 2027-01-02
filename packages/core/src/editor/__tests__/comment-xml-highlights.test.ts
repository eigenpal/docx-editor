import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { paragraphMarkOf } from '../../layout/paragraph-markup-metadata.ts';
import { linesOf } from '../../layout/semantic-records.ts';
import { createBandRectReader } from '../surface-review-band-class.ts';
import { docx, mount } from './replace-all-matches-fixture.ts';

const namespace = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const start = (id: number, tag = '') => `<w:commentRangeStart w:id="${id}"${move(tag)}/>`;
const end = (id: number, tag = '') => `<w:commentRangeEnd w:id="${id}"${move(tag)}/>`;
const move = (tag: string) => (tag ? ` w:displacedByCustomXml="${tag}"` : '');
const run = (value: string) => `<w:r><w:t>${value}</w:t></w:r>`;
const paragraph = (contents: string) => `<w:p>${contents}</w:p>`;
const text = paragraph(run('Hours'));
const wrap = (content: string, name = 'notice') =>
  `<w:customXml w:element="${name}">${content}</w:customXml>`;

function documentWithComments(body: string, ids = [1], tags = true) {
  const refs = ids.map((id) => `<w:r><w:commentReference w:id="${id}"/></w:r>`).join('');
  const files = unzipSync(docx(body + `<w:p>${refs}</w:p>`, `<w:showXMLTags w:val="${tags}"/>`));
  function append(path: string, endTag: string, value: string) {
    files[path] = strToU8(strFromU8(files[path]!).replace(endTag, value + endTag));
  }
  append(
    '[Content_Types].xml',
    '</Types>',
    '<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/>'
  );
  append(
    'word/_rels/document.xml.rels',
    '</Relationships>',
    '<Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/>'
  );
  const notes = ids
    .map((id) => `<w:comment w:author="Editor" w:id="${id}">${text}</w:comment>`)
    .join('');
  files['word/comments.xml'] = strToU8(`<w:comments xmlns:w="${namespace}">${notes}</w:comments>`);
  return zipSync(files);
}

type Editor = ReturnType<typeof mount>['editor'];

function highlights(editor: Editor) {
  const surface = editor.surface!;
  const layout = surface.layout();
  const items = surface.session.reviewItems();
  const bands = createBandRectReader(true)(
    layout,
    items,
    new Set(layout.pages.map((p) => p.index))
  );
  const lines = linesOf(layout);
  return (id: number) => {
    const rects = bands.get(`comment-${id}`) ?? [];
    const labels: string[] = [];
    for (const line of lines) {
      for (const span of line.spans) {
        const label = paragraphMarkOf(span);
        if (typeof label !== 'object') continue;
        const x = span.box.x + span.box.width / 2;
        const y = line.box.y + line.box.height / 2;
        if (rects.some((r) => x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height))
          labels.push(label.text);
      }
    }
    return { labels, rects };
  };
}

test('overlapping comments can highlight different tags at the same text offsets', async () => {
  const ids = [1, 2, 3, 4, 5, 6, 7, 8, 9];
  const starts = ids.map((id) => start(id, id % 2 ? 'next' : '')).join('');
  const ends = ids.map((id) => end(id, id % 3 ? 'prev' : '')).join('');
  const { editor, dispose } = mount(documentWithComments(starts + wrap(text) + ends, ids));
  function verify(current: Editor, value: string) {
    const read = highlights(current);
    const cards = current.getReviewItems();
    expect(cards).toHaveLength(ids.length);
    for (const id of ids) {
      const expected = [...(id % 2 ? ['<notice>'] : []), ...(id % 3 ? ['</notice>'] : [])];
      expect(read(id).labels).toEqual(expected);
      expect(read(id).rects).toHaveLength(1);
    }
    const surface = current.surface!;
    const paragraphId = surface.session.paragraphIds()[0]!;
    surface.setSelection({
      anchor: { paragraphId, offset: 0 },
      head: { paragraphId, offset: value.length },
    });
    expect(surface.selectedText()).toBe(value);
  }
  try {
    verify(editor, 'Hours');
    const point = { paragraphId: editor.surface!.session.paragraphIds()[0]!, offset: 2 };
    editor.surface!.setSelection({ anchor: point, head: point });
    expect(editor.exec({ type: 'insertText', text: 'Z' }).ok).toBe(true);
    verify(editor, 'HoZurs');
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    verify(editor, 'Hours');
    expect(editor.exec({ type: 'redo' }).ok).toBe(true);
    const reopened = mount(new Uint8Array(await editor.save()));
    try {
      verify(reopened.editor, 'HoZurs');
    } finally {
      reopened.dispose();
    }
  } finally {
    dispose();
  }
});

for (const [name, body, expected] of [
  [
    'only the inner tags',
    wrap(start(1, 'next') + wrap(text, 'hours') + end(1, 'prev')),
    ['<hours>', '</hours>'],
  ],
  [
    'both levels',
    start(1, 'next') + wrap(wrap(text, 'hours')) + end(1, 'prev'),
    ['<notice>', '<hours>', '</hours>', '</notice>'],
  ],
  [
    'a following inline tag',
    wrap(paragraph(run('X') + start(1) + run('A') + end(1) + wrap(run('B'), 'city'))),
    [],
  ],
  [
    'an empty inline element after the comment',
    wrap(paragraph(run('X') + start(1) + run('A') + end(1) + wrap('', 'city'))),
    [],
  ],
  [
    'a prompt after the comment',
    wrap(
      paragraph(
        run('X') +
          start(1) +
          run('A') +
          end(1) +
          wrap('<w:customXmlPr><w:placeholder w:val="City"/></w:customXmlPr>', 'city')
      )
    ),
    [],
  ],
  [
    'a comment that ends inside inline XML',
    wrap(paragraph(wrap(run('X') + start(1) + run('A') + end(1), 'city'))),
    [],
  ],
  [
    'a comment that starts inside inline XML',
    wrap(paragraph(wrap(start(1) + run('A') + end(1) + run('B'), 'city'))),
    [],
  ],
  [
    'an empty inline element before the comment',
    wrap(paragraph(wrap('', 'city') + start(1) + run('A') + end(1) + run('B'))),
    [],
  ],
  [
    'an inline element between the markers',
    wrap(paragraph(run('X') + start(1) + wrap(run('A'), 'city') + end(1))),
    ['<city>', '</city>'],
  ],
  [
    'a preceding inline tag',
    wrap(paragraph(wrap(run('X'), 'city') + start(1) + run('A') + end(1) + run('B'))),
    [],
  ],
  [
    'an inline tag inside displaced block edges',
    start(1, 'next') + wrap(paragraph(wrap(run('AB'), 'city'))) + end(1, 'prev'),
    ['<notice>', '<city>', '</city>', '</notice>'],
  ],
  [
    'a tab between words',
    wrap(paragraph(run('A') + start(1) + '<w:r><w:tab/></w:r>' + end(1) + run('B'))),
    [],
  ],
  ['no adjacent tag', wrap(start(1, 'next') + text + end(1, 'prev')), []],
  ['wrong direction', start(1, 'prev') + wrap(text) + end(1, 'next'), []],
  [
    'empty paragraph',
    start(1, 'next') + wrap('<w:p/>') + end(1, 'prev'),
    ['<notice>', '</notice>'],
  ],
  ['interior tags', start(1) + text + wrap(text) + text + end(1), ['<notice>', '</notice>']],
  ['separate paragraphs', start(1) + wrap(text + text) + end(1, 'prev'), ['</notice>']],
] as const) {
  test(`comment anchors respect ${name}`, () => {
    const { editor, dispose } = mount(documentWithComments(body));
    try {
      const { rects, labels } = highlights(editor)(1);
      expect(labels).toEqual(expected);
      expect(rects.length).toBeGreaterThan(0);
    } finally {
      dispose();
    }
  });
}

test('hidden tags leave the same highlight with either placement', () => {
  const { editor, dispose } = mount(
    documentWithComments(
      start(1) + start(2, 'next') + wrap(text) + end(2, 'prev') + end(1),
      [1, 2],
      false
    )
  );
  try {
    const read = highlights(editor);
    expect(read(1).rects).toHaveLength(1);
    expect(read(2)).toEqual(read(1));
    expect(read(1).labels).toEqual([]);
  } finally {
    dispose();
  }
});

for (const [name, body, index, expected] of [
  [
    'opening',
    start(1, 'next') + wrap(text + paragraph(run('Friday') + end(1) + run('today'))),
    1,
    '<notice>',
  ],
  [
    'closing',
    wrap(paragraph(run('ABC') + start(1) + run('DEF')) + text) + end(1, 'prev'),
    0,
    '</notice>',
  ],
] as const) {
  test(`typing at the inline end keeps the ${name} block tag at the other end`, async () => {
    const { editor, dispose } = mount(documentWithComments(body));
    try {
      const point = { paragraphId: editor.surface!.session.paragraphIds()[index]!, offset: 2 };
      editor.surface!.setSelection({ anchor: point, head: point });
      expect(highlights(editor)(1).labels).toEqual([expected]);
      expect(editor.exec({ type: 'insertText', text: 'Z' }).ok).toBe(true);
      expect(highlights(editor)(1).labels).toEqual([expected]);
      const reopened = mount(new Uint8Array(await editor.save()));
      try {
        expect(highlights(reopened.editor)(1).labels).toEqual([expected]);
      } finally {
        reopened.dispose();
      }
    } finally {
      dispose();
    }
  });
}

test('ordered comments can cover only tags at an empty paragraph', () => {
  const ids = [1, 2, 3, 4, 5, 6, 7, 8, 9];
  const body =
    ids.map((id) => start(id, 'next')).join('') +
    wrap('<w:p/>') +
    ids.map((id) => end(id, 'prev')).join('');
  const { editor, dispose } = mount(documentWithComments(body, ids));
  try {
    const read = highlights(editor);
    for (const id of ids) expect(read(id).labels).toEqual(['<notice>', '</notice>']);
  } finally {
    dispose();
  }
});

test('a prompt outside both edges cannot create a highlight for a point', () => {
  const prompt = '<w:customXmlPr><w:placeholder w:val="Time"/></w:customXmlPr>';
  const { editor, dispose } = mount(
    documentWithComments(wrap(prompt + start(1, 'next') + '<w:p/>' + end(1, 'prev')))
  );
  try {
    expect(highlights(editor)(1)).toEqual({ labels: [], rects: [] });
  } finally {
    dispose();
  }
});

test('ignore displacement when an empty inline element has no adjacent block tag', () => {
  const prompt = '<w:customXmlPr><w:placeholder w:val="Time"/></w:customXmlPr>';
  const content = paragraph(wrap(prompt, 'city'));
  const body = wrap(start(1) + start(2, 'next') + content + end(2, 'prev') + end(1));
  const { editor, dispose } = mount(documentWithComments(body, [1, 2]));
  try {
    const read = highlights(editor);
    expect(read(1)).toEqual({ labels: [], rects: [] });
    expect(read(2)).toEqual(read(1));
  } finally {
    dispose();
  }
});
