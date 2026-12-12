// A VML shape (`v:shape`, ECMA-376 Part 4 §19.1.2.19) whose path is one move and one line is a
// line when its `coordsize` is zero on one axis, also when its style gives that axis a small
// extent. The line may be relative (`r`) to the move, and an omitted value is zero.

import { describe, expect, test } from 'bun:test';
import { projectDrawingsInPart } from '../package/drawing-projection.ts';
import { readOoxmlPart } from '../package/ooxml-tree.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const V = 'urn:schemas-microsoft-com:vml';
const W10 = 'urn:schemas-microsoft-com:office:word';

function projections(shapeAttributes: string, style = 'width:300pt;height:.1pt') {
  const xml =
    `<w:document xmlns:w="${W}" xmlns:v="${V}" xmlns:w10="${W10}"><w:body><w:p><w:r><w:pict>` +
    `<v:shape id="s1" style="position:absolute;margin-left:100pt;margin-top:16pt;${style};` +
    `mso-position-horizontal-relative:page" ${shapeAttributes} filled="f" strokeweight=".48pt">` +
    '<v:path arrowok="t"/><w10:wrap type="topAndBottom" anchorx="page"/></v:shape>' +
    '</w:pict></w:r></w:p></w:body></w:document>';
  const read = readOoxmlPart(xml, {
    name: '/word/document.xml',
    contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
  });
  if (!read.ok) throw new Error(read.reason);
  return projectDrawingsInPart(read.part);
}

describe('a VML path of one move and one line on a flat coordinate space', () => {
  test('projects as a wrapping line, relative or absolute', () => {
    for (const path of ['m3744,323r6960,e', 'm3744,323l10704,323e', 'm 3744 323 r 6960 0 e']) {
      const [projection] = projections(`coordorigin="3744,323" coordsize="6960,0" path="${path}"`);
      expect(projection?.kind).toBe('anchored');
      expect(projection?.wrap).toBe('topAndBottom');
    }
  });

  test('a path with more segments stays a path shape, and a box with extent is no line', () => {
    const [path] = projections('coordorigin="0,0" coordsize="100,0" path="m0,0l50,0l100,0e"');
    expect(path?.kind).toBe('anchored');
    expect(
      projections('coordorigin="0,0" coordsize="100,100" path="m0,0r100,e"').filter(
        (projection) => projection.kind === 'anchored'
      )
    ).toHaveLength(0);
  });
});
