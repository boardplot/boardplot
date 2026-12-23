import type { Paint } from '../../types/scene';

/**
 * What the key of a series takes from its drawn marks: the look they all share. Where they differ,
 * nothing while one of them wears the series' own paint, else the paint most of them wear, the first on a tie.
 */
export function keyLook<P extends string>(
  looks: readonly { paint: Paint; pattern?: P; outline?: boolean }[], css: (paint: Paint) => string, own: Paint,
): { paint?: Paint; pattern?: P } {
  const [first] = looks;
  if (!first) return {};
  // Two theme colours that agree in one theme can differ in the next, so a repaint would keep a wrong choice.
  const name = (paint: Paint) => 'css' in paint ? css(paint) : JSON.stringify(paint);
  const worn = new Map<string, { paint: Paint; count: number }>();
  for (const { paint } of looks) {
    const color = name(paint);
    const entry = worn.get(color);
    if (entry) entry.count++;
    else worn.set(color, { paint, count: 1 });
  }
  if (worn.size === 1 && looks.every((look) => look.pattern === first.pattern && look.outline === first.outline)) return { paint: first.paint, pattern: first.pattern };
  return worn.has(name(own)) ? {} : { paint: [...worn.values()].reduce((most, entry) => entry.count > most.count ? entry : most).paint };
}
