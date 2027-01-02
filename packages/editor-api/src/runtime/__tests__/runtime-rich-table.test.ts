/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/editor-api/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { DocxEditor } from '../../index.ts';
import { docx, p } from './support/docx.ts';

for (const location of ['Before', 'After', 'middle'] as const) {
  for (const decision of ['acceptAll', 'rejectAll'] as const) {
    test(`new table suggestion ${location} survives ${decision} and reopen`, async () => {
      const runtime = await DocxEditor.createServer(docx(p('Intro clause end')), {
        author: 'Writer',
      });
      try {
        await runtime.run(async (c) => {
          const range =
            location === 'middle'
              ? c.document.body.search('clause').getFirst()
              : c.document.body.paragraphs.getFirst().getRange('Content');
          await c.sync();
          c.document.changeTrackingMode = 'TrackMineOnly';
          range.insertTable(2, 2, location === 'After' ? 'After' : 'Before', [
            ['Name', 'Date'],
            ['Example', '2026-10-01'],
          ]);
          await c.sync();
        });
        const reopened = await DocxEditor.createServer(await runtime.save());
        try {
          await reopened.run(async (c) => {
            c.document.body.revisions[decision]();
            await c.sync();
            c.document.body.tables.load('items');
            c.document.body.load('text');
            c.document.revisions.load('items');
            await c.sync();
            expect(c.document.revisions.items).toHaveLength(0);
            expect(c.document.body.tables.items).toHaveLength(decision === 'acceptAll' ? 1 : 0);
            if (decision === 'rejectAll') expect(c.document.body.text).toBe('Intro clause end');
            else {
              const table = c.document.body.tables.getFirst();
              table.load('values');
              await c.sync();
              expect(table.values).toEqual([
                ['Name', 'Date'],
                ['Example', '2026-10-01'],
              ]);
            }
          });
        } finally {
          reopened.dispose();
        }
      } finally {
        runtime.dispose();
      }
    });
  }
}

for (const decision of ['acceptAll', 'rejectAll'] as const) {
  test(`proposed table configuration survives ${decision}`, async () => {
    const runtime = await DocxEditor.createServer(docx(p('Anchor')), { author: 'Writer' });
    try {
      await runtime.run(async (c) => {
        c.document.changeTrackingMode = 'TrackMineOnly';
        const table = c.document.body
          .getRange('Start')
          .insertTable(2, 1, 'Before', [['Name'], ['Example']]);
        await c.sync();
        table.headerRowCount = 1;
        await c.sync();
        table.addColumns('End', 1, [['Date'], ['2026-10-01']]);
        await c.sync();
        table.getCell(0, 1).shadingColor = '#EEEEEE';
        await c.sync();
      });
      const reopened = await DocxEditor.createServer(await runtime.save());
      try {
        await reopened.run(async (c) => {
          c.document.body.revisions[decision]();
          await c.sync();
          c.document.body.tables.load('items');
          c.document.revisions.load('items');
          await c.sync();
          expect(c.document.revisions.items).toHaveLength(0);
          expect(c.document.body.tables.items).toHaveLength(decision === 'acceptAll' ? 1 : 0);
          if (decision === 'acceptAll') {
            const table = c.document.body.tables.getFirst();
            table.load(['values', 'headerRowCount']);
            const cell = table.getCell(0, 1);
            cell.load('shadingColor');
            await c.sync();
            expect(table.values).toEqual([
              ['Name', 'Date'],
              ['Example', '2026-10-01'],
            ]);
            expect(table.headerRowCount).toBe(1);
            expect(cell.shadingColor).toBe('#EEEEEE');
          }
        });
      } finally {
        reopened.dispose();
      }
    } finally {
      runtime.dispose();
    }
  });
  for (const matrix of [false, true]) {
    test(`cell replacement suggestions, matrix ${matrix}, survive ${decision}`, async () => {
      const runtime = await DocxEditor.createServer(docx(p('Anchor')), { author: 'Writer' });
      try {
        await runtime.run(async (c) => {
          const table = c.document.body
            .getRange('Start')
            .insertTable(2, 1, 'Before', [['Before'], ['Keep']]);
          await c.sync();
          c.document.changeTrackingMode = 'TrackMineOnly';
          if (matrix) table.values = [['After'], ['Updated']];
          else table.getCell(0, 0).value = 'After';
          await c.sync();
        });
        const reopened = await DocxEditor.createServer(await runtime.save());
        try {
          await reopened.run(async (c) => {
            c.document.body.revisions[decision]();
            await c.sync();
            const table = c.document.body.tables.getFirst();
            table.load('values');
            c.document.revisions.load('items');
            await c.sync();
            expect(table.values).toEqual(
              decision === 'rejectAll'
                ? [['Before'], ['Keep']]
                : [['After'], [matrix ? 'Updated' : 'Keep']]
            );
            expect(c.document.revisions.items).toHaveLength(0);
          });
        } finally {
          reopened.dispose();
        }
      } finally {
        runtime.dispose();
      }
    });
  }
}

test('rejecting a table beside an existing table removes its separator', async () => {
  const runtime = await DocxEditor.createServer(docx(p('Anchor')), { author: 'Writer' });
  try {
    await runtime.run(async (c) => {
      c.document.body.getRange('Start').insertTable(1, 1, 'Before', [['Existing']]);
      await c.sync();
    });
    let original = '';
    await runtime.run(async (c) => {
      c.document.body.load('text');
      await c.sync();
      original = c.document.body.text;
    });
    await runtime.run(async (c) => {
      c.document.changeTrackingMode = 'TrackMineOnly';
      c.document.body.paragraphs
        .getLast()
        .getRange('Content')
        .insertTable(1, 1, 'Before', [['Proposed']]);
      await c.sync();
      c.document.revisions.rejectAll();
      await c.sync();
      c.document.body.load('text');
      c.document.revisions.load('items');
      await c.sync();
      expect(c.document.body.text).toBe(original);
      expect(c.document.revisions.items).toHaveLength(0);
    });
  } finally {
    runtime.dispose();
  }
});

test('a proposed table with another author’s cell revision refuses structural configuration', async () => {
  const runtime = await DocxEditor.createServer(docx(p('Anchor')), { author: 'Writer' });
  try {
    await runtime.run(async (c) => {
      c.document.changeTrackingMode = 'TrackMineOnly';
      c.document.body.getRange('Start').insertTable(1, 1, 'Before', [['Existing']]);
      await c.sync();
    });
    const { strFromU8, strToU8, unzipSync, zipSync } = await import('fflate');
    const files = unzipSync(await runtime.save());
    const xml = strFromU8(files['word/document.xml']!).replace(
      '</w:p></w:tc>',
      '<w:ins w:id="900" w:author="Other"><w:r><w:t>Other text</w:t></w:r></w:ins></w:p></w:tc>'
    );
    files['word/document.xml'] = strToU8(xml);
    const reopened = await DocxEditor.createServer(zipSync(files), { author: 'Writer' });
    try {
      const before = await reopened.save();
      await expect(
        reopened.run(async (c) => {
          c.document.changeTrackingMode = 'TrackMineOnly';
          c.document.body.tables.getFirst().addColumns('End', 1);
          await c.sync();
        })
      ).rejects.toMatchObject({ code: 'NotSupported' });
      expect(await reopened.save()).toEqual(before);
    } finally {
      reopened.dispose();
    }
  } finally {
    runtime.dispose();
  }
});

const grid = '<w:tblGrid><w:gridCol w:w="1200"/><w:gridCol w:w="2400"/></w:tblGrid>';
const cell = (text: string) => `<w:tc>${p(text)}</w:tc>`;
const north = `<w:customXml w:element="Gate">${cell('North')}</w:customXml>`;
const hours = `<w:tr>${north}${cell('Noon')}</w:tr>`;
const west = `<w:tr>${cell('West')}${cell('Dusk')}</w:tr>`;
const schedule = (rows: string) => docx(`<w:tbl><w:tblPr/>${grid}${rows}</w:tbl>${p('End')}`);
const wrapped = `<w:customXml w:element="Hours"><w:sdt><w:sdtPr/><w:sdtContent>${hours}</w:sdtContent></w:sdt></w:customXml>`;

test('the first row and cell keep their positions inside custom XML and a content control', async () => {
  const runtime = await DocxEditor.createServer(schedule(wrapped + west));
  try {
    await runtime.run(async (ctx) => {
      const table = ctx.document.body.tables.getFirst();
      const first = table.getCell(0, 0);
      table.load(['rowCount', 'values']);
      table.rows.load('items');
      first.load(['value', 'columnWidth']);
      await ctx.sync();
      expect(table.rowCount).toBe(2);
      expect(table.rows.items).toHaveLength(2);
      expect(table.values).toEqual([
        ['North', 'Noon'],
        ['West', 'Dusk'],
      ]);
      expect(first.value).toBe('North');
      expect(first.columnWidth).toBe(60);
      first.value = 'Lake';
      await ctx.sync();
    });
    const reopened = await DocxEditor.createServer(await runtime.save());
    try {
      await reopened.run(async (ctx) => {
        const table = ctx.document.body.tables.getFirst();
        table.load('values');
        await ctx.sync();
        expect(table.values).toEqual([
          ['Lake', 'Noon'],
          ['West', 'Dusk'],
        ]);
        table.values = [
          ['Trail', 'Dawn'],
          ['South', 'Night'],
        ];
        await ctx.sync();
        table.load('values');
        await ctx.sync();
        expect(table.values).toEqual([
          ['Trail', 'Dawn'],
          ['South', 'Night'],
        ]);
      });
    } finally {
      reopened.dispose();
    }
  } finally {
    runtime.dispose();
  }
});

test('deleteRows uses visible indexes and leaves the wrapped row intact', async () => {
  const east = `<w:tr>${cell('East')}${cell('Morning')}</w:tr>`;
  const runtime = await DocxEditor.createServer(schedule(east + wrapped + west + east));
  const xml = async () => strFromU8(unzipSync(await runtime.save())['word/document.xml']!);
  try {
    const original = await xml();
    const rows = original.match(/<w:tr\b[^>]*>[\s\S]*?<\/w:tr>/g)!;
    expect(rows).toHaveLength(4);
    for (const [index, count] of [
      [1, 2],
      [0, 4],
    ] as const) {
      await expect(
        runtime.run(async (ctx) => {
          ctx.document.body.tables.getFirst().deleteRows(index, count);
          await ctx.sync();
        })
      ).rejects.toMatchObject({ code: 'InvalidArgument' });
      expect(await xml()).toBe(original);
    }
    await runtime.run(async (ctx) => {
      const table = ctx.document.body.tables.getFirst();
      table.deleteRows(2, 2);
      await ctx.sync();
      table.deleteRows(0);
      await ctx.sync();
    });
    expect(await xml()).toBe(original.replace(rows[0]!, '').replace(rows[2]! + rows[3]!, ''));
    const reopened = await DocxEditor.createServer(await runtime.save());
    try {
      await reopened.run(async (ctx) => {
        const table = ctx.document.body.tables.getFirst();
        table.load(['rowCount', 'values']);
        await ctx.sync();
        expect(table.rowCount).toBe(1);
        expect(table.values).toEqual([['North', 'Noon']]);
      });
    } finally {
      reopened.dispose();
    }
  } finally {
    runtime.dispose();
  }
});

const fallback =
  '<w:sdt><w:sdtPr/><mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">' +
  `<mc:Fallback><w:sdtContent>${west}</w:sdtContent></mc:Fallback></mc:AlternateContent></w:sdt>`;

for (const [label, hidden] of [
  ['an unknown element', `<x:group xmlns:x="urn:example">${west}</x:group>`],
  ['compatibility markup inside a control', fallback],
  ['a nested fallback', `<w:customXml w:element="item">${fallback}</w:customXml>`],
]) {
  test(`deleteRows refuses a row position hidden by ${label}`, async () => {
    const east = `<w:tr>${cell('East')}${cell('Morning')}</w:tr>`;
    const runtime = await DocxEditor.createServer(schedule(east + hidden + west + wrapped));
    const xml = async () => strFromU8(unzipSync(await runtime.save())['word/document.xml']!);
    try {
      const original = await xml();
      await expect(
        runtime.run(async (ctx) => {
          ctx.document.body.tables.getFirst().deleteRows(1);
          await ctx.sync();
        })
      ).rejects.toMatchObject({ code: 'InvalidArgument' });
      expect(await xml()).toBe(original);
    } finally {
      runtime.dispose();
    }
  });
}

test('unsupported structural changes leave all rows and cells unchanged', async () => {
  const runtime = await DocxEditor.createServer(schedule(wrapped + west));
  try {
    for (const change of ['rows', 'columns', 'headers'] as const) {
      await expect(
        runtime.run(async (ctx) => {
          const table = ctx.document.body.tables.getFirst();
          if (change === 'rows') table.deleteRows(0, 1);
          else if (change === 'columns') table.deleteColumns(0, 1);
          else table.headerRowCount = 1;
          await ctx.sync();
        })
      ).rejects.toMatchObject({ code: 'InvalidArgument' });
    }
    await runtime.run(async (ctx) => {
      const table = ctx.document.body.tables.getFirst();
      table.load(['headerRowCount', 'values']);
      await ctx.sync();
      expect(table.headerRowCount).toBe(0);
      expect(table.values).toEqual([
        ['North', 'Noon'],
        ['West', 'Dusk'],
      ]);
    });
  } finally {
    runtime.dispose();
  }
});

test('a cell without a preferred width uses its covered grid columns', async () => {
  const skip = `<w:tr><w:trPr><w:gridBefore w:val="1"/></w:trPr>${north}</w:tr>`;
  const span =
    '<w:tr><w:customXml w:element="Gate"><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr>' +
    p('Lake') +
    '</w:tc></w:customXml></w:tr>';
  const runtime = await DocxEditor.createServer(schedule(skip + span));
  try {
    await runtime.run(async (ctx) => {
      const table = ctx.document.body.tables.getFirst();
      const second = table.getCell(0, 0);
      const both = table.getCell(1, 0);
      second.load('columnWidth');
      both.load('columnWidth');
      await ctx.sync();
      expect(second.columnWidth).toBe(120);
      expect(both.columnWidth).toBe(180);
    });
  } finally {
    runtime.dispose();
  }
});

test('a custom XML cell cannot conceal another row during row deletion', async () => {
  const alternate =
    '<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" ' +
    'xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml">' +
    `<mc:Choice Requires="w14">${west}</mc:Choice><mc:Fallback>${west}</mc:Fallback></mc:AlternateContent>`;
  const runtime = await DocxEditor.createServer(schedule(hours + alternate));
  try {
    await expect(
      runtime.run(async (ctx) => {
        ctx.document.body.tables.getFirst().deleteRows(0, 1);
        await ctx.sync();
      })
    ).rejects.toMatchObject({ code: 'InvalidArgument' });
    await runtime.run(async (ctx) => {
      const first = ctx.document.body.tables.getFirst().getCell(0, 0);
      first.load('value');
      await ctx.sync();
      expect(first.value).toBe('North');
    });
  } finally {
    runtime.dispose();
  }
});
