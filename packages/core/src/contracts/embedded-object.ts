// The embedded object vocabulary of the editor contract: the reads, the selected object, and
// the replace command. DOM-free.
//
// An embedded object is a `w:object` (`CT_Object`, ECMA-376 Part 1, 17.3.3.19) or a `w:pict`
// with an `o:OLEObject` (`CT_OLEObject`, Part 4, 19.2.2.20): a preview picture, and a data part
// that another application reads (Part 1, 15.2.10). The editor shows the preview and never runs
// the data. It reads the data bytes only to hand them to the host.

import type { SupportedImageMime } from '../store/package/image-resources.ts';
import type { EmbeddedObjectForm } from '../store/package/embedded-object.ts';
import type { EditorCommand } from './editor.ts';

export type { EmbeddedObjectForm };

/** The story that holds an embedded object. @public */
export type EmbeddedObjectStory = 'body' | 'header' | 'footer' | 'footnote' | 'endnote';

/**
 * Why an embedded object cannot be replaced now: `linked` for a linked object, whose data is an
 * external target that the editor never reads or rewrites; `locked` for a view-only or protected
 * document or a content control that locks its content or binds it to data (the command then
 * refuses with code `locked` or `bound`); and `unsupported` for every other refusal, such as markup without one preview picture and one data relationship, an object
 * inside a tracked deletion, or, in suggesting mode, an object with no position of its own.
 * @public
 */
export type EmbeddedObjectReplaceRefusal = 'linked' | 'locked' | 'unsupported';

/**
 * The cause behind an {@link EmbeddedObjectReplaceRefusal}, for a host that explains or
 * routes it without matching the reason sentence:
 *
 * - `viewing`: the document is open for viewing.
 * - `locked`: document protection or a content control that locks its content.
 * - `bound`: a content control bound to data (`w:dataBinding`), whose content the data owns.
 * - `linked`: a linked object.
 * - `no-parts`: the markup has no single preview picture and data relationship.
 * - `tracked-deletion`: the object is inside a tracked deletion.
 * - `move-source`: the object is the source of a tracked move.
 * - `move-destination`: suggesting mode, the object is the destination of a tracked move.
 * - `picture-control`: suggesting mode, inside a picture content control.
 * - `field-result`: suggesting mode, inside a field result.
 * - `no-position`: suggesting mode, no position of its own in the text.
 * - `crowded`: suggesting mode, a paragraph with more than 128 pictures and objects.
 * - `unresolved-part`: suggesting mode, the markup names an external or missing part.
 * - `too-large`: the markup is too large or too deeply nested to rewrite.
 * - `owner-unsupported`: the part that holds the object cannot take a new data part.
 * - `other`: any other cause; read the command's reason.
 * @public
 */
export type EmbeddedObjectReplaceDetail =
  | 'viewing'
  | 'locked'
  | 'bound'
  | 'linked'
  | 'no-parts'
  | 'tracked-deletion'
  | 'move-source'
  | 'move-destination'
  | 'picture-control'
  | 'field-result'
  | 'no-position'
  | 'crowded'
  | 'unresolved-part'
  | 'too-large'
  | 'owner-unsupported'
  | 'other';

/** The size and content type of one part of an embedded object. @public */
export interface EmbeddedObjectPartInfo {
  /**
   * The part's content type in lowercase, reduced to a safe token; `application/octet-stream`
   * otherwise. Content types are case-insensitive, so compare them in lowercase.
   */
  readonly mime: string;
  /** The part's size in bytes. */
  readonly size: number;
}

/**
 * One embedded object, as the `embeddedObjects` query lists it and the snapshot reports the
 * selected one. Sizes are in points. Every string comes from the file: treat it as untrusted.
 *
 * @public
 */
export interface EmbeddedObjectInfo {
  /** The node id of the object's `w:object`, `w:pict`, or run-level `mc:AlternateContent`. */
  readonly drawingNodeId: string;
  /** The story that holds the object: the body, a header or footer, or a note. */
  readonly story: EmbeddedObjectStory;
  /** `vml` for a VML preview shape, `drawingml` for a `w:drawing` preview. */
  readonly form: EmbeddedObjectForm;
  /** The application that owns the data (`ProgID`), or null when the file names none. */
  readonly progId: string | null;
  /** `embed` for data inside the file, `link` for an external target (`Type`, or an external relationship). */
  readonly type: 'embed' | 'link';
  /** Whether the preview shows the content or an icon; null when the file does not say. */
  readonly drawAspect: 'content' | 'icon' | null;
  /** The preview's title (`o:title`, or `wp:docPr/@title`), cut to 256 UTF-16 units. Empty when none. */
  readonly title: string;
  /**
   * The alternative text (`v:shape/@alt`, or `wp:docPr/@descr`), cut to 256 UTF-16 units.
   * Empty when none.
   */
  readonly description: string;
  /** The displayed width, or null when the markup states none that can be read. */
  readonly widthPoints: number | null;
  /** The displayed height, or null when the markup states none that can be read. */
  readonly heightPoints: number | null;
  /** The original width (`w:dxaOrig`), or null when the file omits it. */
  readonly originalWidthPoints: number | null;
  /** The original height (`w:dyaOrig`), or null when the file omits it. */
  readonly originalHeightPoints: number | null;
  /** The preview picture part, or null when it is missing. */
  readonly preview: EmbeddedObjectPartInfo | null;
  /** The data part, or null for a linked object or a missing part. */
  readonly data: EmbeddedObjectPartInfo | null;
  /**
   * The storage of the data: `compound` for an OLE compound file in an Embedded Object part
   * (Part 1, 15.2.10), `package` for a ZIP package in an Embedded Package part (Part 1,
   * 15.2.11). A replacement must have the same storage. Null for a linked object. When the
   * markup names no data relationship, `compound`: the storage that a replacement writes.
   */
  readonly dataStorage: 'compound' | 'package' | null;
  /**
   * The tracked change that holds the object, by weight: a deletion or a move source wins over
   * anything inside it, a move destination wins over an insertion inside it, and otherwise the
   * innermost change names it: `insert` (`w:ins`), `delete` (`w:del`),
   * `moveFrom` (`w:moveFrom`, the source of a tracked move), or `moveTo` (`w:moveTo`, its
   * destination), or null. A `delete` or `moveFrom` object cannot be replaced, and suggesting
   * mode cannot propose a replacement of a `moveTo` object.
   */
  readonly revision: 'insert' | 'delete' | 'moveFrom' | 'moveTo' | null;
  /**
   * Whether `replaceEmbeddedObject` can write this object in the current editing mode. It uses
   * the same gate as `canExecuteImageCommand`, so the two agree for valid arguments. The
   * arguments themselves, such as the data storage, can still be refused.
   */
  readonly replaceable: boolean;
  /** Why `replaceable` is false. Absent when it is true. */
  readonly reason?: EmbeddedObjectReplaceRefusal;
  /** The cause behind `reason`. Absent when `replaceable` is true. */
  readonly reasonDetail?: EmbeddedObjectReplaceDetail;
}

/** One part of an embedded object with its bytes: a copy, safe to keep. @public */
export interface EmbeddedObjectPartContent {
  /** The part's content type in lowercase, reduced to a safe `type/subtype` token. */
  readonly mime: string;
  /** A copy of the part's bytes. */
  readonly bytes: Uint8Array;
}

/**
 * One embedded object with the bytes of its parts, as the `embeddedObject` query reads it.
 *
 * @public
 */
export interface EmbeddedObjectContent extends Omit<EmbeddedObjectInfo, 'preview' | 'data'> {
  /** The preview picture part with its bytes, or null when it is missing. */
  readonly preview: EmbeddedObjectPartContent | null;
  /** The data part with its bytes, or null for a linked object or a missing part. */
  readonly data: EmbeddedObjectPartContent | null;
}

/** The embedded object reads. @public */
export interface EditorEmbeddedObjectQueries {
  /**
   * Every embedded object in the body, headers, footers, footnotes, and endnotes, in document
   * order by story. Linked objects are listed, with no data.
   */
  embeddedObjects: Record<never, never>;
  /**
   * One embedded object with its preview and data bytes: the one `drawingNodeId` names, or the
   * selected one. Null when there is none.
   */
  embeddedObject: { drawingNodeId?: string };
}

/** What each embedded object query returns. @public */
export interface EditorEmbeddedObjectQueryResults {
  /**
   * Every embedded object: the body first, then the other story parts (headers and footers that
   * a section references, and the note parts) in numeric order of their part names. Within a
   * part, the objects are in document order.
   */
  embeddedObjects: readonly EmbeddedObjectInfo[];
  /** The named or selected object with its part bytes, or null when there is none. */
  embeddedObject: EmbeddedObjectContent | null;
}

/** The embedded object commands. @public */
export interface EditorEmbeddedObjectCommands {
  /**
   * Replace the preview picture and the data of the selected embedded object, or of the one
   * `drawingNodeId` names, as one undo step. The object keeps its place. Run it with
   * `executeImageCommand`, which can bind it to a `historyGroup`; `exec` refuses it.
   *
   * `data` has the object's `dataStorage`, at most 64 MiB: an OLE compound file for
   * `compound`, a ZIP package for `package`. The size stays unless `widthPoints` and
   * `heightPoints` are both given. The original size (`w:dxaOrig`, `w:dyaOrig`) stays unless
   * `originalWidthPoints` and `originalHeightPoints` are both given. Each side is 0.05 to
   * 1584 points. The preview is a PNG, JPEG, GIF, BMP, or WebP picture; convert a vector
   * preview, such as EMF, to one of these first. `progId` replaces the owning application's
   * name; a `package` part keeps its content type, so keep an application that reads it. In suggesting mode the replacement is a tracked
   * deletion of the old object and insertion of the new one: accept keeps the new one, and
   * reject brings back the old one. Refuses with `unsupported` for a linked object and with
   * `invalidArgs` for an invalid preview picture or data. With `expectedPackageRevision`, a
   * document that changed since that revision refuses with `notFound` and the reason
   * `stale package revision`; read the object again before you retry.
   */
  replaceEmbeddedObject: {
    drawingNodeId?: string;
    preview: { data: Uint8Array; mime: SupportedImageMime };
    data: Uint8Array;
    progId?: string;
    widthPoints?: number;
    heightPoints?: number;
    originalWidthPoints?: number;
    originalHeightPoints?: number;
    expectedPackageRevision?: number;
  };
}

/** The commands that carry bytes and run through `executeImageCommand`. @public */
export type ImageByteCommand = Extract<
  EditorCommand,
  { type: 'insertImage' | 'replaceImage' | 'replaceEmbeddedObject' }
>;
