import { linkPaintRecipes, type PaintRecipes } from '../paintRecipes';
import { bartableRecipes } from './bartable';
import { bulletRecipes } from './bullet';
import { geoRecipes } from './geo';
import { focusRecipes } from './focus';
import { funnelRecipes } from './funnel';
import { lineRecipes } from './line';
import { pieRecipes } from './pie';
import { sankeyRecipes } from './sankey';
import { statusRecipes } from './status';
import { surfaceRecipes } from './surface';
import { tableRecipes } from './table';
import { treemapRecipes } from './treemap';

const all = [bartableRecipes, bulletRecipes, funnelRecipes, geoRecipes, focusRecipes, lineRecipes, pieRecipes, sankeyRecipes, statusRecipes, surfaceRecipes, tableRecipes, treemapRecipes];

/** The recipes of every chart type, for a picture that is drawn without the cores of the types in it. */
export const allRecipes: PaintRecipes = {
  colors: Object.assign({}, ...all.map((recipes) => recipes.colors)),
  warnings: Object.assign({}, ...all.map((recipes) => recipes.warnings)),
};

export const linkAllPaintRecipes = (): void => linkPaintRecipes(allRecipes);
