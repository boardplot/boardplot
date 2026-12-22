import type { Geometry } from '../types/scene';

function normalizedScaleText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase().replace(/\s+/g, ' ');
  return normalized || null;
}

/**
 * The unit and format a panel reads against, or null when its own series
 * disagree. The grid layout calls this for its panels; the coordinator calls it
 * for standalone members, so both judge compatibility by one rule.
 */
export function scalePanelSemantics(
  panel: { type?: string; data?: unknown; options?: Record<string, unknown> | undefined },
): { unit: string | null; format: string | null } | null {
  const panelOptions = panel.options ?? {};
  const series =
    panel.data && typeof panel.data === 'object' && !Array.isArray(panel.data)
      ? (panel.data as { series?: unknown }).series
      : undefined;
  if (!Array.isArray(series) || series.length === 0) {
    return {
      unit: normalizedScaleText(panelOptions.unit),
      format: normalizedScaleText(panelOptions.format),
    };
  }
  const dataSeries = series.filter(
    (entry) =>
      entry && typeof entry === 'object' && !Array.isArray(entry) &&
      (entry as { role?: unknown }).role !== 'reference',
  ) as Record<string, unknown>[];
  const units = new Set(
    dataSeries.map((entry) => normalizedScaleText(entry.unit ?? panelOptions.unit)),
  );
  const formats = new Set(
    dataSeries.map((entry) => normalizedScaleText(entry.format ?? panelOptions.format)),
  );
  if (units.size > 1 || formats.size > 1) return null;
  return {
    unit: units.values().next().value ?? normalizedScaleText(panelOptions.unit),
    format: formats.values().next().value ?? normalizedScaleText(panelOptions.format),
  };
}

/** Recover the rendered linear y-domain (or x-domain) from two numeric ticks and the plot bounds. */
export function inferLinearYDomain(geometry: Geometry<object, object>, axisName: 'x' | 'y' = 'y'): [number, number] | null {
  const ticks = geometry.axes
    .find((axis) => axis.axis === axisName)
    ?.ticks.filter((tick): tick is typeof tick & { at: number } => typeof tick.at === 'number');
  if (!ticks || ticks.length < 2) return null;
  const a = ticks[0]!;
  const b = ticks.find((tick) => tick.pos !== a.pos);
  if (!b) return null;
  const valueAt = (position: number) => a.at + ((position - a.pos) * (b.at - a.at)) / (b.pos - a.pos);
  const roundDomain = (value: number): number => Math.round(value * 1e9) / 1e9;
  const [start, length] = axisName === 'y' ? [geometry.plot.y, geometry.plot.h] : [geometry.plot.x, geometry.plot.w];
  const bounds = [valueAt(start), valueAt(start + length)].map(roundDomain);
  return [Math.min(bounds[0]!, bounds[1]!), Math.max(bounds[0]!, bounds[1]!)];
}
