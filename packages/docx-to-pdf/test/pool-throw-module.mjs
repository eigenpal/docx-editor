/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// An options module for the pool tests whose default export throws an object without a
// prototype, which `String()` cannot convert.
export default () => {
  throw Object.create(null);
};
