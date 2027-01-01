// Links over an inline content control, through the editor.
//
// The control stays one `w:sdt` with one `w:id` (ECMA-376 Part 1, 17.5.2.18), and a bound plain
// text control keeps its stored value (17.5.2.6). A link that would divide a control is refused
// by `can` and `exec` alike, and leaves no relationship in the package.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { createDocxEditor } from '../docx-editor.ts';
import { STORE_REJECTION_REASONS } from '../command-protection.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const DS = 'http://schemas.openxmlformats.org/officeDocument/2006/customXml';
const STORE = '{6F1C2B74-3A55-4C0E-9B7D-2D8E51A0C3F1}';
const BOUND =
  `<w:dataBinding w:prefixMappings="xmlns:c='urn:example:contract'" ` +
  `w:xpath="/c:contract[1]/c:client[1]" w:storeItemID="${STORE}"/><w:text/>`;
const HREF = 'https://example.com/terms';
const REFUSED = {
  ok: false,
  code: 'unsupported',
  reason: STORE_REJECTION_REASONS['indivisible-content']!,
} as const;

const xmlPart = (type: string) => `application/vnd.openxmlformats-${type}+xml`;

function docx(body: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="${xmlPart('package.relationships')}"/>` +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        `<Override PartName="/word/document.xml" ContentType="${xmlPart('officedocument.wordprocessingml.document.main')}"/>` +
        `<Override PartName="/customXml/itemProps1.xml" ContentType="${xmlPart('officedocument.customXmlProperties')}"/></Types>`
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/customXml" Target="../customXml/item1.xml"/></Relationships>`
    ),
    'customXml/item1.xml': strToU8(
      '<c:contract xmlns:c="urn:example:contract"><c:client>abcdefgh</c:client></c:contract>'
    ),
    'customXml/itemProps1.xml': strToU8(
      `<ds:datastoreItem ds:itemID="${STORE}" xmlns:ds="${DS}"/>`
    ),
    'customXml/_rels/item1.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/customXmlProps" Target="itemProps1.xml"/></Relationships>`
    ),
  });
}

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const control = (properties: string) =>
  `<w:sdt><w:sdtPr><w:id w:val="5"/>${properties}</w:sdtPr><w:sdtContent>${run('abcdefgh')}</w:sdtContent></w:sdt>`;
/** `X ` + control(`abcdefgh`) + ` tail`: the control covers offsets 2 to 10. */
const paragraph = (properties: string) => run('X ') + control(properties) + run(' tail');

const mounted: { destroy(): void }[] = [];
const containers: HTMLElement[] = [];
afterEach(() => {
  mounted.splice(0).forEach((editor) => editor.destroy());
  containers.splice(0).forEach((container) => container.remove());
});

type Mode = 'edit' | 'suggest';

const mount = (mode: Mode, content: string) => mountBody(`<w:p>${content}</w:p>`, mode);

function mountBody(body: string, mode: Mode = 'edit') {
  const container = document.createElement('div');
  document.body.append(container);
  containers.push(container);
  const editor = createDocxEditor({ container, document: docx(body) });
  mounted.push(editor);
  const surface = editor.surface!;
  surface.setAuthor('Ada');
  surface.setEditingMode(mode);
  const link = (start: number, end = start, text?: string) => {
    const paragraphId = surface.session.paragraphIds()[0]!;
    surface.setSelection({
      anchor: { paragraphId, offset: start },
      head: { paragraphId, offset: end },
    });
    const command = {
      type: 'insertHyperlink',
      href: HREF,
      ...(text === undefined ? {} : { text }),
    } as const;
    return { can: editor.can(command), exec: editor.exec(command) };
  };
  const saved = async () => {
    const parts = unzipSync(new Uint8Array(await editor.save()));
    const read = (name: string) => strFromU8(parts[name]!);
    return {
      xml: read('word/document.xml'),
      relationships: read('word/_rels/document.xml.rels'),
      stored: /<c:client>(.*)<\/c:client>/.exec(read('customXml/item1.xml'))?.[1],
    };
  };
  return { editor, surface, link, saved };
}

const count = (xml: string, token: string) => xml.split(token).length - 1;
const LINK_IN_CONTROL = /<w:sdtContent>.*<w:hyperlink .*<\/w:hyperlink>.*<\/w:sdtContent>/;

for (const mode of ['edit', 'suggest'] as const) {
  describe(mode, () => {
    test('a link over part of a bound plain text control refuses and keeps the value', async () => {
      for (const [start, end] of [
        [4, 6],
        [2, 5],
        [6, 10],
        [0, 5],
        [5, 12],
        [5, 5],
      ] as const) {
        const { surface, link, saved } = mount(mode, paragraph(BOUND));
        const revision = surface.session.packageRevision();
        expect(link(start, end)).toEqual({ can: REFUSED, exec: REFUSED });
        expect(surface.session.packageRevision()).toBe(revision);
        const after = await saved();
        expect(count(after.xml, '<w:sdt>')).toBe(1);
        expect(after.stored).toBe('abcdefgh');
        expect(after.relationships).not.toContain(HREF);
      }
    });

    test('a link over part of a rich text control goes inside it, with undo and redo', async () => {
      for (const properties of ['', '<w:richText/>', '<w:lock w:val="sdtLocked"/>']) {
        for (const [start, end] of [
          [4, 6],
          [2, 5],
          [6, 10],
          [5, 5],
        ] as const) {
          const { editor, link, saved } = mount(mode, paragraph(properties));
          const before = (await saved()).xml;
          expect(link(start, end)).toMatchObject({ can: { ok: true }, exec: { ok: true } });
          const { xml, relationships } = await saved();
          expect(count(xml, '<w:sdt>')).toBe(1);
          expect(count(xml, '<w:id w:val="5"/>')).toBe(1);
          expect(count(xml, '<w:hyperlink ')).toBe(1);
          expect(xml).toMatch(LINK_IN_CONTROL);
          expect(relationships).toContain(HREF);
          expect(editor.exec({ type: 'undo' }).ok).toBe(true);
          expect((await saved()).xml).toBe(before);
          expect(editor.exec({ type: 'redo' }).ok).toBe(true);
          expect((await saved()).xml).toBe(xml);
        }
      }
    });

    test('a link across the edge of a rich text control refuses', async () => {
      const { link, saved } = mount(mode, paragraph(''));
      expect(link(0, 5)).toEqual({ can: REFUSED, exec: REFUSED });
      expect(link(5, 12)).toEqual({ can: REFUSED, exec: REFUSED });
      expect((await saved()).relationships).not.toContain(HREF);
    });

    test('a link at either edge of a plain text control goes beside it', async () => {
      for (const [offset, shape] of [
        [2, /<\/w:hyperlink><w:sdt>/],
        [10, /<\/w:sdt><w:hyperlink /],
      ] as const) {
        const { surface, link, saved } = mount(mode, paragraph(BOUND));
        expect(link(offset, offset, 'NEW')).toMatchObject({
          can: { ok: true },
          exec: { ok: true },
        });
        const { xml, stored } = await saved();
        expect(xml).toMatch(shape);
        expect(count(xml, '<w:sdt>')).toBe(1);
        expect(stored).toBe('abcdefgh');
        expect(surface.session.bodyText()).toBe(
          offset === 2 ? 'X NEWabcdefgh tail' : 'X abcdefghNEW tail'
        );
      }
    });

    test('`can` and `exec` agree at the edges of a control that fills its paragraph', async () => {
      for (const properties of ['', BOUND, '<w:showingPlcHdr/>', '<w:showingPlcHdr/><w:text/>']) {
        for (const [start, end] of [
          [0, 0],
          [4, 4],
          [8, 8],
          [0, 4],
          [0, 8],
        ] as const) {
          const { link, saved } = mount(mode, control(properties));
          const { can, exec } = link(start, end, start === end ? 'NEW' : undefined);
          expect(exec.ok).toBe(can.ok);
          const { xml, relationships } = await saved();
          expect(count(xml, '<w:id w:val="5"/>')).toBeLessThanOrEqual(1);
          expect(count(xml, '<w:hyperlink ')).toBe(can.ok ? 1 : 0);
          expect(relationships.includes(HREF)).toBe(can.ok);
        }
      }
    });
  });
}

const typed = (id: number, properties: string, text: string) =>
  `<w:sdt><w:sdtPr><w:id w:val="${id}"/>${properties}</w:sdtPr><w:sdtContent>${run(text)}</w:sdtContent></w:sdt>`;
const PROMPT = '<w:showingPlcHdr/><w:text/>';
const DELETED = '<w:del w:id="90" w:author="Bob"><w:r><w:delText>old</w:delText></w:r></w:del>';
const NEW_LINK =
  '<w:hyperlink [^>]*>(?:(?!</w:hyperlink>).)*NEW(?:(?!</w:hyperlink>).)*</w:hyperlink>';

for (const mode of ['edit', 'suggest'] as const) {
  describe(`${mode}: a caret before a control that no text precedes`, () => {
    for (const [name, content, offset, shape, text] of [
      [
        'plain',
        control('<w:text/>') + run(' tail'),
        0,
        `<w:p [^>]*>${NEW_LINK}<w:sdt>`,
        'NEWabcdefgh tail',
      ],
      ['bound', control(BOUND), 0, `<w:p [^>]*>${NEW_LINK}<w:sdt>`, 'NEWabcdefgh'],
      ['date', control('<w:date/>'), 0, `<w:p [^>]*>${NEW_LINK}<w:sdt>`, 'NEWabcdefgh'],
      ['combo box', control('<w:comboBox/>'), 0, `<w:p [^>]*>${NEW_LINK}<w:sdt>`, 'NEWabcdefgh'],
      [
        'second of two plain controls',
        typed(1, '<w:text/>', 'abc') + typed(2, '<w:text/>', 'def'),
        3,
        `</w:sdt>${NEW_LINK}<w:sdt>`,
        'abcNEWdef',
      ],
      [
        'plain control at the start of a rich one',
        `<w:sdt><w:sdtPr><w:id w:val="1"/></w:sdtPr><w:sdtContent>${typed(2, '<w:text/>', 'abc')}</w:sdtContent></w:sdt>`,
        0,
        `${NEW_LINK}.*<w:sdt><w:sdtPr><w:id w:val="2"/>`,
        'NEWabc',
      ],
      ['after a deletion', DELETED + control('<w:text/>'), 3, `</w:del>${NEW_LINK}<w:sdt>`, null],
    ] as const) {
      test(name, async () => {
        const { editor, surface, link, saved } = mount(mode, content);
        const before = (await saved()).xml;
        expect(link(offset, offset, 'NEW')).toMatchObject({
          can: { ok: true },
          exec: { ok: true },
        });
        const { xml, stored } = await saved();
        expect(xml).toMatch(new RegExp(shape));
        expect(count(xml, '<w:sdt>')).toBe(count(before, '<w:sdt>'));
        expect(count(xml, '<w:hyperlink ')).toBe(1);
        expect(stored).toBe('abcdefgh');
        if (text !== null) expect(surface.session.bodyText()).toBe(text);
        expect(editor.exec({ type: 'undo' }).ok).toBe(true);
        expect((await saved()).xml).toBe(before);
      });
    }
  });
}

describe('edit: a link with new text at a prompt', () => {
  for (const [name, content, start, end, text] of [
    ['whole prompt', control(PROMPT), 0, 8, 'NEW'],
    ['whole rich text prompt', control('<w:showingPlcHdr/>'), 0, 8, 'NEW'],
    ['prompt and the text after it', control(PROMPT) + run(' tail'), 0, 13, 'NEW'],
    ['prompt and the text before it', run('X ') + control(PROMPT), 0, 10, 'NEW'],
    ['text after a prompt', control(PROMPT) + run('tail'), 8, 12, 'abcdefghNEW'],
    ['second of two prompts', typed(1, PROMPT, 'abc') + typed(2, PROMPT, 'def'), 3, 6, 'abcNEW'],
  ] as const) {
    test(name, async () => {
      const { editor, surface, link, saved } = mount('edit', content);
      const before = (await saved()).xml;
      expect(link(start, end, 'NEW')).toMatchObject({ can: { ok: true }, exec: { ok: true } });
      const { xml } = await saved();
      expect(xml).toMatch(new RegExp(NEW_LINK));
      expect(count(xml, '<w:hyperlink ')).toBe(1);
      expect(surface.session.bodyText()).toBe(text);
      expect(editor.exec({ type: 'undo' }).ok).toBe(true);
      expect((await saved()).xml).toBe(before);
    });
  }

  test('a link in the prompt keeps its new text linked', async () => {
    const { surface, link, saved } = mount('edit', control('<w:showingPlcHdr/>'));
    expect(link(0, 8).exec.ok).toBe(true);
    expect(link(0, 8, 'NEW')).toMatchObject({ can: { ok: true }, exec: { ok: true } });
    expect((await saved()).xml).toMatch(new RegExp(NEW_LINK));
    expect(surface.session.bodyText()).toBe('NEW');
  });

  for (const [start, end] of [
    [0, 0],
    [4, 4],
    [8, 8],
    [2, 5],
    [0, 8],
  ] as const) {
    test(`a prompt around the paragraph, ${start} to ${end}`, async () => {
      const block = `</w:p><w:sdt><w:sdtPr><w:id w:val="5"/><w:showingPlcHdr/></w:sdtPr><w:sdtContent><w:p>${run('abcdefgh')}</w:p></w:sdtContent></w:sdt><w:p>`;
      const { editor, surface, saved } = mount('edit', block);
      const paragraphId = surface.session.paragraphIds()[1]!;
      surface.setSelection({
        anchor: { paragraphId, offset: start },
        head: { paragraphId, offset: end },
      });
      const command = { type: 'insertHyperlink', href: HREF, text: 'NEW' } as const;
      expect(editor.can(command).ok).toBe(true);
      expect(editor.exec(command).ok).toBe(true);
      const { xml } = await saved();
      expect(xml).toMatch(new RegExp(NEW_LINK));
      expect(xml).not.toContain('showingPlcHdr');
      expect(surface.session.bodyText().trim()).toBe('NEW');
    });
  }
});

describe('a caret link beside other wrappers and controls', () => {
  const INS = (content: string) =>
    `<w:ins w:id="91" w:author="Bob" w:date="2026-01-01T00:00:00Z">${content}</w:ins>`;
  const insert = async (mode: Mode, content: string, offset: number) => {
    const { surface, link, saved } = mount(mode, content);
    expect(link(offset, offset, 'NEW')).toMatchObject({ can: { ok: true }, exec: { ok: true } });
    const { xml } = await saved();
    expect(count(xml, '<w:hyperlink ')).toBe(1);
    expect(xml).toMatch(new RegExp(NEW_LINK));
    return { xml, text: surface.session.bodyText() };
  };

  test('at the second of two prompts, the link fills the second', async () => {
    const prompts = typed(1, PROMPT, 'Name') + typed(2, PROMPT, 'City') + run(' tail');
    for (const offset of [4, 6, 8]) {
      const { xml, text } = await insert('edit', prompts, offset);
      expect(text).toBe('NameNEW tail');
      expect(xml).toMatch(/<w:id w:val="1"\/><w:showingPlcHdr\/>/);
      expect(xml).not.toMatch(/<w:id w:val="2"\/><w:showingPlcHdr\/>/);
    }
    const long = 'Click here to enter text.';
    const { text } = await insert('edit', typed(1, PROMPT, long) + typed(2, PROMPT, long), 40);
    expect(text).toBe(`${long}NEW`);
  });

  test('suggesting keeps the prompt and puts the link on the side of the caret', async () => {
    const content = run('A ') + typed(1, PROMPT, 'Name') + run(' tail');
    expect((await insert('suggest', content, 2)).text).toBe('A NEWName tail');
    const after = await insert('suggest', content, 6);
    expect(after.text).toBe('A NameNEW tail');
    expect(after.xml).toContain('showingPlcHdr');
    expect(count(after.xml, '<w:sdt>')).toBe(1);
  });

  test("a link before a control in another author's insertion stays out of it", async () => {
    const { xml, text } = await insert('edit', INS(typed(1, '<w:text/>', 'abc')) + run('t'), 0);
    expect(text).toBe('NEWabct');
    expect(xml).toMatch(new RegExp(`${NEW_LINK}<w:ins `));
  });

  test('a link before a nested control in an insertion stays out of the insertion', async () => {
    const nested = `<w:sdt><w:sdtPr><w:id w:val="2"/></w:sdtPr><w:sdtContent>${typed(1, '<w:text/>', 'abc')}</w:sdtContent></w:sdt>`;
    for (const mode of ['edit', 'suggest'] as const) {
      const { xml, text } = await insert(mode, INS(nested) + run('t'), 0);
      expect(text).toBe('NEWabct');
      expect(xml.indexOf('</w:hyperlink>')).toBeLessThan(xml.indexOf('w:author="Bob"'));
    }
  });

  test('a link at a deleted prompt goes after the deletion', async () => {
    const deleted = `<w:del w:id="91" w:author="Bob" w:date="2026-01-01T00:00:00Z"><w:sdt><w:sdtPr><w:id w:val="1"/>${PROMPT}</w:sdtPr><w:sdtContent><w:r><w:delText>abc</w:delText></w:r></w:sdtContent></w:sdt></w:del>`;
    for (const mode of ['edit', 'suggest'] as const) {
      for (const offset of [1, 3]) {
        const { xml } = await insert(mode, deleted + run('t'), offset);
        expect(xml).toMatch(/<\/w:del><w:hyperlink /);
        expect(xml).toContain('showingPlcHdr');
        for (const properties of ['<w:text/>', '<w:temporary/><w:text/>']) {
          const next = deleted + typed(2, properties, 'def');
          expect((await insert(mode, next, offset)).xml).toMatch(
            new RegExp(`</w:del>${NEW_LINK}<w:sdt>`)
          );
        }
        const last = await insert(mode, deleted, offset);
        expect(last.xml).toMatch(/<\/w:del><w:hyperlink /);
      }
    }
  });

  test('text typed or pasted over linked text beside a prompt stays in the link', async () => {
    const linked = `<w:hyperlink w:anchor="a">${run('ab')}${typed(1, PROMPT, 'cde')}${run('f')}</w:hyperlink>`;
    for (const how of ['type', 'paste'] as const) {
      const { editor, surface, saved } = mount('edit', run('xy') + linked + run('t'));
      const paragraphId = surface.session.paragraphIds()[0]!;
      surface.setSelection({
        anchor: { paragraphId, offset: 2 },
        head: { paragraphId, offset: 5 },
      });
      if (how === 'type') surface.type('Z');
      else surface.pasteRich('Z', null);
      expect(surface.session.bodyText()).toContain('xyZ');
      expect((await saved()).xml).toMatch(/<w:hyperlink [^>]*><w:r><w:t[^>]*>Z</);
      editor.destroy();
    }
  });

  test('a link in a prompt around the paragraph keeps a nested value', async () => {
    const mount = (nested: string) =>
      mountBody(
        `<w:sdt><w:sdtPr><w:id w:val="9"/><w:showingPlcHdr/></w:sdtPr><w:sdtContent><w:p>${run('ab')}${nested}${run('ef')}</w:p></w:sdtContent></w:sdt>`
      );
    const prompt = mount(typed(1, `<w:text/>${PROMPT}`, 'cd'));
    expect(prompt.link(1, 1, 'NEW')).toMatchObject({ can: { ok: true }, exec: { ok: true } });
    expect(prompt.surface.session.bodyText()).toBe('NEW');
    prompt.editor.destroy();
    // The nested control holds a value, so the outer control is not a prompt (17.5.2.39).
    const value = mount(typed(1, '<w:text/>', 'cd'));
    expect(value.link(3, 3, 'NEW')).toMatchObject({ can: { ok: false }, exec: { ok: false } });
    expect(value.surface.session.bodyText()).toBe('abcdef');
    expect(value.link(1, 1, 'NEW')).toMatchObject({ can: { ok: true }, exec: { ok: true } });
    expect(value.surface.session.bodyText()).toBe('aNEWbcdef');
    value.editor.destroy();
  });

  test('a link at the edge of a temporary control is accepted', async () => {
    const content = run('x') + typed(1, '<w:temporary/><w:text/>', 'abc') + run(' tail');
    for (const mode of ['edit', 'suggest'] as const) {
      const { xml, text } = await insert(mode, content, 4);
      expect(text).toBe('xabcNEW tail');
      expect(count(xml, '<w:sdt>')).toBeLessThanOrEqual(1);
      expect((await insert(mode, content, 1)).text).toBe('xNEWabc tail');
    }
    expect((await insert('edit', content, 2)).text).toBe('xaNEWbc tail');
    const pair = typed(1, '<w:temporary/><w:text/>', 'abc') + typed(2, '<w:text/>', 'def');
    const { xml, text } = await insert('edit', pair, 3);
    expect(text).toBe('abcNEWdef');
    expect(count(xml, '<w:sdt>')).toBe(1);
    expect(xml).toMatch(new RegExp(`${NEW_LINK}<w:sdt>`));
  });

  test('a link goes beside a locked prompt, and the prompt stays', async () => {
    const locked = typed(1, `<w:lock w:val="contentLocked"/>${PROMPT}`, 'Name');
    const { xml, text } = await insert('edit', run('A ') + locked, 2);
    expect(text).toBe('A NEWName');
    expect(xml).toContain('showingPlcHdr');
  });

  test('between a prompt and a value control, the link fills the prompt', async () => {
    for (const next of ['<w:lock w:val="contentLocked"/>', '<w:dropDownList/>', BOUND]) {
      const second = typed(2, next, 'abcdefgh');
      const { xml, text } = await insert('edit', typed(1, PROMPT, 'abc') + second, 3);
      expect(text).toBe('NEWabcdefgh');
      expect(xml).not.toContain('showingPlcHdr');
      expect(xml.slice(xml.indexOf('</w:hyperlink>'))).toContain('<w:id w:val="2"/>');
    }
  });
});

test('edit: a link over a whole bound control wraps it and keeps the value', async () => {
  const { link, saved } = mount('edit', paragraph(BOUND));
  expect(link(2, 10)).toMatchObject({ can: { ok: true }, exec: { ok: true } });
  const { xml, stored } = await saved();
  expect(xml).toMatch(/<w:hyperlink [^>]*><w:sdt>.*<\/w:sdt><\/w:hyperlink>/);
  expect(count(xml, '<w:sdt>')).toBe(1);
  expect(stored).toBe('abcdefgh');
});

test('suggest: a link over a whole bound control refuses, because its copy cannot be bound', async () => {
  const { link, saved } = mount('suggest', paragraph(BOUND));
  expect(link(2, 10)).toEqual({ can: REFUSED, exec: REFUSED });
  expect(link(0, 12)).toEqual({ can: REFUSED, exec: REFUSED });
  expect((await saved()).stored).toBe('abcdefgh');
});

test('a link inside a control can be retargeted and removed', async () => {
  const { editor, surface, link, saved } = mount('edit', paragraph(''));
  expect(link(4, 6).exec.ok).toBe(true);
  expect(link(5).can.ok).toBe(true);
  expect(editor.exec({ type: 'insertHyperlink', href: 'https://example.com/other' }).ok).toBe(true);
  expect((await saved()).relationships).toContain('https://example.com/other');
  expect(surface.hyperlinks.removeHyperlink()).toBe(true);
  const { xml } = await saved();
  expect(xml).not.toContain('<w:hyperlink');
  expect(count(xml, '<w:sdt>')).toBe(1);
});

test('the link popover path refuses with the same reason', () => {
  const { surface, link } = mount('edit', paragraph(BOUND));
  link(4, 6);
  const refusals = surface.refusalCount();
  expect(surface.hyperlinks.applyHyperlink({ url: HREF })).toBe(false);
  expect(surface.refusalCount()).toBe(refusals + 1);
});
