// The legacy toolbar's table "More" menu counts the selected rows and columns in its delete
// labels (issue #2367), as the context menu does. `tr` (Table Row), ECMA-376 §17.4.78; `gridCol`
// (Grid Column Definition), §17.4.16.
//
// MUST be first: happy-dom registration happens on import.
import './dom-setup.ts';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { TableMoreDropdown } from '../src/components/ui/TableMoreDropdown.tsx';

afterEach(() => cleanup());

function labels(tableContext: Parameters<typeof TableMoreDropdown>[0]['tableContext']): string[] {
  const view = render(<TableMoreDropdown onAction={() => {}} tableContext={tableContext} />);
  fireEvent.click(view.getByTestId('toolbar-table-more'));
  return [...document.querySelectorAll('[role="menuitem"]')]
    .map((item) => item.textContent ?? '')
    .filter((text) => text.includes('Delete'));
}

describe('table More menu delete labels', () => {
  test('read plural when the selection covers several rows or columns', () => {
    expect(
      labels({ isInTable: true, rowCount: 3, columnCount: 3, selectedRows: 2, selectedColumns: 3 })
    ).toEqual(['Delete rows', 'Delete columns', 'Delete table']);
  });

  test('read singular at a caret, and without the extent', () => {
    const singular = ['Delete row', 'Delete column', 'Delete table'];
    expect(
      labels({ isInTable: true, rowCount: 3, columnCount: 3, selectedRows: 1, selectedColumns: 1 })
    ).toEqual(singular);
    cleanup();
    expect(labels({ isInTable: true, rowCount: 3, columnCount: 3 })).toEqual(singular);
  });
});
