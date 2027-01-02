/**
 * Caps for field detection, projection, and bookmark reads. Attacker-controlled
 * OOXML can nest arbitrarily under `instrText`; every descendant counts against these budgets.
 * Exceeding any budget fails closed (no detect / no project).
 */
export const MAX_STORY_FIELD_SCAN_NODES = 4096;
export const MAX_STORY_FIELD_SCAN_DEPTH = 64;

/** Shared node/depth budget for detection and paragraph projection walks. */
export interface FieldScanBudget {
  nodes: number;
  exhausted: boolean;
}

export function createScanBudget(): FieldScanBudget {
  return { nodes: 0, exhausted: false };
}

export function consumeScanNode(budget: FieldScanBudget): boolean {
  if (budget.exhausted) return false;
  budget.nodes += 1;
  if (budget.nodes > MAX_STORY_FIELD_SCAN_NODES) {
    budget.exhausted = true;
    return false;
  }
  return true;
}
