import { linkAllPaintRecipes } from '../core/charts/paintRecipes';
import { SceneRenderer as Scene } from './SceneRenderer';

/** `SceneRenderer` for a page that may hold no chart core: the scene it draws can be of any type. */
export const SceneRenderer: typeof Scene = (props) => {
  linkAllPaintRecipes();
  return Scene(props);
};
