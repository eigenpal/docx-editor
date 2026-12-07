// Shape validation for table commands that arrive as untrusted JSON: every key, every
// enum value, every explicit occurrence target. Split out of `table-command-plan.ts`, which
// plans the edit once the shape is known to be sound.

import type {
  ColorValue,
  EditorCommand,
  TableColumnDividerResizeTarget,
  TableRightEdgeResizeTarget,
} from '@docx-editor.dev/core/contracts/editor';
import type {
  TableColumnOccurrenceTarget,
  TableRowOccurrenceTarget,
} from '../layout/table-interaction-targets.ts';
import { splitCellShapeRefusal } from './table-cell-structure-plan.ts';

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function ownKeysExactly(value: unknown, allowed: readonly string[]): boolean {
  if (!isPlainObject(value)) return false;
  const keys = Object.keys(value);
  if (keys.length !== allowed.length) return false;
  return allowed.every((key) => Object.prototype.hasOwnProperty.call(value, key));
}

/** A resize command's keys, with an optional array of laid-out column widths. */
function ownKeysWithOptionalLayoutWidths(value: unknown, required: readonly string[]): boolean {
  if (!isPlainObject(value)) return false;
  if (value.layoutWidthsTwips === undefined) {
    const { layoutWidthsTwips: _absent, ...rest } = value;
    return ownKeysExactly(rest, required);
  }
  const widths = value.layoutWidthsTwips;
  return (
    ownKeysExactly(value, [...required, 'layoutWidthsTwips']) &&
    Array.isArray(widths) &&
    widths.every((width) => typeof width === 'number')
  );
}

function validateColorValue(value: unknown): value is ColorValue {
  if (!isPlainObject(value)) return false;
  const kind = value.kind;
  if (kind === 'hex') {
    return ownKeysExactly(value, ['kind', 'value']) && typeof value.value === 'string';
  }
  if (kind === 'auto') return ownKeysExactly(value, ['kind']);
  if (kind === 'theme') {
    if (typeof value.slot !== 'string') return false;
    const keys = ['kind', 'slot'];
    if (value.tint !== undefined) {
      if (typeof value.tint !== 'number' || !Number.isFinite(value.tint)) return false;
      keys.push('tint');
    }
    if (value.shade !== undefined) {
      if (typeof value.shade !== 'number' || !Number.isFinite(value.shade)) return false;
      keys.push('shade');
    }
    return ownKeysExactly(value, keys);
  }
  return false;
}

export function validateRowOccurrenceTarget(value: unknown): value is TableRowOccurrenceTarget {
  return (
    isPlainObject(value) &&
    ownKeysExactly(value, ['sourceRevision', 'tableId', 'rowId', 'isHeaderRepeat']) &&
    typeof value.sourceRevision === 'number' &&
    Number.isInteger(value.sourceRevision) &&
    typeof value.tableId === 'string' &&
    value.tableId.length > 0 &&
    typeof value.rowId === 'string' &&
    value.rowId.length > 0 &&
    typeof value.isHeaderRepeat === 'boolean'
  );
}

export function validateColumnOccurrenceTarget(
  value: unknown
): value is TableColumnOccurrenceTarget {
  return (
    isPlainObject(value) &&
    ownKeysExactly(value, ['sourceRevision', 'tableId', 'gridColumnId', 'isHeaderRepeat']) &&
    typeof value.sourceRevision === 'number' &&
    Number.isInteger(value.sourceRevision) &&
    typeof value.tableId === 'string' &&
    value.tableId.length > 0 &&
    typeof value.gridColumnId === 'string' &&
    value.gridColumnId.length > 0 &&
    typeof value.isHeaderRepeat === 'boolean'
  );
}

function validateDividerResizeTarget(value: unknown): value is TableColumnDividerResizeTarget {
  return (
    isPlainObject(value) &&
    ownKeysExactly(value, [
      'sourceRevision',
      'tableId',
      'leftGridColumnId',
      'rightGridColumnId',
      'isHeaderRepeat',
    ]) &&
    typeof value.sourceRevision === 'number' &&
    Number.isInteger(value.sourceRevision) &&
    typeof value.tableId === 'string' &&
    typeof value.leftGridColumnId === 'string' &&
    typeof value.rightGridColumnId === 'string' &&
    typeof value.isHeaderRepeat === 'boolean'
  );
}

function validateRightEdgeResizeTarget(value: unknown): value is TableRightEdgeResizeTarget {
  return (
    isPlainObject(value) &&
    ownKeysExactly(value, ['sourceRevision', 'tableId', 'gridColumnId', 'isHeaderRepeat']) &&
    typeof value.sourceRevision === 'number' &&
    Number.isInteger(value.sourceRevision) &&
    typeof value.tableId === 'string' &&
    typeof value.gridColumnId === 'string' &&
    typeof value.isHeaderRepeat === 'boolean'
  );
}

function validateBorderSpec(
  value: unknown
): value is { style: string; size: number; color: ColorValue } {
  if (!isPlainObject(value) || !ownKeysExactly(value, ['style', 'size', 'color'])) return false;
  return (
    typeof value.style === 'string' &&
    typeof value.size === 'number' &&
    Number.isInteger(value.size) &&
    validateColorValue(value.color)
  );
}

function validateOptionalRowTarget(command: Record<string, unknown>): boolean {
  return (
    !('target' in command) ||
    command.target === undefined ||
    validateRowOccurrenceTarget(command.target)
  );
}

function validateOptionalColumnTarget(command: Record<string, unknown>): boolean {
  return (
    !('target' in command) ||
    command.target === undefined ||
    validateColumnOccurrenceTarget(command.target)
  );
}

export function tableCommandShapeRefusal(command: EditorCommand): string | null {
  switch (command.type) {
    case 'splitCell': {
      const invalid = splitCellShapeRefusal(command);
      return invalid ?? null;
    }
    case 'insertRow':
      if (!isPlainObject(command) || command.type !== 'insertRow') {
        return 'insertRow command shape is invalid';
      }
      if (command.where !== 'above' && command.where !== 'below') {
        return 'insertRow where must be above or below';
      }
      if (!validateOptionalRowTarget(command)) {
        return 'insertRow target shape is invalid';
      }
      return null;
    case 'deleteRow':
      if (!isPlainObject(command) || command.type !== 'deleteRow') {
        return 'deleteRow command shape is invalid';
      }
      if (!validateOptionalRowTarget(command)) {
        return 'deleteRow target shape is invalid';
      }
      return null;
    case 'insertColumn':
      if (!isPlainObject(command) || command.type !== 'insertColumn') {
        return 'insertColumn command shape is invalid';
      }
      if (command.where !== 'left' && command.where !== 'right') {
        return 'insertColumn where must be left or right';
      }
      if (!validateOptionalColumnTarget(command)) {
        return 'insertColumn target shape is invalid';
      }
      return null;
    case 'deleteColumn':
      if (!isPlainObject(command) || command.type !== 'deleteColumn') {
        return 'deleteColumn command shape is invalid';
      }
      if (!validateOptionalColumnTarget(command)) {
        return 'deleteColumn target shape is invalid';
      }
      return null;
    case 'moveRow':
      if (!isPlainObject(command) || command.type !== 'moveRow') {
        return 'moveRow command shape is invalid';
      }
      if (command.direction !== 'up' && command.direction !== 'down') {
        return 'moveRow direction must be up or down';
      }
      return validateOptionalRowTarget(command) ? null : 'moveRow target shape is invalid';
    case 'moveColumn':
      if (!isPlainObject(command) || command.type !== 'moveColumn') {
        return 'moveColumn command shape is invalid';
      }
      if (command.direction !== 'left' && command.direction !== 'right') {
        return 'moveColumn direction must be left or right';
      }
      return validateOptionalColumnTarget(command) ? null : 'moveColumn target shape is invalid';
    case 'deleteTable':
      return !isPlainObject(command) || !ownKeysExactly(command, ['type'])
        ? 'deleteTable command shape is invalid'
        : null;
    case 'toggleHeaderRow':
      return !isPlainObject(command) || !ownKeysExactly(command, ['type'])
        ? 'toggleHeaderRow command shape is invalid'
        : null;
    case 'setCellFill':
      if (!isPlainObject(command) || !ownKeysExactly(command, ['type', 'color'])) {
        return 'setCellFill command shape is invalid';
      }
      if (command.color !== null && !validateColorValue(command.color)) {
        return 'setCellFill color shape is invalid';
      }
      return null;
    case 'setTableCellVerticalAlignment':
      if (
        !isPlainObject(command) ||
        !ownKeysExactly(command, ['type', 'alignment']) ||
        !['top', 'center', 'bottom'].includes(command.alignment)
      ) {
        return 'cell vertical alignment command shape is invalid';
      }
      return null;
    case 'setTableBorders':
      if (!isPlainObject(command) || command.type !== 'setTableBorders') {
        return 'setTableBorders command shape is invalid';
      }
      if (command.scope === 'none') {
        if (typeof command.target !== 'string') {
          return 'border none scope requires a target edge';
        }
        return null;
      }
      if (!('spec' in command) || !validateBorderSpec(command.spec)) {
        return 'concrete border scopes require a complete spec';
      }
      return null;
    case 'commitTableColumnDividerResize':
      if (
        !isPlainObject(command) ||
        !ownKeysWithOptionalLayoutWidths(command, [
          'type',
          'target',
          'leftWidthTwips',
          'rightWidthTwips',
        ]) ||
        !validateDividerResizeTarget(command.target) ||
        typeof command.leftWidthTwips !== 'number' ||
        typeof command.rightWidthTwips !== 'number'
      ) {
        return 'column divider resize command shape is invalid';
      }
      return null;
    case 'commitTableRightEdgeResize':
      if (
        !isPlainObject(command) ||
        !ownKeysWithOptionalLayoutWidths(command, [
          'type',
          'target',
          'columnWidthTwips',
          'tableWidthTwips',
        ]) ||
        !validateRightEdgeResizeTarget(command.target) ||
        typeof command.columnWidthTwips !== 'number' ||
        typeof command.tableWidthTwips !== 'number'
      ) {
        return 'right-edge resize command shape is invalid';
      }
      return null;
    default:
      return null;
  }
}
