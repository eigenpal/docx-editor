// Cell fill, borders and vertical alignment while suggesting. Each cell of a changed row keeps its
// former properties in `w:tcPr/w:tcPrChange` (ECMA-376 Part 1 §17.13.5.36), so a reviewer can put
// them back. One command is one suggestion, however many cells it covers.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync } from 'fflate';
import type { EditorCommand } from '../../contracts/editor.ts';
import { reviewItemKey } from '../../store/index.ts';
import { DATA_BOUND_REASON } from '../command-protection.ts';
import { TABLE_LOCKED_REASON } from '../table-command-refusal.ts';
import {
  cards,
  cells,
  decide,
  fill,
  mark,
  PLAIN,
  run,
  SAVED_WIDTH,
  select,
  SHD,
  suggestingTables,
  table,
  tableXml,
  tc,
  tr,
  WIDTH,
} from './suggesting-cell-format-fixtures.ts';

const { open, cleanup } = suggestingTables();
afterEach(cleanup);

const vAlign = (alignment: 'top' | 'center'): EditorCommand => ({
  type: 'setTableCellVerticalAlignment',
  alignment,
});
const BORDERS: EditorCommand = {
  type: 'setTableBorders',
  scope: 'all',
  spec: { style: 'double', size: 8, color: { kind: 'hex', value: '112233' } },
};
const record = (author: string, tcPr: string) =>
  new RegExp(
    `<w:tcPrChange w:author="${author}" w:date="[^"]+" w:id="\\d+">` +
      `${tcPr ? `<w:tcPr>${tcPr}</w:tcPr>` : '<w:tcPr/>'}</w:tcPrChange>$`
  );

describe('one command is one suggestion on each cell it changes', () => {
  const commands: readonly [string, EditorCommand, string][] = [
    ['a fill', fill('FFEE00'), 'w:shd'],
    ['a vertical alignment', vAlign('center'), 'w:vAlign'],
    ['borders', BORDERS, 'w:tcBorders'],
    ['no borders', { type: 'setTableBorders', scope: 'none', target: 'all' }, 'w:tcBorders'],
  ];
  for (const [name, command, element] of commands) {
    test(name, async () => {
      const editor = open();
      const original = await cells(editor);
      select(editor, [0, 0], [1, 0]);
      run(editor, command);

      const suggested = await cells(editor);
      for (const cell of ['a1', 'b1']) {
        expect(suggested[cell]).toStartWith(`${SAVED_WIDTH}<${element}`);
        expect(suggested[cell]).toMatch(record('Writer', SAVED_WIDTH));
      }
      // A rejection resets a cell that has no record, so the cells beside them have one too.
      for (const cell of ['a2', 'b2']) {
        expect(suggested[cell]).toStartWith(`${SAVED_WIDTH}<w:tcPrChange `);
        expect(suggested[cell]).toMatch(record('Writer', SAVED_WIDTH));
      }
      expect(cards(editor)).toHaveLength(1);

      expect(editor.exec({ type: 'undo' }).ok).toBe(true);
      expect(await cells(editor)).toEqual(original);
      expect(editor.exec({ type: 'redo' }).ok).toBe(true);
      expect(await cells(editor)).toEqual(suggested);
      expect(editor.exec({ type: 'rejectAllRevisions' }).ok).toBe(true);
      expect(await cells(editor)).toEqual(original);

      select(editor, [0, 0], [1, 0]);
      run(editor, command);
      expect(editor.exec({ type: 'acceptAllRevisions' }).ok).toBe(true);
      const accepted = await cells(editor);
      expect(accepted.a1).toStartWith(`${SAVED_WIDTH}<${element}`);
      expect(accepted.a1).not.toContain('Change');
      expect(cards(editor)).toHaveLength(0);
    });
  }

  test('its card decides all its cells', async () => {
    const editor = open();
    const original = await cells(editor);
    select(editor, [0, 0], [1, 0]);
    run(editor, fill('FFEE00'));
    const [card] = cards(editor);
    expect(editor.rejectReviewItem(reviewItemKey(card!))).toMatchObject({ ok: true });
    expect(await cells(editor)).toEqual(original);
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(editor.acceptReviewItem(reviewItemKey(card!))).toMatchObject({ ok: true });
    expect(await tableXml(editor)).not.toContain('tcPrChange');
    expect((await tableXml(editor)).match(/w:fill="FFEE00"/g)).toHaveLength(2);
  });
});

describe('the record holds the state that a rejection restores', () => {
  test('a second write keeps the first record', async () => {
    const editor = open(table(tr(tc('a1', WIDTH + SHD) + tc('a2'))));
    const original = await cells(editor);
    select(editor, [0, 0]);
    run(editor, fill('FFEE00'));
    run(editor, fill('00FF00'));
    run(editor, vAlign('center'));
    const { a1 } = await cells(editor);
    expect(a1).toContain('w:fill="00FF00"');
    expect(a1!.match(/<w:tcPrChange /g)).toHaveLength(1);
    expect(a1).toContain('w:fill="AABBCC"');
    expect(a1).not.toContain('FFEE00');
    expect(cards(editor)).toHaveLength(1);
    expect(editor.exec({ type: 'rejectAllRevisions' }).ok).toBe(true);
    expect(await cells(editor)).toEqual(original);
  });

  test('a write back to the former state leaves no suggestion', async () => {
    const editor = open();
    const original = await cells(editor);
    select(editor, [0, 0]);
    run(editor, fill('FFEE00'));
    run(editor, fill(null));
    expect(await cells(editor)).toEqual(original);
    expect(cards(editor)).toHaveLength(0);
  });

  test('the records of a row stay until its last change goes back', async () => {
    const editor = open();
    const original = await cells(editor);
    select(editor, [0, 0], [0, 1]);
    run(editor, fill('FFEE00'));
    select(editor, [0, 0]);
    run(editor, fill(null));
    const { a1, a2, b1 } = await cells(editor);
    expect(a1).toMatch(record('Writer', SAVED_WIDTH));
    expect(a2).toContain('FFEE00');
    expect(b1).toBe(original.b1!);
    expect(cards(editor)).toHaveLength(1);
    select(editor, [0, 1]);
    run(editor, fill(null));
    expect(await cells(editor)).toEqual(original);
  });

  test("another author's record keeps its former state", async () => {
    const theirs = `<w:tcPrChange w:id="90" w:author="Bob" w:date="2026-01-01T00:00:00Z"><w:tcPr>${WIDTH}</w:tcPr></w:tcPrChange>`;
    const editor = open(table(tr(tc('a1', WIDTH + SHD + theirs) + tc('a2'))));
    select(editor, [0, 0]);
    run(editor, fill('00FF00'));
    expect((await cells(editor)).a1).toMatch(record('Writer', SAVED_WIDTH));
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    // Taking their fill away does not decide their suggestion.
    run(editor, fill(null));
    expect((await cells(editor)).a1).toMatch(record('Bob', SAVED_WIDTH));
  });

  test('a cell without properties returns to none', async () => {
    const editor = open(table(tr(tc('a1', '') + tc('a2'))));
    select(editor, [0, 0]);
    run(editor, fill('FFEE00'));
    expect((await cells(editor)).a1).toMatch(record('Writer', ''));
    expect(editor.exec({ type: 'rejectAllRevisions' }).ok).toBe(true);
    expect((await cells(editor)).a1).toBe('');
  });

  test('a merged cell takes the fill, and a rejection restores all its parts', async () => {
    const merge = (value: string) => `${WIDTH}<w:vMerge w:val="${value}"/>`;
    const editor = open(
      table(tr(tc('a1', merge('restart')) + tc('a2')), tr(tc('b1', merge('continue')) + tc('b2')))
    );
    const original = await cells(editor);
    select(editor, [0, 0], [0, 1]);
    run(editor, fill('FFEE00'));
    expect((await tableXml(editor)).match(/<w:tcPrChange /g)).toHaveLength(4);
    expect(cards(editor)).toHaveLength(1);
    expect(editor.exec({ type: 'rejectAllRevisions' }).ok).toBe(true);
    expect(await cells(editor)).toEqual(original);
  });
});

describe('formatting inside a suggested row, cell or table', () => {
  test("the author's own needs no record, and another author's does", async () => {
    for (const [author, records] of [
      ['Writer', 0],
      ['Bob', 1],
    ] as const) {
      const row = open(
        table(tr(tc('a1') + tc('a2')), tr(tc('b1') + tc('b2'), mark('ins', author)))
      );
      select(row, [1, 0]);
      run(row, fill('FFEE00'));
      expect((await tableXml(row)).match(/<w:tcPrChange /g) ?? []).toHaveLength(2 * records);

      const column = open(table(tr(tc('a1', WIDTH + mark('cellIns', author)) + tc('a2'))));
      select(column, [0, 0]);
      run(column, fill('FFEE00'));
      const { a1 } = await cells(column);
      expect(a1!.match(/<w:tcPrChange /g) ?? []).toHaveLength(records);
      // The cell keeps its one insertion mark, outside the record.
      expect(a1!.match(/<w:cellIns /g)).toHaveLength(1);
      if (records) expect(a1).toMatch(record('Writer', SAVED_WIDTH));
    }
  });

  test("a change beside the author's own column records the whole row", async () => {
    const editor = open(table(tr(tc('a1', WIDTH + mark('cellIns', 'Writer')) + tc('a2'))));
    select(editor, [0, 0], [0, 1]);
    run(editor, fill('FFEE00'));
    const [format] = cards(editor).filter((card) => card.revisionKind === 'format');
    expect(editor.rejectReviewItem(reviewItemKey(format!))).toMatchObject({ ok: true });
    // The column is still a suggestion, and the fill leaves all its cells.
    const { a1, a2 } = await cells(editor);
    expect(a1).not.toContain('FFEE00');
    expect(a1).toContain('<w:cellIns ');
    expect(a2).toBe(SAVED_WIDTH);
  });

  test('a column suggested in a formatted row survives a rejection of the format', async () => {
    const editor = open();
    select(editor, [0, 0]);
    run(editor, fill('FFEE00'));
    run(editor, { type: 'insertColumn', where: 'right' });
    const [format] = cards(editor).filter((card) => card.revisionKind === 'format');
    expect(editor.rejectReviewItem(reviewItemKey(format!))).toMatchObject({ ok: true });
    const xml = await tableXml(editor);
    expect(xml).not.toContain('FFEE00');
    expect(xml.match(/<w:cellIns /g)).toHaveLength(2);
    expect(xml.split('</w:tr>')[0]!.match(/<w:tcW w:type="dxa" w:w="2000"\/>/g)).toHaveLength(3);
  });

  test('a table that the author just inserted', async () => {
    const editor = open();
    editor.surface!.setSelection({
      anchor: { paragraphId: editor.surface!.session.paragraphIds()[0]!, offset: 0 },
      head: { paragraphId: editor.surface!.session.paragraphIds()[0]!, offset: 0 },
    });
    run(editor, { type: 'insertTable', rows: 2, cols: 2 });
    run(editor, fill('FFEE00'));
    const xml = await tableXml(editor);
    expect(xml).toContain('FFEE00');
    expect(xml).not.toContain('tcPrChange');
  });
});

describe('a cell of the row inside a content control', () => {
  const inControl = (properties: string) =>
    table(
      tr(
        tc('a1') +
          `<w:sdt><w:sdtPr><w:id w:val="7"/>${properties}</w:sdtPr>` +
          `<w:sdtContent>${tc('a2', WIDTH + SHD)}</w:sdtContent></w:sdt>`
      )
    );
  for (const [name, properties] of [
    ['with no lock', ''],
    ['that cannot be deleted', '<w:lock w:val="sdtLocked"/>'],
  ] as const)
    test(`${name}: a decision keeps its own formatting`, async () => {
      const editor = open(inControl(properties));
      const original = await cells(editor);
      select(editor, [0, 0]);
      run(editor, fill('FFEE00'));
      expect((await cells(editor)).a2).toStartWith(original.a2!);
      expect((await tableXml(editor)).match(/<w:tcPrChange /g)).toHaveLength(2);
      decide(editor, 'reject', 'format');
      expect(await cells(editor)).toEqual(original);
      expect(editor.exec({ type: 'undo' }).ok).toBe(true);
      decide(editor, 'accept', 'format');
      expect((await cells(editor)).a1).toContain('FFEE00');
      expect((await cells(editor)).a2).toBe(original.a2!);
    });

  const BINDING =
    '<w:dataBinding w:xpath="/a" w:storeItemID="{11111111-1111-1111-1111-111111111111}"/>';
  for (const [name, properties, reason] of [
    ['that locks its content', '<w:lock w:val="contentLocked"/>', TABLE_LOCKED_REASON],
    ['that locks itself too', '<w:lock w:val="sdtContentLocked"/>', TABLE_LOCKED_REASON],
    ['bound to data', BINDING, DATA_BOUND_REASON],
  ] as const)
    test(`${name}: the format is refused while suggesting`, async () => {
      const editor = open(inControl(properties));
      const original = await cells(editor);
      select(editor, [0, 0]);
      for (const command of [fill('FFEE00'), vAlign('center')]) {
        const refusal = { ok: false, code: 'locked', reason };
        expect(editor.can(command)).toEqual(refusal);
        expect(editor.exec(command)).toMatchObject(refusal);
      }
      expect(await cells(editor)).toEqual(original);
      // A direct change writes only the first cell.
      editor.surface!.setEditingMode('edit');
      run(editor, fill('FFEE00'));
      expect((await cells(editor)).a2).toBe(original.a2!);
    });
});

test('editing without suggesting writes no record', async () => {
  const editor = open();
  editor.surface!.setEditingMode('edit');
  select(editor, [0, 0]);
  run(editor, fill('FFEE00'));
  expect(await tableXml(editor)).not.toContain('tcPrChange');
});

test('a document that does not track formatting takes it with no record', async () => {
  // `w:doNotTrackFormatting` (§17.15.1.40)
  const editor = open(PLAIN, (parts) => {
    const replace = (name: string, from: string, to: string) => {
      parts[name] = strToU8(strFromU8(parts[name]!).replace(from, to));
    };
    parts['word/settings.xml'] = strToU8(
      '<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
        '<w:doNotTrackFormatting/></w:settings>'
    );
    parts['word/_rels/document.xml.rels'] = strToU8(
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId30" Type="http://schemas.openxmlformats.org/officeDocument/2006/' +
        'relationships/settings" Target="settings.xml"/></Relationships>'
    );
    replace(
      '[Content_Types].xml',
      '</Types>',
      '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-' +
        'officedocument.wordprocessingml.settings+xml"/></Types>'
    );
  });
  for (const command of [fill('FFEE00'), vAlign('center'), BORDERS]) {
    select(editor, [0, 0]);
    run(editor, command);
  }
  const { a1 } = await cells(editor);
  for (const element of ['w:tcBorders', 'w:shd', 'w:vAlign']) expect(a1).toContain(`<${element}`);
  expect(await tableXml(editor)).not.toContain('tcPrChange');
});

test('a part whose main namespace is the default one', async () => {
  const editor = open(PLAIN, (parts) => {
    // The elements have no prefix. The attributes need one, so they use another name for it.
    parts['word/document.xml'] = strToU8(
      strFromU8(parts['word/document.xml']!)
        .replace(/<(\/?)w:/g, '<$1')
        .replace(/ w:/g, ' x:')
        .replace(
          'xmlns:w=',
          'xmlns:x="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns='
        )
    );
  });
  select(editor, [0, 0]);
  run(editor, fill('FFEE00'));
  const saved = async () =>
    strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
  expect((await saved()).match(/<tcPrChange x:author="Writer"/g)).toHaveLength(2);
  expect(await saved()).not.toContain('w:');
  expect(editor.exec({ type: 'rejectAllRevisions' }).ok).toBe(true);
  expect(await saved()).not.toContain('FFEE00');
  expect((await saved()).match(/<tcW x:type="dxa" x:w="2000"\/>/g)).toHaveLength(4);
});
