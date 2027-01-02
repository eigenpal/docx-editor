import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { findNode } from '../../store/package/ooxml-edit.ts';
import { locatePlainFields } from '../../store/store/tree-op-field-locate.ts';
import { createDocxEditor } from '../docx-editor.ts';
import {
  field,
  formDocument,
  formTable,
  options,
  para,
  reference,
  run,
  sum,
} from './form-settings-fixture.ts';

const clean: Array<() => void> = [];
afterEach(() => {
  for (const dispose of clean.splice(0)) dispose();
});
function open(body: string | ArrayBuffer, settings = '') {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    fonts: [],
    document: typeof body === 'string' ? formDocument(body, settings) : body,
  });
  clean.push(() => {
    editor.destroy();
    container.remove();
  });
  const surface = editor.surface!;
  const pages = container.querySelector<HTMLElement>('.docx-pages')!;
  const status = container.querySelector<HTMLElement>('.docx-text-form-status')!;
  const select = (index: number, offset: number, end = offset) => {
    const paragraphId = surface.session.paragraphIds()[index]!;
    surface.setSelection({ anchor: { paragraphId, offset }, head: { paragraphId, offset: end } });
  };
  const xml = async () =>
    strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
  const edit = () => {
    select(0, 1);
    expect(editor.exec({ type: 'insertText', text: '6' }).ok).toBe(true);
    select(1, 0);
  };
  return { editor, surface, pages, container, status, select, xml, edit };
}
function key(target: HTMLElement, name: string) {
  const event = new KeyboardEvent('keydown', {
    key: name,
    code: name,
    bubbles: true,
    cancelable: true,
  });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

test('show status on entry, help on F1, and restore status on Escape without moving the caret', async () => {
  const { editor, pages, status, select, xml, surface } = open(para(field()) + para(run('End')));
  const before = await xml();
  expect(status.hasAttribute('data-field-guidance')).toBe(false);
  pages.focus();
  select(0, 1);
  expect(status.getAttribute('role')).toBe('status');
  expect(status.textContent).toContain('Enter the volume.');
  expect(status.textContent).toContain('F1');
  const selection = surface.state().selection;
  expect(key(pages, 'F1')).toBe(true);
  expect(status.textContent).toBe('Round to a whole unit.');
  expect(surface.state().selection).toEqual(selection);
  expect(key(pages, 'Escape')).toBe(true);
  expect(status.textContent).toContain('Enter the volume.');
  pages.blur();
  expect(status.textContent).toBe('');
  pages.focus();
  expect(status.textContent).toContain('Enter the volume.');
  select(1, 0);
  expect(status.textContent).toBe('');
  expect(key(pages, 'F1')).toBe(false);
  expect(await xml()).toBe(before);
  expect(editor.surface!.session.bodyText()).toBe('24\nEnd');
});

test.each(['', '<w:helpText w:val="Info"/>'])(
  'a selection without a document status keeps its accessible label outside the pages (%s)',
  (props) => {
    const { pages, status, select } = open(para(field(props)) + para(run('End')));
    select(0, 0, 2);
    expect(status.getAttribute('role')).toBe('status');
    expect(status.textContent).toContain('Whole field selected');
    expect(status.hasAttribute('data-field-guidance')).toBe(false);
    pages.focus();
    select(0, 1);
    pages.blur();
    expect(status.textContent).toContain('Caret inside');
    expect(status.textContent).not.toContain('F1');
    expect(status.hasAttribute('data-field-guidance')).toBe(false);
    expect(key(pages, 'F1')).toBe(false);
    select(1, 0);
    expect(status.textContent).toBe('');
    expect(status.hasAttribute('role')).toBe(false);
  }
);

test('literal values never add markup or invoke macros', async () => {
  const payload =
    '<w:entryMacro w:val="Enter"/><w:exitMacro w:val="Exit"/>' +
    '<w:helpText w:type="text" w:val="&lt;img src=&quot;about:blank&quot;/&gt;"/>' +
    '<w:statusText w:val="Input &amp; output"/>';
  const { pages, select, status, xml } = open(para(field(payload)));
  pages.focus();
  select(0, 1);
  expect(status.textContent).toContain('Input & output');
  expect(key(pages, 'F1')).toBe(true);
  expect(status.textContent).toBe('<img src="about:blank"/>');
  expect(status.childElementCount).toBe(0);
  expect(await xml()).toContain('w:entryMacro');
});

test('ignore automatic text lookups, foreign values, and oversized text', () => {
  for (const data of [
    '<w:helpText w:type="autoText" w:val="Other"/><w:statusText w:type="autoText" w:val="Hidden"/>',
    '<x:helpText w:val="Other"/><w:statusText x:val="Hidden"/>',
    '<w:helpText w:val="' + 'a'.repeat(257) + '"/><w:statusText w:val="' + 'z'.repeat(141) + '"/>',
  ]) {
    const { pages, status, select } = open(para(field(data)));
    pages.focus();
    select(0, 1);
    expect(key(pages, 'F1')).toBe(false);
    expect(status.hasAttribute('data-field-guidance')).toBe(false);
  }
});

const checkBox = '<w:checkBox><w:sizeAuto/><w:checked w:val="0"/></w:checkBox>';
const dropdown =
  '<w:ddList><w:result w:val="0"/><w:listEntry w:val="Cold"/><w:listEntry w:val="Hot"/></w:ddList>';
for (const [kind, payload, selector] of [
  ['FORMCHECKBOX', checkBox, '[data-docx-form-checkbox]'],
  ['FORMDROPDOWN', dropdown, 'select[data-docx-form-dropdown]'],
] as const) {
  test('help follows focus and calculation follows a changed ' + kind, async () => {
    const { container, status, editor, xml } = open(
      para(field(options, kind, payload, 'Cold')) + para(sum())
    );
    const control = container.querySelector<HTMLElement>(selector)!;
    control.focus();
    expect(status.textContent).toContain('Enter the volume.');
    expect(key(control, 'F1')).toBe(true);
    expect(status.textContent).toBe('Round to a whole unit.');
    expect(key(control, 'Escape')).toBe(true);
    if (kind === 'FORMCHECKBOX') key(control, ' ');
    else {
      (control as HTMLSelectElement).selectedIndex = 1;
      control.dispatchEvent(new Event('change', { bubbles: true }));
    }
    expect(await xml()).toContain('>7<');
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(await xml()).toContain('>31<');
    expect(editor.exec({ type: 'redo' }).ok).toBe(true);
    expect(await xml()).toContain('>7<');
  });
}

test('update plain arithmetic and a numeric form bookmark with the input in one undo step', async () => {
  const { editor, surface, edit, select, xml } = open(
    reference() + para(sum() + sum('= Liters + 1'))
  );
  const before = await xml();
  select(0, 1);
  select(1, 0);
  expect(await xml()).toBe(before);
  edit();
  expect(surface.session.bodyText().split('\n')[0]).toBe('264');
  const next = await xml();
  expect(next).toContain('>7<');
  expect(next).toContain('>265<');
  expect(editor.exec({ type: 'undo' }).ok).toBe(true);
  expect(await xml()).toBe(before);
  expect(editor.exec({ type: 'redo' }).ok).toBe(true);
  expect(await xml()).toBe(next);
  const reopened = open(await editor.save());
  expect(await reopened.xml()).toBe(next);
});

test('leave complex, locked, unrelated and external instructions intact', async () => {
  const formula = para(
    sum() +
      sum('= 8 * 2', 'w:fldLock="true"') +
      sum('DDE ignored') +
      sum('= Missing + 1') +
      sum('INCLUDETEXT elsewhere') +
      sum('= 1 / 0') +
      sum('DATE') +
      sum('= 2 ^ 2').replace(run('31'), '<w:hyperlink>' + run('31') + '</w:hyperlink>')
  );
  const { edit, xml } = open(reference() + formula);
  edit();
  const result = await xml();
  expect(result).toContain('>7<');
  expect(result.match(/>31</g)).toHaveLength(7);
  expect(result).toContain('INCLUDETEXT elsewhere');
});

test('skip calculation when absent, off, malformed, or in a foreign namespace', async () => {
  for (const data of [
    '',
    '<w:calcOnExit w:val="0"/>',
    '<w:calcOnExit w:val="bad"/>',
    '<x:calcOnExit/>',
  ]) {
    const { edit, xml } = open(reference(data) + para(sum()));
    edit();
    expect(await xml()).toContain('>31<');
  }
});

test('ordinary text edits do not change formula results', async () => {
  const body = reference() + para(run('Notes') + sum());
  const plain = open(body);
  plain.select(1, 2);
  plain.surface.type('6');
  expect(await plain.xml()).toContain('>31<');
});

const formsOnly = '<w:documentProtection w:edit="forms" w:enforcement="1"/>';
const calculated = () => reference() + para(sum('= Liters * 2')) + para(sum());

test('a protected form updates arithmetic with the input but still refuses direct writes', async () => {
  const { surface, editor, edit, xml } = open(
    calculated() + para(sum('= 8', 'w:fldLock="true"')),
    formsOnly
  );
  const before = await xml();
  edit();
  const next = await xml();
  expect(next).toContain('>528<');
  expect(next).toContain('>7<');
  expect(next.match(/>31</g)).toHaveLength(1);
  const session = surface.session;
  const paragraphId = session.paragraphIds()[1]!;
  const paragraph = findNode(session.part(), paragraphId);
  if (paragraph?.kind !== 'paragraph') throw new Error('Missing total');
  const fieldNodeId = locatePlainFields(paragraph)[0]!.fieldNodeId;
  expect(
    session.applyTreeOps([
      {
        op: 'refreshFieldResults',
        updates: [{ paragraphId, fieldNodeId, text: '99' }],
      },
    ]).committed
  ).toBe(false);
  expect(
    session.applyTreeOps([{ op: 'insertText', paragraphId, offset: 0, text: 'Outside' }]).committed
  ).toBe(false);
  expect(await xml()).toBe(next);
  expect(editor.exec({ type: 'undo' }).ok).toBe(true);
  expect(await xml()).toBe(before);
  expect(editor.exec({ type: 'redo' }).ok).toBe(true);
  expect(await xml()).toBe(next);
  expect(await open(await editor.save()).xml()).toBe(next);
});

test('apply a changed field default and its results in one step', async () => {
  const { container, editor, xml } = open(calculated());
  const before = await xml();
  container
    .querySelector('[data-field-atom="form"]')!
    .dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  const input = container.querySelector<HTMLInputElement>('dialog input')!;
  input.value = '15';
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  const next = await xml();
  expect(next).toContain('>15<');
  expect(next).toContain('>30<');
  expect(next).toContain('>7<');
  expect(editor.exec({ type: 'undo' }).ok).toBe(true);
  expect(await xml()).toBe(before);
  expect(editor.exec({ type: 'redo' }).ok).toBe(true);
  expect(await xml()).toBe(next);
});

test('typing with a pending format updates unlocked results outside a locked control', async () => {
  const locked =
    '<w:sdt><w:sdtPr><w:lock w:val="contentLocked"/></w:sdtPr><w:sdtContent>' +
    sum() +
    '</w:sdtContent></w:sdt>';
  const { select, surface, xml } = open(reference() + para(locked) + para(sum('= Liters + 1')));
  select(0, 1);
  surface.toggleRunProperty('b');
  surface.type('6');
  const result = await xml();
  expect(surface.session.bodyText()).toContain('264');
  expect(result).toContain('>31<');
  expect(result).toContain('>265<');
  expect(result).toContain('<w:b');
});

test('do not answer a bookmark existence test from a partial list of inputs', async () => {
  const price = para(
    '<w:bookmarkStart w:id="7" w:name="Price"/>' + run('12') + '<w:bookmarkEnd w:id="7"/>'
  );
  const exists = para(sum('= DEFINED(Price)').replace('>31<', '>1<'));
  const text = open(reference() + price + exists + para(sum()));
  text.edit();
  expect(await text.xml()).toContain('>7<');
  expect(await text.xml()).toContain('>1<');
  const box = open(
    para(field(options, 'FORMCHECKBOX', checkBox, '0')) + price + exists + para(sum())
  );
  const input = box.container.querySelector<HTMLElement>('[data-docx-form-checkbox]')!;
  input.focus();
  key(input, ' ');
  expect(await box.xml()).toContain('>7<');
  expect(await box.xml()).toContain('>1<');
});

test('unsupported and unchanged formulas do not cancel another update', async () => {
  const unsupported = sum('= Missing + 1');
  const unchanged = sum('= 30 + 1');
  const input = open(
    reference() +
      para(sum('= Liters + 1')) +
      para((unsupported + unchanged).repeat(256)) +
      para(sum('= Liters + 2'))
  );
  input.edit();
  const result = await input.xml();
  expect(result).toContain('>265<');
  expect(result).toContain('>266<');
  expect(result.match(/>31</g)).toHaveLength(512);
});

test('leave locked field contents, moves and tracked table rows and cells unchanged', async () => {
  const begin =
    '<w:r><w:fldChar w:fldCharType="begin" w:fldLock="true"/></w:r><w:r><w:instrText> IF 1 = 1 7 0 </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>';
  const end = '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
  const input = open(
    reference() +
      para(begin) +
      para(sum()) +
      para(end) +
      para('<w:moveTo w:id="7" w:author="A">' + sum() + '</w:moveTo>') +
      para('<w:moveFrom w:id="8" w:author="B">' + sum() + '</w:moveFrom>') +
      formTable(para(sum()), '<w:ins w:id="9" w:author="C"/>') +
      formTable(para(sum()), '', '<w:cellDel w:id="10" w:author="D"/>') +
      para(sum('= Liters + 1'))
  );
  input.edit();
  const xml = await input.xml();
  expect(xml.match(/>31</g)).toHaveLength(5);
  expect(xml).not.toContain('>7<');
  expect(xml).toContain('>265<');
});
test('a table cell reference takes precedence over an identical bookmark name', async () => {
  const input = open(
    reference().replaceAll('Liters', 'A1') +
      formTable(para(sum('= A1 + 1'))) +
      para(sum('= A1 + 1'))
  );
  input.edit();
  const xml = await input.xml();
  expect(xml.match(/>31</g)).toHaveLength(1);
  expect(xml.match(/>265</g)).toHaveLength(1);
  expect(xml.indexOf('>31<')).toBeLessThan(xml.indexOf('</w:tbl>'));
});
test('a deleted digit does not change the number in a bookmarked field', async () => {
  const input = open(
    reference().replace(
      run('24'),
      run('24') + '<w:del w:id="2" w:author="A"><w:r><w:delText>9</w:delText></w:r></w:del>'
    ) + para(sum('= Liters + 1'))
  );
  input.edit();
  const xml = await input.xml();
  expect(xml).toContain('>265<');
  expect(xml).toContain('<w:delText>9</w:delText>');
  input.editor.exec({ type: 'updateFields', scope: 'document' });
  expect(await input.xml()).toContain('>265<');
});

test('hidden digits cannot supply a visible result', async () => {
  const input = open(
    reference().replace(
      run('24'),
      run('24') + '<w:r><w:rPr><w:vanish/></w:rPr><w:t>9</w:t></w:r>'
    ) + para(sum('= Liters + 1'))
  );
  input.edit();
  expect(await input.xml()).toContain('>31<');
});

test('hidden runs outside a bookmark do not suppress a calculation', async () => {
  const sibling = '<w:r><w:rPr><w:vanish/></w:rPr><w:t>Internal</w:t></w:r>';
  const input = open(reference().replace('</w:p>', sibling + '</w:p>') + para(sum('= Liters + 1')));
  input.edit();
  expect(await input.xml()).toContain('>265<');
});

test('a checkbox click keeps the field selected for help and Space', () => {
  const { container, pages, status, select } = open(
    para(field(options, 'FORMCHECKBOX', checkBox, '0')) + para(run('Note'))
  );
  const box = () => container.querySelector<HTMLElement>('[data-docx-form-checkbox]')!;
  box().dispatchEvent(
    new PointerEvent('pointerdown', {
      button: 0,
      pointerId: 1,
      pointerType: 'mouse',
      bubbles: true,
      cancelable: true,
    })
  );
  expect(box().dataset.checked).toBe('true');
  expect(document.activeElement).toBe(pages);
  expect(status.textContent).toContain('Enter the volume.');
  expect(key(pages, 'F1')).toBe(true);
  expect(status.textContent).toBe('Round to a whole unit.');
  expect(key(pages, 'Escape')).toBe(true);
  expect(key(pages, ' ')).toBe(true);
  expect(box().dataset.checked).toBe('false');
  select(1, 1);
  expect(status.hasAttribute('data-field-guidance')).toBe(false);
  expect(key(pages, 'F1')).toBe(false);
});

test('a disabled text field in an editable section still requests calculation', async () => {
  const body = calculated().replace('<w:enabled/>', '<w:enabled w:val="0"/>');
  for (const settings of ['', formsOnly]) {
    const section = settings ? '<w:sectPr><w:formProt w:val="0"/></w:sectPr>' : '';
    const { editor, edit, xml } = open(body + section, settings);
    const before = await xml();
    edit();
    const next = await xml();
    expect(next).toContain('>264<');
    expect(next).toContain('>528<');
    expect(next).toContain('>7<');
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(await xml()).toBe(before);
    expect(editor.exec({ type: 'redo' }).ok).toBe(true);
    expect(await xml()).toBe(next);
  }
});
