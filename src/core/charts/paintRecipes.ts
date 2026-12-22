import { linkPaintRecipes, type PaintRecipes } from '../paintRecipes';
import { bartablePaints } from './bartable/paintRecipes';
import { bulletPaints } from './bullet/paintRecipes';
import { geoPaints } from './geoPaints';
import { focusPaints } from './grid/focusPaints';
import { linePaints } from './line/paintRecipes';
import { piePaints } from './pie/paintRecipes';
import { statusPaints } from './status/paintRecipes';
import { treemapPaints } from './treemap/paintRecipes';

const all = [bartablePaints, bulletPaints, geoPaints, focusPaints, linePaints, piePaints, statusPaints, treemapPaints];

/** The recipes of every chart type, for a picture that is drawn without the cores of the types in it. */
export const allPaints: PaintRecipes = {
  colors: Object.assign({}, ...all.map((recipes) => recipes.colors)),
  warnings: Object.assign({}, ...all.map((recipes) => recipes.warnings)),
};

export const linkAllPaintRecipes = (): void => linkPaintRecipes(allPaints);
