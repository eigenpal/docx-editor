import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
import { afterEach, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import {
  buildingBlocksOf,
  findNode,
  serializeOoxmlPart,
  validateTreeOp,
} from '@docx-editor.dev/core/store';
import { createDocxEditor } from '../docx-editor.ts';
import {
  entry,
  formDocument,
  formTable,
  gallery,
  oldPrompt,
  page,
  para,
  placeholder,
  prompt,
  run,
} from './form-settings-fixture.ts';

const clean: Array<() => void> = [];
afterEach(() => {
  for (const dispose of clean.splice(0)) dispose();
});
function open(bytes: Uint8Array | ArrayBuffer) {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({ container, fonts: [], document: bytes });
  clean.push(() => {
    editor.destroy();
    container.remove();
  });
  const surface = editor.surface!;
  const xml = () => serializeOoxmlPart(surface.session.part());
  const entries = async () =>
    strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/entries.xml']!);
  const menu = () => {
    container.querySelector('[data-docx-cc-widget="buildingBlockGallery"]')!.dispatchEvent(
      new PointerEvent('pointerdown', {
        bubbles: true,
        cancelable: true,
        button: 0,
        pointerId: 1,
        pointerType: 'mouse',
      })
    );
    return [
      ...container.querySelectorAll<HTMLElement>('.docx-content-control-menu [role="option"]'),
    ];
  };
  return { editor, surface, xml, entries, menu };
}

const body = para(run('Index')) + gallery + para(run('End'));
for (const [name, behavior, hasPage] of [
  ['ordinary', '', false],
  ['paragraph', '<w:behaviors><w:behavior w:val="p"/></w:behaviors>', false],
  ['page', page, true],
  ['combined', page.replace('<w:behavior ', '<w:behavior w:val="p"/><w:behavior '), true],
  ['foreign', page.replace('w:val', 'x:val'), false],
] as const) {
  test('gallery placement and history for ' + name, async () => {
    const text = para(run('North'));
    const { editor, surface, xml, menu, entries } = open(
      formDocument(
        body,
        '',
        entry('North', text, behavior) +
          entry('South', text, '', 'w:decorated="on"') +
          entry('West', text, '', 'w:decorated="false"') +
          entry('East', text, '', 'x:decorated="1"')
      )
    );
    const original = xml(),
      saved = await entries();
    const options = menu();
    expect(options.map((item) => item.textContent)).toEqual(['East', 'North', 'West']);
    options[1]!.click();
    const next = xml();
    expect(next).toContain('>North<');
    expect(next.match(/w:type="page"/g)?.length ?? 0).toBe(hasPage ? 1 : 0);
    expect(surface.layout().pages.length).toBe(hasPage ? 2 : 1);
    if (hasPage)
      expect(next).toMatch(/<w:p\b[^>]*><w:r><w:br w:type="page"\s*\/><\/w:r><\/w:p><w:p\b/);
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(xml()).toBe(original);
    expect(editor.exec({ type: 'redo' }).ok).toBe(true);
    expect(xml()).toBe(next);
    const reopened = open(await editor.save());
    expect(reopened.surface.layout().pages.length).toBe(hasPage ? 2 : 1);
    expect(await reopened.entries()).toBe(saved);
  });
}

test('an inline gallery refuses a requested paragraph or page instead of discarding it', () => {
  const inner = gallery.replace(para(run('Pick a section')), run('Pick a section'));
  const { surface } = open(formDocument(para(inner), '', entry('North', para(run('Site')), page)));
  const part = surface.session.part();
  const control = surface.layout().contentControls![0]!;
  const [block] = buildingBlocksOf(surface.session.currentPackage());
  expect(block!.placement).toBe('page');
  const op = {
    op: 'insertBuildingBlock',
    controlId: control.id,
    name: block!.name,
    blocks: block!.blocks,
  } as const;
  expect(findNode(part, control.id)).toBeTruthy();
  expect(validateTreeOp(part, op)).toBeNull();
  for (const placement of ['paragraph', 'page'] as const)
    expect(validateTreeOp(part, { ...op, placement })).toBe('unsupported');
});

const edited = prompt(8, para('<w:r><w:t xml:space="preserve">East </w:t></w:r>' + run('bay')));
const design = '<w:formsDesign/>';
for (const [name, settings, expected] of [
  ['on', design, 'East bay'],
  ['off', '<w:formsDesign w:val="0"/>', 'Town'],
  ['missing', '', 'Town'],
  ['foreign', '<x:formsDesign/>', 'Town'],
] as const) {
  test('resave plain prompts on open with design ' + name, async () => {
    const { editor, entries, surface } = open(
      formDocument(
        edited + prompt(9, '', false),
        settings,
        oldPrompt + entry('Other', para(run('Lake')), placeholder)
      )
    );
    const xml = await entries();
    expect(xml).toContain('>' + expected + '<');
    expect(xml).toContain('>Lake<');
    expect(surface.session.bodyText()).toBe('East bay\n' + expected);
    expect(await open(await editor.save()).entries()).toBe(xml);
  });
}
test('an inline prompt can populate an empty entry', async () => {
  const opened = open(
    formDocument(para(prompt(9, run('Station'))), design, entry('Place', '<w:p/>', placeholder))
  );
  expect(await opened.entries()).toContain('>Station<');
});

test('preserve ordinary values, ambiguous names, mixed content, and conflicting prompts', async () => {
  for (const [content, list] of [
    [prompt(8, para(run('Private')), false), oldPrompt],
    [edited, oldPrompt + oldPrompt],
    [edited, entry('Place', para(run('Town')))],
    [edited + prompt(9, para(run('West'))), oldPrompt],
    [prompt(8, para('<w:fldSimple w:instr="AUTHOR">' + run('Data') + '</w:fldSimple>')), oldPrompt],
    [edited, entry('Place', para(run('Town')) + para(run('Elsewhere')), placeholder)],
  ] as const) {
    const { entries } = open(formDocument(content, design, list));
    expect(await entries()).toContain('>Town<');
  }
});

test('conflicting prompts keep the original entry on every open in either order', async () => {
  for (const [a, b] of [
    ['Town', 'Park'],
    ['Park', 'Town'],
  ] as const) {
    let bytes: Uint8Array | ArrayBuffer = formDocument(
      prompt(10, para(run(a))) + prompt(11, para(run(b))),
      design,
      oldPrompt
    );
    for (let i = 0; i < 3; i++) {
      const current = open(bytes);
      expect(await current.entries()).toContain('>Town<');
      expect(current.surface.session.bodyText()).toBe(a + '\n' + b);
      bytes = await current.editor.save();
    }
  }
});

test('do not copy hidden or revised text to a shared prompt', async () => {
  for (const prop of [
    '<w:vanish/>',
    '<w:webHidden/>',
    '<w:specVanish/>',
    '<w:rPrChange w:id="1" w:author="Editor"><w:rPr/></w:rPrChange>',
  ]) {
    const hidden = para(run('City') + '<w:r><w:rPr>' + prop + '</w:rPr><w:t>Internal</w:t></w:r>');
    const opened = open(
      formDocument(prompt(10, hidden) + prompt(11, '', false), design, oldPrompt)
    );
    expect(await opened.entries()).toContain('>Town<');
    expect(await opened.entries()).not.toContain('Internal');
    expect(opened.surface.session.bodyText().split('\n').at(-1)).toBe('Town');
  }
});

test('keep the final glossary section after replacing or adding a prompt', async () => {
  const section = '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr>';
  for (const contents of [para(run('Town')), '']) {
    const opened = open(
      formDocument(edited, design, entry('Place', contents + section, placeholder))
    );
    const xml = await opened.entries();
    expect(xml).toContain('>East bay<');
    expect(xml).toContain('w:w="12240"');
    expect(xml.indexOf('</w:p>')).toBeLessThan(xml.indexOf('<w:sectPr'));
    expect(await open(await opened.editor.save()).entries()).toBe(xml);
  }
});

test('ignore malformed markers, hidden defaults and prompts inside a revision', async () => {
  const inline = prompt(8, run('Internal'));
  for (const content of [
    edited.replace('<w:showingPlcHdr/>', '<w:showingPlcHdr w:val="invalid"/>'),
    edited.replace('<w:sdtPr>', '<w:sdtPr><w:rPr><w:vanish/></w:rPr>'),
    para('<w:pPr><w:rPr><w:specVanish/></w:rPr></w:pPr>' + inline),
    para('<w:ins w:id="1" w:author="Editor">' + inline + '</w:ins>'),
    para('<w:del w:id="2" w:author="Editor">' + inline + '</w:del>'),
  ]) {
    const opened = open(formDocument(content, design, oldPrompt));
    expect(await opened.entries()).toContain('>Town<');
  }
});

test('a control that inherits hidden text cannot replace a visible prompt', async () => {
  const content = para('<w:r><w:rPr><w:rStyle w:val="Private"/></w:rPr><w:t>Internal</w:t></w:r>');
  const opened = open(
    formDocument(
      prompt(10, content),
      design,
      oldPrompt,
      '<w:style w:type="character" w:styleId="Base"><w:rPr><w:vanish/></w:rPr></w:style>' +
        '<w:style w:type="character" w:styleId="Private"><w:basedOn w:val="Base"/></w:style>'
    )
  );
  expect(await opened.entries()).toContain('>Town<');
});

test('leave hidden, merged and revised table prompts out of visible controls', async () => {
  const style = '<w:style w:type="table" w:styleId="Private"><w:rPr><w:vanish/></w:rPr></w:style>';
  const content = prompt(10, para(run('Internal')));
  for (const row of [
    formTable(content, '<w:del w:id="1" w:author="A"/>'),
    formTable(content, '<w:ins w:id="1" w:author="A"/>'),
    formTable(content, '', '<w:cellDel w:id="1" w:author="A"/>'),
    formTable(content, '', '<w:cellIns w:id="1" w:author="A"/>'),
    formTable(content, '', '<w:vMerge/>'),
    formTable(content, '', '', '<w:tblStyle w:val="Private"/>'),
  ]) {
    const opened = open(formDocument(row + prompt(11, '', false), design, oldPrompt, style));
    expect(await opened.entries()).toContain('>Town<');
    expect(opened.surface.session.bodyText().split('\n').at(-1)).toBe('Town');
  }
  const ordinary = open(formDocument(formTable(edited), design, oldPrompt));
  expect(await ordinary.entries()).toContain('>East bay<');
});
