import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { emojiFontFiles, emojiFonts } from '../emoji.ts';
import { packagedFonts } from '../index.ts';
import { EMOJI_FACES } from '../emoji-catalog.ts';

const request = { defaultFamily: 'Unknown', families: ['Noto Emoji', 'Twemoji Mozilla'] };
const assets = new URL('../../test/emoji/', import.meta.url);

function transport() {
  const urls: string[] = [];
  const fetcher = (async (input: RequestInfo | URL) => {
    urls.push(String(input));
    const file = String(input).split('/').pop()!;
    return new Response(
      new Uint8Array(
        readFileSync(new URL(EMOJI_FACES.find((face) => face.key === file)?.file ?? file, assets))
      )
    );
  }) as typeof fetch;
  return { urls, fetcher };
}

test('the base package serves neither emoji file, even for an explicit family', async () => {
  const { urls, fetcher } = transport();
  expect((await packagedFonts({ fetcher })(request)).sources).toEqual([]);
  expect(urls).toEqual([]);
});

test('emoji requests use only pinned files and share verified bytes across editors', async () => {
  const { urls, fetcher } = transport();
  const resolve = emojiFonts({ fetcher });
  expect(resolve['docx-editor.dev/font-resolver']).toBe(true);
  await resolve({
    ...request,
    families: ['Arial', '../../Twemoji Mozilla', 'https://example.org/font.ttf'],
  });
  expect(urls).toEqual([]);
  const [result] = await Promise.all([resolve(request), emojiFonts({ fetcher })(request)]);
  expect(result.failures).toEqual([]);
  expect(result.sources.map((source) => source.request.family)).toEqual([
    'Twemoji Mozilla',
    'Noto Emoji',
  ]);
  const root = `https://cdn.jsdelivr.net/gh/eigenpal/docx-editor@496e8d51926cb053bd84138f4946386ba5a152a8/packages/fonts/assets/`;
  expect(urls).toEqual([root + 'TwemojiMozilla.ttf', root + 'NotoEmoji-Regular.ttf']);
  const records = JSON.parse(readFileSync(new URL('sources.json', assets), 'utf8'));
  for (const source of result.sources) {
    expect(source.hash).toBe('sha256:' + records[source.id.slice('emoji:'.length)].installedSha256);
  }
});

test('a local source respects family filters and previously resolved faces', async () => {
  const { urls, fetcher } = transport();
  const resolve = emojiFonts({ fetcher, source: '/emoji/', families: ['Twemoji Mozilla'] });
  await resolve({
    ...request,
    resolvedFaces: [{ family: 'twemoji mozilla', weight: 400, style: 'normal' }],
  });
  expect(urls).toEqual([]);
  await resolve(request);
  expect(urls).toEqual(['/emoji/' + EMOJI_FACES[0]!.key]);
});

test('damaged files fail independently and cancellation stops requests', async () => {
  const { fetcher, urls } = transport();
  const resolve = emojiFonts({
    fetcher: (async (input: RequestInfo | URL) =>
      String(input).endsWith('TwemojiMozilla.ttf')
        ? new Response(new Uint8Array(1486044))
        : fetcher(input)) as typeof fetch,
  });
  await expect(
    resolve({ ...request, signal: AbortSignal.abort(new Error('closed')) })
  ).rejects.toThrow('closed');
  expect(urls).toEqual([]);
  const result = await resolve(request);
  expect(result.failures[0]?.code).toBe('hashMismatch');
  expect(result.sources.map((source) => source.request.family)).toEqual(['Noto Emoji']);
});

test('emojiFontFiles lists the pinned emoji catalog keys and filters by family', () => {
  const all = emojiFontFiles();
  expect(all.map((file) => file.family)).toEqual(['Twemoji Mozilla', 'Noto Emoji']);
  expect(all.map((file) => file.key)).toEqual(EMOJI_FACES.map((face) => face.key));
  const onlyTwemoji = emojiFontFiles({ families: ['Twemoji Mozilla'] });
  expect(onlyTwemoji.map((file) => file.family)).toEqual(['Twemoji Mozilla']);
  expect(onlyTwemoji[0]?.key).toBe(EMOJI_FACES[0]!.key);
});
