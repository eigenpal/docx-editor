/**
 * Turning on document hyphenation and setting the language of inserted text.
 *
 * NOTE: `load(...)` is deliberately absent, as in the other fixtures. Runtime tests cover explicit
 * load and sync; this fixture checks the selected shape.
 */
import { DocxEditor } from '../../docxeditor/declarations';

export async function hyphenateGermanClause(): Promise<void> {
  await DocxEditor.run(async (context) => {
    const document = context.document;
    await context.sync();

    if (!document.autoHyphenation) document.autoHyphenation = true;
    document.hyphenateCaps = false;
    document.hyphenationZone = 18;
    document.consecutiveHyphensLimit = 2;
    const matches = document.body.search('Geheimhaltung');
    await context.sync();

    for (const range of matches.items) {
      const language: string = range.languageId;
      if (language !== 'German') range.languageId = 'German';
    }
    await context.sync();
  });
}
