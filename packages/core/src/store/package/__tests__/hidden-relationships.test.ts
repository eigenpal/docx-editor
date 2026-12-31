// A relationship that shared state holds and the document does not show keeps its ID and its file
// name (`CT_Relationship`, ECMA-376 Part 2 §6.5.3.4): a redo can show it again.
import { expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { reservedTargetCheck } from '../added-package-issues.ts';
import { freePackageRelationshipId, runWithTransactionActor } from '../actor-scoped-ids.ts';
import { readOoxmlPackage, type OoxmlPackage } from '../ooxml-package.ts';
import { allocateOwnerRelationshipId } from '../package-edit.ts';

const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const BODY = '/word/document.xml';

function open(): OoxmlPackage {
  const read = readOoxmlPackage(
    zipSync({
      '[Content_Types].xml': strToU8(
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
          `<Override PartName="${BODY}" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`
      ),
      '_rels/.rels': strToU8(
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          `<Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
      ),
      'word/document.xml': strToU8(
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p/></w:body></w:document>'
      ),
    })
  );
  if (!read.ok) throw new Error(read.reason);
  return read.package;
}

/** `pkg` with a hidden picture relationship. */
const hiding = (pkg: OoxmlPackage, id: string): OoxmlPackage => ({
  ...pkg,
  hiddenRelationships: [
    {
      ownerPart: BODY,
      id,
      type: `${R}/image`,
      rawTarget: 'media/image1.png',
      targetMode: 'Internal',
      order: 0,
    },
  ],
});

test.each([undefined, 'ann'])('new IDs avoid a hidden relationship, actor %s', (actor) => {
  const pkg = open();
  for (const allocate of [
    (at: OoxmlPackage) => freePackageRelationshipId(at),
    (at: OoxmlPackage) => allocateOwnerRelationshipId(at, BODY),
  ]) {
    runWithTransactionActor(actor, () => {
      const id = allocate(pkg);
      expect(allocate(hiding(pkg, id))).not.toBe(id);
    });
  }
});

test('the file of a hidden relationship keeps its name', () => {
  const pkg = open();
  expect(reservedTargetCheck(pkg)('/word/media/image1.png')).toBe(false);
  expect(reservedTargetCheck(hiding(pkg, 'rId9'))('/word/media/IMAGE1.png')).toBe(true);
});
