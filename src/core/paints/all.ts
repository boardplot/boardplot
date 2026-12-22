import { linkPaintRecipes, type PaintRecipes } from '../paintRecipes';
import { bartablePaints } from './bartable';
import { bulletPaints } from './bullet';
import { geoPaints } from './geo';
import { focusPaints } from './focus';
import { funnelPaints } from './funnel';
import { linePaints } from './line';
import { piePaints } from './pie';
import { sankeyPaints } from './sankey';
import { statusPaints } from './status';
import { surfacePaints } from './surface';
import { tablePaints } from './table';
import { treemapPaints } from './treemap';

const all = [bartablePaints, bulletPaints, funnelPaints, geoPaints, focusPaints, linePaints, piePaints, sankeyPaints, statusPaints, surfacePaints, tablePaints, treemapPaints];

/** The recipes of every chart type, for a picture that is drawn without the cores of the types in it. */
export const allPaints: PaintRecipes = {
  colors: Object.assign({}, ...all.map((recipes) => recipes.colors)),
  warnings: Object.assign({}, ...all.map((recipes) => recipes.warnings)),
};

export const linkAllPaintRecipes = (): void => linkPaintRecipes(allPaints);
