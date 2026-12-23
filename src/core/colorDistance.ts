/** The colour maths a drawing needs: how far two colours are apart, and the floors they are held to. The theme checks are in themeRules.ts. */

import { parseColor } from './color';

// Floors: 12 is ~5x the OKLab
// JND — in line with published categorical-discriminability targets
// in colour-perception research — while 15 provably
// forces neon chroma at zero margin for any 6-rank light-legible ramp (such
// ramps pass at margin 0.02/0.00). Protan/deutan stay at 6
// (~8% of males, colour-blind-safe palette practice); tritan gets its own floor 4 because
// full tritanopia is ~1e-5 rare — still gated, but it must not dictate the
// whole ramp's character. The severity-1 CVD simulation matrices are unchanged.
export const PALETTE_NORMAL_FLOOR = 12;
export const PALETTE_CVD_FLOOR = 6;
export const PALETTE_TRITAN_FLOOR = 4;

/** Two colours shown side by side meet the swatch floor: 12 normal, 6 protan and deutan, 4 tritan. */
export function swatchApart(a: string, b: string): boolean {
  return palettePerceptualDistance(a, b, 'normal') >= PALETTE_NORMAL_FLOOR &&
    Math.min(palettePerceptualDistance(a, b, 'protan'), palettePerceptualDistance(a, b, 'deutan')) >= PALETTE_CVD_FLOOR &&
    palettePerceptualDistance(a, b, 'tritan') >= PALETTE_TRITAN_FLOOR;
}

type PaletteVision = 'normal' | 'protan' | 'deutan' | 'tritan';

const MACHADO: Record<Exclude<PaletteVision, 'normal'>, readonly (readonly number[])[]> = {
  protan: [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ],
  deutan: [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.01182, 0.04294, 0.968881],
  ],
  tritan: [
    [1.255528, -0.076749, -0.178779],
    [-0.078411, 0.930809, 0.147602],
    [0.004733, 0.691367, 0.3039],
  ],
};

/** The fill-separation floor: a fill under it is effectively the background. */
export const FILL_SEPARATION_FLOOR = 1.1;

/** WCAG AA body text. */
export const TEXT_CONTRAST_FLOOR = 4.5;

/** Marks against the page (WCAG 2.2 SC 1.4.11). */
export const MARK_CONTRAST_FLOOR = 3;

/** OKLab DeltaE x100 under normal vision or a severity-1 CVD simulation transform. */
export function palettePerceptualDistance(
  a: string,
  b: string,
  vision: PaletteVision = 'normal',
): number {
  const ca = linearRgb(a);
  const cb = linearRgb(b);
  if (!ca || !cb) return 0;
  const la = oklab(vision === 'normal' ? ca : simulateCvd(ca, vision));
  const lb = oklab(vision === 'normal' ? cb : simulateCvd(cb, vision));
  return 100 * Math.hypot(la[0] - lb[0], la[1] - lb[1], la[2] - lb[2]);
}

type LinearRgb = readonly [number, number, number];

export function linearRgb(colorValue: string): LinearRgb | null {
  const parsed = parseColor(colorValue);
  if (!parsed) return null;
  const linearize = (channel: number): number => {
    const srgb = channel / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  };
  return [linearize(parsed.r), linearize(parsed.g), linearize(parsed.b)];
}

function simulateCvd(
  rgb: LinearRgb,
  vision: Exclude<PaletteVision, 'normal'>,
): LinearRgb {
  const matrix = MACHADO[vision];
  const channel = (row: readonly number[]): number =>
    Math.max(0, Math.min(1, row[0]! * rgb[0] + row[1]! * rgb[1] + row[2]! * rgb[2]));
  return [channel(matrix[0]!), channel(matrix[1]!), channel(matrix[2]!)];
}

function oklabRoots([r, g, b]: LinearRgb): LinearRgb {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [l, m, s];
}

function labLightness([l, m, s]: LinearRgb): number {
  return 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
}

/** Lightness comparisons do not need chroma and hue calculations. */
export function oklabLightness(hex: string): number | null {
  const rgb = linearRgb(hex);
  return rgb ? labLightness(oklabRoots(rgb)) : null;
}

export function oklab(rgb: LinearRgb): LinearRgb {
  const roots = oklabRoots(rgb);
  const [l, m, s] = roots;
  return [
    labLightness(roots),
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}
