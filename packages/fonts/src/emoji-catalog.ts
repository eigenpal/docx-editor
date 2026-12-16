// Only this catalog supplies filenames. ECMA-376 Part 1 §17.3.2.26, w:rFonts (CT_Fonts),
// supplies family names. A document cannot supply a URL or change the expected digest.
const base =
  'https://cdn.jsdelivr.net/gh/eigenpal/docx-editor@496e8d51926cb053bd84138f4946386ba5a152a8/packages/fonts/assets/';
export const EMOJI_FACES = [
  {
    family: 'Twemoji Mozilla' as const,
    file: 'TwemojiMozilla.ttf',
    byteLength: 1486044,
    hash: 'sha256:18521d4dd37a2d2ff9dff5937b680e7f2c026d195dc405c8b722a54f1e6685ed',
  },
  {
    family: 'Noto Emoji' as const,
    file: 'NotoEmoji-Regular.ttf',
    byteLength: 886628,
    hash: 'sha256:8db3470f6990515b6c3303667c133d41c94a6465797ff27b88a07595378d5f07',
  },
].map((face) => ({
  ...face,
  url: base + face.file,
  key: face.hash.slice(7) + '.ttf',
  weight: 400 as const,
  style: 'normal' as const,
}));
