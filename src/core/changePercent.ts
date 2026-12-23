import { numberMinus } from './numberMarks';
import { roundHalfUp } from './formatPrecision';
import { formatPercent } from './format';

/**
 * A relative change in percent, signed: the one change face. A change that prints at 1000 % or more reads ">999%" (below −1000 %,
 * "<−999%"); "+181,874.2%" is a ratio no reader compares.
 */
export function changePercentText(percent: number, decimals: number, locale?: string): string {
  if (Number.isFinite(percent) && Number(roundHalfUp(Math.abs(percent), decimals)) >= 1000) return percent > 0 ? '>999%' : `<${numberMinus(locale)}999%`;
  return formatPercent(percent, decimals, true, locale);
}
