/** One choice in a filterable picker; `value` is what the picker hands back. */
export interface PickerOption { value: string; label: string }
/** Options under one heading (a category group, "Transfer to"); an empty heading shows none. */
export interface PickerSection { heading: string; options: PickerOption[] }

/**
 * The sections whose options match `query`, in their given order: every word of the query must
 * appear, ignoring case, in the option's label or its section's heading. A section left with no
 * options is dropped; a blank query keeps everything.
 */
export function filterSections(sections: PickerSection[], query: string): PickerSection[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return sections;
  return sections
    .map((s) => ({ ...s, options: s.options.filter((o) => {
      const text = `${o.label} ${s.heading}`.toLowerCase();
      return words.every((w) => text.includes(w));
    }) }))
    .filter((s) => s.options.length > 0);
}
