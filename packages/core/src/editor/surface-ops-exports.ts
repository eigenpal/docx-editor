// The types of the paginated surface's operation groups, re-exported from `index.ts` as one
// group: charts, field updates, layout reads, and embedded objects.
export type { SurfaceChartOps } from './surface-chart-ops.ts';
export type {
  FieldUpdateRefusal,
  FieldUpdateScope,
  FieldUpdateState,
  SurfaceFieldUpdateOps,
} from './surface-field-update.ts';
export type { SurfaceLayoutReads } from './surface-layout-reads-contract.ts';
export type {
  SurfaceEmbeddedObjectOps,
  SurfaceEmbeddedObjectReplacement,
  SurfaceReplacementOptions,
} from './surface-embedded-object-ops.ts';
