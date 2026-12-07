// Shared mounting and query helpers for the React context-menu tests.

import type { ReactNode } from 'react';
import { act, fireEvent, render } from '@testing-library/react';
import { zipSync, strToU8 } from 'fflate';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { DocxEditorRoot } from '../src/editor/DocxEditorRoot.tsx';
import { DocxEditorViewport } from '../src/editor/DocxEditorViewport.tsx';
import { DocxEditorContent } from '../src/editor/DocxEditorContent.tsx';
import { ContextMenu } from '../src/editor/contextmenu/index.ts';

export const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
export const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
export const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
export const OD =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

export function docx(body: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`
    ),
  });
}

export const SOURCE = docx('<w:p><w:r><w:t>hello world</w:t></w:r></w:p>');

export const TABLE_2X2 = docx(
  '<w:tbl><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="3600"/></w:tblGrid>' +
    '<w:tr><w:tc><w:p><w:r><w:t>A1</w:t></w:r></w:p></w:tc>' +
    '<w:tc><w:p><w:r><w:t>B1</w:t></w:r></w:p></w:tc></w:tr>' +
    '<w:tr><w:tc><w:p><w:r><w:t>A2</w:t></w:r></w:p></w:tc>' +
    '<w:tc><w:p><w:r><w:t>B2</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'
);

export const STYLE_REL =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles';

/** A package with a styles part, so a heading style resolves to an outline level. */
export function docxWithStyles(body: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId9" Type="${STYLE_REL}" Target="styles.xml"/></Relationships>`
    ),
    'word/styles.xml': strToU8(
      `<w:styles xmlns:w="${W}">` +
        '<w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:name w:val="Normal"/></w:style>' +
        '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style>' +
        '<w:style w:type="paragraph" w:styleId="TOC1"><w:name w:val="toc 1"/></w:style>' +
        '</w:styles>'
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`
    ),
  });
}

export const TOC_DOCUMENT = docxWithStyles(
  '<w:sdt><w:sdtPr><w:alias w:val="Contents"/></w:sdtPr><w:sdtContent>' +
    '<w:p><w:r><w:fldChar w:fldCharType="begin"/><w:instrText> TOC \\o "1-1" \\h </w:instrText>' +
    '<w:fldChar w:fldCharType="separate"/></w:r></w:p>' +
    '<w:p><w:r><w:t>Old cached entry</w:t></w:r></w:p>' +
    '<w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>' +
    '</w:sdtContent></w:sdt>' +
    '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Introduction</w:t></w:r></w:p>'
);

export const MERGED_TABLE = docx(
  '<w:tbl><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="3600"/></w:tblGrid>' +
    '<w:tr><w:tc><w:p><w:r><w:t>A1</w:t></w:r></w:p></w:tc>' +
    '<w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p><w:r><w:t>span</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'
);

/** Resolve the packaged keys to themselves, so a row's label is its key in assertions. */
export const t = (key: string): string => key;

export function mount(menu?: ReactNode): {
  view: ReturnType<typeof render>;
  editor: () => DocxEditorInstance;
} {
  let instance: DocxEditorInstance | null = null;
  const view = render(
    <DocxEditorRoot
      document={SOURCE}
      onReady={(editor) => {
        instance = editor as DocxEditorInstance;
      }}
    >
      <DocxEditorViewport>
        <DocxEditorContent />
        {menu ?? <ContextMenu t={t} />}
      </DocxEditorViewport>
    </DocxEditorRoot>
  );
  return { view, editor: () => instance! };
}

export function mountDocument(
  source: Uint8Array,
  menu?: ReactNode
): {
  view: ReturnType<typeof render>;
  editor: () => DocxEditorInstance;
} {
  let instance: DocxEditorInstance | null = null;
  const view = render(
    <DocxEditorRoot
      document={source}
      onReady={(editor) => {
        instance = editor as DocxEditorInstance;
      }}
    >
      <DocxEditorViewport>
        <DocxEditorContent />
        {menu ?? <ContextMenu t={t} />}
      </DocxEditorViewport>
    </DocxEditorRoot>
  );
  return { view, editor: () => instance! };
}

export function surface(view: ReturnType<typeof render>): HTMLElement {
  const element = view.container.querySelector<HTMLElement>('.docx-paginated-surface');
  if (!element) throw new Error('no painted surface');
  return element;
}

export function panel(view: ReturnType<typeof render>): HTMLElement | null {
  return view.container.querySelector<HTMLElement>('.docx-contextmenu');
}

/** Right-click the painted surface at a point. */
export function rightClick(view: ReturnType<typeof render>, x = 120, y = 140): void {
  act(() => {
    fireEvent.contextMenu(surface(view), { clientX: x, clientY: y, button: 2 });
  });
}

// The same three roles `panelItems` walks: a row that TOGGLES is a `menuitemcheckbox` and
// one of a mutually exclusive set is a `menuitemradio`, so keying only on `menuitem` would
// silently miss every slot-bound row that carries state.
export const ROW_SELECTOR = '[role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]';

export function rows(view: ReturnType<typeof render>): HTMLElement[] {
  const open = panel(view);
  return open ? [...open.querySelectorAll<HTMLElement>(ROW_SELECTOR)] : [];
}

/** Open every closed submenu of the panel, so the rows inside them are in the DOM. */
export function openSubmenus(view: ReturnType<typeof render>): void {
  for (const parent of panel(view)?.querySelectorAll<HTMLElement>(
    '[aria-haspopup="menu"][aria-expanded="false"]'
  ) ?? []) {
    act(() => parent.click());
  }
}

/** The submenu whose parent row reads `labelKey` (the test translator returns keys), opened. */
export function openSubmenu(view: ReturnType<typeof render>, labelKey: string): HTMLElement {
  const parent = [
    ...(panel(view)?.querySelectorAll<HTMLElement>('[aria-haspopup="menu"]') ?? []),
  ].find((row) => row.textContent?.includes(labelKey));
  if (!parent) throw new Error(`no submenu ${labelKey}`);
  act(() => parent.click());
  return document.getElementById(parent.getAttribute('aria-controls')!)!;
}

/** The row for `slot`, at the top level or inside a submenu. */
export function rowNamed(view: ReturnType<typeof render>, slot: string): HTMLElement {
  let element = panel(view)?.querySelector<HTMLElement>(`[data-slot="${slot}"]`);
  if (!element) {
    openSubmenus(view);
    element = panel(view)?.querySelector<HTMLElement>(`[data-slot="${slot}"]`);
  }
  if (!element) throw new Error(`no row for ${slot}`);
  return element;
}

/** Select `[start, end)` of the first paragraph through the surface. */
export function select(editor: DocxEditorInstance, start: number, end: number): void {
  const paragraph = editor.surface!.session.paragraphIds()[0]!;
  act(() => {
    editor.surface!.setSelection({
      anchor: { paragraphId: paragraph, offset: start },
      head: { paragraphId: paragraph, offset: end },
    });
  });
}
