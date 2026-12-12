import { expect, test } from 'bun:test';
import { GUIDE, read } from './common.mjs';

const guide = read(GUIDE);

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
