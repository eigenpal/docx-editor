import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import JSZip from 'jszip';
import { XMLValidator } from 'fast-xml-parser';
import { readOoxmlPackage } from '@docx-editor.dev/core/store';

interface Row {
  id: string;
  group: string;
  code: string;
  variant: string;
}

test('the field QA documents contain all 1,200 indexed cases and only internal parts', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'field-qa-'));
  try {
    execFileSync(process.execPath, [resolve(import.meta.dir, '../create-field-qa.mjs'), dir]);
    const readIndex = async (name: string): Promise<Row[]> =>
      JSON.parse(await readFile(join(dir, name + '.json'), 'utf8'));
    const cases = await readIndex('cases');
    const stories = await readIndex('stories');
    const links = await readIndex('navigation');
    const computations = await readIndex('computations');
    const tables = await readIndex('tables');
    expect(tables).toHaveLength(60);
    expect(computations.length).toBe(240);
    expect([cases.length, stories.length, links.length]).toEqual([864, 24, 12]);
    expect(
      new Set([...cases, ...stories, ...links, ...computations, ...tables].map((row) => row.id))
        .size
    ).toBe(1200);
    const pictures = cases.filter((row) => row.group === 'dates' && row.code.includes('\\@'));
    expect(pictures).toHaveLength(30);
    expect(pictures.some((row) => row.code === 'DATE \\@ "yyyy-MM-dd"')).toBe(true);
    const groups = new Set(cases.map((row) => row.group));
    expect(groups.size).toBe(12);
    const docs = (await readdir(dir)).filter((name) => name.endsWith('.docx'));
    expect(docs).toHaveLength(17);
    const readDocument = async (name: string, rows: Row[], input?: Uint8Array) => {
      const bytes = input ?? (await readFile(join(dir, 'fields-' + name + '.docx')));
      expect(readOoxmlPackage(bytes).ok, name).toBe(true);
      const zip = await JSZip.loadAsync(bytes);
      let text = '';
      for (const part of Object.values(zip.files)) {
        if (part.dir) continue;
        const content = await part.async('string');
        expect(XMLValidator.validate(content), part.name).toBe(true);
        expect(content).not.toContain('TargetMode="External"');
        text += content;
      }
      if (name === 'computed') {
        expect(Array.from(text.matchAll(/>(C\d{3})   <\/w:t>/g), (m) => m[1])).toEqual(
          rows.map((row) => row.id)
        );
        expect(text.match(/w:fldLock="true"/g)).toHaveLength(12);
        expect(text.match(/<w:pageBreakBefore\/>/g)).toHaveLength(19);
        return text;
      }
      const labels = Array.from(
        text.matchAll(/>([SL]\d{2}|T?\d{3})   ([^<]+?)   →   </g),
        (match) => [
          match[1],
          match[2]!.replaceAll('&quot;', '"').replaceAll('&lt;', '<').replaceAll('&amp;', '&'),
        ]
      );
      expect(labels.sort(), name).toEqual(rows.map(({ id, code }) => [id, code]).sort());
      // XML syntax alone does not catch property order or missing table properties.
      expect(text, name).not.toMatch(/<w:spacing[^>]*\/><w:(?:pageBreakBefore|shd)\b/);
      expect(text, name).not.toContain('<w:shd w:fill=');
      expect(text, name).not.toContain('<w:tbl><w:tblGrid>');
      return text;
    };
    const cells = await readDocument('tables', tables);
    expect(cells.match(/<w:tr>/g)).toHaveLength(60);
    expect(cells.match(/w:fldLock="true"/g)).toHaveLength(2);
    await readDocument('computed', computations);
    const combined = await readDocument('all', cases);
    expect(combined.match(/<w:tbl><w:tblPr\/><w:tblGrid>/g)).toHaveLength(144);
    expect(combined.match(/<w:shd w:val="clear"/g)).toHaveLength(144);
    expect(combined.match(/<w:pageBreakBefore\/><w:spacing/g)).toHaveLength(78);
    expect(combined.match(/<w:ffData>/g)).toHaveLength(72);
    expect(combined.match(/w:fldLock="true"/g)).toHaveLength(156);
    for (const group of groups) {
      const rows = cases.filter((row) => row.group === group);
      expect(rows).toHaveLength(72);
      expect(new Set(rows.map((row) => row.variant)).size).toBe(6);
      await readDocument(group, rows);
    }
    const other = await readDocument('stories', stories);
    for (const marker of [
      '<w:txbxContent>',
      '<w:footnoteReference ',
      '<w:ftr ',
      '<w:updateFields ',
    ])
      expect(other).toContain(marker);
    const navigation = await readDocument('navigation', links);
    expect(navigation).toContain('w:name="LightHouse"');
    const sheets = await JSZip.loadAsync(await readFile(join(dir, 'sheets.zip')));
    expect(Object.keys(sheets.files)).toHaveLength(72);
    for (let i = 0; i < cases.length; i += 12) {
      const rows = cases.slice(i, i + 12);
      const file = `${rows[0]!.id}-${rows[11]!.id}-${rows[0]!.group}.docx`;
      const bytes = await sheets.file(file)!.async('uint8array');
      const text = await readDocument(file, rows, bytes);
      if (rows[0]!.group === 'forward') {
        const target = rows[0]!.code.split(' ')[1];
        expect(text).toContain(`w:name="${target}"`);
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
