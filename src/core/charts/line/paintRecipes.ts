import { contrastRatio, tint } from '../../color';
import { NormalizeError } from '../../normalize/shared';
import type { PaintRecipes } from '../../paintRecipes';
import { mixedPaint, paintColor } from '../../theme';
import type { LintWarning, Paint } from '../../types/scene';
import type { Theme } from '../../types/theme';
import { storyPaints } from '../storyPaints';
import { PALETTE_NORMAL_FLOOR, palettePerceptualDistance } from '../../colorDistance';

const BAND_STROKE_CONTRAST_FLOOR = 3.1;
const CONTEXT_STROKE_SEPARATION_FLOOR = 1.3;
function clearsLineBand(theme: Theme, paint: Paint): boolean {
  const css = paintColor(theme, paint);
  return contrastRatio(css, theme.color.background) >= BAND_STROKE_CONTRAST_FLOOR &&
    contrastRatio(css, theme.color.others) >= BAND_STROKE_CONTRAST_FLOOR;
}
const lineBandContrast = (theme: Theme, css: string): number =>
  Math.min(contrastRatio(css, theme.color.background), contrastRatio(css, theme.color.others));
function lineBandPaint(theme: Theme, paint: Paint, seriesId: string): Paint {
  const clearsBandContrast = (paint: Paint) => clearsLineBand(theme, paint);
  if (clearsBandContrast(paint)) return paint;
  const fallbackToken = 'token' in paint ? paint.token : 'inkMuted';
  for (let step = 1; step <= 200; step++) {
    const inkShare = step / 200;
    const candidate = mixedPaint(paint, { token: 'markInk' }, 1 - inkShare, fallbackToken);
    if (clearsBandContrast(candidate)) return candidate;
  }
  throw new NormalizeError(
    'line-band-contrast-exhausted',
    'annotations',
    `series '${seriesId}' cannot reach ${BAND_STROKE_CONTRAST_FLOOR.toFixed(1)}:1 against the page and band`,
    'use a stronger ink token or lighter band',
  );
}
/** An authored colour under the band floor is drawn darker; this tells the author by how much. */
export function lineBandAuthoredWarnings(theme: Theme, base: Paint, seriesId: string, authoredSource: string, authoredPaint?: Paint): LintWarning[] {
  if (clearsLineBand(theme, base)) return [];
  const start = paintColor(theme, base);
  // highlightMode 'fade' washes the stroke first: the text names the authored colour, then the faded one.
  const authored = authoredPaint ? `${paintColor(theme, authoredPaint)}, faded to ${start}` : start;
  const drawn = paintColor(theme, lineBandPaint(theme, base, seriesId));
  return [{
    code: 'line-band-authored-contrast',
    severity: 'warn',
    message: `series '${seriesId}' has the authored ${authoredSource} colour ${authored}, which reaches ${lineBandContrast(theme, start).toFixed(2)}:1 against the page and band; it is drawn as ${drawn} (${lineBandContrast(theme, drawn).toFixed(2)}:1, floor ${BAND_STROKE_CONTRAST_FLOOR.toFixed(1)}:1)`,
    suggest: 'choose a darker colour or a lighter band',
  }];
}
export const contextPaintAtShare = (inkShare: number): Paint =>
  inkShare === 0
    ? { token: 'neutralLight' }
    : mixedPaint({ token: 'neutralLight' }, { token: 'markInk' }, 1 - inkShare, 'neutralLight');
function lineContextPaint(theme: Theme, rank: number, contextRungCount: number, seriesId: string): Paint {
  const paintCss = (paint: Paint) => paintColor(theme, paint);
  const clearsBandContrast = (paint: Paint) => clearsLineBand(theme, paint);
  let minimumSafeShare: number | undefined;
  for (let step = 0; step <= 200; step++) {
    const share = step / 200;
    const candidate = contextPaintAtShare(share);
    if (clearsBandContrast(candidate)) {
      minimumSafeShare = share;
      break;
    }
  }
  if (minimumSafeShare === undefined) {
    throw new NormalizeError(
      'line-band-contrast-exhausted',
      'annotations',
      `series '${seriesId}' cannot reach ${BAND_STROKE_CONTRAST_FLOOR.toFixed(1)}:1 against the page and band`,
      'use a stronger ink token or lighter band',
    );
  }
  const basePaint = contextPaintAtShare(minimumSafeShare);
  const availableContrast = contrastRatio(paintCss(basePaint), paintCss({ token: 'markInk' }));
  const rungSeparation = Math.pow(availableContrast, 1 / Math.max(1, contextRungCount));
  if (rungSeparation < CONTEXT_STROKE_SEPARATION_FLOOR) {
    throw new NormalizeError(
      'line-band-hierarchy-exhausted',
      'annotations',
      `${contextRungCount} context levels leave ${rungSeparation.toFixed(2)}:1 between strokes after band contrast`,
      `use fewer series, a lighter band, or ${CONTEXT_STROKE_SEPARATION_FLOOR.toFixed(1)}:1 per level`,
    );
  }
  const targetFromBase = Math.pow(rungSeparation, rank);
  let separatedShare: number | undefined;
  for (let step = Math.ceil(minimumSafeShare * 200); step <= 200; step++) {
    const share = step / 200;
    if (contrastRatio(paintCss(basePaint), paintCss(contextPaintAtShare(share))) >= targetFromBase) {
      separatedShare = share;
      break;
    }
  }
  if (separatedShare === undefined) {
    throw new NormalizeError(
      'line-band-hierarchy-exhausted',
      'annotations',
      `series '${seriesId}' cannot separate context levels after band contrast`,
      'use fewer context series or a lighter band',
    );
  }
  return contextPaintAtShare(separatedShare);
}

function lineApartPaint(theme: Theme, share: number, top: number, apartFrom: readonly Paint[], darker?: { share: number; pairs: ReadonlyArray<readonly [number, number]> }): Paint {
  if (darker && darker.pairs.every(([a, b]) =>
    palettePerceptualDistance(paintColor(theme, contextPaintAtShare(a)), paintColor(theme, contextPaintAtShare(b))) >= PALETTE_NORMAL_FLOOR)) share = darker.share;
  const others = apartFrom.map((paint) => paintColor(theme, paint));
  let step = Math.round(share * 100);
  while (step < Math.round(top * 100) && others.some((other) =>
    palettePerceptualDistance(paintColor(theme, contextPaintAtShare(step / 100)), other) < PALETTE_NORMAL_FLOOR)) step++;
  return contextPaintAtShare(step / 100);
}

function lineForecastPaint(paint: Paint, theme: Theme, crossesBand: boolean): Paint {
  const floor = 3;
  for (let share = 0.8; share < 1; share += 0.025) {
    const candidate = mixedPaint(paint, { token: 'background' }, share, 'token' in paint ? paint.token : 'neutral');
    if (contrastRatio(paintColor(theme, candidate), theme.color.background) >= floor && (!crossesBand || clearsLineBand(theme, candidate))) return candidate;
  }
  return contrastRatio(paintColor(theme, paint), theme.color.background) >= floor
    ? paint : lineBandPaint(theme, paint, 'forecast');
}

interface FanPaintStep { paint: Paint; css: string }
function paintAmount(target: number, baseCss: string, background: string): number {
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (contrastRatio(tint(baseCss, mid, background), background) > target) lo = mid;
    else hi = mid;
  }
  let amount = (lo + hi) / 2;
  while (amount > 0 && contrastRatio(tint(baseCss, amount, background), background) < target) amount = Math.max(0, amount - 1 / 512);
  return amount;
}

function fanPaintStep(centrePaint: Paint, baseCss: string, background: string, amount: number): FanPaintStep {
  const paint: Paint = 'css' in centrePaint
    ? mixedPaint(centrePaint, { token: 'background' }, 1 - amount, 'highlight')
    : { ...centrePaint, tint: amount };
  return { paint, css: tint(baseCss, amount, background) };
}

function preferredFanPaints(
  centrePaint: Paint, baseCss: string, background: string, showBounds: boolean,
): FanPaintStep[] | undefined {
  const amounts = [0.82, 0.65]; // outer 18% and inner 35% of the central colour
  if (showBounds) {
    const innerContrast = contrastRatio(tint(baseCss, amounts[1]!, background), background);
    const centreContrast = contrastRatio(baseCss, background);
    amounts.push(paintAmount(Math.sqrt(innerContrast * centreContrast), baseCss, background));
  }
  const ladder = amounts.map((amount) => fanPaintStep(centrePaint, baseCss, background, amount));
  const colors = [background, ...ladder.map((step) => step.css), baseCss];
  return colors.slice(1).every((color, index) => contrastRatio(colors[index]!, color) >= 1.2)
    ? ladder : undefined;
}


export function fanPaintSteps(theme: Theme, centrePaint: Paint, bandCount: number, showBounds: boolean, seriesId: string, deEmphasized: boolean): FanPaintStep[] {
  const floor = 1.2;
  const baseCss = paintColor(theme, centrePaint);
  const background = theme.color.background;
  const cBase = contrastRatio(baseCss, background);
  let capacity = 0;
  for (let acc = floor; acc <= cBase + 1e-9; acc *= floor) capacity++;
  const needed = bandCount + 1 + (showBounds ? 1 : 0);
  const rungs = Math.max(needed, Math.min(5, capacity));
  if (capacity < needed) throw new NormalizeError(
    'fan-tint-exhausted',
    'fan.bands',
    `series '${seriesId}' (${baseCss}) has ${cBase.toFixed(2)}:1 contrast on '${theme.name}': ${capacity} distinguishable washes at ${floor.toFixed(2)}:1; ${bandCount} bands plus centre${showBounds ? ' and bounds' : ''} need ${needed}`,
    `use fewer bands${showBounds ? ', disable showBounds to save one rung' : ''}${deEmphasized ? `, highlight '${seriesId}'` : ''}, or a darker fill; the current washes cannot be distinguished`,
  );
  const preferred = bandCount === 2 ? preferredFanPaints(centrePaint, baseCss, background, showBounds) : undefined;
  if (preferred) return preferred;
  const fanLadder: FanPaintStep[] = [];
  for (let i = 1; i <= bandCount + (showBounds ? 1 : 0); i++) {
    const amount = paintAmount(Math.pow(cBase, i / rungs), baseCss, background);
    fanLadder.push(fanPaintStep(centrePaint, baseCss, background, amount));
  }
  return fanLadder;
}

export const linePaints: PaintRecipes = {
  colors: {
    ...storyPaints.colors,
    'line-apart': (theme, source) => paintColor(theme, lineApartPaint(theme, source.share, source.top, source.apartFrom, source.darker)),
    'line-band': (theme, source) => paintColor(theme, lineBandPaint(theme, source.base, source.seriesId)),
    'line-forecast': (theme, source) => paintColor(theme, lineForecastPaint(source.base, theme, source.crossesBand)),
    'line-context': (theme, source) => paintColor(theme, lineContextPaint(theme, source.rank, source.rungCount, source.seriesId)),
    'fan-step': (theme, source) => paintColor(theme, fanPaintSteps(theme, source.base, source.bandCount, source.showBounds, source.seriesId, source.deEmphasized)[source.index]!.paint),
  },
  warnings: { 'line-band-authored-contrast': (theme, rule) => lineBandAuthoredWarnings(theme, rule.base, rule.seriesId, rule.authoredSource, rule.authored) },
};
