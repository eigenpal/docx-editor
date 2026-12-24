import type { workReport } from './action-report.ts';

// A baseline can name reads, owners, and counters from an older registry.
type Generated = ReturnType<typeof workReport>;
type Row = Omit<Generated['rows'][number], 'read' | 'owner' | 'counter'> & {
  read: string;
  owner: string;
  counter: string;
};
type Report = Omit<Generated, 'rows'> & { rows: Row[] };

export declare function validMeasurement(row: unknown): boolean;
export declare function readWork(path: string): Report;
export declare function parseWork(text: string): Report;
type Measurement = Pick<Row, 'action' | 'size' | 'runs' | 'phase' | 'read' | 'counter'>;
export declare function compareMeasurements(
  head: Report,
  base?: Report
): {
  changes: { row: Row; previous: number }[];
  targets: { row: Row; previousLimit: number; previousPeak: number }[];
  unavailable: Measurement[];
  removed: Measurement[];
};
export declare function workChanges(
  head: Report,
  base?: Report
): {
  changes: { row: Row; previous: number }[];
  unavailable: number;
};
/** Why no base report exists, and the full ID of the base commit. Throws on any other value. */
export interface BaseSource {
  missing?: 'failed' | 'unreadable' | 'no-tool' | 'no-commit';
  commit?: string;
}
export declare function renderWork(head?: Report, base?: Report, source?: BaseSource): string[];
