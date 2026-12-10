/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// An options module for the pool tests that stops its worker thread during a document that
// uses the font family "Pool Crash".
export default {
  useSystemFonts: false,
  onFontResolution(report) {
    if (report.requestedFamilies.includes('Pool Crash')) process.exit(5);
  },
};
