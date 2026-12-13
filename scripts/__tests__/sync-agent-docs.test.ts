import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  expectedOutputs,
  parsePage,
  replaceSection,
  rewriteLinks,
  selectFramework,
} from '../sync-agent-docs.mjs';

const root = resolve(import.meta.dirname, '../..');

describe('agent docs sync', () => {
  test('rewrites recipe links for package copies and site links for READMEs', () => {
    const text =
      '[A](/docs/2.x/recipes/comment-on-found-text) [B](/docs/2.x/recipes) [C](/docs/2.x/react/hooks#x)';
    expect(rewriteLinks(text, 'package')).toBe(
      '[A](./comment-on-found-text.md) [B](./index.md) [C](https://www.docx-editor.dev/docs/2.x/react/hooks#x)'
    );
    expect(rewriteLinks(text, 'absolute')).toBe(
      '[A](https://www.docx-editor.dev/docs/2.x/recipes/comment-on-found-text) ' +
        '[B](https://www.docx-editor.dev/docs/2.x/recipes) ' +
        '[C](https://www.docx-editor.dev/docs/2.x/react/hooks#x)'
    );
    expect(rewriteLinks(text, 'site')).toBe(text);
  });

  test('replaces only the named section', () => {
    const text = '# T\n\n## Which\n\nold\n\n## Next\n\nkeep\n';
    expect(replaceSection(text, '## Which', 'new', 'x.md')).toBe(
      '# T\n\n## Which\n\nnew\n\n## Next\n\nkeep\n'
    );
    expect(() => replaceSection(text, '## Missing', 'new', 'x.md')).toThrow('x.md');
  });

  test('keeps one framework, or both under labels', () => {
    const text =
      'Intro\n\n<FrameworkTabs>\n<Framework value="react">\n\nR code\n\n</Framework>\n' +
      '<Framework value="vue">\n\nV code\n\n</Framework>\n</FrameworkTabs>\n\nAfter';
    expect(selectFramework(text, 'react')).toBe('Intro\n\nR code\n\nAfter');
    expect(selectFramework(text, 'vue')).toBe('Intro\n\nV code\n\nAfter');
    expect(selectFramework(text, 'both')).toBe(
      'Intro\n\n**React**\n\nR code\n\n**Vue**\n\nV code\n\nAfter'
    );
    expect(() => selectFramework('<Framework value="react">', 'react')).toThrow();
  });

  test('reads CRLF sources as LF', () => {
    expect(parsePage("---\r\ntitle: 'T'\r\n---\r\n\r\nBody\r\n", 'p.mdx')).toEqual({
      title: 'T',
      body: 'Body\n',
    });
  });

  test('reads the frontmatter title', () => {
    expect(parsePage("---\ntitle: 'It''s here'\n---\n\nBody\n", 'p.mdx')).toEqual({
      title: "It's here",
      body: 'Body\n',
    });
  });

  test('package copies keep generated tables and drop MDX comment markers', () => {
    const fonts = expectedOutputs().get('packages/core/docs/configure-fonts.md') ?? '';
    expect(fonts).toContain('| Calibri ');
    for (const content of expectedOutputs().values()) expect(content).not.toMatch(/^\{\/\*/m);
    // A JSX comment inside a code block stays.
    expect(expectedOutputs().get('packages/core/docs/comment-on-found-text.md')).toContain(
      '{/* lastRefusal updates on the next render'
    );
  });

  test('every committed copy matches the recipe sources', () => {
    for (const [file, content] of expectedOutputs()) {
      expect(readFileSync(join(root, file), 'utf8')).toBe(content);
    }
  });

  test('the site and offline SDK indexes lead to the room storage recipe', () => {
    const slug = 'collaboration-storage';
    const content = join(root, 'docs/site/content');
    for (const [dir, page] of [
      ['', 'recipes/' + slug],
      ['recipes', slug],
    ]) {
      const meta = JSON.parse(readFileSync(join(content, dir, 'meta.json'), 'utf8'));
      expect(meta.pages).toContain(page);
    }
    const source = readFileSync(join(content, 'recipes', slug + '.mdx'), 'utf8');
    const summary = source.match(/^description: (.+)$/m)?.[1] ?? '';
    for (const term of ['CollaborationRoomStorage', 'PostgreSQL', 'S3', 'bridge']) {
      expect(summary).toContain(term);
    }
    const outputs = expectedOutputs();
    for (const pkg of ['core', 'pro', 'react', 'vue', 'editor-api']) {
      const path = `packages/${pkg}/docs/`;
      expect(outputs.get(path + 'index.md')).toContain(`(./${slug}.md)`);
      const recipe = outputs.get(path + slug + '.md');
      expect(recipe).toContain('COLLABORATION_FORMAT_VERSION');
      expect(recipe).toContain('sdk.collaborationMigrationNeed(state)');
      expect(recipe).toContain('`later-format`');
      expect(recipe).toContain('examples/collaboration-hocuspocus#choose-room-storage');
      for (const setting of ['COLLAB_POSTGRES_URL', 'COLLAB_S3_BUCKET', 'COLLAB_S3_ENDPOINT'])
        expect(recipe).toContain(setting);
    }
  });
});
