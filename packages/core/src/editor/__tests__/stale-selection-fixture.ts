// A generated document that opens in parts, for selections that name a missing paragraph.
//
// ECMA-376 Part 1: w:body (CT_Body, §17.2.2), w:p (CT_P, §17.3.1.22), w:headerReference
// (CT_HdrFtrRef, §17.10.5), w:footnoteReference (CT_FtnEdnRef, §17.11.14), w:comment
// (CT_Comment, §17.13.4.2), w:txbxContent (CT_TxbxContent, §20.4.2.38). A SYMBOL field
// (§17.16.5.61) names a font. The test holds that font, so the opening stays pending there.
import { spyOn } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import type { OoxmlNode } from '../../store/package/ooxml-tree.ts';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import type { PaginatedSurface } from '../paginated-surface-contract.ts';
import { progressiveOpenPending } from '../surface-progressive-open.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const MAIN = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const NS = `xmlns:w="${W}" xmlns:r="${R}"`;

const para = (text: string, more = '') => `<w:p><w:r><w:t>${text}</w:t></w:r>${more}</w:p>`;
const note = (id: number) => `<w:r><w:footnoteReference w:id="${id}"/></w:r>`;
const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const WPS = 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape';
const EXTENT = 'cx="1828800" cy="457200"';
const BOX =
  `<w:r><w:drawing><wp:inline xmlns:wp="${WP}"><wp:extent ${EXTENT}/><wp:docPr id="7" name="Box"/>` +
  `<a:graphic xmlns:a="${A}"><a:graphicData uri="${WPS}"><wps:wsp xmlns:wps="${WPS}"><wps:cNvSpPr txBox="1"/>` +
  `<wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext ${EXTENT}/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></wps:spPr>` +
  `<wps:txbx><w:txbxContent>${para('Box text')}</w:txbxContent></wps:txbx><wps:bodyPr/>` +
  '</wps:wsp></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>';

/** The paragraph that holds the font request. The first screen lays out 64 body blocks. */
const HELD_AT = 70;
export const PARAGRAPHS = 140;
const BODY = Array.from({ length: PARAGRAPHS }, (_, i) => {
  if (i === HELD_AT)
    return `<w:p><w:fldSimple w:instr='SYMBOL 74 \\f "Held Face"'><w:r><w:t>J</w:t></w:r></w:fldSimple></w:p>`;
  return para(`Body ${i}`, i === 0 ? BOX : i === 1 ? note(2) : i === 100 ? note(3) : '');
}).join('');

const PARTS: Record<string, readonly [type: string, xml: string]> = {
  header1: ['header', `<w:hdr ${NS}>${para('Shown header')}</w:hdr>`],
  // No section names this part, so no page shows it.
  header2: ['header', `<w:hdr ${NS}>${para('Unused header')}</w:hdr>`],
  footnotes: [
    'footnotes',
    `<w:footnotes ${NS}><w:footnote w:type="separator" w:id="0"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>` +
      `<w:footnote w:id="2">${para('First note')}</w:footnote><w:footnote w:id="3">${para('Far note')}</w:footnote></w:footnotes>`,
  ],
  comments: [
    'comments',
    `<w:comments ${NS}><w:comment w:id="1" w:author="Ada">${para('A comment')}</w:comment></w:comments>`,
  ],
};
/** Outside the body: the package passes the content size that opens in parts. */
const FILLER = `<filler>${'<l>filler line with a little ordinary sentence text.</l>'.repeat(11_000)}</filler>`;

export const STALE_SELECTION_BYTES = zipSync({
  '[Content_Types].xml': strToU8(
    `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      `<Override PartName="/word/document.xml" ContentType="${MAIN}.document.main+xml"/>` +
      Object.entries(PARTS)
        .map(
          ([name, [type]]) =>
            `<Override PartName="/word/${name}.xml" ContentType="${MAIN}.${type}+xml"/>`
        )
        .join('') +
      '</Types>'
  ),
  '_rels/.rels': strToU8(
    `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
  ),
  'word/_rels/document.xml.rels': strToU8(
    `<Relationships xmlns="${REL}">` +
      Object.entries(PARTS)
        .map(
          ([name, [type]]) =>
            `<Relationship Id="r-${name}" Type="${R}/${type}" Target="${name}.xml"/>`
        )
        .join('') +
      '</Relationships>'
  ),
  'word/document.xml': strToU8(
    `<w:document ${NS}><w:body>${BODY}<w:sectPr><w:headerReference w:type="default" r:id="r-header1"/></w:sectPr></w:body></w:document>`
  ),
  ...Object.fromEntries(
    Object.entries(PARTS).map(([name, [, xml]]) => [`word/${name}.xml`, strToU8(xml)])
  ),
  'customXml/item1.xml': strToU8(FILLER),
});

const opened: { editor: DocxEditorInstance; scroller: HTMLElement; release: () => void }[] = [];
export function closeStaleSelectionEditors(): void {
  for (const { editor, scroller, release } of opened.splice(0)) {
    release();
    editor.destroy();
    scroller.remove();
  }
}

/** The editor while its opening waits for the held font, past the first screen. */
export async function openPending(bytes: Uint8Array = STALE_SELECTION_BYTES) {
  const scroller = document.createElement('div');
  scroller.className = 'docx-editor__scroll-container';
  Object.defineProperty(scroller, 'clientHeight', { value: 900 });
  const container = scroller.appendChild(document.createElement('div'));
  document.body.append(scroller);
  const started = Promise.withResolvers<void>();
  const held = Promise.withResolvers<void>();
  const editor = createDocxEditor({
    container,
    document: bytes,
    fonts: async (request: { readonly families: readonly string[] }) => {
      if (request.families.includes('Held Face')) {
        started.resolve();
        await held.promise;
      }
      return undefined;
    },
  }) as DocxEditorInstance;
  opened.push({ editor, scroller, release: held.resolve });
  await started.promise;
  const surface = editor.surface!;
  if (!progressiveOpenPending(surface)) throw new Error('the opening is not pending');
  editor.focus();
  return { editor, surface, scroller, container };
}

/**
 * Each clock read is one second later, so each finished prefix of a forced opening is due and
 * shows. `shown` counts the layouts that showed while the opening was still pending.
 */
export function watchPrefixes(surface: PaginatedSurface) {
  let time = performance.now();
  let last = surface.publishedLayout();
  const watch = { shown: 0, stop: () => clock.mockRestore() };
  const clock = spyOn(performance, 'now').mockImplementation(() => {
    const layout = surface.publishedLayout();
    if (layout !== last && progressiveOpenPending(surface)) watch.shown += 1;
    last = layout;
    return (time += 1000);
  });
  return watch;
}

/** The ids of the nodes of `kind` in a part, in document order. */
export function idsIn(surface: PaginatedSurface, partName: string, kind = 'paragraph'): string[] {
  const found: string[] = [];
  const walk = (node: OoxmlNode): void => {
    if (node.kind === kind) found.push(node.id);
    if ('children' in node) for (const child of node.children) walk(child);
  };
  walk(surface.session.currentPackage().parts.get(partName)!.root);
  return found;
}
