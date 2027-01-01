/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/editor-api/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { DocxEditor } from '../../index.ts';
import { docx, p } from './support/docx.ts';

for (const location of ['Start', 'End'] as const) {
  for (const decision of ['acceptAll', 'rejectAll'] as const) {
    test(`row suggestions at ${location} survive save and ${decision}`, async () => {
      const runtime = await DocxEditor.createServer(docx(p('Anchor')), { author: 'Writer' });
      try {
        await runtime.run(async (c) => {
          const table = c.document.body.getRange('Start').insertTable(3, 2, 'Before', [
            ['Name', 'Date'],
            ['Original', '2026-09-01'],
            ['Keep', '2026-10-01'],
          ]);
          await c.sync();
          c.document.changeTrackingMode = 'TrackMineOnly';
          const addedRows = table.addRows(location, 2, [
            ['Added one', '2026-11-01'],
            ['Added two', '2026-12-01'],
          ]);
          await c.sync();
          expect(addedRows.items).toHaveLength(2);
          table.deleteRows(location === 'Start' ? 3 : 1, 1);
          await c.sync();
        });
        const bytes = await runtime.save();
        const xml = strFromU8(unzipSync(bytes)['word/document.xml']!);
        expect(xml).toMatch(/<w:trPr[^>]*>.*?<w:ins/s);
        expect(xml).toMatch(/<w:trPr[^>]*>.*?<w:del/s);
        const reopened = await DocxEditor.createServer(bytes);
        try {
          await reopened.run(async (c) => {
            c.document.body.revisions[decision]();
            await c.sync();
            const table = c.document.body.tables.getFirst();
            table.load('values');
            await c.sync();
            const original = [
              ['Name', 'Date'],
              ['Original', '2026-09-01'],
              ['Keep', '2026-10-01'],
            ];
            const added = [
              ['Added one', '2026-11-01'],
              ['Added two', '2026-12-01'],
            ];
            expect(table.values).toEqual(
              decision === 'rejectAll'
                ? original
                : location === 'Start'
                  ? [...added, original[0]!, original[2]!]
                  : [original[0]!, original[2]!, ...added]
            );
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

type Runtime = Awaited<ReturnType<typeof DocxEditor.createServer>>;
const documentXml = async (runtime: Runtime) =>
  strFromU8(unzipSync(await runtime.save())['word/document.xml']!);

/** A document with a table of these rows and `Anchor` after it, in a tracked session. */
async function withTrackedTable(
  values: string[][],
  check: (runtime: Runtime, original: string) => Promise<void>
) {
  const runtime = await DocxEditor.createServer(docx(p('Anchor')), { author: 'Writer' });
  try {
    await runtime.run(async (c) => {
      c.document.body
        .getRange('Start')
        .insertTable(values.length, values[0]!.length, 'Before', values);
      await c.sync();
      c.document.changeTrackingMode = 'TrackMineOnly';
      await c.sync();
    });
    await check(runtime, await documentXml(runtime));
  } finally {
    runtime.dispose();
  }
}

/** The document after a reviewer decides every suggestion in the saved file. */
async function decided(runtime: Runtime, decision: 'acceptAll' | 'rejectAll') {
  const reviewer = await DocxEditor.createServer(await runtime.save());
  try {
    await reviewer.run(async (c) => {
      c.document.body.revisions[decision]();
      await c.sync();
    });
    return await documentXml(reviewer);
  } finally {
    reviewer.dispose();
  }
}

test('unsupported tracked table mutations refuse without changing saved content', async () => {
  await withTrackedTable([['One'], ['Two']], async (runtime, before) => {
    for (const action of ['columns', 'style'] as const) {
      await expect(
        runtime.run(async (c) => {
          const table = c.document.body.tables.getFirst();
          if (action === 'columns') table.addColumns('End', 1);
          else table.headerRowCount = 1;
          await c.sync();
        })
      ).rejects.toMatchObject({ code: 'NotSupported' });
      expect(await documentXml(runtime)).toBe(before);
    }
  });
});

// A table goes when every row carries a deletion mark (`w:trPr/w:del`, ECMA-376 Part 1
// 17.13.5.12) and the deletion is accepted.
for (const action of ['delete', 'deleteRows over all rows', 'deleteRows, row by row'] as const) {
  test(`a tracked Table.${action} suggests the deletion of the table`, async () => {
    await withTrackedTable([['One'], ['Two']], async (runtime, before) => {
      await runtime.run(async (c) => {
        const table = c.document.body.tables.getFirst();
        if (action === 'delete') table.delete();
        else if (action === 'deleteRows over all rows') table.deleteRows(0, 2);
        else {
          table.deleteRows(0, 1);
          await c.sync();
          table.deleteRows(1, 1);
        }
        await c.sync();
      });
      const suggested = await documentXml(runtime);
      expect(suggested.match(/<w:trPr><w:del /g)).toHaveLength(2);
      const accepted = await decided(runtime, 'acceptAll');
      expect(accepted).not.toContain('<w:tbl>');
      expect(accepted).toContain('Anchor');
      const rejected = await decided(runtime, 'rejectAll');
      expect(rejected).not.toContain('<w:del ');
      expect(rejected.match(/<w:tr>/g)).toHaveLength(2);
      expect(rejected.match(/<w:t>[^<]*/g)).toEqual(before.match(/<w:t>[^<]*/g));

      // The table is already suggested for deletion, so a second deletion proposes nothing.
      await expect(
        runtime.run(async (c) => {
          c.document.body.tables.getFirst().delete();
          await c.sync();
        })
      ).rejects.toMatchObject({ code: 'NotImplemented' });
      expect(await documentXml(runtime)).toBe(suggested);
    });
  });
}

test('a tracked deletion refuses a table with a row inside a content control', async () => {
  const row = (text: string) => `<w:tr><w:tc>${p(text)}</w:tc></w:tr>`;
  const control = `<w:sdt><w:sdtPr/><w:sdtContent>${row('two')}</w:sdtContent></w:sdt>`;
  const body = `<w:tbl><w:tblPr/><w:tblGrid/>${row('one')}${control}</w:tbl>${p('Anchor')}`;
  const runtime = await DocxEditor.createServer(docx(body), { author: 'Writer' });
  try {
    const original = await documentXml(runtime);
    for (const action of ['delete', 'deleteRows'] as const)
      await expect(
        runtime.run(async (c) => {
          c.document.changeTrackingMode = 'TrackMineOnly';
          const table = c.document.body.tables.getFirst();
          if (action === 'delete') table.delete();
          else table.deleteRows(0, 1);
          await c.sync();
        })
      ).rejects.toMatchObject({ code: 'NotSupported' });
    expect(await documentXml(runtime)).toBe(original);
  } finally {
    runtime.dispose();
  }
});

for (const wrapper of ['customXml', 'sdt'] as const) {
  test(`track changes to a ${wrapper} row beside the author's proposed row`, async () => {
    const row = `<w:tr><w:tc>${p('Original')}</w:tc></w:tr>`;
    const existing =
      wrapper === 'customXml'
        ? `<w:customXml w:element="item">${row}</w:customXml>`
        : `<w:sdt><w:sdtPr/><w:sdtContent>${row}</w:sdtContent></w:sdt>`;
    const proposed =
      '<w:tr><w:trPr><w:ins w:id="7" w:author="Writer"/></w:trPr>' +
      `<w:tc>${p('Proposed')}</w:tc></w:tr>`;
    const body =
      '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid>' +
      `${existing}${proposed}</w:tbl>${p('Anchor')}`;
    const runtime = await DocxEditor.createServer(docx(body), { author: 'Writer' });
    try {
      await runtime.run(async (c) => {
        c.document.changeTrackingMode = 'TrackMineOnly';
        await c.sync();
      });
      const before = await documentXml(runtime);
      await expect(
        runtime.run(async (c) => {
          c.document.body.tables.getFirst().delete();
          await c.sync();
        })
      ).rejects.toMatchObject({ code: 'NotSupported' });
      expect(await documentXml(runtime)).toBe(before);
      await runtime.run(async (c) => {
        c.document.body.tables.getFirst().getCell(0, 0).value = 'Replacement';
        await c.sync();
      });
      const tracked = await documentXml(runtime);
      expect(tracked).toContain('<w:delText>Original</w:delText>');
      expect(tracked).toContain('<w:t>Replacement</w:t>');
      const text = (xml: string) => xml.match(/<w:t>[^<]*/g);
      expect(text(await decided(runtime, 'rejectAll'))).toEqual(['<w:t>Original', '<w:t>Anchor']);
      expect(text(await decided(runtime, 'acceptAll'))).toEqual([
        '<w:t>Replacement',
        '<w:t>Proposed',
        '<w:t>Anchor',
      ]);
    } finally {
      runtime.dispose();
    }
  });
}

test('a tracked deletion of rows that are partly suggested marks the rest', async () => {
  await withTrackedTable([['One'], ['Two'], ['Three']], async (runtime) => {
    await runtime.run(async (c) => {
      const table = c.document.body.tables.getFirst();
      table.deleteRows(0, 1);
      await c.sync();
      table.deleteRows(0, 2);
      await c.sync();
    });
    const accepted = await decided(runtime, 'acceptAll');
    expect(accepted.match(/<w:t>[^<]*/g)).toEqual(['<w:t>Three', '<w:t>Anchor']);
  });
});

test("a tracked deletion takes back the author's own suggested table and rows", async () => {
  await withTrackedTable([['One'], ['Two']], async (runtime, before) => {
    await runtime.run(async (c) => {
      const table = c.document.body.tables.getFirst();
      table.addRows('End', 1, [['Three']]);
      await c.sync();
      table.deleteRows(2, 1);
      await c.sync();
    });
    expect(await documentXml(runtime)).toBe(before);
    await runtime.run(async (c) => {
      c.document.body.getRange('End').insertTable(1, 1, 'After', [['Own']]);
      await c.sync();
      const tables = c.document.body.tables.load('items');
      await c.sync();
      tables.items[1]!.delete();
      await c.sync();
    });
    const after = await documentXml(runtime);
    expect(after.match(/<w:tbl>/g)).toHaveLength(1);
    expect(after).not.toContain('Own');
  });
});

// `w:tcPr/w:tcPrChange` keeps the former cell properties (ECMA-376 Part 1 17.13.5.36).
test('tracked cell shading and vertical alignment are one suggestion per batch', async () => {
  await withTrackedTable([['One', 'Two']], async (runtime, before) => {
    await runtime.run(async (c) => {
      const cell = c.document.body.tables.getFirst().getCell(0, 1);
      cell.shadingColor = '#FFEE00';
      cell.verticalAlignment = 'Center';
      await c.sync();
      cell.load('shadingColor,verticalAlignment');
      await c.sync();
      expect([cell.shadingColor, cell.verticalAlignment]).toEqual(['#FFEE00', 'Center']);
    });
    const suggested = await documentXml(runtime);
    expect(suggested.match(/<w:tcPrChange /g)).toHaveLength(2);
    expect(await decided(runtime, 'acceptAll')).toContain('w:fill="FFEE00"');
    const cellsOf = (xml: string) => xml.match(/<w:tcPr>.*?<\/w:tcPr>/gs);
    expect(cellsOf(await decided(runtime, 'rejectAll'))).toEqual(cellsOf(before));
  });
});

test('a tracked column width still refuses', async () => {
  await withTrackedTable([['One', 'Two']], async (runtime, before) => {
    await expect(
      runtime.run(async (c) => {
        c.document.body.tables.getFirst().getCell(0, 1).columnWidth = 90;
        await c.sync();
      })
    ).rejects.toMatchObject({ code: 'NotSupported' });
    expect(await documentXml(runtime)).toBe(before);
  });
});

test("a tracked row deletion goes on top of another author's suggested row", async () => {
  await withTrackedTable([['One'], ['Two']], async (first) => {
    await first.run(async (c) => {
      c.document.body.tables.getFirst().addRows('End', 1, [['Proposed']]);
      await c.sync();
    });
    const second = await DocxEditor.createServer(await first.save(), { author: 'Second writer' });
    try {
      await second.run(async (c) => {
        c.document.changeTrackingMode = 'TrackMineOnly';
        c.document.body.tables.getFirst().deleteRows(2, 1);
        await c.sync();
      });
      const both = await documentXml(second);
      expect(both).toMatch(
        /<w:trPr><w:ins [^>]*w:author="Writer"[^>]*\/><w:del [^>]*w:author="Second writer"[^>]*\/><\/w:trPr>/
      );
      for (const decision of ['acceptAll', 'rejectAll'] as const)
        expect((await decided(second, decision)).match(/<w:t>[^<]*/g)).toEqual([
          '<w:t>One',
          '<w:t>Two',
          '<w:t>Anchor',
        ]);
    } finally {
      second.dispose();
    }
  });
});

test("row deletion preserves another author's pending deletion", async () => {
  await withTrackedTable([['Header'], ['Original'], ['Keep']], async (first) => {
    await first.run(async (c) => {
      c.document.body.tables.getFirst().deleteRows(1, 1);
      await c.sync();
    });
    const second = await DocxEditor.createServer(await first.save(), { author: 'Second writer' });
    try {
      const before = await documentXml(second);
      await expect(
        second.run(async (c) => {
          c.document.changeTrackingMode = 'TrackMineOnly';
          c.document.body.tables.getFirst().deleteRows(1, 1);
          await c.sync();
        })
      ).rejects.toMatchObject({ code: 'NotImplemented' });
      expect(await documentXml(second)).toBe(before);
    } finally {
      second.dispose();
    }
  });
});
