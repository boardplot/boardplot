/**
 * Internal option: the value scale a grid settles for the bar and dot panels of one scale group. `left` and
 * `right` are the px a panel gives up beside its plot, `domain` the values its plot spans. A panel also reports the domain it drew
 * under this key. Authored JSON cannot set it.
 */
export const VALUE_FIT = Symbol('valueFit');

export interface ValueFit {
  left: number;
  right: number;
  domain?: [number, number];
}

export const valueFitOf = (options: object): ValueFit | undefined => (options as { [VALUE_FIT]?: ValueFit })[VALUE_FIT];
