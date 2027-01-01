// w:ruby, CT_Ruby (ECMA-376 Part 1 §17.3.3.25). Supply run XML to check
// independent formatting of the guide and the base.
export function phoneticGuide({
  alignment = 'center',
  size = '12',
  raise = '24',
  baseSize = '24',
  base = '<w:r><w:t>willow</w:t></w:r>',
  guide = '<w:r><w:t>WIL-oh</w:t></w:r>',
}: {
  alignment?: string;
  size?: string;
  raise?: string;
  baseSize?: string;
  base?: string;
  guide?: string;
} = {}) {
  return (
    '<w:ruby><w:rubyPr>' +
    '<w:rubyAlign w:val="' +
    alignment +
    '"/><w:hps w:val="' +
    size +
    '"/>' +
    '<w:hpsRaise w:val="' +
    raise +
    '"/><w:hpsBaseText w:val="' +
    baseSize +
    '"/>' +
    '<w:lid w:val="en-US"/></w:rubyPr><w:rt>' +
    guide +
    '</w:rt>' +
    '<w:rubyBase>' +
    base +
    '</w:rubyBase></w:ruby>'
  );
}

export function guideParagraph(guide = phoneticGuide()) {
  return '<w:p><w:r><w:t>ab</w:t>' + guide + '<w:t>cd</w:t></w:r></w:p>';
}
