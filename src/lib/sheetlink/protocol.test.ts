import { describe, expect, test } from 'vitest';
import script from '../../../scripts/sheet-link.js?raw';
import { SCRIPT_VERSION } from './protocol';

describe('the script and the protocol', () => {
  test('the script reports the version this build speaks', () => {
    expect(script).toMatch(new RegExp(`^var VERSION = ${SCRIPT_VERSION};$`, 'm'));
  });
  test('every write the script can skip is reported back by ID', () => {
    expect(script).toMatch(/skipped: skipped/);
    expect(script).toMatch(/error: 'busy'/);
  });
  test('the script reports which cells were typed, so undated rows someone entered are not taken for padding', () => {
    expect(script).toMatch(/typed: typed/);
  });
});
