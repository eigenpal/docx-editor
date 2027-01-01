import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { docx } from './replace-all-matches-fixture.ts';

/** Attach a settings part to a fixture that already has document relationships. */
export function addingSettings(bytes: Uint8Array, settings: string) {
  const files = unzipSync(bytes);
  const source = unzipSync(docx('<w:p/>', settings));
  for (const [part, end] of [
    ['[Content_Types].xml', '</Types>'],
    ['word/_rels/document.xml.rels', '</Relationships>'],
  ] as const) {
    const entry = strFromU8(source[part]!).match(/<[^<>]*settings\.xml[^<>]*\/>/)![0]!;
    files[part] = strToU8(strFromU8(files[part]!).replace(end, entry + end));
  }
  files['word/settings.xml'] = source['word/settings.xml']!;
  return zipSync(files);
}
