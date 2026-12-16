import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { expect, test } from 'bun:test';
import { paragraphFragmentsOf } from '../../layout/index.ts';
import {
  docx,
  mount,
  openLevelEditor,
  savedLevels,
  stylesXml,
  tocStyles,
} from './toc-style-fixtures.ts';

test('a level keeps its draft when the user edits its parent style', async () => {
  const styles =
    '<w:style w:type="paragraph" w:styleId="Base"><w:pPr><w:tabs>' +
    '<w:tab w:val="right" w:pos="7800" w:leader="underscore"/></w:tabs></w:pPr></w:style>' +
    '<w:style w:type="paragraph" w:styleId="TOC1"><w:name w:val="toc 1"/>' +
    '<w:basedOn w:val="Base"/>' +
    '<w:pPr><w:tabs><w:tab w:val="right" w:pos="8200" w:leader="dot"/></w:tabs>' +
    '<w:spacing w:after="60"/><w:ind w:left="160"/></w:pPr>' +
    '<w:rPr><w:sz w:val="22"/><w:color w:val="254F96" w:themeColor="accent1"/></w:rPr></w:style>' +
    '<w:style w:type="paragraph" w:styleId="TOC2"><w:name w:val="toc 2"/>' +
    '<w:basedOn w:val="TOC1"/><w:rPr><w:b/></w:rPr></w:style>';
  const { editor, container } = mount(docx(savedLevels, styles));
  try {
    const dialog = openLevelEditor(container);
    dialog.change('level', '0');
    dialog.italic.click();
    dialog.change('indent', '16');
    dialog.change('after', '9');
    dialog.change('position', '450');
    dialog.change('leader', 'hyphen');
    dialog.change('color', '#123456');
    dialog.apply();
    const applied = await stylesXml(editor);
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(tocStyles(await stylesXml(editor)).TOC2).not.toContain('<w:i ');
    expect(editor.exec({ type: 'redo' }).ok).toBe(true);
    expect(await stylesXml(editor)).toBe(applied);
    editor.load(await editor.save());
    expect(editor.exec({ type: 'refreshToc' }).ok).toBe(true);
    const check = openLevelEditor(container);
    check.change('level', '1');
    expect(check.italic.checked).toBe(false);
    expect(check.indent.value).toBe('8');
    expect(check.field('after').value).toBe('3');
    expect(check.field('position').value).toBe('410');
    expect(check.leader.value).toBe('dot');
    expect(check.field('color').value).toBe('#254f96');
    const child = tocStyles(applied).TOC2!;
    expect(child).toContain('<w:basedOn w:val="TOC1"/>');
    expect(child).toContain('w:themeColor="accent1"');
    expect(child).toContain('<w:b/>');
    expect(child).not.toContain('<w:sz');
    const rows = editor
      .surface!.layout()
      .pages.flatMap((page) => paragraphFragmentsOf(page).flatMap((fragment) => fragment.lines))
      .filter((line) => line.spans.some((span) => span.text === '\t'));
    expect(rows.map((line) => line.spans.at(-1)!.style.italic)).toEqual([true, false]);
    expect(rows.map((line) => line.spans.find((span) => span.text === '\t')!.tabLeader)).toEqual([
      'hyphen',
      'dot',
    ]);
    expect(
      rows.map((line) => {
        const { x, width } = line.spans.at(-1)!.box;
        return Math.round(x + width);
      })
    ).toEqual([450, 410]);
    check.change('position', '370');
    check.apply();
    editor.load(await editor.save());
    const closer = openLevelEditor(container);
    closer.change('level', '1');
    expect(closer.field('position').value).toBe('370');
    expect(closer.leader.value).toBe('dot');
  } finally {
    editor.destroy();
    container.remove();
  }
});

function linkedStyles(parent: string, child = '') {
  return docx(
    savedLevels,
    '<w:style w:type="paragraph" w:styleId="TOC1"><w:name w:val="toc 1"/>' +
      parent +
      '</w:style>' +
      '<w:style w:type="paragraph" w:styleId="TOC2"><w:name w:val="toc 2"/>' +
      '<w:basedOn w:val="TOC1"/>' +
      child +
      '</w:style>'
  );
}

for (const [own, inherited] of [
  ['w:eastAsia="MS Mincho"', 'w:ascii="Georgia" w:hAnsi="Georgia"'],
  [
    'w:cs="Tahoma"',
    'w:ascii="Georgia" w:asciiTheme="majorHAnsi" w:hAnsi="Georgia" w:hAnsiTheme="majorHAnsi"',
  ],
  ['w:hAnsi="Verdana"', 'w:ascii="Georgia"'],
  ['w:ascii="Cambria"', 'w:hAnsi="Georgia"'],
]) {
  test(`editing the parent font preserves the other faces beside ${own}`, async () => {
    const { editor, container } = mount(
      linkedStyles(
        '<w:rPr><w:rFonts ' + inherited + '/></w:rPr>',
        '<w:rPr><w:rFonts ' + own + '/></w:rPr>'
      )
    );
    try {
      const dialog = openLevelEditor(container);
      dialog.change('level', '0');
      dialog.change('font', 'Arial');
      dialog.apply();
      editor.load(await editor.save());
      expect(editor.exec({ type: 'refreshToc' }).ok).toBe(true);
      const styles = tocStyles(await stylesXml(editor));
      expect(styles.TOC1).toContain('w:ascii="Arial"');
      expect(styles.TOC2).toContain(own);
      for (const attr of inherited.split(' ')) expect(styles.TOC2).toContain(attr);
      const check = openLevelEditor(container);
      check.change('level', '1');
      expect(check.field('font').value).toBe(own.includes('Cambria') ? 'Cambria' : 'Georgia');
    } finally {
      editor.destroy();
      container.remove();
    }
  });
}

test('a level keeps automatic color, auto spacing, line units, and character indents', async () => {
  const { editor, container } = mount(
    linkedStyles(
      '<w:pPr><w:spacing w:before="0" w:beforeAutospacing="1" w:afterLines="150"/>' +
        '<w:ind w:leftChars="125"/></w:pPr>'
    )
  );
  try {
    const dialog = openLevelEditor(container);
    dialog.change('level', '0');
    dialog.change('color', '#123456');
    dialog.change('before', '6');
    dialog.change('after', '9');
    dialog.change('indent', '12');
    dialog.apply();
    editor.load(await editor.save());
    expect(editor.exec({ type: 'refreshToc' }).ok).toBe(true);
    const styles = tocStyles(await stylesXml(editor));
    expect(styles.TOC1).toContain('w:before="120"');
    expect(styles.TOC1).toContain('w:after="180"');
    expect(styles.TOC1).toContain('w:left="240"');
    expect(styles.TOC1).not.toContain('Autospacing');
    expect(styles.TOC1).not.toContain('afterLines');
    expect(styles.TOC1).not.toContain('leftChars');
    expect(styles.TOC2).toContain('<w:color w:val="auto"/>');
    expect(styles.TOC2).toContain('w:beforeAutospacing="1"');
    expect(styles.TOC2).toContain('w:afterLines="150"');
    expect(styles.TOC2).toContain('w:leftChars="125"');
  } finally {
    editor.destroy();
    container.remove();
  }
});

test('moving a parent page tab inward clears the new stop in the dependent style', async () => {
  const { editor, container } = mount(
    linkedStyles(
      '<w:pPr><w:tabs><w:tab w:val="left" w:pos="440"/>' +
        '<w:tab w:val="right" w:pos="9000" w:leader="dot"/></w:tabs></w:pPr>'
    )
  );
  try {
    const dialog = openLevelEditor(container);
    dialog.change('level', '0');
    dialog.change('position', '400');
    dialog.apply();
    editor.load(await editor.save());
    expect(editor.exec({ type: 'refreshToc' }).ok).toBe(true);
    const styles = tocStyles(await stylesXml(editor));
    expect(styles.TOC1).toContain('w:pos="8000"');
    expect(styles.TOC2).toContain('w:pos="8000" w:val="clear"');
    expect(styles.TOC2).toContain('w:pos="9000"');
    expect(styles.TOC2).not.toContain('w:pos="440"');
  } finally {
    editor.destroy();
    container.remove();
  }
});

test('the dialog resolves indent aliases and changing spacing overrides inherited line units', async () => {
  const { editor, container } = mount(
    linkedStyles(
      '<w:pPr><w:spacing w:beforeAutospacing="1" w:afterLines="150"/><w:ind w:start="180"/></w:pPr>',
      '<w:pPr><w:ind w:left="360"/></w:pPr>'
    )
  );
  try {
    const dialog = openLevelEditor(container);
    dialog.change('level', '1');
    expect(dialog.indent.value).toBe('18');
    expect(dialog.field('after').value).toBe('18');
    dialog.change('before', '6');
    dialog.change('after', '9');
    dialog.apply();
    editor.load(await editor.save());
    expect(editor.exec({ type: 'refreshToc' }).ok).toBe(true);
    const styles = tocStyles(await stylesXml(editor));
    expect(styles.TOC1).toContain('w:beforeAutospacing="1"');
    expect(styles.TOC1).toContain('w:afterLines="150"');
    expect(styles.TOC2).toContain('w:beforeAutospacing="0"');
    expect(styles.TOC2).toContain('w:afterLines="0"');
    const check = openLevelEditor(container);
    check.change('level', '1');
    expect(check.field('before').value).toBe('6');
    expect(check.field('after').value).toBe('9');
    expect(check.indent.value).toBe('18');
  } finally {
    editor.destroy();
    container.remove();
  }
});
