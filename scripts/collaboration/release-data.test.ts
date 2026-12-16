import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { releaseData, table } from './catalog.mjs';
import { RELEASE_DATA, ROOT } from './common.mjs';

const release = (version: string, format: string) => ({ version, format });

describe('release data', () => {
  test('the release table sends changed formats to the migration choices', () => {
    const releases = [
      release('2.44.0', 'docx-collaboration:1.5.5.1'),
      release('2.45.0', 'docx-collaboration:1.5.5.1'),
      release('2.46.0', 'docx-collaboration:1.6.6.2'),
      release('2.47.0', 'docx-collaboration:1.6.7.2'),
    ];
    const rows = table({ releases }).split('\n');
    const row = (version: string) => rows.find((line) => line.startsWith('| ' + version));
    expect(row('2.45.0')).toContain('no room migration');
    for (const version of ['2.46.0', '2.47.0']) {
      expect(row(version)).toContain('[Plan migration](#upgrade-at-a-glance)');
      expect(row(version)).not.toContain('Export and reseed');
    }
  });

  test('marks each release whose format differs from the one before', () => {
    const data = JSON.parse(
      releaseData({
        releases: [
          release('2.18.0', 'docx-collaboration:1.3.1.1'),
          release('2.19.0', 'docx-collaboration:1.3.1.1'),
          release('2.28.0', 'docx-collaboration:1.4.2.1'),
        ],
      })
    );
    expect(data).toEqual({
      releases: [
        { version: '2.18.0', format: 'docx-collaboration:1.3.1.1', formatChanged: false },
        { version: '2.19.0', format: 'docx-collaboration:1.3.1.1', formatChanged: false },
        { version: '2.28.0', format: 'docx-collaboration:1.4.2.1', formatChanged: true },
      ],
    });
  });

  test('holds only the fields a deployment check reads', () => {
    const data = releaseData({
      releases: [{ ...release('2.18.0', 'f'), commit: 'abc', packages: { name: {} } }],
    });
    expect(data).not.toContain('commit');
    expect(data).not.toContain('packages');
  });

  test('the committed file is the data of the committed catalog', () => {
    expect(readFileSync(resolve(ROOT, RELEASE_DATA), 'utf8')).toBe(releaseData());
  });
});
