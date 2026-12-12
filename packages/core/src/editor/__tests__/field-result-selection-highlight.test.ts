// A range over a field result paints the selection highlight on that result.
//
// A field result is text the field inserts into the document (ECMA-376 Part 1, 17.16): the
// content of `w:fldSimple` (Part 1, 17.16.19, CT_SimpleField), or the runs between the
// `w:fldChar` separate and end characters (Part 1, 17.16.18, CT_FldChar). A note reference
// (`w:footnoteReference`, Part 1, 17.11.14, CT_FtnEdnRef) and legacy check box and drop-down
// form fields (Part 1, 17.16.7 and 17.16.9: CT_FFCheckBox, CT_FFDDList) are atoms of their runs
// too. A range over one selects it, and deleting the range removes it. Paint keeps these atoms
// out of the caret (`contenteditable=false`), but it must not opt them out of the browser's own
// highlight with `user-select: none`. That left a selected PAGE or NUMPAGES result in a header
// unhighlighted, as if the selection skipped it. happy-dom paints no band, so the style checks
// are what catch that; the browser-level check is `e2e/field-result-selection.interaction.spec.ts`.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { domSelectionEndsInFieldAtom, semanticSelectionFromDom } from '../dom-selection.ts';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const WML = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

const text = (value: string) => `<w:r><w:t xml:space="preserve">${value}</w:t></w:r>`;
const complexField = (instruction: string, result: string) =>
  '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
  `<w:r><w:instrText xml:space="preserve"> ${instruction} </w:instrText></w:r>` +
  '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
  `<w:r><w:t>${result}</w:t></w:r>` +
  '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
const simpleField = (instruction: string, result: string) =>
  `<w:fldSimple w:instr=" ${instruction} "><w:r><w:t>${result}</w:t></w:r></w:fldSimple>`;
/** PAGE and NUMPAGES as complex fields, PAGE as a simple field, and a stored TITLE result. */
const fieldLine = (lead: string) =>
  `<w:p>${text(`${lead} Page `)}${complexField('PAGE', '1')}${text(' of ')}` +
  `${complexField('NUMPAGES', '1')}${text(' and ')}${simpleField('PAGE', '1')}` +
  `${text(' then ')}${complexField('TITLE', 'Plan')}${text(' end')}</w:p>`;
const noteReference = '<w:r><w:footnoteReference w:id="1"/></w:r>';
const checkBox =
  '<w:r><w:fldChar w:fldCharType="begin"><w:ffData><w:name w:val="Check1"/><w:enabled/>' +
  '<w:checkBox><w:sizeAuto/><w:default w:val="0"/></w:checkBox></w:ffData></w:fldChar></w:r>' +
  '<w:r><w:instrText xml:space="preserve"> FORMCHECKBOX </w:instrText></w:r>' +
  '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
const dropDown =
  '<w:r><w:fldChar w:fldCharType="begin"><w:ffData><w:name w:val="Drop1"/><w:enabled/>' +
  '<w:ddList><w:listEntry w:val="Alpha"/><w:listEntry w:val="Beta"/></w:ddList></w:ffData>' +
  '</w:fldChar></w:r>' +
  '<w:r><w:instrText xml:space="preserve"> FORMDROPDOWN </w:instrText></w:r>' +
  '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>Alpha</w:t></w:r>' +
  '<w:r><w:fldChar w:fldCharType="end"/></w:r>';

function docx(): Uint8Array {
  const part = (name: string, root: string, content: string) =>
    strToU8(`<w:${root} xmlns:w="${W}" xmlns:r="${R}">${content}</w:${root}>`);
  const footnotes =
    '<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>' +
    '<w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>' +
    `<w:footnote w:id="1"><w:p>${text('Note text')}</w:p></w:footnote>`;
  const body =
    fieldLine('Body') +
    `<w:p>${text('Cited')}${noteReference}${text(' box ')}${checkBox}${text(' pick ')}${dropDown}${text(' done')}</w:p>` +
    '<w:sectPr><w:headerReference w:type="default" r:id="rId10"/>' +
    '<w:footerReference w:type="default" r:id="rId11"/></w:sectPr>';
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}">` +
        `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Override PartName="/word/document.xml" ContentType="${WML}.document.main+xml"/>` +
        `<Override PartName="/word/header1.xml" ContentType="${WML}.header+xml"/>` +
        `<Override PartName="/word/footer1.xml" ContentType="${WML}.footer+xml"/>` +
        `<Override PartName="/word/footnotes.xml" ContentType="${WML}.footnotes+xml"/>` +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}">` +
        `<Relationship Id="rId10" Type="${R}/header" Target="header1.xml"/>` +
        `<Relationship Id="rId11" Type="${R}/footer" Target="footer1.xml"/>` +
        `<Relationship Id="rId12" Type="${R}/footnotes" Target="footnotes.xml"/>` +
        '</Relationships>'
    ),
    'word/document.xml': part('document.xml', 'document', `<w:body>${body}</w:body>`),
    'word/header1.xml': part('header1.xml', 'hdr', fieldLine('Head')),
    'word/footer1.xml': part('footer1.xml', 'ftr', fieldLine('Foot')),
    'word/footnotes.xml': part('footnotes.xml', 'footnotes', footnotes),
  });
}

function mount(): { surface: PaginatedSurface; container: HTMLElement } {
  const container = document.createElement('div');
  document.body.append(container);
  const result = mountPaginatedSurface(container, docx(), { scale: 1 });
  if (!result.ok) throw new Error(`${result.reason}: ${result.detail ?? ''}`);
  return { surface: result.surface, container };
}

/** The painted atoms of one story, in paint order. */
function atomsIn(root: Element): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>('[data-docx-field]')].filter(
    (atom) => (atom.textContent ?? '').length > 0
  );
}

/** Each atom is outside the caret but inside the native selection highlight. */
function expectSelectableAtoms(atoms: readonly HTMLElement[]): void {
  for (const atom of atoms) {
    expect(atom.getAttribute('contenteditable')).toBe('false');
    expect(atom.style.userSelect).not.toBe('none');
    expect(atom.style.getPropertyValue('-webkit-user-select')).not.toBe('none');
  }
}

/**
 * The DOM selection the surface mirrored from the model spans every atom. This checks the
 * model-to-DOM range only; happy-dom reports containment whatever `user-select` says.
 */
function expectHighlighted(atoms: readonly HTMLElement[]): void {
  const selection = document.getSelection()!;
  expect(selection.isCollapsed).toBe(false);
  for (const atom of atoms) expect(selection.containsNode(atom, true)).toBe(true);
}

describe('selection highlight over field results', () => {
  test('header and footer field results stay selectable, and a header range covers them', () => {
    const { container, surface } = mount();
    try {
      const header = container.querySelector<HTMLElement>('[data-docx-hf="header"]')!;
      const footer = container.querySelector<HTMLElement>('[data-docx-hf="footer"]')!;
      const headerAtoms = atomsIn(header);
      // PAGE, NUMPAGES, the simple PAGE field, and TITLE.
      expect(headerAtoms.map((atom) => atom.textContent)).toEqual(['1', '1', '1', 'Plan']);
      expect(atomsIn(footer)).toHaveLength(4);
      expectSelectableAtoms([...headerAtoms, ...atomsIn(footer)]);

      expect(surface.enterHeaderFooter({ rId: 'rId10' })).toBe(true);
      surface.selectAll();
      const activeHeader = container.querySelector<HTMLElement>('[data-docx-hf-active]')!;
      const activeAtoms = atomsIn(activeHeader);
      // Entering the scope repaints the story; the repainted atoms keep the same contract.
      expectSelectableAtoms(activeAtoms);
      expectHighlighted(activeAtoms);
    } finally {
      surface.destroy();
      container.remove();
    }
  });

  test('a native endpoint inside a header field result maps only while the header is open', () => {
    const { container, surface } = mount();
    try {
      const resultText = () => {
        const header = container.querySelector<HTMLElement>('[data-docx-hf="header"]')!;
        const atom = atomsIn(header).find((candidate) => candidate.textContent === 'Plan')!;
        return document.createTreeWalker(atom, NodeFilter.SHOW_TEXT).nextNode()!;
      };
      const selection = document.getSelection()!;
      // A closed header is inert: a range inside its field result maps to nothing.
      selection.setBaseAndExtent(resultText(), 1, resultText(), 3);
      expect(semanticSelectionFromDom(container, selection)).toBeNull();
      // Nothing snaps there, so the surface must not write a band back over the gesture.
      expect(domSelectionEndsInFieldAtom(container, selection)).toBe(false);

      expect(surface.enterHeaderFooter({ rId: 'rId10' })).toBe(true);
      const open = resultText();
      const paragraphId =
        open.parentElement!.closest<HTMLElement>('[data-paragraph-id]')!.dataset.paragraphId!;
      selection.setBaseAndExtent(open, 1, open, 3);
      // "Head Page " (10), three one-unit results, " of ", " and ", " then ": TITLE is 28-29.
      expect(semanticSelectionFromDom(container, selection)).toEqual({
        anchor: { paragraphId, offset: 28 },
        head: { paragraphId, offset: 29 },
      });
      expect(domSelectionEndsInFieldAtom(container, selection)).toBe(true);
    } finally {
      document.getSelection()?.removeAllRanges();
      surface.destroy();
      container.remove();
    }
  });

  test('a gesture range inside a field result is adopted and shown as the whole result', async () => {
    const { container, surface } = mount();
    try {
      expect(surface.enterHeaderFooter({ rId: 'rId10' })).toBe(true);
      const header = container.querySelector<HTMLElement>('[data-docx-hf-active]')!;
      const atom = atomsIn(header).find((candidate) => candidate.textContent === 'Plan')!;
      const inside = document.createTreeWalker(atom, NodeFilter.SHOW_TEXT).nextNode()!;
      // A touch selection starts with `selectstart`, which arms adoption of the next change.
      // The surface suppresses its own selection writes for a microtask; let that settle.
      atom.dispatchEvent(new Event('selectstart', { bubbles: true, cancelable: true }));
      await Promise.resolve();
      const selection = document.getSelection()!;
      selection.setBaseAndExtent(inside, 1, inside, 3);
      document.dispatchEvent(new Event('selectionchange'));

      const { anchor, head } = surface.state().selection;
      expect([anchor.offset, head.offset]).toEqual([28, 29]);
      // The band is written back to the whole atom: its ends now sit outside the result.
      expect(selection.toString()).toBe('Plan');
      expect(atom.contains(selection.anchorNode)).toBe(false);
      expect(atom.contains(selection.focusNode)).toBe(false);

      // A second gesture inside the same result maps to the selection the model already has.
      // Nothing changes in the model, but the band must still be written back.
      atom.dispatchEvent(new Event('selectstart', { bubbles: true, cancelable: true }));
      await Promise.resolve();
      selection.setBaseAndExtent(inside, 2, inside, 3);
      document.dispatchEvent(new Event('selectionchange'));
      expect(selection.toString()).toBe('Plan');
    } finally {
      document.getSelection()?.removeAllRanges();
      surface.destroy();
      container.remove();
    }
  });

  test('body field results, a note reference, and form fields stay selectable', () => {
    const { container, surface } = mount();
    try {
      const pageContent = container.querySelector<HTMLElement>('.docx-page-content')!;
      const bodyAtoms = atomsIn(pageContent).filter((atom) => !atom.closest('[data-docx-hf]'));
      const noteReference = bodyAtoms.find((atom) => atom.hasAttribute('data-docx-note-ref'));
      const box = bodyAtoms.find((atom) => atom.hasAttribute('data-docx-form-checkbox'));
      const pick = bodyAtoms.find((atom) => atom.dataset.fieldAtom === 'form' && atom !== box);
      expect(noteReference).toBeDefined();
      expect(box).toBeDefined();
      expect(pick?.textContent).toContain('Alpha');
      expectSelectableAtoms(bodyAtoms);
      // Pointer behavior is unchanged: inert results ignore the pointer, while a note
      // reference and a check box keep it for navigation and toggling.
      for (const atom of bodyAtoms) {
        const interactive = atom === noteReference || atom === box || atom === pick;
        expect(atom.style.pointerEvents).toBe(interactive ? '' : 'none');
      }

      surface.selectAll();
      expectHighlighted(bodyAtoms);
    } finally {
      surface.destroy();
      container.remove();
    }
  });
});
