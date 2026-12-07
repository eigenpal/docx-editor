# Hyphenation patterns

This package contains hyphenation patterns from the hyph-utf8 collection, converted to JavaScript modules for automatic hyphenation.

- Source: https://github.com/hyphenation/tex-hyphen, commit `5684c0f51c0b81133db2efbe60a408b4155a3ff5`
- Conversion: `scripts/hyphenation/generate-patterns.mjs` in the docx-editor repository. The conversion removes comments and TeX commands and keeps the patterns, the exception words, and the minimum letter counts unchanged.

Each language keeps the license of its source file. The terms below apply to the pattern data, also in a package that is otherwise under other terms.

Each module, and its chunk in `dist/`, starts with a comment that holds the copyright, the license notice, and for a changed file under the LaTeX Project Public License the change notice. The build keeps this comment.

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

## Swedish (`hyph-sv.tex`)

Copyright (C) 1994 Jan Michael Rynning

License: LaTeX Project Public License, version 1.2 or later. The license text is in `hyph-utf8/LPPL-1.3c.txt`.

## Icelandic (`hyph-is.tex`)

Copyright (C) 1988, 2004 Jörgen Pind

License: LaTeX Project Public License, version 1.2 or later. The license text is in `hyph-utf8/LPPL-1.3c.txt`.

### Changed files under the LPPL

The Swedish and Icelandic modules (`sv` and `is` in `src/layout/hyphenation/patterns/`, and their chunks in `dist/`) are changed copies of the files above, not the original files. The conversion removes comments and TeX commands and keeps the patterns, the exception words, and the minimum letter counts unchanged. The unchanged original files are in `hyph-utf8/hyph-sv.tex` and `hyph-utf8/hyph-is.tex` in this directory. You can also get them from the hyph-utf8 collection at https://github.com/hyphenation/tex-hyphen.
