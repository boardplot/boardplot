import { linkPaintRecipes, type PaintRecipes } from '../paintRecipes';
import { bartablePaints } from './bartable/paintRecipes';
import { bulletPaints } from './bullet/paintRecipes';
import { geoPaints } from './geoPaints';
import { focusPaints } from './grid/focusPaints';
import { funnelPaints } from './funnel/paintRecipes';
import { linePaints } from './line/paintRecipes';
import { piePaints } from './pie/paintRecipes';
import { sankeyPaints } from './sankey/paintRecipes';
import { statusPaints } from './status/paintRecipes';
import { surfacePaints } from './surfacePaints';
import { tablePaints } from './table/paintRecipes';
import { treemapPaints } from './treemap/paintRecipes';

const all = [bartablePaints, bulletPaints, funnelPaints, geoPaints, focusPaints, linePaints, piePaints, sankeyPaints, statusPaints, surfacePaints, tablePaints, treemapPaints];

/** The recipes of every chart type, for a picture that is drawn without the cores of the types in it. */
export const allPaints: PaintRecipes = {
  colors: Object.assign({}, ...all.map((recipes) => recipes.colors)),
  warnings: Object.assign({}, ...all.map((recipes) => recipes.warnings)),
};

export const linkAllPaintRecipes = (): void => linkPaintRecipes(allPaints);
