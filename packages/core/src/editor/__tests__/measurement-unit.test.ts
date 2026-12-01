// The display unit of chrome lengths: the locale default, and twips to and from text.

import { describe, expect, test } from 'bun:test';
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
  test('uses the number format of the locale', () => {
    expect(formatMeasurement(720, 'cm', 'en-US')).toBe('1.27');
    expect(formatMeasurement(720, 'cm', 'de-DE')).toBe('1,27');
    expect(formatMeasurement(1440, 'inch', 'en-US')).toBe('1');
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

  test('a unit suffix wins over the field unit', () => {
    expect(parseMeasurement('2 cm', 'inch')).toBe(1134);
    expect(parseMeasurement('2cm', 'cm')).toBe(1134);
    expect(parseMeasurement('1"', 'cm')).toBe(1440);
    expect(parseMeasurement('1 in', 'cm')).toBe(1440);
    expect(parseMeasurement('1 Inches', 'cm')).toBe(1440);
    expect(parseMeasurement('10 mm', 'inch')).toBe(567);
    expect(parseMeasurement('36 pt', 'cm')).toBe(720);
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
      '1e3',
      'NaN',
      '9'.repeat(40),
    ])
      expect(parseMeasurement(text, 'cm')).toBeNull();
  });
});

test('each unit has a label key', () => {
  expect(MEASUREMENT_UNIT_LABELS.inch).toBe('dialogs.paragraph.unitInches');
  expect(MEASUREMENT_UNIT_LABELS.cm).toBe('dialogs.paragraph.unitCentimeters');
});
