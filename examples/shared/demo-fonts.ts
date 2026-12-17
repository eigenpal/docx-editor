import {
  deferFonts,
  defineFontResolver,
  type MarkedFontResolver,
} from '@docx-editor.dev/core/editor';
import { initializeHarfBuzz } from '@docx-editor.dev/core/layout';

// Allow a short local download during preparation. A slow connection must not
// hold the demo behind the loading screen for the editor's full two-second wait.
const OPENING_FONT_BUDGET_MS = 200;

/**
 * Read the catalog once without downloading faces. Keep the origins together
 * so each one knows which faces the previous origins have already supplied.
 */
export function demoFonts(origins: MarkedFontResolver): MarkedFontResolver {
  const background = deferFonts(origins);
  let catalog: ReturnType<MarkedFontResolver>;
  return defineFontResolver(async (request) => {
    catalog ??= origins({ defaultFamily: '', families: [], faces: [] });
    const answer = await background(request);
    const supportedFamilies = (await catalog)?.supportedFamilies ?? [];
    // Before layout, the editor requests families without individual faces.
    // Install a prompt answer before painting w:rFonts (CT_Fonts, ECMA-376
    // Part 1 §17.3.2.26). Edits and subsequent pages still load in the background.
    if (!request.faces && answer && 'deferred' in answer && answer.deferred) {
      // Share the editor's initialization. A cached font cannot be used while
      // the shaper is still downloading. The editor reports any failure when
      // it installs the deferred answer.
      const ready = Promise.all([answer.deferred, initializeHarfBuzz()]).then(
        ([first]) => first,
        () => undefined
      );
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const first = await Promise.race([
          ready,
          new Promise<undefined>((resolve) => {
            timer = setTimeout(() => resolve(undefined), OPENING_FONT_BUDGET_MS);
          }),
        ]);
        if (first) return { ...first, supportedFamilies };
      } finally {
        clearTimeout(timer);
      }
    }
    return { ...answer, supportedFamilies };
  });
}
