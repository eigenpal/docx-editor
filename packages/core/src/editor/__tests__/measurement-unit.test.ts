// The display unit of chrome lengths: the locale default, and twips to and from text.

import { describe, expect, test } from 'bun:test';
import { dialogDecimalText, readDialogNumber, stepDialogNumber } from '../dialog-decimal.ts';
import {
  defaultMeasurementUnit,
  formatMeasurement,
  measurementToTwips,
  MEASUREMENT_UNIT_LABELS,
  parseMeasurement,
  twipsToMeasurement,
} from '../measurement-unit.ts';
import { DEFAULT_SPECIAL_INDENT_TWIPS, formatInches } from '../paragraph-dialog-fields.ts';

describe('defaultMeasurementUnit', () => {
  test('inches for US-style locales and when no locale is given', () => {
    for (const locale of [
      undefined,
      '',
      ' ',
      'en',
      'EN',
      'en-US',
      'en_us',
      'es-US',
      'en-LR',
      'my',
      'my-MM',
    ])
      expect(defaultMeasurementUnit(locale)).toBe('inch');
  });

  test('centimeters for every other locale', () => {
    for (const locale of [
      'de',
      'de-DE',
      'en-GB',
      'en-CA',
      'en-AU',
      'fr',
      'pl-PL',
      'ja',
      'pt-BR',
      'zh-Hant-TW',
      'es-419',
    ])
      expect(defaultMeasurementUnit(locale)).toBe('cm');
  });

  test('a script subtag is not read as a region', () => {
    expect(defaultMeasurementUnit('en-Latn-US')).toBe('inch');
    expect(defaultMeasurementUnit('en-Latn')).toBe('inch');
  });
});

describe('twipsToMeasurement and measurementToTwips', () => {
  test('the default first-line indent reads 0.5 in and 1.27 cm', () => {
    expect(twipsToMeasurement(DEFAULT_SPECIAL_INDENT_TWIPS, 'inch')).toBe(0.5);
    expect(twipsToMeasurement(DEFAULT_SPECIAL_INDENT_TWIPS, 'cm')).toBe(1.27);
    expect(measurementToTwips(1.27, 'cm')).toBe(720);
  });

  test('centimeters convert exactly, not through a rounded 567', () => {
    expect(measurementToTwips(2, 'cm')).toBe(1134);
    expect(measurementToTwips(2.5, 'cm')).toBe(1417);
    expect(measurementToTwips(10, 'cm')).toBe(5669);
    expect(twipsToMeasurement(11906, 'cm')).toBe(21);
    expect(measurementToTwips(1, 'inch')).toBe(1440);
  });
});

describe('formatMeasurement', () => {
  test('ruler labels match localized numbers through rounding, negative zero, and grouping', () => {
    for (const locale of ['en', 'en-US', 'de-DE']) {
      const format = new Intl.NumberFormat(locale, {
        maximumFractionDigits: 2,
        numberingSystem: 'latn',
      });
      for (const unit of ['inch', 'cm'] as const) {
        for (const twips of [-1440000, -720, -1, 0, 1, 144, 720, 1440, 1439986, 1439999, 1440000]) {
          expect(formatMeasurement(twips, unit, locale)).toBe(
            format.format(twipsToMeasurement(twips, unit))
          );
        }
      }
    }
  });

  test('uses the number format of the locale', () => {
    expect(formatMeasurement(720, 'cm', 'en-US')).toBe('1.27');
    expect(formatMeasurement(720, 'cm', 'de-DE')).toBe('1,27');
    expect(formatMeasurement(1440, 'inch', 'en-US')).toBe('1');
  });

  test('always uses Latin digits, as the number inputs beside it do', () => {
    expect(formatMeasurement(720, 'cm', 'ar-EG')).toBe('1.27');
    expect(formatMeasurement(720, 'cm', 'hi-IN-u-nu-deva')).toBe('1.27');
    expect(formatMeasurement(1440, 'inch', 'ar-EG')).toBe('1');
  });

  test('a malformed locale falls back to the default number format', () => {
    expect(formatMeasurement(720, 'cm', 'de_DE')).toBe(formatMeasurement(720, 'cm'));
  });

  test('inches agree with formatInches', () => {
    expect(formatMeasurement(1000, 'inch')).toBe(formatInches(1000));
  });
});

describe('parseMeasurement', () => {
  test('reads a number in the given unit', () => {
    expect(parseMeasurement('2', 'cm')).toBe(1134);
    expect(parseMeasurement('0.5', 'inch')).toBe(720);
    expect(parseMeasurement(' 1.27 ', 'cm')).toBe(720);
    expect(parseMeasurement('.5', 'inch')).toBe(720);
    expect(parseMeasurement('1.', 'inch')).toBe(1440);
  });

  test('accepts a decimal comma', () => {
    expect(parseMeasurement('1,27', 'cm')).toBe(720);
    expect(parseMeasurement('0,5', 'inch')).toBe(720);
  });

  test('a single comma is always the decimal separator, never a thousands separator', () => {
    expect(parseMeasurement('1,234', 'inch')).toBe(1777);
    expect(parseMeasurement('1,234.5', 'inch')).toBeNull();
  });

  test('a unit suffix wins over the field unit', () => {
    expect(parseMeasurement('2 cm', 'inch')).toBe(1134);
    expect(parseMeasurement('2cm', 'cm')).toBe(1134);
    expect(parseMeasurement('1"', 'cm')).toBe(1440);
    expect(parseMeasurement('1 in', 'cm')).toBe(1440);
    expect(parseMeasurement('1 Inches', 'cm')).toBe(1440);
    expect(parseMeasurement('10 mm', 'inch')).toBe(567);
    expect(parseMeasurement('36 pt', 'cm')).toBe(720);
  });

  test('reads the exponent text a number input can report', () => {
    expect(parseMeasurement('1e2', 'inch')).toBe(144000);
    expect(parseMeasurement('5E-1', 'inch')).toBe(720);
    expect(parseMeasurement('1.27e0', 'cm')).toBe(720);
    expect(parseMeasurement('-.5e1', 'cm')).toBe(-2835);
  });

  test('refuses a length past the number range', () => {
    expect(parseMeasurement('1e400', 'inch')).toBeNull();
    expect(parseMeasurement('9e307', 'inch')).toBeNull();
  });

  test('keeps the sign and never returns negative zero', () => {
    expect(parseMeasurement('-1', 'inch')).toBe(-1440);
    expect(Object.is(parseMeasurement('-0', 'cm'), 0)).toBe(true);
  });

  test('refuses text that is not a length', () => {
    for (const text of [
      '',
      '   ',
      '-',
      '.',
      ',',
      'abc',
      '1.234,5',
      '1 2',
      '2 km',
      '1e',
      'e3',
      '1e3 cm',
      '0x10',
      'Infinity',
      'NaN',
      '9'.repeat(40),
    ])
      expect(parseMeasurement(text, 'cm')).toBeNull();
  });
});

test('each unit has a label key', () => {
  expect(MEASUREMENT_UNIT_LABELS.inch).toBe('units.inch');
  expect(MEASUREMENT_UNIT_LABELS.cm).toBe('units.cm');
});

test('decimal controls use ungrouped localized values and accept either separator', () => {
  expect(dialogDecimalText(1234.5, 'fr-FR')).toBe('1234,5');
  expect(dialogDecimalText(1.25, 'en-US')).toBe('1.25');
  expect(dialogDecimalText(null, 'de')).toBe('');
  for (const text of ['1,25', '1.25', '1,25e0']) expect(readDialogNumber(text)).toBe(1.25);
  for (const text of ['', ',', '-', '0x10', '1,2.3', '1e999', '1,23 cm'])
    expect(readDialogNumber(text)).toBeNull();
});

test('decimal stepping honors limits, fractional steps and read-only fields', () => {
  const field = { value: '0,2', step: '0.1', min: '0.2', max: '0.3', readOnly: false };
  expect(stepDialogNumber(field, 'ArrowUp')).toBe(0.3);
  expect(stepDialogNumber(field, 'ArrowDown')).toBe(0.2);
  expect(stepDialogNumber({ ...field, readOnly: true }, 'ArrowUp')).toBeNull();
  expect(stepDialogNumber(field, 'Enter')).toBeNull();
});
