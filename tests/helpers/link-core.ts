/**
 * Links the two core modules a browser chart entry fetches on demand
 * (`src/core/deferred`): the annotation placement pass and the checks a
 * patched theme goes through. Also links the colour recipes of every chart
 * type, which a chart's core brings: a test may call a layout without its core.
 *
 * A test that lays a chart out through the core API is a CLI-shaped graph,
 * and this is exactly what the CLI, the MCP server, `boardplot`,
 * `boardplot/validate` and `react/prepare` import. A test that wants
 * the on-demand behaviour instead simply does not import this.
 */
import '../../src/core/annotateEngine';
import '../../src/core/themeShapeRules';
import { linkAllPaintRecipes } from '../../src/core/charts/paintRecipes';

linkAllPaintRecipes();
