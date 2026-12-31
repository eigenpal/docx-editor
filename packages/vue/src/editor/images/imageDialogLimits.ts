import type { Editor, SelectedImageState } from '@docx-editor.dev/core/contracts/editor';

/** What the image dialog offers for a drawing that takes no crop. */
export interface ImageDialogLimits {
  /** The engine's reason for the missing crop, or null when the dialog shows its general hint. */
  readonly contentReason: string | null;
  readonly canResetSize: boolean;
}

/**
 * Asks the engine what `image` takes. A picture that stands in for other content refuses a crop
 * with a reason, but it still takes its natural size. A drawing without an image is not asked.
 */
export function imageDialogLimits(
  editor: Editor | null,
  image: SelectedImageState | null
): ImageDialogLimits {
  if (!editor || !image?.intrinsic || !image.canResize)
    return { contentReason: null, canResetSize: false };
  if (image.canCrop) return { contentReason: null, canResetSize: true };
  const check = editor.can({ type: 'setImageProperties', crop: image.crop });
  const contentReason = !check.ok && check.code === 'unsupported' ? check.reason : null;
  return {
    contentReason,
    canResetSize:
      contentReason !== null &&
      editor.can({ type: 'setImageProperties', resetToNaturalSize: true }).ok,
  };
}
