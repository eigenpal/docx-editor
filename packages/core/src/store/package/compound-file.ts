// Compound file detection at the package trust boundary.
//
// A legacy binary `.doc` and a password-protected `.docx` are both compound files ([MS-CFB]),
// not ZIP packages. Without this check they fail to unzip and read as damaged archives. This
// file tells the two apart with a bounded scan for one directory entry name. It never follows
// a sector chain and never reads a stream, so a crafted header cannot steer the work.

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

/**
 * What a compound file holds, or `null` when `bytes` are not a compound file.
 *
 * `encrypted-package` is a password-protected OOXML package: it has an `EncryptedPackage`
 * stream. Any other compound file, such as a legacy binary `.doc`, is `legacy-binary`. The scan
 * reads each 128-byte-aligned directory entry slot after the header, up to a fixed count, and
 * compares one name. Its work is linear in the scanned bytes and bounded by the cap.
 */
export function compoundFileKind(bytes: Uint8Array): CompoundFileKind | null {
  if (!hasCompoundFileSignature(bytes)) return null;
  const end = Math.min(
    bytes.byteLength - DIRECTORY_ENTRY_BYTES,
    HEADER_BYTES + MAX_SCANNED_ENTRIES * DIRECTORY_ENTRY_BYTES
  );
  for (let entry = HEADER_BYTES; entry <= end; entry += DIRECTORY_ENTRY_BYTES) {
    if (isStreamNamed(bytes, entry, ENCRYPTED_PACKAGE)) return 'encrypted-package';
  }
  return 'legacy-binary';
}
