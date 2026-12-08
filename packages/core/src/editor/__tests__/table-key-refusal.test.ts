// A table key that the engine refuses says why: the row-move chord at the table edge, a
// refused row move in suggesting mode, and Tab in the last cell when the row cannot be added.
// The reason goes to `lastRejection` once and to the polite live region, in the reader's
// language. Rows are `w:tr` (`CT_Row`, ECMA-376 §17.4.78).

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { zipSync, strToU8 } from 'fflate';
import { createT, de, en, isApplePlatform } from '@docx-editor.dev/i18n';
import { paragraphTextOf } from '@docx-editor.dev/core/store';
import { EDITOR_ANNOUNCER_CLASS } from '../editor-announcer.ts';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';
import { createTableKeyRefusalFeedback } from '../surface-table-key-refusal.ts';
import { MOVE_ROW_AT_BOTTOM, MOVE_ROW_AT_TOP } from '../table-move-plan.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

const p = (t: string) => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`;
const row = (label: string) =>
  `<w:tr><w:tc>${p(`${label}1`)}</w:tc><w:tc>${p(`${label}2`)}</w:tc></w:tr>`;
const TABLE =
  '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr>' +
  '<w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>' +
  `${row('A')}${row('B')}${row('C')}</w:tbl>`;

function docx(body: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}${p('after')}</w:body></w:document>`
    ),
  });
}

const surfaces: PaginatedSurface[] = [];
const containers: HTMLElement[] = [];
afterEach(() => {
  for (const surface of surfaces.splice(0)) surface.destroy();
  for (const container of containers.splice(0)) container.remove();
});

function mount(
  extra: {
    editingMode?: 'suggest';
    author?: string;
    translate?: (key: string) => string;
  } = {}
) {
  const container = document.createElement('div');
  document.body.append(container);
  containers.push(container);
  const result = mountPaginatedSurface(container, docx(TABLE), { scale: 1, ...extra });
  if (!result.ok) throw new Error(result.reason);
  surfaces.push(result.surface);
  const surface = result.surface;
  const pages = container.querySelector<HTMLElement>('.docx-pages')!;
  const texts = () =>
    surface.session.paragraphIds().map((id) => paragraphTextOf(surface.session.part(), id));
  const caretIn = (text: string) => {
    const id = surface.session
      .paragraphIds()
      .find((candidate) => paragraphTextOf(surface.session.part(), candidate) === text)!;
    surface.setSelection({
      anchor: { paragraphId: id, offset: 1 },
      head: { paragraphId: id, offset: 1 },
    });
  };
  const press = (init: KeyboardEventInit) => {
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
    pages.dispatchEvent(event);
    return event.defaultPrevented;
  };
  // The platform's row-move chord: Control+Shift on Apple platforms, Alt+Shift elsewhere.
  const moveRow = (key: 'ArrowUp' | 'ArrowDown') =>
    press(
      isApplePlatform()
        ? { key, ctrlKey: true, shiftKey: true }
        : { key, altKey: true, shiftKey: true }
    );
  const announced = async () => {
    await new Promise((resolve) => setTimeout(resolve, 80));
    return container.querySelector(`.${EDITOR_ANNOUNCER_CLASS}`)?.textContent ?? null;
  };
  return { surface, texts, caretIn, press, moveRow, announced };
}

describe('the row-move chord', () => {
  test('moves the caret row without a refusal', async () => {
    const m = mount();
    m.caretIn('B1');
    expect(m.moveRow('ArrowUp')).toBe(true);
    expect(m.texts().slice(0, 4)).toEqual(['B1', 'B2', 'A1', 'A2']);
    expect(m.surface.state().lastRejection).toBeNull();
    expect(await m.announced()).toBeNull();
  });

  test('at the top edge takes the key, moves nothing, and says why', async () => {
    const m = mount();
    m.caretIn('A1');
    const before = m.surface.refusalCount();
    expect(m.moveRow('ArrowUp')).toBe(true);
    expect(m.texts().slice(0, 2)).toEqual(['A1', 'A2']);
    expect(m.surface.state().lastRejection).toBe(MOVE_ROW_AT_TOP);
    // Published once, not once by the plan and again by the key.
    expect(m.surface.refusalCount()).toBe(before + 1);
    expect(await m.announced()).toBe(en.disabledReason.rowsAtTop);
  });

  test('at the top edge says why in the reader language', async () => {
    const m = mount({ translate: createT(de) });
    m.caretIn('A2');
    expect(m.moveRow('ArrowUp')).toBe(true);
    expect(m.surface.state().lastRejection).toBe(MOVE_ROW_AT_TOP);
    expect(await m.announced()).toBe(de.disabledReason.rowsAtTop);
  });

  test('at the bottom edge moves the row out of the table, past the next paragraph', async () => {
    const m = mount();
    m.caretIn('C2');
    expect(m.moveRow('ArrowDown')).toBe(true);
    expect(m.texts()).toEqual(['A1', 'A2', 'B1', 'B2', 'after', 'C1', 'C2', '']);
    expect(m.surface.state().lastRejection).not.toBe(MOVE_ROW_AT_BOTTOM);
    expect(m.surface.state().lastRejection).toBeNull();
    expect(await m.announced()).toBeNull();
  });

  test('outside a table is left to the selection keys', () => {
    const m = mount();
    m.caretIn('after');
    const before = m.texts();
    m.moveRow('ArrowUp');
    expect(m.texts()).toEqual(before);
    expect(m.surface.state().lastRejection).toBeNull();
  });
});

describe('Tab in the last cell', () => {
  test('that cannot add a row says why', async () => {
    // Suggesting with no author cannot propose the new row.
    const m = mount({ editingMode: 'suggest' });
    m.caretIn('C2');
    const rowsBefore = m.texts().length;
    expect(m.press({ key: 'Tab' })).toBe(true);
    expect(m.texts()).toHaveLength(rowsBefore);
    const reason = m.surface.state().lastRejection;
    expect(reason).toBeTruthy();
    expect(await m.announced()).toBeTruthy();
  });

  test('adds a row without a refusal when it can', () => {
    const m = mount();
    m.caretIn('C2');
    const before = m.texts().length;
    expect(m.press({ key: 'Tab' })).toBe(true);
    expect(m.texts().length).toBe(before + 2);
    expect(m.surface.state().lastRejection).toBeNull();
  });
});

describe('table key refusal feedback', () => {
  test('does not publish a refusal the store already published', () => {
    const container = document.createElement('div');
    document.body.append(container);
    containers.push(container);
    const published: string[] = [];
    const feedback = createTableKeyRefusalFeedback(container, {
      publish: (reason) => void published.push(reason),
      translate: () => undefined,
    });
    feedback.report({ reason: 'store reason', published: true });
    feedback.report({ reason: MOVE_ROW_AT_TOP, published: false });
    expect(published).toEqual([MOVE_ROW_AT_TOP]);
    feedback.dispose();
  });
});
