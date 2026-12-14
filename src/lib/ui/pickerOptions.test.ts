import { describe, expect, test } from 'vitest';
import { filterSections, type PickerSection } from './pickerOptions';

const sections: PickerSection[] = [
  { heading: '', options: [{ value: 'rta', label: 'Ready to Assign' }] },
  { heading: 'Home', options: [{ value: 'cat:rent', label: 'Rent' }, { value: 'cat:hmisc', label: 'Miscellaneous' }] },
  { heading: 'Fun', options: [{ value: 'cat:games', label: 'Games' }, { value: 'cat:fmisc', label: 'Miscellaneous' }] },
  { heading: 'Transfer to', options: [{ value: 'xfer:chq', label: 'Chequing' }] },
];
const values = (q: string) => filterSections(sections, q).flatMap((s) => s.options.map((o) => o.value));

describe('filterSections', () => {
  test('an empty query keeps everything in its order', () => {
    expect(values('  ')).toEqual(['rta', 'cat:rent', 'cat:hmisc', 'cat:games', 'cat:fmisc', 'xfer:chq']);
  });
  test('a word matches the option name anywhere, ignoring case, and keeps each match under its heading', () => {
    const got = filterSections(sections, 'MISC');
    expect(got.map((s) => s.heading)).toEqual(['Home', 'Fun']);
    expect(got.flatMap((s) => s.options.map((o) => o.value))).toEqual(['cat:hmisc', 'cat:fmisc']);
  });
  test('every word must match, in the option name or its heading', () => {
    expect(values('home misc')).toEqual(['cat:hmisc']);
    expect(values('misc home')).toEqual(['cat:hmisc']);
    expect(values('fun')).toEqual(['cat:games', 'cat:fmisc']);
    expect(values('transfer chq')).toEqual([]);
    expect(values('transfer cheq')).toEqual(['xfer:chq']);
  });
  test('nothing matching leaves no sections', () => {
    expect(filterSections(sections, 'zzz')).toEqual([]);
  });
});
