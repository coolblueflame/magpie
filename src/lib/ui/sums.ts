import { formatCents, sumCents, sumOf } from '../domain/money';

/**
 * Svelte action for a number field: a sum typed into it ("500 - 200") is worked out on Enter or
 * when the field is left, and written back as if typed, so the field's own bindings and input
 * handlers see the result. Enter on a plain value is left to the field (save, submit); Enter on
 * a sum only works it out.
 * @param kind `money` writes cents as an amount ("300.00"); `number` writes a plain number with
 *   up to eight decimals (percents, rates, coin amounts).
 */
export function sums(node: HTMLInputElement, kind: 'money' | 'number' = 'money') {
  const resolve = (): boolean => {
    const text = kind === 'money' ? (() => { const c = sumCents(node.value); return c === null ? null : formatCents(c); })()
      : (() => { const v = sumOf(node.value); return v === null ? null : String(Number(v.toFixed(8))); })();
    if (text === null) return false;
    node.value = text;
    node.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  };
  // Capture on the field itself runs before its own keydown handlers, which Svelte attaches higher up.
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Enter' && resolve()) { e.preventDefault(); e.stopPropagation(); }
  };
  const onBlur = () => { resolve(); };
  node.addEventListener('keydown', onKey, { capture: true });
  node.addEventListener('blur', onBlur);
  return {
    update(next: 'money' | 'number' = 'money') { kind = next; },
    destroy() {
      node.removeEventListener('keydown', onKey, { capture: true });
      node.removeEventListener('blur', onBlur);
    },
  };
}
