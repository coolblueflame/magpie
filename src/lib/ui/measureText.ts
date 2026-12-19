import type { Measure } from '../domain/reportPdf';

let ctx: CanvasRenderingContext2D | null = null;

/**
 * Text widths for the report PDF, from a canvas set in Helvetica (Arial where it is missing, whose
 * widths match). A font of `size` px gives widths in the same units as `size` pt on the page.
 */
export const measureText: Measure = (text, bold, size) => {
  ctx ??= document.createElement('canvas').getContext('2d')!;
  ctx.font = `${bold ? 'bold ' : ''}${size}px Helvetica, Arial, sans-serif`;
  return ctx.measureText(text).width;
};
