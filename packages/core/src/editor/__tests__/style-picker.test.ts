import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, spyOn, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { createT, en } from '@docx-editor.dev/i18n';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { stylePickerState } from '../style-picker.ts';
import { blankDocumentBytes } from '../../store/package/blank-document.ts';

const t = createT(en);
const w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const styles =
  '<w:style w:type="paragraph" w:styleId="Normal" w:default="true"><w:name w:val="Normal"/><w:qFormat/></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:uiPriority w:val="5"/><w:qFormat/></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Heading4"><w:name w:val="heading 4"/><w:semiHidden/></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Note" w:customStyle="on"><w:name w:val="Inset"/><w:aliases w:val=",, Zebra ,, Callout"/><w:uiPriority w:val="2"/></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Lead" w:customStyle="1"><w:name w:val="Summary"/><w:aliases w:val="Text&#x9;control, Heading 1"/><w:uiPriority w:val="1"/></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Hidden"><w:hidden/></w:style>' +
  '<w:style w:type="character" w:styleId="SmallCaps"/><w:style w:type="table" w:styleId="Grid"/><w:style w:type="numbering" w:styleId="Sequence"/>';
const body =
  '<w:p><w:r><w:t>Chapter</w:t></w:r></w:p><w:p><w:pPr><w:pStyle w:val="Lead"/></w:pPr><w:r><w:t>Introduction</w:t></w:r></w:p>';

function sample(filter = '', sort = '', content = body, definitions = styles, header = '') {
  const zip = unzipSync(blankDocumentBytes());
  zip['word/document.xml'] = strToU8(
    `<w:document xmlns:w="${w}" xmlns:r="${rel}" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:ext="urn:example"><w:body>${content}${header ? '<w:sectPr><w:headerReference w:type="default" r:id="header"/></w:sectPr>' : ''}</w:body></w:document>`
  );
  zip['word/styles.xml'] = strToU8(`<w:styles xmlns:w="${w}">${definitions}</w:styles>`);
  const settings =
    (filter ? `<w:stylePaneFormatFilter ${filter}/>` : '') +
    (sort ? `<w:stylePaneSortMethod w:val="${sort}"/>` : '');
  let types = strFromU8(zip['[Content_Types].xml']!);
  let relationships = strFromU8(zip['word/_rels/document.xml.rels']!);
  function add(name: string, root: string, xml: string) {
    zip[`word/${name}.xml`] = strToU8(`<w:${root} xmlns:w="${w}">${xml}</w:${root}>`);
    types = types.replace(
      '</Types>',
      `<Override PartName="/word/${name}.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${name}+xml"/></Types>`
    );
    relationships = relationships.replace(
      '</Relationships>',
      `<Relationship Id="${name}" Type="${rel}/${name}" Target="${name}.xml"/></Relationships>`
    );
  }
  add('settings', 'settings', settings);
  if (header) add('header', 'hdr', header);
  add(
    'numbering',
    'numbering',
    '<w:abstractNum w:abstractNumId="7"><w:styleLink w:val="Sequence"/></w:abstractNum><w:num w:numId="3"><w:abstractNumId w:val="7"/></w:num>'
  );
  zip['[Content_Types].xml'] = strToU8(types);
  zip['word/_rels/document.xml.rels'] = strToU8(relationships);
  return zipSync(zip);
}
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const clean of cleanups.splice(0)) clean();
});
function mount(bytes: Uint8Array) {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({ container, document: bytes, fonts: [] });
  cleanups.push(() => {
    editor.destroy();
    container.remove();
  });
  return editor;
}
const referenceValues = (state: ReturnType<typeof stylePickerState>) =>
  state.rows.flatMap((row) => ('value' in row ? [row.value] : []));

const names = (editor: DocxEditorInstance) =>
  stylePickerState(editor, t).options.map((s) => s.name);

test('custom styles use the first safe alias and keep the original ID through apply, undo, redo, and reopen', async () => {
  const editor = mount(sample('w:customStyles="true" w:alternateStyleNames="1"', 'name'));
  expect(names(editor)).toEqual(['Heading 1', 'Zebra']);
  expect(editor.getDocumentStyles().find((s) => s.styleId === 'Note')?.name).toBe('Inset');
  const menu = stylePickerState(editor, t);
  expect(menu.canShowAll).toBe(true);
  expect(stylePickerState(editor, t, 'all').options.map((s) => s.styleId)).toContain('Normal');
  expect(editor.exec({ type: 'setParagraphStyle', styleId: menu.options[1]!.styleId }).ok).toBe(
    true
  );
  expect(stylePickerState(editor, t, 'current').currentName).toBe('Zebra');
  expect(editor.exec({ type: 'undo' }).ok).toBe(true);
  expect(editor.snapshot().formatting?.styleId).not.toBe('Note');
  expect(editor.exec({ type: 'redo' }).ok).toBe(true);
  const saved = new Uint8Array(await editor.save());
  expect(strFromU8(unzipSync(saved)['word/document.xml']!)).toContain('w:val="Note"');
  expect(names(mount(saved))).toEqual(names(editor));
});

test('explicit sort keys take precedence over gallery groups, with stable ties', () => {
  const ids = (sort: string) =>
    stylePickerState(mount(sample('', sort)), t).options.map((s) => s.styleId);
  expect(ids('name')).toEqual(['Heading1', 'Note', 'Normal', 'Lead']);
  expect(ids('priority')).toEqual(['Lead', 'Note', 'Heading1', 'Normal']);
  expect(ids('default')).toEqual(ids(''));
  expect(ids('unknown')).toEqual(ids(''));
  const two =
    '<w:style w:type="paragraph" w:styleId="First"><w:basedOn w:val="Z"/><w:rPr><w:rFonts w:ascii="Zed"/></w:rPr></w:style>' +
    '<w:style w:type="paragraph" w:styleId="Second"><w:basedOn w:val="A"/><w:link w:val="Em"/><w:rPr><w:rFonts w:ascii="Ada"/></w:rPr></w:style>' +
    '<w:style w:type="character" w:styleId="Em"><w:link w:val="Second"/></w:style><w:style w:type="paragraph" w:styleId="Z"><w:semiHidden/></w:style><w:style w:type="paragraph" w:styleId="A"><w:semiHidden/></w:style>';
  for (const sort of ['font', 'type', 'basedOn'])
    expect(names(mount(sample('', sort, body, two)))).toEqual(['Second', 'First']);
});

test('explicit off and foreign attributes keep the default list, and visible-only excludes the active semi-hidden style', () => {
  const defaults = names(mount(sample()));
  expect(defaults).toEqual(['Normal', 'Heading 1', 'Inset', 'Summary']);
  expect(
    names(
      mount(
        sample(
          'w:customStyles="off" w:allStyles="0" w:alternateStyleNames="false" xmlns:x="urn:other" x:stylesInUse="1"'
        )
      )
    )
  ).toEqual(defaults);
  const all = mount(sample('w:allStyles="true"'));
  expect(names(all)).toContain('Heading 4');
  expect(names(all)).not.toContain('Hidden');
  expect(referenceValues(stylePickerState(all, t))).toEqual(['SmallCaps', 'Grid', 'Sequence']);
  const visible = mount(sample('w:allStyles="true" w:visibleStyles="true"'));
  expect(visible.exec({ type: 'setParagraphStyle', styleId: 'Heading4' }).ok).toBe(true);
  expect(names(visible)).not.toContain('Heading 4');
  expect(stylePickerState(visible, t).currentName).toBe('Heading 4');
});

test('Transitional filters and sort codes use the same list, with named settings taking precedence', () => {
  const legacy = mount(sample('w:val="A002"', '0000'));
  const explicit = mount(
    sample('w:top3HeadingStyles="1" w:alternateStyleNames="1" w:customStyles="1"', 'name')
  );
  expect(stylePickerState(legacy, t)).toEqual(stylePickerState(explicit, t));
  expect(names(mount(sample('w:val="0002" w:customStyles="0"', '0001')))).toEqual(
    names(mount(sample('', 'priority')))
  );
  expect(names(mount(sample('w:val="zzzz"')))).toEqual(names(mount(sample())));
});

test('heading suggestions include the next level once and never create dangling paragraph styles', () => {
  const editor = mount(sample('w:customStyles="true" w:headingStyles="1"'));
  const menu = stylePickerState(editor, t);
  expect(menu.options.map((s) => s.styleId)).toEqual(['Heading1', 'Note', 'Lead']);
  expect(referenceValues(menu)).toEqual(['Heading 2', 'Heading 5']);
  expect(editor.exec({ type: 'setParagraphStyle', styleId: 'Heading2' }).ok).toBe(false);
  const top = stylePickerState(mount(sample('w:top3HeadingStyles="1" w:customStyles="true"')), t);
  expect(top.options.map((s) => s.styleId)).toContain('Heading1');
  expect(referenceValues(top)).toEqual(['Heading 2', 'Heading 3']);
});

test('read limits for the in-use filter include implicit defaults and headers and follow the current revision', () => {
  const editor = mount(
    sample(
      'w:stylesInUse="1"',
      '',
      body,
      styles,
      '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Notes</w:t></w:r></w:p>'
    )
  );
  const parts = spyOn(editor.surface!.session, 'storyParts');
  try {
    stylePickerState(editor, t, 'current');
    expect(parts).not.toHaveBeenCalled();
    expect(names(editor)).toEqual(['Normal', 'Heading 1', 'Summary']);
    expect(stylePickerState(editor, t, 'choices').options).toHaveLength(3);
    expect(parts).toHaveBeenCalledTimes(1);
    expect(editor.exec({ type: 'setParagraphStyle', styleId: 'Note' }).ok).toBe(true);
    expect(names(editor)).toEqual(['Heading 1', 'Inset', 'Summary']);
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(names(editor)).toEqual(['Normal', 'Heading 1', 'Summary']);
  } finally {
    parts.mockRestore();
  }
});

test('direct formatting is distinct from style references and requires the open menu', () => {
  const paragraph =
    '<w:p><w:pPr><w:pStyle w:val="Lead"/><w:numPr><w:ilvl w:val="1"/><w:numId w:val="3"/></w:numPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:rStyle w:val="SmallCaps"/><w:b/></w:rPr><w:t>Entry</w:t></w:r></w:p>';
  const content =
    paragraph +
    paragraph +
    '<w:tbl><w:tblPr><w:tblStyle w:val="Grid"/><w:shd w:fill="EEFDEE" w:val="clear"/></w:tblPr><w:tblGrid><w:gridCol w:w="2040"/></w:tblGrid><w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl>';
  const filter =
    'w:directFormattingOnRuns="1" w:directFormattingOnParagraphs="1" w:directFormattingOnTables="1" w:directFormattingOnNumbering="1"';
  const editor = mount(sample(filter, '', content));
  const parts = spyOn(editor.surface!.session, 'storyParts');
  try {
    expect(stylePickerState(editor, t, 'choices').rows).toEqual([]);
    expect(parts).not.toHaveBeenCalled();
    expect(referenceValues(stylePickerState(editor, t))).toEqual([
      'Centered',
      'Bold',
      'List 3, level 2',
      '#EEFDEE',
    ]);
    expect(parts).toHaveBeenCalledTimes(1);
  } finally {
    parts.mockRestore();
  }
  const other = mount(
    sample('w:numberingStyles="1" w:tableStyles="1" w:stylesInUse="1"', '', content)
  );
  expect(referenceValues(stylePickerState(other, t))).toEqual(['Grid', 'Sequence']);
  expect(names(other)).toEqual(['Normal', 'Summary']);
  expect(referenceValues(stylePickerState(mount(sample(filter)), t))).toEqual([]);
});

test('sorts mixed style types together without turning reference rows into choices', () => {
  const definitions =
    '<w:style w:type="paragraph" w:styleId="Zulu"><w:uiPriority w:val="3"/></w:style>' +
    '<w:style w:type="character" w:styleId="Alpha"><w:uiPriority w:val="2"/></w:style>' +
    '<w:style w:type="table" w:styleId="Grid"><w:uiPriority w:val="4"/></w:style>';
  const labels = (sort: string) => {
    const menu = stylePickerState(mount(sample('w:allStyles="true"', sort, body, definitions)), t);
    expect(menu.options.map((s) => s.styleId)).toEqual(['Zulu']);
    return menu.rows.map((row) => ('styleId' in row ? row.name : row.value));
  };
  expect(labels('name')).toEqual(['Alpha', 'Grid', 'Zulu']);
  expect(labels('priority')).toEqual(['Alpha', 'Zulu', 'Grid']);
  expect(labels('type')).toEqual(['Alpha', 'Zulu', 'Grid']);
});

test('numbering styles in use follow inherited numbering, level overrides, and explicit removal', () => {
  const inherited =
    styles.replace(
      '<w:name w:val="Summary"/>',
      '<w:name w:val="Summary"/><w:basedOn w:val="ListBase"/>'
    ) +
    '<w:style w:type="paragraph" w:styleId="ListBase"><w:pPr><w:numPr><w:numId w:val="3"/></w:numPr></w:pPr></w:style>';
  const numbers = (num: string) => {
    const content = body.replace('<w:pStyle w:val="Lead"/>', '<w:pStyle w:val="Lead"/>' + num);
    const editor = mount(sample('w:stylesInUse="1" w:numberingStyles="1"', '', content, inherited));
    return referenceValues(stylePickerState(editor, t));
  };
  expect(numbers('')).toEqual(['Sequence']);
  expect(numbers('<w:numPr><w:ilvl w:val="1"/></w:numPr>')).toEqual(['Sequence']);
  expect(numbers('<w:numPr><w:numId w:val="0"/></w:numPr>')).toEqual([]);
});

test('equivalent toggle values and property order count as one format', () => {
  const runs = [
    '<w:b/><w:i w:val="true"/>',
    '<w:i/><w:b w:val="on"/>',
    '<w:b w:val="1"/><w:i/>',
    '<w:b w:val="false"/>',
    '<w:b w:val="0"/>',
  ].map((pr) => `<w:r><w:rPr>${pr}</w:rPr><w:t>Word</w:t></w:r>`);
  const editor = mount(sample('w:directFormattingOnRuns="1"', '', `<w:p>${runs.join('')}</w:p>`));
  const values = referenceValues(stylePickerState(editor, t));
  expect(values).toHaveLength(2);
  expect(values[0]).toBe('Bold, Italic');
  expect(values[1]).toBe(t('revisions.formattingDetails.notBold'));
});

test('a format limit does not stop reads for other types or later style references', () => {
  const runs = Array.from(
    { length: 105 },
    (_, index) => `<w:r><w:rPr><w:sz w:val="${index + 10}"/></w:rPr><w:t>Text</w:t></w:r>`
  );
  const editor = mount(
    sample(
      'w:stylesInUse="1" w:directFormattingOnRuns="1" w:directFormattingOnParagraphs="1"',
      '',
      `<w:p>${runs.join('')}</w:p>` +
        body.replace('<w:pStyle w:val="Lead"/>', '<w:pStyle w:val="Lead"/><w:jc w:val="center"/>')
    )
  );
  const menu = stylePickerState(editor, t);
  expect(menu.options.map((entry) => entry.styleId)).toEqual(['Normal', 'Lead']);
  expect(referenceValues(menu)).toHaveLength(102);
  expect(referenceValues(menu)[0]).toBe('Centered');
  expect(menu.rows.at(-1)).toEqual({ label: t('styles.moreFormats'), value: '' });
});

test('a format with an inherited compatibility namespace does not change picker behavior', async () => {
  const withExtension =
    '<w:p><w:r><w:rPr><w:color w:val="112233" mc:Ignorable="ext"/></w:rPr><w:t>Chapter</w:t></w:r></w:p>';
  const bytes = sample('w:directFormattingOnRuns="1"', '', withExtension);
  const editor = mount(bytes);
  expect(referenceValues(stylePickerState(editor, t))).toEqual(['#112233']);
  expect(referenceValues(stylePickerState(mount(new Uint8Array(await editor.save())), t))).toEqual([
    '#112233',
  ]);
});

test('half-point and unit sizes and mixed-case RGB values identify the same format', () => {
  const content = ['11pt', '22', '022'].map(
    (size, i) =>
      `<w:r><w:rPr><w:sz w:val="${size}"/><w:color w:val="${i === 0 ? 'aabbcc' : 'AABBCC'}"/></w:rPr><w:t>Word</w:t></w:r>`
  );
  const editor = mount(
    sample('w:directFormattingOnRuns="1"', '', '<w:p>' + content.join('') + '</w:p>')
  );
  const formats = referenceValues(stylePickerState(editor, t));
  expect(formats).toHaveLength(1);
  expect(formats[0]).toContain(`11 ${t('revisions.formattingDetails.points')}`);
  expect(formats[0]).toContain('#AABBCC');
});

test('a linked paragraph and character pair appears once with the paragraph ID', () => {
  const definitions =
    '<w:style w:type="character" w:styleId="C"><w:name w:val="Alpha"/><w:link w:val="P"/></w:style>' +
    '<w:style w:type="paragraph" w:styleId="P"><w:name w:val="Zulu"/><w:link w:val="C"/></w:style>';
  const editor = mount(sample('w:allStyles="1"', 'name', body, definitions));
  expect(editor.getDocumentStyles()).toHaveLength(2);
  const state = stylePickerState(editor, t);
  expect(state.rows).toEqual(state.options);
  expect(state.options.map((s) => s.styleId)).toEqual(['P']);
  expect(editor.exec({ type: 'setParagraphStyle', styleId: 'P' }).ok).toBe(true);
  expect(editor.snapshot().formatting?.styleId).toBe('P');
  const characterOnly = mount(
    sample(
      'w:allStyles="1" w:stylesInUse="1"',
      '',
      '<w:p><w:r><w:rPr><w:rStyle w:val="C"/></w:rPr><w:t>Chapter</w:t></w:r></w:p>',
      definitions
    )
  );
  expect(referenceValues(stylePickerState(characterOnly, t))).toEqual(['Alpha']);
});

test('missing and incompatible style targets do not change sorting', () => {
  for (const id of ['Missing', 'Table']) {
    const definitions =
      `<w:style w:type="paragraph" w:styleId="First"><w:basedOn w:val="${id}"/></w:style>` +
      `<w:style w:type="paragraph" w:styleId="Second"><w:link w:val="${id}"/></w:style>` +
      '<w:style w:type="table" w:styleId="Table"/>';
    for (const sort of ['basedOn', 'type'])
      expect(names(mount(sample('', sort, body, definitions)))).toEqual(['First', 'Second']);
  }
});

test('foreign aliases, links and parents do not mask the WordprocessingML values', () => {
  const definitions =
    '<w:style xmlns:ext="urn:example" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" mc:Ignorable="ext" w:type="paragraph" w:styleId="P">' +
    '<ext:aliases/><w:aliases ext:val="Ignore" w:val="Chapter"/><ext:basedOn/><w:basedOn w:val="Base"/><ext:link/><w:link w:val="C"/></w:style>' +
    '<w:style w:type="character" w:styleId="C"><w:link w:val="P"/></w:style>' +
    '<w:style w:type="paragraph" w:styleId="Base"/>';
  const editor = mount(
    sample('w:alternateStyleNames="1" w:allStyles="1"', 'basedOn', body, definitions)
  );
  expect(editor.getDocumentStyles().find((s) => s.styleId === 'P')).toMatchObject({
    alternateName: 'Chapter',
    basedOn: 'Base',
    linkedStyle: 'C',
  });
  expect(names(editor)).toEqual(['Base', 'Chapter']);
  expect(referenceValues(stylePickerState(editor, t))).toEqual([]);
});
