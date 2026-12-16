import { expect, test } from 'bun:test';
import { existsSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { GUIDE, ROOT, json, read } from './common.mjs';

const guide = read(GUIDE);

test('the room guide includes the last pre-bridge release and distinguishes storage errors', () => {
  expect(guide).toContain('## Upgrade at a glance');
  const steps = guide.split('{/* collaboration-releases:end */}')[1];
  const row = steps.split('\n').find((line) => line.startsWith('| `docx-collaboration:1.5.5.1`'));
  for (const version of ['2.44.0', '2.45.0', '2.45.1']) expect(row).toContain(version);
  expect(row).toContain('#upgrade-rooms-to-format-1662');
  expect(guide).toContain('`room-store-conflict`');
  for (const page of [
    GUIDE,
    'docs/site/content/pro/collaboration-server.mdx',
    'docs/site/content/recipes/collaboration-storage.mdx',
  ]) {
    const text = read(page);
    expect(text).toContain('`backup-failed`');
    expect(text).toContain('`not-configured`');
    expect(text).toContain('`room-upgrade-refused`');
  }
});

test('the server guide and storage recipe explain the bridge drain limits', () => {
  for (const page of [
    'docs/site/content/pro/collaboration-server.mdx',
    'docs/site/content/recipes/collaboration-storage.mdx',
  ]) {
    const text = read(page);
    expect(text).toContain('`unsupported`');
    expect(text).toContain('The `2.45.x` bridge');
    expect(text).toContain('Automatic shutdown continues after a timeout');
  }
});

test('both collaboration entry pages lead with the recommended migration setup', () => {
  for (const page of ['collaboration', 'pro/collaboration']) {
    const [metadata, content] = read(`docs/site/content/${page}.mdx`).split(/\r?\n---\r?\n/, 2);
    expect(metadata, page).toContain('Hocuspocus');
    const callout = content.trimStart().match(/^<Callout\b[^>]*>([\s\S]*?)<\/Callout>/)?.[1] ?? '';
    expect(callout, page).toContain(
      '](/docs/2.x/pro/collaboration-server#upgrade-with-the-bridge)'
    );
    expect(callout, page).toContain('](/docs/2.x/recipes/collaboration-storage)');
    expect(callout, page).toContain(
      '](/docs/2.x/pro/collaboration-versions#check-an-upgrade-before-deployment)'
    );
  }
  expect(read('docs/site/content/pro/collaboration-server.mdx')).toContain(
    '### Upgrade with the bridge'
  );
});

test('the agent index and version guide lead to the bridge check', () => {
  const description = guide.match(/^description: (.+)$/m)?.[1] ?? '';
  expect(description).toContain('COLLABORATION_FORMAT_VERSION');
  expect(description).toContain('bridge');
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
