import { expect, type Locator } from '@playwright/test';

/** Pick a CategoryPicker's option by value: 'cat:<id>', 'xfer:<account id>', 'rta', or '' for none. */
export async function pick(picker: Locator, value: string) {
  await picker.click();
  await picker.locator('xpath=..').locator(`[role="option"][data-value="${value}"]`).click();
  // A pick closes the list; one left open covers whatever sits below it.
  await expect(picker).toHaveAttribute('aria-expanded', 'false');
}

/** Type into a CategoryPicker and take the first match with Enter, as a person would. */
export async function pickByTyping(picker: Locator, text: string) {
  await picker.click();
  await picker.fill(text);
  await picker.press('Enter');
}

/** The value a CategoryPicker holds (its input shows the label). */
export function expectPicked(picker: Locator, value: string) {
  return expect(picker).toHaveAttribute('data-value', value);
}
