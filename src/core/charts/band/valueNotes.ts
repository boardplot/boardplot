/** Combo's line ends and its hidden totals: no layout reads a request to keep a seat, so the first one stands. */
export const keepBandTotals = <O, G>(options: O, layout: (options: O) => G): G => layout(options);
