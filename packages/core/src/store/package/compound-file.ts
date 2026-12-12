// Compound file detection at the package trust boundary.
//
// A legacy binary `.doc` and a password-protected `.docx` are both compound files ([MS-CFB]),
// not ZIP packages. Without this check they fail to unzip and read as damaged archives. This
// file tells the two apart with a bounded scan for one directory entry name. It never reads a
// stream, and every loop has a fixed bound, so a crafted header cannot steer the work.

/** The compound file header signature ([MS-CFB] 2.2). */
const SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1] as const;

/** The header takes the first 512 bytes. Directory sectors follow it. */
const HEADER_BYTES = 512;
/** A directory entry is 128 bytes. Sectors are 512 or 4096 bytes, so entries are 128-aligned. */
const DIRECTORY_ENTRY_BYTES = 128;
/** The name length field of a directory entry, in bytes and including the terminating NUL. */
const NAME_LENGTH_OFFSET = 0x40;
/** The object type field of a directory entry. 2 is a stream. */
const OBJECT_TYPE_OFFSET = 0x42;
const STREAM_OBJECT = 2;
/**
 * The most directory entries the scan reads: 4 MiB of entries. A real encrypted package names
 * its streams in its first few sectors; a larger file is not scanned further.
 */
const MAX_SCANNED_ENTRIES = 32_768;

/**
 * The stream that an encrypted OOXML package keeps its encrypted ZIP in ([MS-OFFCRYPTO] 2.3.4.4).
 * Its directory name is UTF-16LE.
 */
const ENCRYPTED_PACKAGE = 'EncryptedPackage';

/** What a compound file holds, as far as an open failure needs to say. */
export type CompoundFileKind = 'encrypted-package' | 'legacy-binary';

/** Whether `bytes` start with the compound file signature. */
export function hasCompoundFileSignature(bytes: Uint8Array): boolean {
  if (bytes.byteLength < SIGNATURE.length) return false;
  for (let i = 0; i < SIGNATURE.length; i++) if (bytes[i] !== SIGNATURE[i]) return false;
  return true;
}

function isStreamNamed(bytes: Uint8Array, entry: number, name: string): boolean {
  const nameBytes = (name.length + 1) * 2;
  if (bytes[entry + NAME_LENGTH_OFFSET] !== (nameBytes & 0xff)) return false;
  if (bytes[entry + NAME_LENGTH_OFFSET + 1] !== nameBytes >> 8) return false;
  if (bytes[entry + OBJECT_TYPE_OFFSET] !== STREAM_OBJECT) return false;
  for (let i = 0; i < name.length; i++) {
    if (bytes[entry + i * 2] !== name.charCodeAt(i) || bytes[entry + i * 2 + 1] !== 0) return false;
  }
  return true;
}

const u32 = (bytes: Uint8Array, at: number): number =>
  (bytes[at]! | (bytes[at + 1]! << 8) | (bytes[at + 2]! << 16) | (bytes[at + 3]! << 24)) >>> 0;

/** Sector ids at or above this value are markers, such as end of chain ([MS-CFB] 2.1). */
const MAX_REGULAR_SECTOR = 0xfffffffa;
/** The FAT sector ids the header itself holds ([MS-CFB] 2.2, DIFAT). */
const HEADER_DIFAT_OFFSET = 0x4c;
const HEADER_DIFAT_COUNT = 109;
/** The most directory sectors the chain walk reads. */
const MAX_DIRECTORY_SECTORS = 256;

/**
 * Whether the directory chain that the header names holds an `EncryptedPackage` stream. The walk
 * reads the FAT only through the 109 sector ids in the header, follows at most
 * {@link MAX_DIRECTORY_SECTORS} sectors, and stops at the first id that is out of range. A
 * crafted chain therefore costs a fixed amount of work.
 */
function directoryChainHasStream(bytes: Uint8Array, name: string): boolean {
  if (bytes.byteLength < HEADER_BYTES) return false;
  const shift = bytes[0x1e]! | (bytes[0x1f]! << 8);
  if (shift !== 9 && shift !== 12) return false;
  const sectorSize = 1 << shift;
  const idsPerFatSector = sectorSize / 4;
  const sectorStart = (id: number): number => (id + 1) * sectorSize;
  const nextSector = (id: number): number => {
    const fatIndex = Math.floor(id / idsPerFatSector);
    if (fatIndex >= HEADER_DIFAT_COUNT) return MAX_REGULAR_SECTOR;
    const fatSector = u32(bytes, HEADER_DIFAT_OFFSET + fatIndex * 4);
    if (fatSector >= MAX_REGULAR_SECTOR) return MAX_REGULAR_SECTOR;
    const at = sectorStart(fatSector) + (id % idsPerFatSector) * 4;
    return at + 4 > bytes.byteLength ? MAX_REGULAR_SECTOR : u32(bytes, at);
  };
  let sector = u32(bytes, 0x30);
  for (let step = 0; step < MAX_DIRECTORY_SECTORS && sector < MAX_REGULAR_SECTOR; step++) {
    const start = sectorStart(sector);
    if (start + sectorSize > bytes.byteLength) return false;
    for (let entry = start; entry < start + sectorSize; entry += DIRECTORY_ENTRY_BYTES) {
      if (isStreamNamed(bytes, entry, name)) return true;
    }
    sector = nextSector(sector);
  }
  return false;
}

/**
 * What a compound file holds, or `null` when `bytes` are not a compound file.
 *
 * `encrypted-package` is a password-protected OOXML package: it has an `EncryptedPackage`
 * stream. Any other compound file, such as a legacy binary `.doc`, is `legacy-binary`. The scan
 * first walks the directory chain that the header names. When that finds nothing, it reads each
 * 128-byte-aligned slot after the header, up to a fixed count, so a header with a wrong
 * directory location still reads. Both scans compare one name and have fixed bounds.
 */
export function compoundFileKind(bytes: Uint8Array): CompoundFileKind | null {
  if (!hasCompoundFileSignature(bytes)) return null;
  if (directoryChainHasStream(bytes, ENCRYPTED_PACKAGE)) return 'encrypted-package';
  const end = Math.min(
    bytes.byteLength - DIRECTORY_ENTRY_BYTES,
    HEADER_BYTES + MAX_SCANNED_ENTRIES * DIRECTORY_ENTRY_BYTES
  );
  for (let entry = HEADER_BYTES; entry <= end; entry += DIRECTORY_ENTRY_BYTES) {
    if (isStreamNamed(bytes, entry, ENCRYPTED_PACKAGE)) return 'encrypted-package';
  }
  return 'legacy-binary';
}
