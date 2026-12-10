// The document hyphenation settings in `settings.xml`, as the automation protocol reads and
// writes them.
//
// INTERNAL. Four `CT_Settings` members (ECMA-376 Part 1):
// - `w:autoHyphenation` (§17.15.1.10, `CT_OnOff`): the document hyphenates automatically.
// - `w:doNotHyphenateCaps` (§17.15.1.37, `CT_OnOff`): words in capital letters stay whole. The
//   protocol publishes the inverse, `hyphenateCaps`, which is the Office.js name.
// - `w:hyphenationZone` (§17.15.1.53, `CT_TwipsMeasure`): the protocol speaks points. An absent
//   element is 360 twips, which is 18 points.
// - `w:consecutiveHyphenLimit` (§17.15.1.22, `CT_DecimalNumber`): 0, or an absent element, is
//   no limit.
//
// The reads answer the stated values, also while automatic hyphenation is off. The layout reads
// the same elements (`autoHyphenationFromSettings`), so a value written here is the value that
// the next layout pass uses. A settings write is a package edit with no tracked form, so the
// change-tracking gate refuses it while tracking is on.

import {
  MAX_HYPHENATION_ZONE_TWIPS,
  settingsToggle,
  settingsValue,
} from '../layout/auto-hyphenation.ts';
import { settingsPartOf } from '../store/package/note-properties.ts';
import type { OoxmlPackage } from '../store/package/ooxml-package.ts';
import {
  applyAutoHyphenation,
  hasSettingsPart,
  withHyphenationSetting,
} from '../store/package/settings-write.ts';
import { PackageEditRefusal } from '../store/store/package-edit-refusal.ts';
import { readTwipsMeasure } from '../store/units.ts';
import type { AutomationOperation } from './operations.ts';
import { answered, refused } from './plan-results.ts';
import type { PlannedOperation } from './plan-types.ts';
import type { AutomationPackageReads } from './reads.ts';
import { BODY_STORY } from './stories.ts';

/** A hyphenation setting, by its Office.js `Word.Document` member name. */
export type AutomationHyphenationSetting =
  'autoHyphenation' | 'hyphenateCaps' | 'hyphenationZone' | 'consecutiveHyphensLimit';

/** The settings a write states. Each field is optional; an empty write is refused. */
export interface AutomationHyphenationSettingsWrite {
  /** True writes `w:autoHyphenation`; false removes it. */
  readonly autoHyphenation?: boolean;
  /** False writes `w:doNotHyphenateCaps`; true removes it. */
  readonly hyphenateCaps?: boolean;
  /** Points, from 0 to 1584 (22 inches). */
  readonly hyphenationZone?: number;
  /** A whole number from 0 to 32767. 0 is no limit. */
  readonly consecutiveHyphensLimit?: number;
}

/** The hyphenation zone of a document that states none: 360 twips (§17.15.1.53). */
const DEFAULT_ZONE_TWIPS = 360;
/** The largest consecutive hyphen limit a write accepts. */
const MAX_CONSECUTIVE_LIMIT = 32767;

/** The value of one setting in a package. */
export function hyphenationSettingValue(
  pkg: OoxmlPackage,
  setting: AutomationHyphenationSetting
): boolean | number {
  const root = settingsPartOf(pkg)?.root ?? null;
  switch (setting) {
    case 'autoHyphenation':
      return settingsToggle(root, 'autoHyphenation');
    case 'hyphenateCaps':
      return !settingsToggle(root, 'doNotHyphenateCaps');
    case 'hyphenationZone': {
      const twips = readTwipsMeasure(settingsValue(root, 'hyphenationZone'));
      const stated = twips !== null && twips >= 0 ? twips : DEFAULT_ZONE_TWIPS;
      return Math.min(stated, MAX_HYPHENATION_ZONE_TWIPS) / 20;
    }
    case 'consecutiveHyphensLimit': {
      const limit = Number(settingsValue(root, 'consecutiveHyphenLimit'));
      return Number.isSafeInteger(limit) && limit > 0 ? limit : 0;
    }
  }
}

/** Why a write value is refused, or null when every stated field is valid. */
function invalidField(values: AutomationHyphenationSettingsWrite): string | null {
  if (typeof values !== 'object' || values === null) return 'values';
  for (const field of ['autoHyphenation', 'hyphenateCaps'] as const) {
    if (values[field] !== undefined && typeof values[field] !== 'boolean') return field;
  }
  const zone = values.hyphenationZone;
  if (
    zone !== undefined &&
    (typeof zone !== 'number' ||
      !Number.isFinite(zone) ||
      zone < 0 ||
      zone * 20 > MAX_HYPHENATION_ZONE_TWIPS)
  )
    return 'hyphenationZone';
  const limit = values.consecutiveHyphensLimit;
  if (
    limit !== undefined &&
    (typeof limit !== 'number' ||
      !Number.isSafeInteger(limit) ||
      limit < 0 ||
      limit > MAX_CONSECUTIVE_LIMIT)
  )
    return 'consecutiveHyphensLimit';
  const known = new Set([
    'autoHyphenation',
    'hyphenateCaps',
    'hyphenationZone',
    'consecutiveHyphensLimit',
  ]);
  const stated = Object.keys(values);
  if (stated.length === 0) return 'values';
  return stated.find((key) => !known.has(key)) ?? null;
}

/** The package with each stated setting written. Throws a refusal when a part cannot change. */
function withHyphenationSettings(
  pkg: OoxmlPackage,
  values: AutomationHyphenationSettingsWrite
): OoxmlPackage {
  let next = pkg;
  const step = (result: OoxmlPackage | null) => {
    if (!result) throw new PackageEditRefusal('the settings part cannot be updated safely');
    next = result;
  };
  if (values.autoHyphenation !== undefined) {
    const result = applyAutoHyphenation(next, {
      op: 'setAutoHyphenation',
      on: values.autoHyphenation,
    });
    // A write that does not change the effective setting keeps the part as it is.
    if (result.ok) next = result.package;
    else if (result.reason !== 'invalidArgs' || result.detail !== 'no-change')
      throw new PackageEditRefusal('the settings part cannot be updated safely');
  }
  if (values.consecutiveHyphensLimit !== undefined)
    step(
      withHyphenationSetting(
        next,
        'consecutiveHyphenLimit',
        values.consecutiveHyphensLimit === 0 ? null : String(values.consecutiveHyphensLimit)
      )
    );
  if (values.hyphenationZone !== undefined)
    step(
      withHyphenationSetting(
        next,
        'hyphenationZone',
        String(Math.round(values.hyphenationZone * 20))
      )
    );
  if (values.hyphenateCaps !== undefined)
    step(withHyphenationSetting(next, 'doNotHyphenateCaps', values.hyphenateCaps ? null : ''));
  return next;
}

/** Plan a hyphenation setting read or write. */
export function planHyphenationSettings(
  operation: Extract<
    AutomationOperation,
    { op: 'getHyphenationSetting' | 'setHyphenationSettings' }
  >,
  reads: AutomationPackageReads,
  pin: () => PlannedOperation | null,
  supportsPartCreation: boolean
): PlannedOperation {
  const pkg = reads.package;
  if (!pkg) return refused('document-unavailable', 'this host holds no document right now');
  if (operation.op === 'getHyphenationSetting') {
    const value = hyphenationSettingValue(pkg, operation.setting);
    if (typeof value === 'boolean') return answered({ kind: 'flag', value });
    if (typeof value === 'number') return answered({ kind: 'number', value });
    return refused('unsupported-content', 'that is not a hyphenation setting', 'setting');
  }
  const invalid = invalidField(operation.values);
  if (invalid !== null)
    return refused('unsupported-content', 'that is not a hyphenation setting value', invalid);
  // Two peers that both create the settings part cannot merge, so a collaborative host writes
  // only into a part that exists.
  if (!supportsPartCreation && !hasSettingsPart(pkg))
    return refused(
      'unsupported-capability',
      'create the settings part before joining collaboration; concurrent part creation cannot merge safely',
      'settings-part'
    );
  const values = { ...operation.values };
  try {
    withHyphenationSettings(pkg, values);
  } catch {
    return refused('unsupported-capability', 'the settings part cannot be updated safely');
  }
  const conflict = pin();
  if (conflict) return conflict;
  return {
    ok: true,
    kind: 'command',
    story: BODY_STORY,
    ops: [],
    packageEdits: [(next) => withHyphenationSettings(next, values)],
    answer: () => ({ kind: 'applied' }),
  };
}
