import { strokeToken, dashToken } from '../../theme';
import type { Theme } from '../../types/theme';
import { boundsOf, inflate, rectCenter, rectContains, rectsOverlap, type Point, type Rect } from '../../geometry';
import type {
  DiagramEdge,
  DiagramNode,
  DiagramPort,
  ResolvedDiagramEdge,
  ResolvedDiagramEndpoint,
  ResolvedDiagramPort,
} from '../../types/diagram';
import type { LintWarning, Paint, SceneNode } from '../../types/scene';
import { compareDiagramIds, diagramSceneId } from './ids';
import type { FixedRoute } from './orgChart';
import {
  edgeOwner,
  type DiagramPalette,
  MinHeap,
  pathBounds,
  pointInRect,
  polylinePath,
  q,
  qPoint,
  qRect,
  segmentBounds,
} from './primitives';
import { pushAll } from '../../arrays';

interface RouteDiagramInput {
  preset: string;
  nodes: readonly DiagramNode[];
  nodeRects: ReadonlyMap<string, Rect>;
  edges: readonly DiagramEdge[];
  plot: Rect;
  clearance: number;
  labelSizes: ReadonlyMap<string, { width: number; height: number; wrapped?: Array<{ width: number; height: number }> }>;
  reserved: readonly Rect[];
  palette: DiagramPalette;
  /** Routes a preset drew itself (the compact org chart): used as given. */
  fixedRoutes?: ReadonlyMap<string, FixedRoute>;
  /** The paint of an edge without its own role, in place of the leader. */
  edgePaint?: Paint;
}

interface RouteDiagramResult {
  edges: ResolvedDiagramEdge[];
  scene: SceneNode[];
  warnings: LintWarning[];
  portsByNode: Map<string, ResolvedDiagramPort[]>;
  labelBoxes: Map<string, Rect>;
  claims: Array<{ rect: Rect; edgeId: string; part: string }>;
}

interface PortCandidate {
  port: ResolvedDiagramPort;
  explicit: boolean;
}

interface CandidateRoute {
  points: Point[];
  bends: number;
  crossings: number;
  length: number;
}

/** One edge's obstacles are fixed across all of its port pairs and routes. */
class RouteObstacles {
  private readonly horizontal = new Map<number, readonly Rect[]>();
  private readonly vertical = new Map<number, readonly Rect[]>();
  private readonly pointRows = new Map<number, readonly Rect[]>();

  constructor(readonly rects: readonly Rect[]) {}

  contains(point: Point): boolean {
    let row = this.pointRows.get(point.y);
    if (!row) {
      row = this.rects.filter(rect => point.y > rect.y && point.y < rect.y + rect.h);
      this.pointRows.set(point.y, row);
    }
    return row.some(rect => pointInsideOpenRect(point, rect));
  }

  blocks(a: Point, b: Point): boolean {
    const horizontal = a.y === b.y;
    if (!horizontal && a.x !== b.x) {
      return this.rects.some(rect => segmentIntersectsOpenRect(a, b, rect));
    }
    const index = horizontal ? this.horizontal : this.vertical;
    const coordinate = horizontal ? a.y : a.x;
    let candidates = index.get(coordinate);
    if (!candidates) {
      candidates = this.rects.filter(rect => {
        const start = (horizontal ? rect.y : rect.x) + 1e-6;
        const span = Math.max(0, (horizontal ? rect.h : rect.w) - 2e-6);
        // Match the parallel-axis checks in segmentIntersectsOpenRect,
        // including its epsilon and zero-width rectangle behavior.
        return !(coordinate - start < 0 || start + span - coordinate < 0);
      });
      index.set(coordinate, candidates);
    }
    return candidates.some(rect => segmentIntersectsOpenRect(a, b, rect));
  }
}

export function routeDiagramEdges(theme: Theme, input: RouteDiagramInput): RouteDiagramResult {
  const nodeById = new Map(input.nodes.map((node) => [node.id, node]));
  const portsByNode = new Map<string, ResolvedDiagramPort[]>();
  const warnings: LintWarning[] = [];
  const resolved: ResolvedDiagramEdge[] = [];
  const scene: SceneNode[] = [];
  const claims: RouteDiagramResult['claims'] = [];
  const labelBoxes = new Map<string, Rect>();
  const acceptedSegments: Segment[] = [];
  const used = new Map<string, number>();
  const reserved = [...input.reserved];
  const warn = (code: string, edgeId: string, message: string, severity: LintWarning['severity'] = 'warn') =>
    warnings.push({ code, severity, message, owner: edgeOwner(edgeId) });

  for (const edge of [...input.edges].sort((a, b) => compareDiagramIds(a.id, b.id))) {
    const sourceNode = nodeById.get(edge.source.nodeId)!;
    const targetNode = nodeById.get(edge.target.nodeId)!;
    const sourceRect = input.nodeRects.get(sourceNode.id)!;
    const targetRect = input.nodeRects.get(targetNode.id)!;
    const sourceCandidates = endpointCandidates(sourceNode, sourceRect, edge.source.portId, 'source', used);
    const targetCandidates = endpointCandidates(targetNode, targetRect, edge.target.portId, 'target', used);
    const requested = edge.routing ?? 'orthogonal';
    const fixed = input.fixedRoutes?.get(edge.id);
    if (fixed) {
      const points = fixed.points;
      const start = points[0]!;
      const end = points.at(-1)!;
      const at = (side: Side, point: Point, rect: Rect) => ({
        side, offset: side === 'left' || side === 'right' ? (point.y - rect.y) / rect.h : (point.x - rect.x) / rect.w,
      });
      const sourcePort = resolvePort(sourceNode.id, sourceRect, { id: 'auto:org-out', at: at(fixed.sourceSide ?? 'bottom', start, sourceRect), intent: 'out' }, true);
      const targetPort = resolvePort(targetNode.id, targetRect, { id: 'auto:org-in', at: at(fixed.targetSide, end, targetRect), intent: 'in' }, true);
      const edgeResult: ResolvedDiagramEdge = {
        id: edge.id,
        source: endpoint({ ...sourcePort, point: start }, points[1] ?? end, input.clearance),
        target: endpoint({ ...targetPort, point: end }, points.at(-2) ?? start, input.clearance),
        requestedRouting: requested,
        actualRouting: requested,
        route: {
          kind: 'polyline',
          points,
          segments: segmentsOf(points),
          bounds: pathBounds(points, strokeWidth(theme, edge)),
        },
        bends: countBends(points),
        crossings: 0,
        sceneNodeIds: [],
        ...(fixed.labelBox ? { labelBox: fixed.labelBox } : {}),
      };
      if (fixed.labelBox) labelBoxes.set(edge.id, fixed.labelBox);
      edgeResult.sceneNodeIds = emitRouteScene(theme, edge, edgeResult, scene, claims, input, warn, input.edgePaint);
      resolved.push(edgeResult);
      recordPorts({ ...sourcePort, point: start }, { ...targetPort, point: end }, portsByNode, used);
      continue;
    }

    if (input.preset === 'circular-process' && requested === 'curved') {
      const circular = circularRoute(edge, sourceCandidates[0]!, targetCandidates[0]!, sourceNode, targetNode, input);
      circular.sceneNodeIds = emitRouteScene(theme, edge, circular, scene, claims, input, warn, input.edgePaint);
      resolved.push(circular);
      recordPorts(sourceCandidates[0]!.port, targetCandidates[0]!.port, portsByNode, used);
      continue;
    }

    const hard = input.nodes.map((node) => {
      const rect = input.nodeRects.get(node.id)!;
      return node.id === sourceNode.id || node.id === targetNode.id
        ? rect
        : inflate(rect, input.clearance);
    });
    pushAll(hard, reserved.map((rect) => inflate(rect, input.clearance / 2)));
    const obstacles = new RouteObstacles(hard);
    // Every port pair uses the same obstacle channels. Equal snapped
    // coordinates produce identical candidates, so keep only the first.
    const channels = {
      x: [...new Set([input.plot.x + input.clearance, input.plot.x + input.plot.w - input.clearance,
        ...hard.flatMap(rect => [rect.x, rect.x + rect.w])].map(q))],
      y: [...new Set([input.plot.y + input.clearance, input.plot.y + input.plot.h - input.clearance,
        ...hard.flatMap(rect => [rect.y, rect.y + rect.h])].map(q))],
    };

    let best:
      | {
          candidate: CandidateRoute;
          source: PortCandidate;
          target: PortCandidate;
          degraded: boolean;
          selectionCost: number;
          automaticCount: number;
        }
      | undefined;
    // The most promising port pairs route first. A pair whose lower bound is above the best route cannot win.
    const pairs = sourceCandidates.flatMap((source) => targetCandidates.map((target) => {
      const direction = endpointDirectionCost(source.port, target.port, sourceRect, targetRect, input.clearance);
      return { source, target, direction, least: direction + leastRouteCost(source.port, target.port) };
    })).sort((a, b) => a.least - b.least);
    for (const { source, target, direction, least } of pairs) {
      if (best && least > best.selectionCost + 1e-6) break;
      const candidate = routePair(
        input.preset,
        requested,
        source.port,
        target.port,
        edge,
        obstacles,
        input.plot,
        input.clearance,
        acceptedSegments,
        channels,
        best ? best.selectionCost - direction + 1e-6 : Infinity,
      );
      if (!candidate) continue;
      const degraded =
        requested === 'curved' ||
        (requested === 'straight' && candidate.bends > 0) ||
        (requested === 'elbow' && candidate.bends > 1);
      const selectionCost = routeCost(candidate) + direction;
      const automaticCount = Number(!source.explicit) + Number(!target.explicit);
      if (!best || (selectionCost - best.selectionCost
        || candidate.bends - best.candidate.bends
        || candidate.crossings - best.candidate.crossings
        || automaticCount - best.automaticCount
        || compareDiagramIds(serializePoints(candidate.points), serializePoints(best.candidate.points))
        || compareDiagramIds(`${source.port.portId}\u0000${target.port.portId}`, `${best.source.port.portId}\u0000${best.target.port.portId}`)) < 0
      ) best = { candidate, source, target, degraded, selectionCost, automaticCount };
    }

    if (!best) {
      warn('diagram-route-unresolved', edge.id, `edge '${edge.id}' has no obstacle-safe route`, 'error');
      continue;
    }
    if (best.degraded) {
      warn('diagram-route-degraded', edge.id, `edge '${edge.id}' requested ${requested} routing and used orthogonal routing to preserve clearance`);
    }
    for (const [end, selected, candidates] of [
      ['source', best.source, sourceCandidates],
      ['target', best.target, targetCandidates],
    ] as const) {
      if (selected.explicit || !candidates.some((candidate) => candidate.explicit)) continue;
      warn('diagram-port-degraded', edge.id, `edge '${edge.id}' used an automatic ${end} port because no authored candidate produced the safest route`);
    }
    if (best.candidate.crossings > 0) {
      warn('diagram-edge-crossing', edge.id, `edge '${edge.id}' has ${best.candidate.crossings} unavoidable crossing${best.candidate.crossings === 1 ? '' : 's'}`);
    }

    const points = simplify(best.candidate.points);
    const sourceEndpoint = endpoint(
      best.source.port,
      points[1] ?? points[0]!,
      edge.arrowStart ? 3 * input.clearance : input.clearance,
    );
    const targetEndpoint = endpoint(
      best.target.port,
      points[points.length - 2] ?? points[points.length - 1]!,
      edge.arrowEnd ? 3 * input.clearance : input.clearance,
    );
    const route = {
      kind: 'polyline' as const,
      points,
      segments: segmentsOf(points),
      bounds: pathBounds(points, strokeWidth(theme, edge)),
    };
    const edgeResult: ResolvedDiagramEdge = {
      id: edge.id,
      source: sourceEndpoint,
      target: targetEndpoint,
      requestedRouting: requested,
      actualRouting: best.degraded ? 'orthogonal' : requested,
      route,
      bends: countBends(points),
      crossings: countCrossings(points, acceptedSegments),
      sceneNodeIds: [],
    };
    const labelSize = edge.label ? input.labelSizes.get(edge.id) : undefined;
    if (edge.label && labelSize && input.preset !== 'circular-process') {
      // A label beside the trunk of an issue tree would read as the label of every child, so the edge's own run comes first.
      const trunk = input.preset === 'issue-tree' && edge.target.portId === 'auto:tree-in' ? edge.waypoints?.[1] : undefined;
      const run = trunk && [{ x: input.plot.x + trunk.x * input.plot.w, y: targetEndpoint.point.y }, targetEndpoint.point];
      // A label wider than its run goes to the side that the trunk does not pass.
      const labelBox = run && chooseEdgeLabelBox(run, labelSize, hard, reserved, input.plot, input.clearance, false,
        labelSize.width > run[1]!.x - run[0]!.x && run[1]!.y > sourceEndpoint.point.y)
        || chooseEdgeLabelBox(points, labelSize, hard, reserved, input.plot, input.clearance);
      if (labelBox) {
        edgeResult.labelBox = labelBox;
        labelBoxes.set(edge.id, labelBox);
        reserved.push(labelBox);
      } else {
        warn('diagram-edge-label-unplaced', edge.id, `edge label '${edge.label}' on '${edge.id}' has no collision-free candidate`);
      }
    }
    edgeResult.sceneNodeIds = emitRouteScene(theme, edge, edgeResult, scene, claims, input, warn);
    resolved.push(edgeResult);
    pushAll(acceptedSegments, route.segments);
    recordPorts(best.source.port, best.target.port, portsByNode, used);
  }

  // A cycle's labels see every route and arrowhead, including arrows routed later.
  if (input.preset === 'circular-process') {
    const hard = [...input.nodeRects.values(), ...input.reserved, ...claims.map(claim => claim.rect)]
      .map(rect => inflate(rect, input.clearance));
    for (const edge of resolved) {
      const size = input.labelSizes.get(edge.id);
      if (!size) continue;
      const points = edge.route.kind === 'polyline' ? edge.route.points : sampleQuadratic(edge.route.controlPoints);
      for (const candidate of [size, ...size.wrapped ?? []]) {
        const box = chooseEdgeLabelBox(points, candidate, hard, reserved, input.plot, 2 * input.clearance, true);
        if (!box) continue;
        edge.labelBox = box;
        labelBoxes.set(edge.id, box);
        reserved.push(inflate(box, input.clearance));
        break;
      }
      if (!edge.labelBox) warn('diagram-edge-label-unplaced', edge.id,
        `edge label '${input.edges.find(candidate => candidate.id === edge.id)!.label}' on '${edge.id}' has no collision-free candidate`);
    }
  }

  for (const ports of portsByNode.values()) {
    ports.forEach((port) => {
      port.used = used.get(portKey(port)) ?? 0;
    });
    ports.sort((a, b) => compareDiagramIds(a.portId, b.portId));
  }
  return { edges: resolved, scene, warnings, portsByNode, labelBoxes, claims };
}

type Side = 'top' | 'right' | 'bottom' | 'left';
interface Segment { from: Point; to: Point }
const segmentsOf = (points: readonly Point[]): Segment[] => points.slice(0, -1).map((from, index) => ({ from, to: points[index + 1]! }));

function endpointCandidates(
  node: DiagramNode,
  rect: Rect,
  portId: string | undefined,
  end: 'source' | 'target',
  used: ReadonlyMap<string, number>,
): PortCandidate[] {
  const authored = (node.ports ?? [])
    .filter((port) => !portId || port.id === portId)
    .filter((port) => (end === 'source' ? port.intent !== 'in' : port.intent !== 'out'))
    .filter((port) => port.capacity === undefined || (used.get(`${node.id}\u0000${port.id}`) ?? 0) < port.capacity)
    .map((port) => ({ port: resolvePort(node.id, rect, port, false), explicit: true }));
  if (portId) return authored;
  const automatic = (['top', 'right', 'bottom', 'left'] as const).map((side) => ({
    port: resolvePort(
      node.id,
      rect,
      { id: `auto:${side}`, at: { side }, intent: 'bidi' },
      true,
    ),
    explicit: false,
  }));
  return authored.length > 0 ? [...authored, ...automatic] : automatic;
}

function resolvePort(
  nodeId: string,
  rect: Rect,
  source: DiagramPort,
  automatic: boolean,
): ResolvedDiagramPort {
  let side: Side;
  /** The port's distance along its side, from the left or the top. */
  let along: number;
  if ('side' in source.at) {
    side = source.at.side;
    along = (side === 'top' || side === 'bottom' ? rect.w : rect.h) * (source.at.offset ?? 0.5);
  } else {
    const perimeter = ((source.at.perimeter % 1) + 1) % 1;
    const halfW = rect.w / 2;
    const topRight = halfW;
    const bottomRight = topRight + rect.h;
    const bottomLeft = bottomRight + rect.w;
    const topLeft = bottomLeft + rect.h;
    const distance = perimeter * 2 * (rect.w + rect.h);
    [side, along] = distance <= topRight ? ['top', halfW + distance]
      : distance <= bottomRight ? ['right', Math.min(rect.h, distance - topRight)]
        : distance <= bottomLeft ? ['bottom', rect.w - Math.min(rect.w, distance - bottomRight)]
          : distance <= topLeft ? ['left', rect.h - Math.min(rect.h, distance - bottomLeft)]
            : ['top', Math.min(halfW, distance - topLeft)];
  }
  const [point, normal] = side === 'top' ? [{ x: rect.x + along, y: rect.y }, { x: 0, y: -1 }]
    : side === 'right' ? [{ x: rect.x + rect.w, y: rect.y + along }, { x: 1, y: 0 }]
      : side === 'bottom' ? [{ x: rect.x + along, y: rect.y + rect.h }, { x: 0, y: 1 }]
        : [{ x: rect.x, y: rect.y + along }, { x: -1, y: 0 }];
  return {
    nodeId,
    portId: source.id,
    automatic,
    point: qPoint(point),
    normal,
    intent: source.intent ?? 'bidi',
    capacity: source.capacity,
    used: 0,
  };
}

function routePair(
  preset: string,
  requested: NonNullable<DiagramEdge['routing']>,
  source: ResolvedDiagramPort,
  target: ResolvedDiagramPort,
  edge: DiagramEdge,
  obstacles: RouteObstacles,
  plot: Rect,
  clearance: number,
  accepted: readonly Segment[],
  channels: { x: readonly number[]; y: readonly number[] },
  limit: number,
): CandidateRoute | undefined {
  const escape = ({ point, normal }: ResolvedDiagramPort, arrow: boolean | undefined) => qPoint({
    x: point.x + normal.x * clearance * (arrow ? 3 : 1),
    y: point.y + normal.y * clearance * (arrow ? 3 : 1),
  });
  const sourceEscape = escape(source, edge.arrowStart);
  const targetEscape = escape(target, edge.arrowEnd);
  const acrossX = (x: number) => [sourceEscape, { x: q(x), y: sourceEscape.y }, { x: q(x), y: targetEscape.y }, targetEscape];
  const acrossY = (y: number) => [sourceEscape, { x: sourceEscape.x, y: q(y) }, { x: targetEscape.x, y: q(y) }, targetEscape];
  // Every simple candidate contains these stubs (simplify can only merge
  // collinear segments). Keep the grid fallback's existing stub semantics.
  if (!routeClear([source.point, sourceEscape], obstacles, plot) ||
    !routeClear([targetEscape, target.point], obstacles, plot)) {
    return visibilityGridRoute(source.point, target.point, sourceEscape, targetEscape, obstacles, plot, clearance, accepted, limit);
  }
  const waypoints = (edge.waypoints ?? []).map((point) =>
    qPoint({ x: plot.x + point.x * plot.w, y: plot.y + point.y * plot.h }),
  );

  const candidateBodies: Point[][] = [];
  // A tree turns halfway between its levels.
  if (preset === 'hierarchy') candidateBodies.push(acrossY((source.point.y + target.point.y) / 2));
  if (preset === 'issue-tree') candidateBodies.push(acrossX((source.point.x + target.point.x) / 2));
  if (requested === 'straight') candidateBodies.push([sourceEscape, targetEscape]);
  candidateBodies.push(
    [sourceEscape, { x: targetEscape.x, y: sourceEscape.y }, targetEscape],
    [sourceEscape, { x: sourceEscape.x, y: targetEscape.y }, targetEscape],
    ...channels.x.map(acrossX),
    ...channels.y.map(acrossY),
  );

  const routeBodies =
    waypoints.length === 0
      ? candidateBodies
      : routeThroughWaypoints(sourceEscape, targetEscape, waypoints, obstacles, plot);
  let best: CandidateRoute | undefined;
  for (const body of routeBodies) {
    const points = simplify([source.point, ...body, target.point].map(qPoint));
    const bends = countBends(points);
    const length = routeLength(points);
    // Crossings only add cost. A strictly worse lower bound cannot win,
    // including any of the existing tie-breaks.
    if (best && length + bends * 32 > routeCost(best)) continue;
    if (!routeClear(points, obstacles, plot)) continue;
    const candidate = { points, bends, length, crossings: countCrossings(points, accepted) };
    if (!best || compareRoute(candidate, best, source.portId, target.portId) < 0) best = candidate;
  }
  return best ?? visibilityGridRoute(source.point, target.point, sourceEscape, targetEscape, obstacles, plot, clearance, accepted, limit);
}

function routeThroughWaypoints(
  start: Point,
  end: Point,
  waypoints: readonly Point[],
  obstacles: RouteObstacles,
  plot: Rect,
): Point[][] {
  let routes: Point[][] = [[start]];
  const stops = [...waypoints, end];
  for (const stop of stops) {
    const next: Point[][] = [];
    for (const route of routes) {
      const from = route[route.length - 1]!;
      const legs = [
        [from, { x: stop.x, y: from.y }, stop],
        [from, { x: from.x, y: stop.y }, stop],
      ];
      for (const leg of legs) {
        if (routeClear(leg, obstacles, plot)) next.push([...route.slice(0, -1), ...leg]);
      }
    }
    routes = next;
    if (routes.length === 0) return [];
  }
  return routes;
}

function visibilityGridRoute(
  source: Point,
  target: Point,
  sourceEscape: Point,
  targetEscape: Point,
  obstacles: RouteObstacles,
  plot: Rect,
  clearance: number,
  accepted: readonly Segment[],
  /** The cost of the best route so far. The search stops where it cannot reach a cheaper one. */
  limit: number,
): CandidateRoute | undefined {
  // These exact points must be vertices. Test them before constructing the
  // grid: a missing endpoint makes the search fail regardless of its edges.
  if ([sourceEscape, targetEscape].some(point =>
    !pointInRect(point, plot) || obstacles.contains(point))) return undefined;
  const xs = uniqueSorted([
    sourceEscape.x,
    targetEscape.x,
    plot.x + clearance,
    plot.x + plot.w - clearance,
    ...obstacles.rects.flatMap((rect) => [rect.x, rect.x + rect.w]),
  ]);
  const ys = uniqueSorted([
    sourceEscape.y,
    targetEscape.y,
    plot.y + clearance,
    plot.y + plot.h - clearance,
    ...obstacles.rects.flatMap((rect) => [rect.y, rect.y + rect.h]),
  ]);
  const vertices: Point[] = [];
  const index = new Map<string, number>();
  ys.forEach((y) =>
    xs.forEach((x) => {
      const point = { x, y };
      if (!pointInRect(point, plot) || obstacles.contains(point)) return;
      index.set(pointKey(point), vertices.length);
      vertices.push(point);
    }),
  );
  const startIndex = index.get(pointKey(sourceEscape));
  const endIndex = index.get(pointKey(targetEscape));
  if (startIndex === undefined || endIndex === undefined) return undefined;
  const neighbors = new Map<number, number[]>();
  const connect = (line: Point[]) => connectVisible(line.flatMap((point) => index.get(pointKey(point)) ?? []), vertices, obstacles, neighbors);
  for (const y of ys) connect(xs.map((x) => ({ x, y })));
  for (const x of xs) connect(ys.map((y) => ({ x, y })));
  // Order the search by cost, then serialized path, for deterministic routes.
  // Cache each path key on push and use a heap to avoid sorting the queue
  // and serializing paths on every comparison.
  const queue = new MinHeap<GridSearchEntry>((a, b) => a.cost < b.cost || a.cost === b.cost && compareDiagramIds(a.key, b.key) < 0);
  // The search weighs a bend by the clearance and the route cost by 32: this share of its cost never exceeds the route cost.
  const share = Math.min(1, 32 / (8 * clearance));
  queue.push({ node: startIndex, direction: source.x === sourceEscape.x ? 'v' : 'h', cost: 0, path: [startIndex], key: String(startIndex) });
  const best = new Map<string, number>();
  while (queue.size > 0) {
    const current = queue.pop();
    const stateKey = `${current.node}:${current.direction}`;
    if ((best.get(stateKey) ?? Infinity) <= current.cost) continue;
    best.set(stateKey, current.cost);
    if (current.node === endIndex) {
      const points = [source, ...current.path.map((value) => vertices[value]!), target].map(qPoint);
      return { points, bends: countBends(points), length: routeLength(points), crossings: countCrossings(points, accepted) };
    }
    for (const neighbor of neighbors.get(current.node) ?? []) {
      const a = vertices[current.node]!;
      const b = vertices[neighbor]!;
      // Neither escape stub may double back towards its node before turning.
      if (current.node === startIndex && (b.x - a.x) * (sourceEscape.x - source.x) + (b.y - a.y) * (sourceEscape.y - source.y) < 0) continue;
      if (neighbor === endIndex && (a.x - b.x) * (targetEscape.x - target.x) + (a.y - b.y) * (targetEscape.y - target.y) < 0) continue;
      const direction = a.x === b.x ? 'v' : 'h';
      const length = Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
      const cost = current.cost + length + (current.direction === direction ? 0 : 8 * clearance);
      if (share * (cost + Math.abs(targetEscape.x - b.x) + Math.abs(targetEscape.y - b.y)) > limit ||
        (best.get(`${neighbor}:${direction}`) ?? Infinity) <= cost) continue;
      const path = [...current.path, neighbor];
      queue.push({ node: neighbor, direction, cost, path, key: path.join(',') });
    }
  }
  return undefined;
}

interface GridSearchEntry {
  node: number;
  direction: 'h' | 'v';
  cost: number;
  path: number[];
  /** The path as text: the deterministic tie-break, serialized once. */
  key: string;
}

function connectVisible(
  ordered: readonly number[],
  vertices: readonly Point[],
  obstacles: RouteObstacles,
  neighbors: Map<number, number[]>,
): void {
  for (let index = 0; index < ordered.length - 1; index++) {
    const a = ordered[index]!;
    const b = ordered[index + 1]!;
    if (obstacles.blocks(vertices[a]!, vertices[b]!)) continue;
    neighbors.set(a, [...(neighbors.get(a) ?? []), b]);
    neighbors.set(b, [...(neighbors.get(b) ?? []), a]);
  }
}

function circularRoute(
  edge: DiagramEdge,
  source: PortCandidate,
  target: PortCandidate,
  sourceNode: DiagramNode,
  targetNode: DiagramNode,
  { nodeRects, plot, clearance, reserved }: RouteDiagramInput,
): ResolvedDiagramEdge {
  const sourceRect = nodeRects.get(sourceNode.id)!;
  const targetRect = nodeRects.get(targetNode.id)!;
  const centre = rectCenter(plot);
  const sourceCentre = rectCenter(sourceRect);
  const targetCentre = rectCenter(targetRect);
  let a = Math.atan2(sourceCentre.y - centre.y, sourceCentre.x - centre.x);
  let b = Math.atan2(targetCentre.y - centre.y, targetCentre.x - centre.x);
  while (b <= a) b += Math.PI * 2;
  const mid = (a + b) / 2;
  const baseRadius =
    Math.max(
      Math.hypot(sourceCentre.x - centre.x, sourceCentre.y - centre.y),
      Math.hypot(targetCentre.x - centre.x, targetCentre.y - centre.y),
    ) +
    4 * clearance;
  const curve = (step: number): [Point, Point, Point] => {
    const radius = baseRadius + step * 2 * clearance;
    const control = qPoint({ x: centre.x + Math.cos(mid) * radius, y: centre.y + Math.sin(mid) * radius });
    return [edgePoint(sourceNode, sourceRect, control), control, edgePoint(targetNode, targetRect, control)];
  };
  // The first curve that stays in the plot and clear of the labels, else the flattest.
  const [start, control, end] = Array.from({ length: 9 }, (_, step) => curve(step)).find((candidate) => {
    const points = sampleQuadratic(candidate);
    return points.every((point) => pointInRect(point, plot)) &&
      reserved.every((rect) => segmentsOf(points).every(({ from, to }) => !segmentIntersectsOpenRect(from, to, rect)));
  }) ?? curve(0);
  const d = `M${q(start.x)} ${q(start.y)}Q${q(control.x)} ${q(control.y)} ${q(end.x)} ${q(end.y)}`;
  return {
    id: edge.id,
    source: endpoint({ ...source.port, point: start }, control, clearance),
    target: endpoint({ ...target.port, point: end }, control, clearance),
    requestedRouting: 'curved',
    actualRouting: 'curved',
    route: { kind: 'path', d, controlPoints: [start, control, end], bounds: pathBounds([start, control, end]) },
    bends: 0,
    crossings: 0,
    sceneNodeIds: [],
  };
}

function emitRouteScene(
  theme: Theme,
  edge: DiagramEdge,
  resolved: ResolvedDiagramEdge,
  scene: SceneNode[],
  claims: RouteDiagramResult['claims'],
  { clearance, palette, preset }: RouteDiagramInput,
  warn: (code: string, edgeId: string, message: string) => void,
  plainPaint: Paint = { token: 'leader' },
): string[] {
  const shaftId = diagramSceneId('edge', edge.id);
  const width = strokeWidth(theme, edge);
  // A role paints the edge as it paints a node; secondary and muted,
  // the grey roles, and no role draw the plain leader.
  const paint: Paint = edge.role === undefined || edge.role === 'secondary' || edge.role === 'muted'
    ? plainPaint
    : palette.paint(edge.role, edge.paletteKey);
  const { route } = resolved;
  scene.push({
    t: 'path',
    id: shaftId,
    d: route.kind === 'path' ? route.d : polylinePath(route.points),
    stroke: paint,
    width,
    dash: edgeDash(theme, edge.dash),
    lineCap: edge.dash === 'dotted' ? 'round' : 'butt',
    owner: edgeOwner(edge.id),
    part: 'diagramEdge',
  });
  for (const { from, to } of route.kind === 'path' ? segmentsOf(sampleQuadratic(route.controlPoints)) : route.segments) {
    claims.push({ rect: segmentBounds(from, to, width), edgeId: edge.id, part: 'diagramEdge' });
  }
  const ids = [shaftId];
  for (const end of ['end', 'start'] as const) {
    if (!(end === 'end' ? edge.arrowEnd : edge.arrowStart)) continue;
    const arrow = arrowScene(edge, resolved, end === 'start', clearance, paint, preset === 'circular-process' ? claims : undefined);
    if (arrow) {
      scene.push(arrow);
      ids.push(arrow.id);
    } else warn('diagram-arrowhead-unplaced', edge.id, `edge '${edge.id}' omitted its ${end} arrow because the terminal segment is too short`);
  }
  return ids;
}

function sampleQuadratic(controlPoints: readonly Point[]): Point[] {
  if (controlPoints.length !== 3) return [...controlPoints];
  const [start, control, end] = controlPoints;
  return Array.from({ length: 17 }, (_, index) => {
    const t = index / 16;
    const inverse = 1 - t;
    return qPoint({
      x: inverse * inverse * start!.x + 2 * inverse * t * control!.x + t * t * end!.x,
      y: inverse * inverse * start!.y + 2 * inverse * t * control!.y + t * t * end!.y,
    });
  });
}

function arrowScene(
  edge: DiagramEdge,
  resolved: ResolvedDiagramEdge,
  atStart: boolean,
  clearance: number,
  fill: Paint,
  claims?: RouteDiagramResult['claims'],
): SceneNode | undefined {
  const points =
    resolved.route.kind === 'polyline'
      ? resolved.route.points
      : resolved.route.controlPoints;
  if (points.length < 2) return undefined;
  const tip = atStart ? points[0]! : points[points.length - 1]!;
  const previous = atStart ? points[1]! : points[points.length - 2]!;
  const dx = tip.x - previous.x;
  const dy = tip.y - previous.y;
  const length = Math.hypot(dx, dy);
  if (length < 3 * clearance) return undefined;
  const arrowLength = 3 * clearance;
  const arrowWidth = 2 * clearance;
  const ux = dx / length;
  const uy = dy / length;
  const bx = tip.x - ux * arrowLength;
  const by = tip.y - uy * arrowLength;
  const px = -uy * arrowWidth / 2;
  const py = ux * arrowWidth / 2;
  claims?.push({
    rect: boundsOf([tip, { x: bx + px, y: by + py }, { x: bx - px, y: by - py }]
      .map(point => ({ ...qPoint(point), w: 0, h: 0 }))),
    edgeId: edge.id,
    part: 'diagramArrow',
  });
  return {
    t: 'path',
    id: diagramSceneId('arrow', edge.id, atStart ? 'start' : 'end'),
    d:
      `M${q(tip.x)} ${q(tip.y)}` +
      `L${q(bx + px)} ${q(by + py)}` +
      `L${q(bx - px)} ${q(by - py)}Z`,
    fill,
    owner: edgeOwner(edge.id),
    part: 'diagramArrow',
  };
}

function chooseEdgeLabelBox(
  points: readonly Point[],
  size: { width: number; height: number },
  hard: readonly Rect[],
  reserved: readonly Rect[],
  plot: Rect,
  clearance: number,
  extraSeats = false,
  belowFirst = false,
): Rect | undefined {
  if (extraSeats) size = { width: Math.ceil(size.width * 2) / 2, height: Math.ceil(size.height * 2) / 2 };
  const segments = segmentsOf(points)
    .sort(
      (a, b) =>
        Math.hypot(b.to.x - b.from.x, b.to.y - b.from.y) -
        Math.hypot(a.to.x - a.from.x, a.to.y - a.from.y),
    );
  for (const segment of segments) {
    const centre = {
      x: (segment.from.x + segment.to.x) / 2,
      y: (segment.from.y + segment.to.y) / 2,
    };
    const seat = (x: number, y: number): Rect => ({ x: x - size.width / 2, y, w: size.width, h: size.height });
    const candidates = [seat(centre.x, centre.y - size.height - clearance), seat(centre.x, centre.y + clearance)];
    if (belowFirst) candidates.reverse();
    if (extraSeats) {
      const dx = segment.to.x - segment.from.x;
      const dy = segment.to.y - segment.from.y;
      const length = Math.hypot(dx, dy);
      if (length === 0) continue;
      const nx = -dy / length;
      const ny = dx / length;
      const offset = Math.abs(nx) * size.width / 2 + Math.abs(ny) * size.height / 2 + clearance;
      for (const t of [0.5, 0.25, 0.75]) for (const side of [-1, 1]) {
        candidates.push(seat(segment.from.x + t * dx + side * nx * offset, segment.from.y + t * dy + side * ny * offset - size.height / 2));
      }
    }
    const accepted = candidates.map(qRect).find((rect) =>
      rectContains(plot, rect) && ![...hard, ...reserved].some((obstacle) => rectsOverlap(rect, obstacle)));
    if (accepted) return accepted;
  }
  return undefined;
}

function endpoint(port: ResolvedDiagramPort, toward: Point, clearance: number): ResolvedDiagramEndpoint {
  const dx = toward.x - port.point.x;
  const dy = toward.y - port.point.y;
  const length = Math.hypot(dx, dy) || 1;
  return {
    nodeId: port.nodeId,
    portId: port.portId,
    point: port.point,
    escapePoint: qPoint({
      x: port.point.x + (dx / length) * clearance,
      y: port.point.y + (dy / length) * clearance,
    }),
  };
}

function recordPorts(
  source: ResolvedDiagramPort,
  target: ResolvedDiagramPort,
  portsByNode: Map<string, ResolvedDiagramPort[]>,
  used: Map<string, number>,
): void {
  for (const port of [source, target]) {
    const key = portKey(port);
    used.set(key, (used.get(key) ?? 0) + 1);
    const ports = portsByNode.get(port.nodeId) ?? [];
    if (!ports.some((candidate) => candidate.portId === port.portId)) ports.push({ ...port });
    portsByNode.set(port.nodeId, ports);
  }
}

const portKey = (port: ResolvedDiagramPort): string => `${port.nodeId}\u0000${port.portId}`;

/** The dash an edge style draws; the diagram key draws the same. */
export function edgeDash(theme: Theme, style: DiagramEdge['dash']): number[] | undefined {
  return style === 'dotted' ? dashToken(theme, 'dotted') : style === 'dashed' ? dashToken(theme, 'reference') : undefined;
}

function strokeWidth(theme: Theme, edge: DiagramEdge): number {
  return strokeToken(theme, edge.weight === 'hairline' ? 'hair' : edge.weight === 'strong' ? 'focus' : 'rule');
}

function routeLength(points: readonly Point[]): number {
  return points.slice(0, -1).reduce((sum, point, index) => {
    const next = points[index + 1]!;
    return sum + Math.hypot(next.x - point.x, next.y - point.y);
  }, 0);
}

function routeCost(route: CandidateRoute): number {
  return route.length + route.bends * 32 + route.crossings * 80;
}

/** No route between two ports is cheaper: its straight distance, and the bends its two port directions force. */
function leastRouteCost(source: ResolvedDiagramPort, target: ResolvedDiagramPort): number {
  const dx = target.point.x - source.point.x;
  const dy = target.point.y - source.point.y;
  const facing = source.normal.x * target.normal.x + source.normal.y * target.normal.y;
  const aligned = facing < -0.5 && Math.abs(dx * source.normal.y - dy * source.normal.x) < 1;
  return Math.hypot(dx, dy) + (aligned ? 0 : Math.abs(facing) < 0.5 ? 1 : 2) * 32;
}

function endpointDirectionCost(
  source: ResolvedDiagramPort,
  target: ResolvedDiagramPort,
  sourceRect: Rect,
  targetRect: Rect,
  clearance: number,
): number {
  const from = rectCenter(sourceRect);
  const to = rectCenter(targetRect);
  const length = Math.hypot(to.x - from.x, to.y - from.y) || 1;
  const direction = { x: (to.x - from.x) / length, y: (to.y - from.y) / length };
  const sourceDot = source.normal.x * direction.x + source.normal.y * direction.y;
  const targetDot = target.normal.x * -direction.x + target.normal.y * -direction.y;
  return (2 - sourceDot - targetDot) * 6 * clearance;
}

function compareRoute(a: CandidateRoute, b: CandidateRoute, sourcePort: string, targetPort: string): number {
  return (
    routeCost(a) - routeCost(b) ||
    a.bends - b.bends ||
    a.crossings - b.crossings ||
    compareDiagramIds(serializePoints(a.points), serializePoints(b.points)) ||
    compareDiagramIds(sourcePort, targetPort)
  );
}

function countBends(points: readonly Point[]): number {
  let bends = 0;
  for (let index = 1; index < points.length - 1; index++) {
    const a = points[index - 1]!;
    const b = points[index]!;
    const c = points[index + 1]!;
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (Math.abs(cross) > 1e-9) bends++;
  }
  return bends;
}

function countCrossings(
  points: readonly Point[],
  accepted: readonly Segment[],
): number {
  let count = 0;
  for (let index = 0; index < points.length - 1; index++) {
    const a = points[index]!;
    const b = points[index + 1]!;
    for (const prior of accepted) {
      if (segmentsCrossInterior(a, b, prior.from, prior.to)) count++;
    }
  }
  return count;
}

function simplify(points: readonly Point[]): Point[] {
  const deduped = points.filter(
    (point, index) => index === 0 || point.x !== points[index - 1]!.x || point.y !== points[index - 1]!.y,
  );
  const out: Point[] = [];
  for (let index = 0; index < deduped.length; index++) {
    const point = deduped[index]!;
    const a = out[out.length - 2];
    const b = out[out.length - 1];
    const preserveEndpointEscape = index <= 1 || index >= deduped.length - 2;
    const sameDirection =
      a &&
      b &&
      (b.x - a.x) * (point.x - b.x) + (b.y - a.y) * (point.y - b.y) > 0;
    if (
      !preserveEndpointEscape &&
      a &&
      b &&
      sameDirection &&
      ((a.x === b.x && b.x === point.x) || (a.y === b.y && b.y === point.y))
    ) {
      out[out.length - 1] = point;
    } else {
      out.push(point);
    }
  }
  return out;
}

function routeClear(points: readonly Point[], obstacles: RouteObstacles, plot: Rect): boolean {
  return points.every((point, index) => pointInRect(point, plot) && (index === 0 || !obstacles.blocks(points[index - 1]!, point)));
}

function segmentIntersectsOpenRect(a: Point, b: Point, rect: Rect): boolean {
  const epsilon = 1e-6;
  const ix = rect.x + epsilon;
  const iy = rect.y + epsilon;
  const iw = Math.max(0, rect.w - 2 * epsilon);
  const ih = Math.max(0, rect.h - 2 * epsilon);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  let t0 = 0;
  let t1 = 1;
  // Liang-Barsky over the four edges, in the same order as before, without allocating.
  for (let edge = 0; edge < 4; edge++) {
    const p = edge === 0 ? -dx : edge === 1 ? dx : edge === 2 ? -dy : dy;
    const qValue = edge === 0 ? a.x - ix : edge === 1 ? ix + iw - a.x : edge === 2 ? a.y - iy : iy + ih - a.y;
    if (p === 0) {
      if (qValue < 0) return false;
      continue;
    }
    const ratio = qValue / p;
    if (p < 0) t0 = Math.max(t0, ratio);
    else t1 = Math.min(t1, ratio);
    if (t0 > t1) return false;
  }
  return t1 >= 0 && t0 <= 1 && t0 <= t1;
}

function pointInsideOpenRect(point: Point, rect: Rect): boolean {
  return point.x > rect.x && point.x < rect.x + rect.w && point.y > rect.y && point.y < rect.y + rect.h;
}

function segmentsCrossInterior(a: Point, b: Point, c: Point, d: Point): boolean {
  const denominator = (b.x - a.x) * (d.y - c.y) - (b.y - a.y) * (d.x - c.x);
  if (Math.abs(denominator) < 1e-9) return false;
  const t = ((c.x - a.x) * (d.y - c.y) - (c.y - a.y) * (d.x - c.x)) / denominator;
  const u = ((c.x - a.x) * (b.y - a.y) - (c.y - a.y) * (b.x - a.x)) / denominator;
  return t > 1e-6 && t < 1 - 1e-6 && u > 1e-6 && u < 1 - 1e-6;
}

/** Where a ring arrow meets a step: on the circle itself, or on the box of another shape. */
function edgePoint(node: DiagramNode, rect: Rect, toward: Point): Point {
  if (node.shape.kind !== 'circle') return pointOnRectToward(rect, toward);
  const centre = rectCenter(rect);
  const scale = Math.min(rect.w, rect.h) / 2 / Math.max(1e-9, Math.hypot(toward.x - centre.x, toward.y - centre.y));
  return qPoint({ x: centre.x + (toward.x - centre.x) * scale, y: centre.y + (toward.y - centre.y) * scale });
}

function pointOnRectToward(rect: Rect, target: Point): Point {
  const centre = rectCenter(rect);
  const dx = target.x - centre.x;
  const dy = target.y - centre.y;
  const scale = 1 / Math.max(Math.abs(dx) / (rect.w / 2), Math.abs(dy) / (rect.h / 2), 1e-9);
  return qPoint({ x: centre.x + dx * scale, y: centre.y + dy * scale });
}

const pointKey = (point: Point): string => `${q(point.x)},${q(point.y)}`;
const uniqueSorted = (values: readonly number[]): number[] =>
  [...new Set(values.map(q))].sort((a, b) => a - b);
const serializePoints = (points: readonly Point[]): string => points.map(pointKey).join(';');
