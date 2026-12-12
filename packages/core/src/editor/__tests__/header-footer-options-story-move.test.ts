// Different first page and Different odd and even pages while a header or footer is open.
//
// `w:titlePg` (CT_OnOff, ECMA-376 Part 1 §17.10.6) and `w:evenAndOddHeaders` (CT_OnOff,
// §17.10.1) choose which header or footer type a page shows. Turning one on or off while the
// reader edits a page's header or footer can give that page another type. The band follows
// the page into the story it now shows, and creates that story when the section has none, so
// the caret stays in a header or footer the reader can see. One undo restores the state.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { createDocxEditor } from '../docx-editor.ts';
import { furnitureVariantShownOnPage } from '../surface-hf-editing.ts';
import { resolveHeaderFooterResolutionBySection } from '../../store/package/hf-references.ts';
import { readOoxmlPackage } from '../../store/package/ooxml-package.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const HDR_CT = 'application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml';
const FTR_CT = 'application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml';

const DEFAULT_REFS =
  '<w:headerReference w:type="default" r:id="rId7"/><w:footerReference w:type="default" r:id="rId8"/>';

/**
 * A header (rId7, "HEAD") and a footer (rId8, "FOOT"). With `secondSection`, the body has a
 * second section that inherits both. `paragraphs` fills each section to make several pages.
 */
function build(
  options: {
    readonly firstSectPr?: string;
    readonly secondSection?: boolean;
    readonly paragraphs?: number;
    readonly firstHeader?: boolean;
  } = {}
): Uint8Array {
  const fill = '<w:p><w:r><w:t>body</w:t></w:r></w:p>'.repeat(options.paragraphs ?? 1);
  const firstSectPr = options.firstSectPr ?? DEFAULT_REFS;
  const body = options.secondSection
    ? `${fill}<w:p><w:pPr><w:sectPr>${firstSectPr}</w:sectPr></w:pPr></w:p>${fill}<w:sectPr/>`
    : `${fill}<w:sectPr>${firstSectPr}</w:sectPr>`;
  const parts: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        `<Override PartName="/word/header1.xml" ContentType="${HDR_CT}"/>` +
        `<Override PartName="/word/footer1.xml" ContentType="${FTR_CT}"/>` +
        (options.firstHeader
          ? `<Override PartName="/word/header2.xml" ContentType="${HDR_CT}"/>`
          : '') +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}">` +
        `<Relationship Id="rId7" Type="${R}/header" Target="header1.xml"/>` +
        `<Relationship Id="rId8" Type="${R}/footer" Target="footer1.xml"/>` +
        (options.firstHeader
          ? `<Relationship Id="rId6" Type="${R}/header" Target="header2.xml"/>`
          : '') +
        '</Relationships>'
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${body}</w:body></w:document>`
    ),
    'word/header1.xml': strToU8(
      `<w:hdr xmlns:w="${W}"><w:p><w:r><w:t>HEAD</w:t></w:r></w:p></w:hdr>`
    ),
    'word/footer1.xml': strToU8(
      `<w:ftr xmlns:w="${W}"><w:p><w:r><w:t>FOOT</w:t></w:r></w:p></w:ftr>`
    ),
  };
  if (options.firstHeader) {
    parts['word/header2.xml'] = strToU8(
      `<w:hdr xmlns:w="${W}"><w:p><w:r><w:t>TITLE</w:t></w:r></w:p></w:hdr>`
    );
  }
  return zipSync(parts);
}

function mount(bytes: Uint8Array) {
  const host = document.createElement('div');
  document.body.append(host);
  const editor = createDocxEditor({ document: bytes });
  editor.attach(host);
  const band = () => host.querySelector<HTMLElement>('[data-docx-hf-active]');
  const bandPage = () => band()?.closest<HTMLElement>('[data-page-index]')?.dataset.pageIndex;
  const done = () => {
    editor.destroy();
    host.remove();
  };
  return { editor, host, band, bandPage, done };
}

async function resolution(editor: ReturnType<typeof createDocxEditor>) {
  const read = readOoxmlPackage(new Uint8Array(await editor.save()));
  if (!read.ok) throw new Error(read.reason);
  return resolveHeaderFooterResolutionBySection(read.package);
}

describe('furniture options while a header or footer is open', () => {
  test('Different first page moves page 1 into a new first-page header; one undo restores it', async () => {
    const { editor, band, bandPage, done } = mount(build());
    expect(editor.exec({ type: 'editHeaderFooter', position: 'header' }).ok).toBe(true);
    expect(band()?.textContent).toBe('HEAD');

    expect(editor.exec({ type: 'setHeaderFooterOptions', titlePage: true }).ok).toBe(true);
    const state = editor.getHeaderFooterState();
    expect(state?.editing).toBe('header');
    expect(state?.variant).toBe('first');
    expect(state?.titlePage).toBe(true);
    expect(state?.rId).not.toBe('rId7');
    expect(band()).not.toBeNull();
    expect(bandPage()).toBe('0');

    // The caret is in the new story: typing lands there, not in the hidden default header.
    expect(editor.exec({ type: 'insertText', text: 'X' }).ok).toBe(true);
    expect(band()?.textContent).toBe('X');
    const saved = await resolution(editor);
    expect(saved[0]!.titlePage).toBe(true);
    expect(saved[0]!.headers.get('first')?.rId).toBe(state?.rId);
    expect(saved[0]!.headers.get('default')?.rId).toBe('rId7');

    expect(editor.exec({ type: 'undo' }).ok).toBe(true); // the typing
    expect(editor.exec({ type: 'undo' }).ok).toBe(true); // the option and its new part
    expect(editor.getHeaderFooterState()?.variant).toBe('default');
    expect(editor.getActiveScope()).toEqual({ kind: 'headerFooter', rId: 'rId7' });
    expect(band()?.textContent).toBe('HEAD');
    const undone = await resolution(editor);
    expect(undone[0]!.titlePage).toBe(false);
    expect(undone[0]!.headers.has('first')).toBe(false);

    expect(editor.exec({ type: 'redo' }).ok).toBe(true);
    expect(editor.getHeaderFooterState()?.variant).toBe('first');
    expect(band()).not.toBeNull();
    done();
  });

  test('turning Different first page off in the first-page header moves to the default header', () => {
    const { editor, band, done } = mount(build());
    expect(editor.exec({ type: 'editHeaderFooter', position: 'header' }).ok).toBe(true);
    expect(editor.exec({ type: 'setHeaderFooterOptions', titlePage: true }).ok).toBe(true);
    expect(editor.getHeaderFooterState()?.variant).toBe('first');

    expect(editor.exec({ type: 'setHeaderFooterOptions', titlePage: false }).ok).toBe(true);
    expect(editor.getHeaderFooterState()?.variant).toBe('default');
    expect(editor.getActiveScope()).toEqual({ kind: 'headerFooter', rId: 'rId7' });
    expect(band()?.textContent).toBe('HEAD');
    done();
  });

  test('the footer on the first page of section 2 moves into its new first-page footer', async () => {
    const { editor, band, bandPage, done } = mount(build({ secondSection: true }));
    expect(editor.exec({ type: 'editHeaderFooter', position: 'footer', sectionIndex: 1 }).ok).toBe(
      true
    );
    expect(bandPage()).toBe('1');
    expect(band()?.textContent).toBe('FOOT');

    expect(editor.exec({ type: 'setHeaderFooterOptions', titlePage: true }).ok).toBe(true);
    const state = editor.getHeaderFooterState();
    expect(state?.editing).toBe('footer');
    expect(state?.sectionIndex).toBe(1);
    expect(state?.variant).toBe('first');
    expect(bandPage()).toBe('1');
    expect(editor.exec({ type: 'insertText', text: 'Z' }).ok).toBe(true);
    expect(band()?.textContent).toBe('Z');

    const saved = await resolution(editor);
    expect(saved[0]!.titlePage).toBe(false);
    expect(saved[1]!.titlePage).toBe(true);
    expect(saved[1]!.footers.get('first')?.inherited).toBe(false);
    expect(saved[1]!.footers.get('default')?.rId).toBe('rId8');

    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(editor.getHeaderFooterState()?.variant).toBe('default');
    expect(bandPage()).toBe('1');
    expect(band()?.textContent).toBe('FOOT');
    done();
  });

  test('a first-page header inherited from the previous section is opened, not replaced', async () => {
    const { editor, band, bandPage, done } = mount(
      build({
        secondSection: true,
        firstHeader: true,
        firstSectPr: `${DEFAULT_REFS}<w:headerReference w:type="first" r:id="rId6"/><w:titlePg/>`,
      })
    );
    expect(editor.exec({ type: 'editHeaderFooter', position: 'header', sectionIndex: 1 }).ok).toBe(
      true
    );
    expect(band()?.textContent).toBe('HEAD');

    expect(
      editor.exec({ type: 'setHeaderFooterOptions', sectionIndex: 1, titlePage: true }).ok
    ).toBe(true);
    const state = editor.getHeaderFooterState();
    expect(state?.rId).toBe('rId6');
    expect(state?.inherited).toBe(true);
    expect(bandPage()).toBe('1');
    expect(band()?.textContent).toBe('TITLE');
    const saved = await resolution(editor);
    expect(saved[1]!.headers.get('first')?.inherited).toBe(true);
    done();
  });

  test('the header of a later page in the section stays open', () => {
    const { editor, bandPage, done } = mount(build({ paragraphs: 160 }));
    expect(editor.exec({ type: 'editHeaderFooter', position: 'header' }).ok).toBe(true);
    expect(editor.surface!.enterHeaderFooter({ rId: 'rId7', pageIndex: 2 })).toBe(true);
    expect(bandPage()).toBe('2');

    expect(editor.exec({ type: 'setHeaderFooterOptions', titlePage: true }).ok).toBe(true);
    expect(editor.getActiveScope()).toEqual({ kind: 'headerFooter', rId: 'rId7' });
    expect(editor.getHeaderFooterState()?.variant).toBe('default');
    expect(bandPage()).toBe('2');
    done();
  });

  test('Different odd and even pages moves an even page into a new even-page header', () => {
    const { editor, band, bandPage, done } = mount(build({ paragraphs: 160 }));
    expect(editor.exec({ type: 'editHeaderFooter', position: 'header' }).ok).toBe(true);
    // Page index 1 is page number 2.
    expect(editor.surface!.enterHeaderFooter({ rId: 'rId7', pageIndex: 1 })).toBe(true);

    expect(editor.exec({ type: 'setHeaderFooterOptions', evenAndOddHeaders: true }).ok).toBe(true);
    expect(editor.getHeaderFooterState()?.variant).toBe('even');
    expect(bandPage()).toBe('1');
    expect(band()?.textContent).toBe('');

    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(editor.getActiveScope()).toEqual({ kind: 'headerFooter', rId: 'rId7' });
    expect(bandPage()).toBe('1');
    done();
  });
});

describe('a story that no page shows', () => {
  test('an even header opened on a one-page document stays open when another option changes', async () => {
    const { editor, done } = mount(build());
    expect(editor.exec({ type: 'editHeaderFooter', position: 'header', variant: 'even' }).ok).toBe(
      true
    );
    const even = editor.getHeaderFooterState()?.rId;
    expect(editor.getHeaderFooterState()?.variant).toBe('even');

    expect(editor.exec({ type: 'setHeaderFooterOptions', titlePage: true }).ok).toBe(true);
    expect(editor.getHeaderFooterState()?.rId).toBe(even);
    expect(editor.getHeaderFooterState()?.variant).toBe('even');
    // No first-page header is created for a page the open story does not head.
    expect((await resolution(editor))[0]!.headers.has('first')).toBe(false);
    done();
  });
});

describe('furnitureVariantShownOnPage', () => {
  test('the first page of a title-page section shows the first-page type, even on an even number', () => {
    const page = { titlePage: true, evenAndOddHeaders: true, firstOfSection: true, pageNumber: 2 };
    expect(furnitureVariantShownOnPage(page)).toBe('first');
    expect(furnitureVariantShownOnPage({ ...page, firstOfSection: false })).toBe('even');
    expect(furnitureVariantShownOnPage({ ...page, firstOfSection: false, pageNumber: 3 })).toBe(
      'default'
    );
    expect(furnitureVariantShownOnPage({ ...page, titlePage: false })).toBe('even');
  });
});
