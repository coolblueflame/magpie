/**
 * Finding the receipt in a photo and evening out its tones before OCR. OCR thresholds the whole
 * image at once, so a wooden table or a shadow beside the paper drags the threshold and turns
 * faint thermal print into noise; reading the paper alone, stretched to full contrast, recovers
 * lines the full photo loses. Works on plain RGBA arrays so it runs without a canvas.
 */

/** An RGBA image, four bytes a pixel, rows top to bottom. */
export interface Pixels { width: number; height: number; data: Uint8ClampedArray }
export interface Box { x: number; y: number; width: number; height: number }

/**
 * The part of the photo that holds the receipt, with a margin, or the whole photo when no paper
 * is found. Paper is bright and colourless; a receipt is a strip, so the box spans the longest
 * run of columns that are mostly paper, padded by half that run each side (a tilted or crumpled
 * edge falls outside the run and holds the right-hand amounts), and the rows where paper fills
 * a third of the run.
 */
export function paperBox(img: Pixels): Box {
  const { width: w, height: h, data } = img;
  const whole = { x: 0, y: 0, width: w, height: h };
  // Classify a grid of cells about 600 across, sampling one pixel per cell.
  const step = Math.max(1, Math.floor(Math.max(w, h) / 600));
  const gw = Math.floor(w / step), gh = Math.floor(h / step);
  let paper: boolean[] = new Array<boolean>(gw * gh);
  for (let gy = 0; gy < gh; gy++) for (let gx = 0; gx < gw; gx++) {
    const i = (gy * step * w + gx * step) * 4;
    const r = data[i]!, g = data[i + 1]!, b = data[i + 2]!;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    paper[gy * gw + gx] = max > 110 && (max - min) / max < 0.22;
  }
  // Print splits the paper into pieces; growing each paper cell four cells joins them again.
  for (let pass = 0; pass < 4; pass++) {
    const grown = paper.slice();
    for (let gy = 0; gy < gh; gy++) for (let gx = 0; gx < gw; gx++) {
      const k = gy * gw + gx;
      if (paper[k]) continue;
      if ((gx > 0 && paper[k - 1]) || (gx < gw - 1 && paper[k + 1]) || (gy > 0 && paper[k - gw]) || (gy < gh - 1 && paper[k + gw])) grown[k] = true;
    }
    paper = grown;
  }
  const colShare = new Array<number>(gw).fill(0);
  for (let gy = 0; gy < gh; gy++) for (let gx = 0; gx < gw; gx++) if (paper[gy * gw + gx]) colShare[gx]!++;
  const busiest = Math.max(0, ...colShare);
  if (busiest === 0) return whole;

  let bx0 = 0, bx1 = gw - 1, runStart = -1, bestLen = 0;
  for (let gx = 0; gx <= gw; gx++) {
    const on = gx < gw && colShare[gx]! * 2 >= busiest;
    if (on && runStart < 0) runStart = gx;
    if (!on && runStart >= 0) {
      if (gx - runStart > bestLen) { bestLen = gx - runStart; bx0 = runStart; bx1 = gx - 1; }
      runStart = -1;
    }
  }
  let by0 = -1, by1 = 0;
  for (let gy = 0; gy < gh; gy++) {
    let n = 0;
    for (let gx = bx0; gx <= bx1; gx++) if (paper[gy * gw + gx]) n++;
    if (n * 3 >= bx1 - bx0 + 1) { if (by0 < 0) by0 = gy; by1 = gy; }
  }
  if (by0 < 0) return whole;
  const pad = Math.floor((bx1 - bx0 + 1) / 2);
  const x0 = Math.max(0, (bx0 - pad) * step), x1 = Math.min(w, (bx1 + pad + 1) * step);
  const y0 = Math.max(0, (by0 - 2) * step), y1 = Math.min(h, (by1 + 3) * step);
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/**
 * The box as grey RGBA, its 1st to 99th percentile of brightness stretched to 0..255, so faded
 * print on grey-lit paper reads as black on white.
 */
export function greyStretch(img: Pixels, box: Box): Pixels {
  const { width: cw, height: ch } = box;
  const grey = new Uint8Array(cw * ch);
  const hist = new Array<number>(256).fill(0);
  for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) {
    const i = ((box.y + y) * img.width + box.x + x) * 4;
    // Integer luma weights (0.30 red, 0.59 green, 0.11 blue) scaled by 256.
    const v = (img.data[i]! * 77 + img.data[i + 1]! * 150 + img.data[i + 2]! * 29) >> 8;
    grey[y * cw + x] = v;
    hist[v]!++;
  }
  const cut = Math.floor(grey.length / 100);
  let lo = 0, hi = 255, acc = 0;
  for (let v = 0; v < 256; v++) { acc += hist[v]!; if (acc > cut) { lo = v; break; } }
  acc = 0;
  for (let v = 255; v >= 0; v--) { acc += hist[v]!; if (acc > cut) { hi = v; break; } }
  const span = Math.max(1, hi - lo);
  const out = new Uint8ClampedArray(cw * ch * 4);
  for (let k = 0; k < grey.length; k++) {
    const v = ((grey[k]! - lo) * 255) / span;
    out[k * 4] = out[k * 4 + 1] = out[k * 4 + 2] = v;
    out[k * 4 + 3] = 255;
  }
  return { width: cw, height: ch, data: out };
}
