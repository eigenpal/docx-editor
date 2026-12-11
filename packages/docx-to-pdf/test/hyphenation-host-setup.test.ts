/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { afterAll, expect, test } from 'bun:test';
import {
  hyphenationProviderInstalled,
  installHyphenationProvider,
  type HyphenationProvider,
} from '@docx-editor.dev/core/layout';
import { openExportSession } from '../src/open-session.ts';
import { docx } from './fixture.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const SETTINGS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings';

const TEXT = 'Sjukförsäkringsavgift '.repeat(40);

afterAll(() => installHyphenationProvider(null));

// A host that installs its own hyphenation setup keeps it: an export session does not replace it
// and installs none of its own: the host chooses the patterns.
test('an export session keeps a hyphenation provider that the host installed', async () => {
  const loads: string[] = [];
  const host: HyphenationProvider = {
    patternSetOf: (tag) => (tag.toLowerCase().startsWith('sv') ? 'sv' : undefined),
    load: async (set) => {
      loads.push(set);
      return { points: () => [] };
    },
  };
  installHyphenationProvider(host);
  const opened = await openExportSession(
    docx(`<w:p><w:r><w:rPr><w:lang w:val="sv-SE"/></w:rPr><w:t>${TEXT}</w:t></w:r></w:p>`, {
      'word/_rels/document.xml.rels': `<Relationships xmlns="${REL}"><Relationship Id="rS" Type="${SETTINGS}" Target="settings.xml"/></Relationships>`,
      'word/settings.xml': `<w:settings xmlns:w="${W}"><w:autoHyphenation/></w:settings>`,
    }),
    { useSystemFonts: false }
  );
  if (!opened.ok) throw new Error(opened.reason);
  try {
    await opened.session.layout();
  } finally {
    opened.session.dispose();
  }
  expect(loads).toEqual(['sv']);
});

// Without a host setup, the session installs none, so the words stay whole.
test('an export session installs no hyphenation provider of its own', async () => {
  installHyphenationProvider(null);
  const opened = await openExportSession(
    docx(`<w:p><w:r><w:rPr><w:lang w:val="de-DE"/></w:rPr><w:t>${TEXT}</w:t></w:r></w:p>`, {
      'word/_rels/document.xml.rels': `<Relationships xmlns="${REL}"><Relationship Id="rS" Type="${SETTINGS}" Target="settings.xml"/></Relationships>`,
      'word/settings.xml': `<w:settings xmlns:w="${W}"><w:autoHyphenation/></w:settings>`,
    }),
    { useSystemFonts: false }
  );
  if (!opened.ok) throw new Error(opened.reason);
  try {
    await opened.session.layout();
    expect(hyphenationProviderInstalled()).toBe(false);
  } finally {
    opened.session.dispose();
  }
});
