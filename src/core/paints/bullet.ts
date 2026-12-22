import { contrastRatio, tint } from '../color';
import type { PaintRecipes } from '../paintRecipes';
import { colorblindPaint, markRolePaint, mixedPaint, paintColor } from '../theme';
import type { LintWarning, Paint } from '../types/scene';
import type { Theme } from '../types/theme';
import { MARK_CONTRAST_FLOOR, oklabLightness, PALETTE_NORMAL_FLOOR } from '../colorDistance';

/**
 * The qualitative band ladder of a bullet, from `poor` to `good`, evenly
 * spaced in OKLab lightness. Neighbouring bands keep the swatch floor
 * (0.12 lightness is 12 OKLab units between greys): when the
 * theme's neutral range is narrower than the ladder needs, the poor end moves
 * on toward the mark ink until it is wide enough, so four bands read as four.
 * The bar paints in the mark ink. When the band farthest from the page falls
 * under 3:1 against it, the whole ladder moves toward the page, as little as
 * clears that band, and its lightest band stays 0.06 lightness from the page;
 * a ladder that cannot clear stays where it was and the bar keeps its outline
 * (separationStroke). A range the ink cannot widen warns and keeps its mix.
 * The light ladder is the default: the good end sits 0.06 lightness from the
 * page and the bands step 0.06 apart (the warning floor), not 0.12, so the
 * bands stay behind the bar at every row count. `light` marks rows that print
 * every band's name; with the theme's `marks.bulletBandFill: 'full'` only
 * those rows keep the light ladder and the rest step 0.12 apart.
 * `tones`: a band with a tone takes its tone's fill washed toward the page
 * (bulletToneTint) in place of its ladder step, good and bad from the colorblind pair under `colorblind`.
 */
export function bulletBandPaints(theme: Theme, count: number, poor: Paint, good: Paint, warnings: LintWarning[] = [], light = false,
  tones?: readonly (BulletBandTone | null | undefined)[], colorblind = false): Paint[] {
  // Every band node and key swatch resolves the ladder again at paint time; the searches run once per
  // ladder. The key holds the colours the ladder reads, so a theme edited in place misses it.
  const full = theme.marks?.bulletBandFill === 'full';
  const toned = tones?.some((tone) => tone) ? tones : undefined;
  const key = JSON.stringify([count, light, full, poor, good, paintColor(theme, poor), paintColor(theme, good),
    paintColor(theme, { token: 'background' }), paintColor(theme, { token: 'markInk' }),
    toned ? [toned, ...toned.map((tone) => tone && paintColor(theme, bulletToneFill(tone, colorblind)))] : null]);
  let ladder = bulletLadders.get(key);
  if (!ladder) {
    const own: LintWarning[] = [];
    const steps = bulletLadder(theme, count, poor, good, own, light || !full);
    ladder = { paints: toned ? steps.map((step, index) => toned[index] ? bulletToneTint(theme, bulletToneFill(toned[index]!, colorblind), BULLET_TONE_STEP[toned[index]!], full) : step) : steps, warnings: own };
    if (bulletLadders.size >= 256) bulletLadders.clear();
    bulletLadders.set(key, ladder);
  }
  for (const warning of ladder.warnings) warnings.push({ ...warning });
  return [...ladder.paints];
}

export type BulletBandTone = 'good' | 'warn' | 'bad' | 'neutral';

/**
 * How far each band tone sits from the page, in OKLab lightness. Good sits
 * furthest, as the percentOfTarget scale's good band does (goodFill at 68 %
 * toward white), so the zone the bar should reach reads first. Bad sits
 * nearest: a wide off-plan zone stays a pale wash and the bar, not the zone,
 * carries the alarm. The steps keep good and bad apart in lightness, also for
 * red-green colour vision, where their hues meet.
 */
const BULLET_TONE_STEP: Record<BulletBandTone, number> = { good: 0.13, warn: 0.11, bad: 0.09, neutral: 0.15 };

const bulletToneFill = (tone: BulletBandTone, colorblind: boolean): Paint =>
  colorblind && (tone === 'good' || tone === 'bad') ? colorblindPaint(tone, true) : markRolePaint(tone, true);

/**
 * A toned bullet band (or an attainment wash): the tone's fill washed toward
 * the page until it sits its step (BULLET_TONE_STEP) from the page, decided in
 * the theme the scene is painted in. A fill already within its step keeps its
 * colour. `full` (the theme's `marks.bulletBandFill: 'full'`) keeps the fill.
 */
function bulletToneTint(theme: Theme, base: Paint, step: number, full: boolean): Paint {
  if (full) return base;
  const page = theme.color.background;
  const baseCss = paintColor(theme, base);
  const pageL = oklabLightness(page) ?? 1;
  const distance = (amount: number) => Math.abs((oklabLightness(tint(baseCss, amount, page)) ?? pageL) - pageL);
  if (distance(0) <= step) return base;
  let low = 0;
  let high = 1;
  for (let i = 0; i < 20; i++) {
    const amount = (low + high) / 2;
    if (distance(amount) >= step) low = amount;
    else high = amount;
  }
  return { ...base, tint: low };
}

const bulletLadders = new Map<string, { paints: Paint[]; warnings: LintWarning[] }>();

function bulletLadder(theme: Theme, count: number, poor: Paint, good: Paint, warnings: LintWarning[], light: boolean): Paint[] {
  const PAGE_STEP = 0.06;
  const BAND_STEP = (light ? PAGE_STEP : PALETTE_NORMAL_FLOOR / 100) + 0.005;
  const lightness = (paint: Paint) => oklabLightness(paintColor(theme, paint)) ?? 0;
  const needed = BAND_STEP * Math.max(0, count - 1);
  const ink: Paint = { token: 'markInk' };
  // The poor end of the ladder from poor to good: moved toward the mark ink until the span holds the steps.
  const ladderEnd = (from: Paint, to: Paint): Paint => {
    const lastL = lightness(to);
    if (count <= 1 || Math.abs(lightness(from) - lastL) >= needed) return from;
    let low = 0;
    let high = 1;
    const reach = lightness(mixedPaint(from, ink, 0)) - lastL;
    if (Math.abs(reach) < needed) return from;
    for (let step = 0; step < 20; step++) {
      const weight = (low + high) / 2;
      if (Math.abs(lightness(mixedPaint(from, ink, 1 - weight)) - lastL) >= needed) high = weight;
      else low = weight;
    }
    return mixedPaint(from, ink, 1 - high);
  };
  const inkCss = paintColor(theme, ink);
  const page: Paint = { token: 'background' };
  const pageL = lightness(page);
  const toPage = (paint: Paint, weight: number): Paint => weight === 0 ? paint : mixedPaint(paint, page, 1 - weight);
  const clears = (weight: number) =>
    contrastRatio(inkCss, paintColor(theme, ladderEnd(toPage(poor, weight), toPage(good, weight)))) >= MARK_CONTRAST_FLOOR;
  if (light && count > 1) {
    // The good end moves toward the page until it is 0.06 from it; the poor end then sits the steps away.
    if (Math.abs(lightness(good) - pageL) > PAGE_STEP) {
      let low = 0;
      let high = 1;
      for (let step = 0; step < 16; step++) {
        const weight = (low + high) / 2;
        if (Math.abs(lightness(toPage(good, weight)) - pageL) >= PAGE_STEP) low = weight;
        else high = weight;
      }
      good = toPage(good, low);
    }
    const far = ladderEnd(poor, good);
    const goodL = lightness(good);
    if (Math.abs(lightness(far) - goodL) > needed) {
      let low = 0;
      let high = 1;
      for (let step = 0; step < 20; step++) {
        const weight = (low + high) / 2;
        if (Math.abs(lightness(mixedPaint(far, good, weight)) - goodL) >= needed) high = weight;
        else low = weight;
      }
      poor = mixedPaint(far, good, high);
    } else poor = far;
  } else if (count > 1 && !clears(0) && Math.abs(lightness(good) - pageL) > PAGE_STEP) {
    let low = 0;
    let high = 1;
    for (let step = 0; step < 16; step++) {
      const weight = (low + high) / 2;
      if (Math.abs(lightness(toPage(good, weight)) - pageL) >= PAGE_STEP) low = weight;
      else high = weight;
    }
    const most = low;
    if (clears(most)) {
      low = 0;
      high = most;
      for (let step = 0; step < 16; step++) {
        const weight = (low + high) / 2;
        if (clears(weight)) high = weight;
        else low = weight;
      }
      poor = toPage(poor, high);
      good = toPage(good, high);
    }
  }
  const lastL = lightness(good);
  const dark = ladderEnd(poor, good);
  const firstL = lightness(dark);
  const span = lastL - firstL;
  if (count > 1 && Math.abs(span) < 0.06 * (count - 1)) {
    warnings.push({
      code: 'band-lightness-insufficient',
      severity: 'warn',
      message: `${count} bands cannot keep a 0.06 lightness step and separate the measure within the theme's neutral range; authored bands and colors remain`,
    });
  }
  return Array.from({ length: count }, (_, index) => {
    if (count > 1 && index === 0) return dark;
    if (count > 1 && index === count - 1) return good;
    const fraction = count === 1 ? 0.5 : index / (count - 1);
    if (Math.abs(span) < 0.06 * Math.max(1, count - 1)) return mixedPaint(dark, good, 1 - fraction);
    const target = firstL + span * fraction;
    let low = 0;
    let high = 1;
    for (let step = 0; step < 16; step++) {
      const weight = (low + high) / 2;
      const l = lightness(mixedPaint(dark, good, 1 - weight));
      if ((l - target) * Math.sign(span) < 0) low = weight;
      else high = weight;
    }
    return mixedPaint(dark, good, 1 - (low + high) / 2);
  });
}

export const bulletRecipes: PaintRecipes = {
  colors: { 'bullet-band': (theme, source) => paintColor(theme, bulletBandPaints(theme, source.count, source.poor, source.good, [], source.light === true, source.tones, source.colorblind)[source.index]!) },
  warnings: {
    'bullet-band-lightness': (theme, rule) => {
      const warnings: LintWarning[] = [];
      bulletBandPaints(theme, rule.count, rule.poor, rule.good, warnings, rule.light === true);
      return warnings;
    },
  },
};
