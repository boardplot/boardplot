import { assertEmbeddedImage } from '../image';
import type { Geometry, SceneNode } from '../types/scene';

type Text = Extract<SceneNode, { t: 'text' }>;
type RunFault = 'lineRuns' | 'empty' | 'object' | 'text' | 'weight' | 'join';
type Reject = (detail: string) => never;

/** Keep the exporter's detailed field paths and extra attribute checks out of the browser. */
interface SvgChecks {
  lineCap: (label: string, value?: string) => void;
  run: (node: Text, fault: RunFault, line: number, index: number) => never;
  path: (node: Extract<SceneNode, { t: 'path' }>, token: string) => never;
}

function checkRuns(node: Text, reject: Reject, svg?: SvgChecks): void {
  const { lines, lineRuns, runs } = node;
  const fail = (fault: RunFault, line = 0, index = 0): never => {
    if (svg) return svg.run(node, fault, line, index);
    if (fault === 'lineRuns') return reject(`text lineRuns ${node.id}`);
    return reject(`text runs ${node.id}${fault === 'join' ? ' — lines = concatenated runs' : ''}`);
  };
  if (lineRuns !== undefined && (runs !== undefined || !Array.isArray(lineRuns) || lineRuns.length !== lines.length)) fail('lineRuns');
  const lists = lineRuns ?? [runs!];
  for (let i = 0; i < lists.length; i++) {
    const list = lists[i]!;
    if (!Array.isArray(list) || !list.length) fail('empty', i);
    let joined = '';
    // Index iteration visits sparse holes at this public boundary.
    for (let j = 0; j < list.length; j++) {
      const run = list[j]!;
      if (!run || typeof run !== 'object') fail('object', i, j);
      if (typeof run.text !== 'string') fail('text', i, j);
      if (run.weight !== undefined && (!Number.isFinite(run.weight) || run.weight < 1 || run.weight > 1000)) fail('weight', i, j);
      joined += run.text;
    }
    if ((!lineRuns && lines.length !== 1) || lines[i] !== joined) fail('join', i);
  }
}

/** React also checks the structure of externally supplied scenes before writing any markup. */
export function validateScene(geometry: Pick<Geometry, 'size' | 'scene' | 'a11y'>, reject: Reject, svg?: SvgChecks): void {
  function number(id: string, key: string, value: number | undefined, min?: number, optional = false): void {
    if (value === undefined && (optional || svg)) return;
    if (value === undefined || !Number.isFinite(value) || (min !== undefined && value < min)) reject(`numeric ${id}.${key} '${String(value)}'`);
  }
  function rect(id: string, box: { x: number; y: number; w: number; h: number }): void {
    if (!box || typeof box !== 'object') reject(id);
    number(id, 'x', box.x);
    number(id, 'y', box.y);
    number(id, 'w', box.w, 0);
    number(id, 'h', box.h, 0);
  }

  if (!geometry || typeof geometry !== 'object') reject('root');
  number('size', 'width', geometry.size?.width, 0);
  number('size', 'height', geometry.size?.height, 0);
  if (!Array.isArray(geometry.scene)) reject('scene');
  if (!svg && (typeof geometry.a11y?.title !== 'string' || typeof geometry.a11y.desc !== 'string')) reject('a11y title/description');
  const ids = svg ? undefined : new Set<string>();
  for (const node of geometry.scene) {
    if (ids) {
      if (!node || typeof node !== 'object' || typeof node.id !== 'string' || !node.id.length) reject('scene node id');
      if (ids.has(node.id)) reject(`duplicate node id '${node.id}'`);
      ids.add(node.id);
    }
    const { id, opacity } = node;
    if (svg) number(id, 'tx', node.tx, undefined, true);
    if (opacity !== undefined && !(Number.isFinite(opacity) && opacity >= 0 && opacity <= 1)) {
      if (svg) throw new Error(`invalid geometry opacity ${id}`);
      reject(`numeric ${id}.opacity '${String(opacity)}'`);
    }
    if (!svg) number(id, 'tx', node.tx, undefined, true);
    number(id, 'ty', node.ty, undefined, true);
    switch (node.t) {
      case 'image':
        rect(`${id}.rect`, node.rect);
        assertEmbeddedImage(node.src);
        break;
      case 'rect':
        rect(`${id}.rect`, node.rect);
        number(id, 'strokeWidth', node.strokeWidth, 0, true);
        number(id, 'radius', node.radius, 0, true);
        break;
      case 'line':
      case 'path':
        if (node.t === 'line') {
          number(id, 'x1', node.x1);
          number(id, 'y1', node.y1);
          number(id, 'x2', node.x2);
          number(id, 'y2', node.y2);
        } else {
          // Coordinates are already serialized. XML escaping stays with the exporter.
          if (!svg && typeof node.d !== 'string') reject(`path ${id}.d`);
          const match = /NaN|Infinity/.exec(node.d);
          if (match) {
            if (svg) svg.path(node, match[0]);
            reject(`path ${id}.d`);
          }
        }
        number(id, 'width', node.width, 0, node.t === 'path');
        node.dash?.forEach((value, i) => number(id, svg ? `dash[${i}]` : `dash.${i}`, value, 0));
        if (svg && node.lineCap !== undefined) svg.lineCap(`${id}.lineCap`, node.lineCap);
        break;
      case 'circle':
        number(id, 'cx', node.cx);
        number(id, 'cy', node.cy);
        number(id, 'r', node.r, 0);
        break;
      case 'text': {
        const { font } = node;
        number(id, 'x', node.x);
        number(id, 'y', node.y);
        if (!svg) {
          if (!Array.isArray(node.lines) || node.lines.some(line => typeof line !== 'string')) reject(`text lines ${id}`);
          if (node.runs !== undefined || node.lineRuns !== undefined) checkRuns(node, reject);
        }
        number(id, 'font.size', font?.size, 0);
        number(id, 'font.weight', font?.weight, 0);
        if (svg && font.style !== undefined && font.style !== 'normal' && font.style !== 'italic') reject(`font style ${id}`);
        number(id, 'font.lineHeight', font?.lineHeight, 0, true);
        number(id, 'font.letterSpacing', font?.letterSpacing, undefined, true);
        if (svg && (node.runs !== undefined || node.lineRuns !== undefined)) checkRuns(node, reject, svg);
        if (node.backing) rect(`${id}.backing`, node.backing);
        break;
      }
      default:
        reject(`node type '${String((node as { t?: unknown }).t)}'`);
    }
  }
}

export const svgChecks: SvgChecks = {
  lineCap(label, value) {
    if (value !== 'butt' && value !== 'round' && value !== 'square') throw new Error(`invalid SVG lineCap ${label} '${value}'`);
  },
  path(node, token) {
    throw new Error(`invalid SVG path ${node.id}.d: non-finite coordinate '${token}' in '${node.d.slice(0, 60)}'`);
  },
  run(node, fault, line, index) {
    const field = node.lineRuns ? `lineRuns[${line}]` : 'runs';
    const name = `${node.id}.${field}[${index}]`;
    switch (fault) {
      case 'lineRuns': throw new Error(`invalid SVG text lineRuns ${node.id} — one run list per line, without runs`);
      case 'empty': throw new Error(`invalid SVG text ${field} ${node.id} — expected a non-empty array`);
      case 'object': throw new Error(`invalid SVG text run ${name} — expected an object`);
      case 'text': throw new Error(`invalid SVG text run ${name}.text — expected a string`);
      case 'weight': {
        const value = (node.lineRuns?.[line] ?? node.runs)![index]!.weight!;
        throw new Error(`invalid SVG numeric ${name}.weight '${String(value)}'${typeof value === 'number' && Number.isFinite(value) && value > 1000 ? ' — above 1000' : ''}`);
      }
      case 'join': throw new Error(`invalid SVG text ${field} ${node.id} — lines must equal the concatenated run texts`);
    }
  },
};
