/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// An options module for the pool tests that marks the thread that loaded it.
globalThis.__pdfPoolLazyProbeLoaded = true;
export default { useSystemFonts: false };
