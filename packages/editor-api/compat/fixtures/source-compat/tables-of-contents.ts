/**
 * Updating and removing the tables of contents of a document.
 *
 * NOTE: `load(...)` is deliberately absent, as in the other fixtures. Runtime tests cover explicit
 * load and sync; this fixture checks the selected shape.
 */
import { DocxEditor } from '../../docxeditor/declarations';

export async function updateTablesOfContents(): Promise<void> {
  await DocxEditor.run(async (context) => {
    const tables = context.document.tablesOfContents;
    await context.sync();

    for (const table of tables.items) table.updatePageNumbers();
    await context.sync();
  });
}

export async function removeFirstTableOfContents(): Promise<void> {
  await DocxEditor.run(async (context) => {
    const tables = context.document.tablesOfContents;
    await context.sync();

    const first = tables.items[0];
    if (!first) return;
    const range: DocxEditor.Range = first.range;
    void range;
    first.delete();
    await context.sync();
  });
}
