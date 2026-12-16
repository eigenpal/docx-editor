/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { installHyphenationProvider } from '@docx-editor.dev/core/layout';

installHyphenationProvider({
  patternSetOf: (tag) => tag.split('-')[0],
  async load(language) {
    if (language === 'de') throw new Error('German patterns unavailable');
    return { points: () => [] };
  },
});

export default {};
