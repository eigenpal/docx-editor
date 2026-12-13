import { expect, test } from 'bun:test';
import { existsSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { GUIDE, ROOT, json, read } from './common.mjs';

const guide = read(GUIDE);

test('the room guide includes the last pre-bridge release and distinguishes storage errors', () => {
  expect(guide).toContain('## Upgrade at a glance');
  const steps = guide.split('{/* collaboration-releases:end */}')[1];
  const row = steps.split('\n').find((line) => line.startsWith('| `docx-collaboration:1.5.5.1`'));
  expect(row).toContain('2.44.0');
  expect(row).toContain('#upgrade-rooms-to-format-1662');
  expect(guide).toContain('`room-store-conflict`');
  expect(guide).toContain('without a `room-upgrade-refused` event');
});

test('the agent index and both setup pages lead to the bridge check', () => {
  const description = guide.match(/^description: (.+)$/m)?.[1] ?? '';
  expect(description).toContain('COLLABORATION_FORMAT_VERSION');
  expect(description).toContain('bridge');
  for (const page of ['collaboration', 'pro/collaboration']) {
    expect(read(`docs/site/content/${page}.mdx`)).toContain(
      '/docs/2.x/pro/collaboration-versions#check-an-upgrade-before-deployment'
    );
  }
  expect(guide).toContain('## Check an upgrade before deployment');
  expect(guide).toContain(
    'https://raw.githubusercontent.com/eigenpal/docx-editor/main/docs/site/data/collaboration-releases.json'
  );
});

test('the guide distinguishes bridge support from room format and covers each recovery action', () => {
  expect(guide).toContain('typeof sdk.collaborationUpgradeActionOf');
  for (const [action, codes] of [
    ['wait', ['room-upgrade-pending', 'collaboration-server-outdated']],
    ['reload', ['collaboration-client-outdated']],
    ['null', ['collaboration-format-mismatch']],
  ] as const) {
    const line = guide.split('\n').find((text) => text.startsWith(`- For \`${action}\``));
    for (const code of codes) expect(line).toContain(code);
  }
});

test('pending migration notes keep the guide link from each batched decision', () => {
  // A format PR can edit notes for decisions already on its base. The final
  // promotion to main checks those decisions again, including their original links.
  for (const file of readdirSync(resolve(ROOT, '.collaboration/changes'))) {
    if (!file.endsWith('.json')) continue;
    const record = json(`.collaboration/changes/${file}`);
    if (record.impact !== 'migration-required') continue;
    const path = `.changeset/${record.changeset}.md`;
    if (!existsSync(resolve(ROOT, path))) continue; // Changesets consumes the note on release.
    const note = read(path);
    expect(note, path).toContain('Breaking collaboration upgrade');
    expect(note, path).toContain(`#${record.migration})`);
  }
});
