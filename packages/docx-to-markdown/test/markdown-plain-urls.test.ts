import { expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { micromark } from 'micromark';
import { gfm, gfmHtml } from 'micromark-extension-gfm';
import type { StyleSpanRecord } from '@docx-editor.dev/core/layout';
import { openDocumentForExport } from '@docx-editor.dev/core/export';
import { exportMarkdownFrom } from '../src/index.ts';
import { MarkdownInlineWriter, type MarkdownSourceCapture } from '../src/markdown-inline.ts';
import { escapeUnescapedTablePipes } from '../src/markdown-source-map.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';

function docx(body: string, documentRelationships = ''): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${body}</w:body></w:document>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}">${documentRelationships}</Relationships>`
    ),
  });
}

async function exportBody(body: string, documentRelationships?: string): Promise<string> {
  const opened = openDocumentForExport(docx(body, documentRelationships));
  if (!opened.ok) throw new Error(opened.reason);
  try {
    return (await exportMarkdownFrom(opened.session)).markdown;
  } finally {
    opened.session.dispose();
  }
}

function render(markdown: string): string {
  return micromark(markdown, {
    allowDangerousHtml: true,
    extensions: [gfm()],
    htmlExtensions: [gfmHtml()],
  });
}

type Style = Partial<StyleSpanRecord['style']>;

function token(text: string, start: number, style: Style = {}) {
  return {
    paragraphId: 'p',
    sourceText: text,
    span: {
      range: { paragraphId: 'p', start, end: start + text.length },
      text,
      style: style as StyleSpanRecord['style'],
    } as StyleSpanRecord,
  };
}

function inline(
  runs: readonly (readonly [string, Style?])[],
  options: { tableCell?: boolean; sourceCapture?: MarkdownSourceCapture } = {}
) {
  const writer = new MarkdownInlineWriter({
    tableCell: options.tableCell ?? false,
    displayMode: 'all-markup',
    sourceScope: 'body',
    ...(options.sourceCapture ? { sourceCapture: options.sourceCapture } : {}),
  });
  let offset = 0;
  for (const [text, style] of runs) {
    writer.writeText(token(text, offset, style));
    offset += text.length;
  }
  return writer.finishMapped();
}

const plain = (text: string): string => inline([[text]]).markdown;

test('writes a plain-text web address as an autolink with its text unescaped', async () => {
  const markdown = await exportBody(
    '<w:p><w:r><w:t>See https://example.com/a_b-c?x=1&amp;y=(2) now.</w:t></w:r></w:p>'
  );
  expect(markdown).toBe('See <https://example.com/a_b-c?x=1&y=(2)> now\\.');
  expect(render(markdown)).toContain(
    '<a href="https://example.com/a_b-c?x=1&amp;y=(2)">https://example.com/a_b-c?x=1&amp;y=(2)</a>'
  );
});

test('keeps sentence punctuation after an address outside it and escaped', () => {
  expect(plain('Go to https://a.example/x.')).toBe('Go to <https://a.example/x>\\.');
  expect(plain('https://a.example, then')).toBe('<https://a.example>, then');
  expect(plain('https://a.example; https://b.example:')).toBe(
    '<https://a.example>; <https://b.example>:'
  );
  expect(plain('https://a.example!?')).toBe('<https://a.example>\\!?');
  expect(plain('"https://a.example"')).toBe('"<https://a.example>"');
  expect(plain("'https://a.example'")).toBe("'<https://a.example>'");
  expect(plain('*https://a.example*')).toBe('\\*<https://a.example>\\*');
  expect(plain('_https://a.example_')).toBe('\\_<https://a.example>\\_');
  expect(plain('~https://a.example~')).toBe('\\~<https://a.example>\\~');
  expect(plain('(see https://a.example/x)')).toBe('\\(see <https://a.example/x>\\)');
  expect(plain('(https://a.example/wiki/A_(b))')).toBe('\\(<https://a.example/wiki/A_(b)>\\)');
  expect(plain('[https://a.example]')).toBe('\\[<https://a.example>\\]');
  expect(plain('https://a.example/x.).')).toBe('<https://a.example/x>\\.\\)\\.');
});

test('joins one address split over runs with the same style', () => {
  expect(inline([['See https://exam'], ['ple.com/a_b'], ['.']]).markdown).toBe(
    'See <https://example.com/a_b>\\.'
  );
  expect(
    inline([
      ['https://exam', { bold: true }],
      ['ple.com', { bold: true }],
    ]).markdown
  ).toBe('**<https://example.com>**');
});

test('keeps the escaped text of an address whose style changes inside it', () => {
  expect(inline([['See https://exam'], ['ple.com/a_b', { bold: true }]]).markdown).toBe(
    'See https://exam**ple\\.com/a\\_b**'
  );
  expect(inline([['https://a.example/'], ['x', { italic: true }], ['y']]).markdown).toBe(
    'https://a\\.example/*x*y'
  );
});

test('ends an address where the style changes after sentence punctuation', () => {
  expect(inline([['https://a.example'], ['.', { bold: true }]]).markdown).toBe(
    '<https://a.example><strong>\\.</strong>'
  );
});

test('keeps emphasis around and beside an address valid', () => {
  const cases: readonly (readonly (readonly [string, Style?])[])[] = [
    [['see '], ['https://a.example', { bold: true }], [' now']],
    [['('], ['https://a.example', { bold: true }], [')']],
    [['x: '], ['https://a.example', { italic: true }]],
    [['https://a.example', { strike: true }], ['. x']],
    [['bold:', { bold: true }], ['https://a.example']],
    [['https://a.example'], [' bold', { bold: true }]],
    [['https://a.example'], ['.', { bold: true }], [' x']],
  ];
  for (const runs of cases) {
    const html = render(inline(runs).markdown);
    expect(html).toContain('<a href="https://a.example">https://a.example</a>');
    expect(html).not.toContain('*');
    expect(html).not.toContain('~');
  }
  expect(render(inline(cases[1]!).markdown)).toContain(
    '<strong><a href="https://a.example">https://a.example</a></strong>'
  );
  expect(render(inline(cases[6]!).markdown)).toContain('<strong>.</strong>');
});

test('keeps a scheme without an address and a scheme right after an ASCII letter escaped', () => {
  expect(plain('https://')).toBe('https://');
  expect(plain('see https://.')).toBe('see https://\\.');
  expect(plain('xhttps://a.b')).toBe('xhttps://a\\.b');
  expect(plain('ftp://a.b')).toBe('ftp://a\\.b');
  expect(plain('www.a.example')).toBe('www\\.a\\.example');
  expect(plain('javascript:https://a.b')).toBe('javascript:<https://a.b>');
});

test('writes an autolink right after a digit or a non-ASCII letter', () => {
  expect(plain('9http://a.b')).toBe('9<http://a.b>');
  expect(plain('詳細はhttps://a.example/x_y')).toBe('詳細は<https://a.example/x_y>');
});

test('ends an address before characters that could open raw HTML or code', () => {
  expect(plain('https://a.b/<script>')).toBe('<https://a.b/>&lt;script&gt;');
  expect(plain('https://a.b/`x`')).toBe('<https://a.b/>\\`x\\`');
  expect(plain('https://a.b/\\x')).toBe('<https://a.b/>\\\\x');
  expect(plain('https://a.b/x\ty')).toBe('<https://a.b/x> y');
  expect(plain('https://a.b/?x=&lt;y')).toBe('<https://a.b/?x=>&amp;lt;y');
  expect(plain('https://a.b/?x=&#60;y')).toBe('<https://a.b/?x=>&amp;\\#60;y');
  expect(plain('https://a.b/?x=1&y=2;z')).toBe('<https://a.b/?x=1&y=2;z>');
});

test('keeps the visible label of a hyperlink as it is', async () => {
  const markdown = await exportBody(
    '<w:p><w:hyperlink r:id="rLink"><w:r><w:t>https://a.example/x_y</w:t></w:r></w:hyperlink></w:p>',
    `<Relationship Id="rLink" Type="${R}/hyperlink" Target="https://a.example/x_y" TargetMode="External"/>`
  );
  expect(markdown).toBe('[https://a\\.example/x\\_y](https://a.example/x_y)');
});

test('escapes a pipe inside an address in a table cell and maps its source offsets', async () => {
  const table =
    '<w:tbl><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>' +
    '<w:tr><w:tc><w:p><w:r><w:t>Link</w:t></w:r></w:p></w:tc></w:tr>' +
    '<w:tr><w:tc><w:p><w:r><w:t>a https://b.example/x|y.</w:t></w:r></w:p></w:tc></w:tr></w:tbl>';
  const markdown = await exportBody(table);
  expect(markdown).toContain('| a <https://b.example/x\\|y>\\. |');
  // GFM removes the backslash of `\|` in a cell before it reads the autolink.

  const text = 'a https://b.example/x|y.';
  const mapped = escapeUnescapedTablePipes(
    inline([[text]], {
      tableCell: true,
      sourceCapture: {
        allSourceScopes: new Set(),
        offsetsBySource: new Map([['body\0p', [0, 2, 10, 21, 22, 23, 24]]]),
      },
    })
  );
  expect(mapped.markdown).toBe('a <https://b.example/x\\|y>\\.');
  const boundaries = new Map(
    mapped.sources.flatMap((source) =>
      (source.markdownBoundaries ?? []).map(
        (boundary) => [boundary.sourceOffset, boundary.markdownOffset] as const
      )
    )
  );
  const at = (sourceOffset: number) => mapped.markdown.slice(0, boundaries.get(sourceOffset));
  expect(at(0)).toBe('');
  expect(at(2)).toBe('a ');
  expect(at(10)).toBe('a <https://');
  expect(at(21)).toBe('a <https://b.example/x');
  expect(at(22)).toBe('a <https://b.example/x\\|');
  expect(at(23)).toBe('a <https://b.example/x\\|y>');
  expect(at(24)).toBe(mapped.markdown);
});
