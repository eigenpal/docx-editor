# Hyphenation patterns

The hyphenation module of this package (`@docx-editor.dev/pro/hyphenation`) contains hyphenation patterns from the hyph-utf8 collection, converted to data modules for automatic hyphenation.

The pattern data is third-party data. The EigenPal Pro License does not apply to it. Each language keeps the license of its source file, stated below. You can use, copy, change, and distribute the pattern data under those terms.

- Source: https://github.com/hyphenation/tex-hyphen, commit `5684c0f51c0b81133db2efbe60a408b4155a3ff5`
- Unchanged copies of the source files: https://github.com/eigenpal/docx-editor/tree/main/packages/pro/vendor/hyphenation
- Conversion: `scripts/hyphenation/generate-patterns.mjs` in the docx-editor repository. The conversion removes the comments and the TeX commands. It keeps the patterns, the exception words, and the minimum letter counts unchanged.

Each language ships once, as `dist/hyphenation/patterns/<language>.js`. Each of these files holds a legal comment with the copyright and the license text of its source file, and states that the EigenPal Pro License does not apply to it. The build adds no Pro license header to these files. Its data also holds the copyright and the license text.

## German, reformed spelling (`hyph-de-1996.tex`)

Copyright (c) 2013-2024
Stephan Hennig, Werner Lemberg, Günter Milde,
Sander van Geloven, Georg Pfeiffer, Gisbert W. Selke,
Tobias Wendorf, Keno Wehr

License: MIT

- Unchanged source: https://github.com/eigenpal/docx-editor/blob/main/packages/pro/vendor/hyphenation/hyph-de-1996.tex
- Upstream: https://github.com/hyphenation/tex-hyphen/blob/5684c0f51c0b81133db2efbe60a408b4155a3ff5/hyph-utf8/tex/generic/hyph-utf8/patterns/tex/hyph-de-1996.tex
- SHA-256: `374ad1ce3263f8a2791ec070ef9b516c532dae64456f3fb656e617e8ae53a9d3`

```text
Permission is hereby granted, free of charge, to any person
obtaining a copy of this software and associated documentation
files (the “Software”), to deal in the Software without
restriction, including without limitation the rights to use,
copy, modify, merge, publish, distribute, sublicense, and/or
sell copies of the Software, and to permit persons to whom the
Software is furnished to do so, subject to the following
conditions:

The above copyright notice and this permission notice shall be
included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED “AS IS”, WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES
OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
NONINFRINGEMENT.  IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT
HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR
OTHER DEALINGS IN THE SOFTWARE.
```

## Danish (`hyph-da.tex`)

Copyright (C) 1994 Frank Jensen

License: MIT (the file is available under MIT or LPPL 1.3 or later; MIT is used)

- Unchanged source: https://github.com/eigenpal/docx-editor/blob/main/packages/pro/vendor/hyphenation/hyph-da.tex
- Upstream: https://github.com/hyphenation/tex-hyphen/blob/5684c0f51c0b81133db2efbe60a408b4155a3ff5/hyph-utf8/tex/generic/hyph-utf8/patterns/tex/hyph-da.tex
- SHA-256: `23e0a50f0c20d632be06f973e700323463961eac737bb14f6c3787675a4f5575`

```text
Permission is hereby granted, free of charge, to any person
obtaining a copy of this software and associated documentation
files (the "Software"), to deal in the Software without
restriction, including without limitation the rights to use,
copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the
Software is furnished to do so, subject to the following
conditions:

The above copyright notice and this permission notice shall be
included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES
OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT
HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR
OTHER DEALINGS IN THE SOFTWARE.
```

## Norwegian, Bokmål and Nynorsk (`hyph-no.tex`)

Copyright (C) 2004, 2005 Rune Kleveland, Ole Michael Selberg

License: All-permissive (copying and distribution, with or without modification, provided the copyright notice and the notice are preserved)

- Unchanged source: https://github.com/eigenpal/docx-editor/blob/main/packages/pro/vendor/hyphenation/hyph-no.tex
- Upstream: https://github.com/hyphenation/tex-hyphen/blob/5684c0f51c0b81133db2efbe60a408b4155a3ff5/hyph-utf8/tex/generic/hyph-utf8/patterns/tex/hyph-no.tex
- SHA-256: `05a2ac5fbf88bdc78c580e5cb8a158e6aa760d13756604f9523aa99feec3ec65`

```text
Copying and distribution of this file, with or without modification,
is permitted in any medium without royalty provided the copyright
notice and this notice are preserved.
```
