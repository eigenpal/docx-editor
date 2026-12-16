import {
  deferFonts,
  defineFontResolver,
  type MarkedFontResolver,
} from '@docx-editor.dev/core/editor';

/**
 * Read the catalog once without requesting a face. The picker can then list
 * each supported family while the files for the first page still download.
 * Defer the combined resolver so each origin knows what earlier origins cover.
 */
export function demoFonts(origins: MarkedFontResolver): MarkedFontResolver {
  const background = deferFonts(origins);
  let catalog: ReturnType<MarkedFontResolver>;
  return defineFontResolver(async (request) => {
    catalog ??= origins({ defaultFamily: '', families: [], faces: [] });
    const answer = await background(request);
    return { ...answer, supportedFamilies: (await catalog)?.supportedFamilies ?? [] };
  });
}
