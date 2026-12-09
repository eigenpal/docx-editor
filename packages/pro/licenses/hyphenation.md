# Hyphenation patterns

The hyphenation module of this package (`@docx-editor.dev/pro/hyphenation`) contains hyphenation patterns from the hyph-utf8 collection, converted to JavaScript modules for automatic hyphenation.

The pattern data is third-party data. The EigenPal Pro License does not apply to it. Each language keeps the permissive license of its source file, stated below. You can use, copy, change, and distribute the pattern data under those terms.

- Source: https://github.com/hyphenation/tex-hyphen, commit `5684c0f51c0b81133db2efbe60a408b4155a3ff5`
- Conversion: `scripts/hyphenation/generate-patterns.mjs` in the docx-editor repository. The conversion removes comments and TeX commands and keeps the patterns, the exception words, and the minimum letter counts unchanged.

Each pattern chunk in `dist/` holds a comment with the copyright and the license notice of its language. The comment also states that the EigenPal Pro License does not apply to the chunk. The build keeps this comment and adds no Pro license header to these chunks.

## German, reformed spelling (`hyph-de-1996.tex`)

Copyright (c) 2013-2024 Stephan Hennig, Werner Lemberg, Günter Milde, Sander van Geloven, Georg Pfeiffer, Gisbert W. Selke, Tobias Wendorf, Keno Wehr

License: MIT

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

License: the file is available under the LaTeX Project Public License 1.3 or later, or under the MIT license. This package uses it under the MIT license.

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

```text
Copying and distribution of this file, with or without modification,
is permitted in any medium without royalty provided the copyright
notice and this notice are preserved.
```
