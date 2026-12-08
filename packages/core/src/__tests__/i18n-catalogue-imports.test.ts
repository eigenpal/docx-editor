import { expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const SRC = join(import.meta.dir, '..');
const LOCALE_VALUES = /\b(?:locales|ar|de|es|fr|he|hi|id|it|ja|pl|ptBR|ru|tr|zhCN)\b(?!\s*:)/;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

// Each catalogue the engine imports goes into every app bundle. The engine reads
// English strings and the generated TOC title table only.
test('engine sources import no translation catalogue other than English', () => {
  const offenders: string[] = [];
  for (const file of sources(SRC)) {
    const text = readFileSync(file, 'utf8');
    for (const match of text.matchAll(
      /import\s+(type\s+)?\{([^}]*)\}\s+from\s+'@docx-editor\.dev\/i18n(\/[^']*)?'/g
    )) {
      const [, typeOnly, names = '', subpath] = match;
      if (typeOnly) continue;
      const values = names
        .split(',')
        .map((name) => name.trim())
        .filter((name) => name && !name.startsWith('type '));
      if ((subpath && subpath !== '/en') || values.some((name) => LOCALE_VALUES.test(name))) {
        offenders.push(relative(SRC, file));
      }
    }
    if (/import\(\s*'@docx-editor\.dev\/i18n/.test(text)) offenders.push(relative(SRC, file));
  }
  expect(offenders).toEqual([]);
});
