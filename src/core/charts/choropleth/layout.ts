import { a11yDescription } from '../../a11yDescription';
import { chartString as sharedString } from '../../strings';
import { chartString } from '../../strings/choropleth';
import { disclosureNote } from '../../notes';
import { chartTheme } from '../chartEnv';
import { structureCount } from '../../structureCounts';
import { authoredNotes, beforeUnprintedLabelNote, frameTextOptions, type FrameResult, legendRequired, noteLine, solveFrame, SIDE_KEY_PLOT_SHARE, unitPrinted } from '../../frame';
import { copyFrame, staticFrame } from '../../footer';
import { COLLECT_IDENTITIES } from '../../seriesIdentity';
import { HOST_CLAIMS } from '../../claims/ids';
import { requestMemo, withPlanInputs } from '../../layoutPlan';
import { defaultSetSpec, formatterFromExample } from '../../formatSpec';
import { tickFormatter } from '../../axis';
import { boxGap, rectContains, rectHitsConvexPolygon, rectsOverlap, round2, type Rect, type Size } from '../../geometry';
// The geo modules by name, not the '../../geo' barrel: the barrel re-exports
// './packs', whose import registers every pack, and a choropleth must not
// register the pack it draws.
import { decodeGeoPack, fitGeoPack, geoPolygonExtrema, projectionOf } from '../../geo/decode';
import { fitGeoLonLat } from '../../geo/project';
import { geoRegionIdIndex, nearestRegionId, resolveGeoRegionId, type GeoRegionIdIndex } from '../../geo/resolveRegionId';
import type { FittedGeoBoundary, FittedGeoRegion, GeoPack, GeoPoint } from '../../geo/types';
import { getGeoPack } from '../../geo/packs/registry';
import { labelsToNodes } from '../../label/emit';
import { createOccupiedIndex, type OccupiedClaim, type OccupiedIndex } from '../../label/occupied';
import {
  labelCtx,
  PRIORITY,
  solveLabels,
  type LabelRequest,
  type SolveCtx,
} from '../../label/solver';
import { NormalizeError, resolveSize, resolveSubtitle } from '../../normalize/shared';
import { defaultMeasurer, type FontSpec } from '../../text';
import { hasCompleteTableWidths } from '../../fontMetrics/injected';
import { emphasisWeight, strokeToken, dashToken, canvasMargin, effectiveFill, paintColor, resolveSemanticPaletteTheme } from '../../theme';
import type { OwnerRef } from '../../types/cell';
import type {
  Geometry,
  LintWarning,
  OccupiedRect,
  Paint,
  SceneNode,
} from '../../types/scene';
import type { Theme } from '../../types/theme';
import type {
  ChoroplethData,
  ChoroplethDerived,
  ChoroplethLabelPolicy,
  ChoroplethMarks,
  ChoroplethOptions,
} from './types';
import { buildGeoScale, geoLabelFont, quietLandPaint, ingestGeoRegions, geoStatePattern, geoStateLabel, geoStateLegend, geoStateCounts, geoScaleHints, shareDarkInk, KEY_BESIDE_GAIN } from '../geoScale';
import { compareText } from '../../text';
import { geoOverlayDiameter, geoOverlayInFrame, geoOverlayLegend, renderGeoOverlays, reserveGeoOverlayGlyphs } from './overlays';
import { generatedIdWarnings } from '../../schema/generatedColumns';
import { layoutMapKeys, MORE_MEMBERS, mapMemberColumnWidth, mapKeysSize, MAP_GAP, smallRegionIds, shortestRegionName, valueTable, VALUE_TABLE_MAX_ROWS } from './smallMembers';
import { TARGET_SIZE, type TargetSizeOptions } from '../../target';
import { chartSizing, FRAME_FIT_PROBE, type FrameFitProbe, heightOmitted, MAP_WIDTH_BOUND, type MapWidthProbe, copyFitDrawing, sameContent, resolveSizing } from '../../sizing';
import { fitsRoom, widthsThatFit } from '../../generatedWidths';
import { rowDrivenHeight } from '../../rowCanvas';
import { textScaleOf } from '../../typeFloors';
import type { GeoOverlay } from './overlayTypes';
import { geoOptionRefusals } from './geoRefusals';
import { PLOT_W_FLOOR_DEMOTED } from '../../lint/space';
import { inPolygon, outsideLabelGuard } from './outsideLabels';
import { pushAll } from '../../arrays';
import { ruleFormatter } from '../../ruleFormatter';

interface HatchSegment {
  a: GeoPoint;
  b: GeoPoint;
}

interface RegionLabelPolicy {
  mode: ChoroplethLabelPolicy;
  eligibleIds: Set<string>;
  leaderIds: Set<string>;
  inlineMarkerIds: Set<string>;
  topN: number;
}

interface RegionLabelVariant {
  request: LabelRequest;
  font: FontSpec;
  leader: boolean;
  /** A callout off the map: its seats are built against what is placed when its turn comes. */
  callout?: (occupied: OccupiedIndex, plot: Rect, labels: OccupiedIndex, canvas?: Rect, regionHit?: RegionHit, start?: FittedGeoRegion) => RegionCallout;
}

interface RegionCallout {
  candidates: LabelRequest['candidates'];
  hatchBlocked: boolean;
}

interface RegionLabelPlan {
  region: FittedGeoRegion;
  priority: number;
  variants: RegionLabelVariant[];
}

/** Set when the value table is drawn: its top group, bold on the map too. */
type TableLabels = { emphasis: ReadonlySet<string> } | undefined;

interface LeaderLane {
  index: number;
  rect: Rect;
}

interface PreparedMapFit {
  fitted: ReturnType<typeof fitGeoPack>;
  outsideFits: ReturnType<typeof outsideLabelGuard>;
  contentRight?: number;
  drawnLabels?: { solved: RegionLabelSolveResult; occupied: OccupiedIndex };
}

type RegionLabelSolveResult = ReturnType<typeof solveLabels> & {
  fontByLabel: Map<string, FontSpec>;
  /** Starts the leaders that cross their own region twice on the near shore, over what `occupied` holds by then. */
  shorten?: (occupied: OccupiedIndex) => void;
};

type CalloutLabel = Pick<RegionLabelSolveResult['placed'][number], 'id' | 'kind' | 'hidden' | 'rect' | 'backing' | 'leader'>;
interface CalloutPass {
  claims: OccupiedClaim[];
  plot: Rect;
  labels: CalloutLabel[];
  calls: (RegionCallout & { id: string; text: string; font: FontSpec })[];
}
// A guard belongs to one fitted map. Probes and drawing can repeat the same callout search.
const calloutPasses = new WeakMap<ReturnType<typeof outsideLabelGuard>, CalloutPass>();

function sameCalloutRect(a: Rect | undefined, b: Rect | undefined): boolean {
  return a === b || (a !== undefined && b !== undefined && Object.is(a.x, b.x) && Object.is(a.y, b.y)
    && Object.is(a.w, b.w) && Object.is(a.h, b.h));
}

function sameCalloutClaim(a: OccupiedClaim, b: OccupiedClaim): boolean {
  return a.kind === b.kind && a.part === b.part && sameCalloutRect(a.rect, b.rect)
    && (a.polygon === b.polygon || (a.polygon !== undefined && b.polygon !== undefined && a.polygon.length === b.polygon.length
      && a.polygon.every((point, i) => Object.is(point.x, b.polygon![i]!.x) && Object.is(point.y, b.polygon![i]!.y))));
}

const MAP_PAD = 8;
/** A plot this much wider than tall is a wide slot: the one where an unnamed key may stand beside the map. */
const WIDE_SLOT = 1.6;
/** The least plot width of a map whose key lists regions. */
const MIN_MAP_W = 200;
// The mandatory inset-scale footnote consumes one dashboard frame line.
const US_MAP_PAD_Y = 6;
const LEADER_GUTTER = 92;
// The largest share of the plot width a leader gutter takes.
const LEADER_GUTTER_SHARE = 0.22;
const CLEARANCE_TEXT_SPAN = 6;
const LEADER_LANE_GAP = 5;
const CLAIM_STEP = 4;
const HATCH_STEP = 7;
const WORLD_AUTO_LABEL_COUNT = 12;
/** A callout's leader runs at most this far when a free side is that near. */
const CALLOUT_MAX_LEADER = 60;
const CALLOUT_DIRECTIONS = 16;
const CALLOUT_STEP = 4;
/** A label on its region covers at most this share of the region's area. */
const LABEL_MAX_COVER = 0.3;
/** Up to this many regions labelled on the map, each label prints its value by default. */
const REGION_VALUES_DEFAULT_MAX = 10;
/** Canvas area per label (px squared) from which a map prints values by default. */
const REGION_VALUES_MIN_AREA_PER_LABEL = 8000;
/** A canvas narrower than this keeps codes: value labels would spill over their regions and crowd the card. */
const REGION_VALUES_MIN_WIDTH = 560;
/** A leader longer than this share of the map width sends its region to the table. */
const LISTED_LEADER_FRACTION = 0.2;
const LISTED_PASSES = 4;
/** A pass whose list may move the key beside the map, and one whose list counts the regions it leaves out. */
const ROOMY_PASS = LISTED_PASSES + 1, COUNTED_PASS = LISTED_PASSES + 2;
/** The value table may take this share of the map row beside the map; else it goes under the map. */
const TABLE_MAX_SHARE = 0.45;
const TABLE_GAP = 16;
/** An unsized map is never taller than this share of the canvas width, nor than MAP_MAX_HEIGHT_PX (a slide's height). */
const MAP_MAX_HEIGHT = 0.7;
const MAP_MAX_HEIGHT_PX = 560;
/** A map stacked over its value table may be as tall as the canvas is wide. */
const STACKED_MAP_MAX_HEIGHT = 1;
/** Beside its table the map is at most this tall. */
const SIDE_MAP_MAX_PX = 640;
/** The block beside the map is at least as wide as a readable key. */
const SIDE_KEY_MIN_W = 160;
/** On a pinned canvas the map may shrink to this share of the row to make room for another table column. */
const SIDE_MIN_SHARE = 0.4;
/** The table goes beside the map only when the map keeps at least this width there. */
const SIDE_MIN_MAP_W = 360;
/** Beside the map a table column holds at most this many rows before a second column opens. */
const SIDE_ROWS = 8;
/** Between the key and the table in the block beside the map. */
const KEY_TABLE_GAP = 24;
/** The least map height a table under the map leaves on a pinned frame. */
const MIN_MAP_AREA_H = 120;
// Canonical clearance 14.5 is the first tier that includes India plus the
// six continent-scale anchors without admitting the broader mid-size tier.
const WORLD_LARGE_REGION_CLEARANCE = 14.5;

// Choose the label form from canvas room before solving so it stays stable across frame passes.
function defaultRegionValues(pack: GeoPack, size: Size, autoLabelled: number, tableDrawn: boolean): boolean {
  return !tableDrawn && autoLabelled > 0 && (
    autoLabelled <= REGION_VALUES_DEFAULT_MAX ||
    (pack.id !== 'world' && size.width >= REGION_VALUES_MIN_WIDTH && size.width * size.height / autoLabelled >= REGION_VALUES_MIN_AREA_PER_LABEL)
  );
}

/** One renamed pack per rowOverrides object: the listed passes share its decoded regions. */
const renamedPacks = new WeakMap<object, GeoPack>();

/** Lookup rows, map labels and records read one name: a pack whose authored regions carry the new short name. */
function packWithRowNames(pack: GeoPack, overrides: ChoroplethOptions['rowOverrides'], index: GeoRegionIdIndex): GeoPack {
  if (!overrides) return pack;
  const known = renamedPacks.get(overrides);
  if (known?.id === pack.id) return known;
  const names = new Map(Object.entries(overrides).flatMap(([id, override]) => {
    const resolved = resolveGeoRegionId(index, id);
    return resolved.kind === 'resolved' && override.label ? [[resolved.id, override.label] as const] : [];
  }));
  const renamed: GeoPack = { ...pack, regions: pack.regions.map((region) => {
    const name = names.get(region.id);
    return name === undefined ? region : { ...region, anchor: { ...region.anchor, name, shortName: name, authored: true } };
  }) };
  renamedPacks.set(overrides, renamed);
  return renamed;
}

type MapDrawing = Geometry<ChoroplethMarks, ChoroplethDerived>;
interface MapNoteBody {
  options: object;
  geometry: MapDrawing;
  frame: object;
  claims: OccupiedClaim[];
}
interface MapNoteTrial {
  options: ChoroplethOptions;
  oneFrame: boolean;
  previous?: MapNoteBody;
  frame?: object;
  claims?: OccupiedClaim[];
}

// The map reads the plot, nodes, key and occupied frame claims. The public
// footer owns the new note text even when all those map inputs match.
function mapFrameBody({ frame, ...drawing }: FrameResult) {
  const { notes: _notes, noteList: _list, ...visible } = frame;
  return { ...drawing, frame: visible };
}

export function layoutChoropleth(data: ChoroplethData, options: ChoroplethOptions = {}): Geometry<ChoroplethMarks, ChoroplethDerived> {
  return withPlanInputs(() => {
    // Only the selected map needs label nodes and a clipped debug snapshot.
    const fixed = options as ChoroplethOptions & { [FRAME_FIT_PROBE]?: FrameFitProbe };
    const probe = fixed[FRAME_FIT_PROBE];
    if (probe) {
      const { [FRAME_FIT_PROBE]: _probe, ...drawing } = fixed;
      options = drawing;
    }
    const plain = data.pack === 'world' && options.labels === 'all' && options.target === 'report'
      && !options.columnOverrides && !data.overlays?.length && !staticFrame.live && !staticFrame.pinned
      && (options.measure ?? defaultMeasurer) === defaultMeasurer && !(COLLECT_IDENTITIES in options) && !(HOST_CLAIMS in options)
      && (options as TargetSizeOptions)[TARGET_SIZE]?.fixed.height === false
      && resolveSize(options.size).width < 480 ? beforeUnprintedLabelNote(options) : undefined;
    const saved = plain ? requestMemo<MapNoteBody[]>(data, 'world-map-note', () => []) : undefined;
    const trial: MapNoteTrial | undefined = saved && plain
      ? { options, oneFrame: true, previous: options.footnotes === undefined ? undefined : saved.find(item => sameContent(item.options, plain)) }
      : undefined;
    const geometry = (trial || probe) && !options.columnOverrides
      ? layoutMapPass(data, options, undefined, 0, undefined, undefined, trial, undefined, probe) : selectMapWidth(data, options);
    if (geometry.debug) {
      finishSelectedMap.get(geometry.debug)?.();
      finishSelectedMap.delete(geometry.debug);
    }
    if (saved && plain && options.footnotes === undefined && trial?.oneFrame && trial.frame && trial.claims)
      saved.push({ options: plain, geometry: copyFitDrawing(geometry), frame: trial.frame, claims: trial.claims });
    return geometry;
  });
}

// A secondary listed pass can stop when its key alone excludes every height its caller allows, or the map's width beside it.
const listedKeyMisses = Symbol('listed-key-misses');
const roomyMiss = Symbol('roomy-miss');
interface FirstListedMove {
  inputs: object;
  bottom: number;
  obstacles: OccupiedClaim[];
  ids: Set<string>;
  lost: string[];
}

const finishSelectedMap = new WeakMap<object, () => void>();

function selectMapWidth(data: ChoroplethData, options: ChoroplethOptions): Geometry<ChoroplethMarks, ChoroplethDerived> {
  if (options.columnOverrides === undefined) return layoutMapPass(data, options);
  const pinned = (options as TargetSizeOptions)[TARGET_SIZE]?.fixed.height ?? !heightOmitted(options.size);
  const drawn = widthsThatFit(options, (next) => layoutMapPass(data, next), pinned)!;
  const { label, ...valueTrack } = options.columnOverrides.value ?? {};
  if (label === undefined || fitsRoom(drawn, pinned)) return drawn;
  // A value head never costs the draw: where its row is the only reason the lookup misses, the row goes.
  const plain = widthsThatFit({ ...options, columnOverrides: { ...options.columnOverrides, value: valueTrack } }, (next) => layoutMapPass(data, next), pinned)!;
  if (!fitsRoom(plain, pinned)) return drawn;
  return { ...plain, warnings: [...plain.warnings, { code: 'option-ignored', severity: 'warn', field: ['options', 'columnOverrides', 'value', 'label'],
    message: 'the value head needs more height than this chart has, so it does not print', suggest: 'Give the chart more height, or remove the label.' }] };
}

/** What every pass of one frame reads and none changes: the data, the scale, the label policy and the solved frame with its claims. */
function mapInputs(data: ChoroplethData, options: ChoroplethOptions, omittedOverlays: ReadonlySet<string>) {
  // What the schema refuses, refused here for the React entry.
  const warnings: LintWarning[] = geoOptionRefusals(options, 'choropleth');

  const sourcePack = getGeoPack(data.pack);
  const idIndex = geoRegionIdIndex(sourcePack.regions);
  const pack = packWithRowNames(sourcePack, options.rowOverrides, idIndex);
  const canonicalIds = idIndex.canonical;
  const { valuesById, statesById, leftOut } = ingestGeoRegions(data.regions, idIndex, { where: `pack '${pack.id}'`, regionWord: 'pack region' }, warnings, (id, index) => {
    const suggestion = nearestRegionId(id, [...canonicalIds.keys()], canonicalIds);
    return {
      code: 'choropleth-unknown-region', severity: 'warn',
      message: chartString(options, 'unknownRegionLeftOut', { v1: id, v2: pack.id }),
      ...(suggestion ? { suggest: chartString(options, 'regionIdSuggestion', { v1: suggestion }) } : {}),
      owner: { categoryId: id }, field: ['data', 'regions', index, 'id'],
    };
  });
  if (leftOut.length && !options.notes?.show?.includes('disclosure')) options = { ...options, notes: { ...options.notes, show: [...new Set([...(options.notes?.show ?? ['note']), 'disclosure' as const])] } };
  const explicitLabelIds = resolveLabelRegionIds(
    options.labelRegions ?? [],
    idIndex,
    pack,
  );
  const labelPolicy = resolveRegionLabelPolicy(
    pack,
    valuesById,
    explicitLabelIds,
    options.labels,
    options.topN?.n,
  );
  // A polygonless region (world micro-states) can only be seen as a marker.
  // Two independent questions, deliberately kept apart:
  //   1. a region the document gives a VALUE is always drawn. An accepted value
  //      that paints nothing is the ghost defect — the reader sees no mark while
  //      `noDataCount` counts the region as having data. Not negotiable, and in
  //      particular not switchable by a label-economy option.
  //   2. a region the document LISTS but leaves empty is drawn only on request:
  //      that is the whole remaining job of `microStateMarkers`.
  // A region the document never mentions is never dotted — inventing a mark for
  // a place with nothing to say would put ink on the map that no datum backs.
  const showListedEmptyMarkers = options.microStateMarkers ?? pack.id !== 'world';
  // Only a pack with outline-less micro-states draws their dots, so the
  // option changes nothing anywhere else and is refused there.
  if (options.microStateMarkers !== undefined && !pack.regions.some((region) => region.polygons.length === 0)) {
    warnings.push({
      code: 'choropleth-micro-state-markers-unused',
      severity: 'error',
      message: `microStateMarkers draws dots for micro-states without an outline, and pack '${pack.id}' has none, so it would change nothing`,
      suggest: "drop microStateMarkers; it applies to the world pack",
      field: ['options', 'microStateMarkers'],
      fix: [{ op: 'remove', path: '/options/microStateMarkers' }],
    });
  }
  const visibleMarkerIds = new Set(
    pack.regions
      .filter(
        (region) =>
          region.polygons.length === 0 &&
          (
            labelPolicy.eligibleIds.has(region.id) ||
            (valuesById.has(region.id) &&
              ((valuesById.get(region.id) ?? null) !== null || showListedEmptyMarkers))
          ),
      )
      .map((region) => region.id),
  );

  const theme = resolveSemanticPaletteTheme(
    chartTheme(options),
    options.palette,
    warnings,
  );
  const size = resolveSize(options.size);
  const pinnedHeight = (options as TargetSizeOptions)[TARGET_SIZE]?.fixed.height
    ?? (typeof options.size === 'string' || (typeof options.size === 'object' && options.size.height !== undefined));
  const compactCard = size.width <= 400
    && ((options as TargetSizeOptions)[TARGET_SIZE]?.fixed.height ?? (typeof options.size === 'object' && options.size.height !== undefined));
  const compactPadding = compactCard && !data.overlays?.length ? 2 : undefined;
  const tableGap = compactPadding !== undefined ? 2 : compactCard ? 8 : TABLE_GAP;
  const margin = canvasMargin(theme, size.width);
  if (size.width < 480) {
    for (const side of ['top', 'right', 'bottom', 'left'] as const) margin[side] = Math.min(compactCard ? 8 : 12, margin[side]);
    if (compactCard) margin.top = margin.bottom = Math.min(5, margin.top, margin.bottom);
  }
  const measure = options.measure ?? defaultMeasurer;
  const numericValues = [...valuesById.values()].filter((value): value is number => value !== null);
  const fmt = options.format
    ? formatterFromExample(options.format, options.locale?.language, undefined, numericValues)
    : ruleFormatter(numericValues, options.locale?.language, { unit: options.unit });
  if (numericValues.length === 0) {
    warnings.push({
      code: 'choropleth-no-values',
      severity: 'info',
      message: `pack '${pack.id}' has no numeric observations; all ${pack.regions.length} regions render as no data`,
    });
  }
  /**
   * Does any region actually render as no data? The region loop below paints a
   * `noDataHatch` path for listed regions whose value is null, so
   * the same predicate over the same population decides whether the legend
   * carries a `No data` key. A swatch for ink that appears nowhere on the map
   * is a lying legend.
   */
  const hasNoDataRegion = pack.regions.some(
    (region) => valuesById.has(region.id) && valuesById.get(region.id) === null && !statesById.has(region.id),
  );
  const scale = buildGeoScale(numericValues, options, fmt, hasNoDataRegion, theme, { token: 'background' });
  // Keep this key formatting local to choropleth; tilemap keeps its scale formatter.
  // Without a format the class breaks are the key's ticks: one scale
  // word and one decimal count from the breaks, in the region set (a unit text takes no word).
  if (options.format === undefined) scale.edgeFmt = tickFormatter(defaultSetSpec(numericValues, options.locale?.language, options.unit), scale.edges?.slice(1, -1) ?? []);
  // The key and the summary name only states a reader can see: as a polygon, a marker or a label.
  const visibleStates = pack.regions.filter(region => region.polygons.length > 0 || visibleMarkerIds.has(region.id)).flatMap(region => statesById.has(region.id) ? [statesById.get(region.id)!] : []);
  pushAll(scale.legend, geoStateLegend(visibleStates, options));
  const landPaint = quietLandPaint(scale.legend);
  if (pack.regions.some((region) => !valuesById.has(region.id))) scale.legend.push({
    id: 'not-in-data', label: chartString(options, 'notInData'), paint: landPaint,
  });
  warnings.push(...geoScaleHints(numericValues, options, fmt));
  const overlays = (data.overlays ?? []).filter(overlay => !omittedOverlays.has(overlay.id));
  const overlayLegend = geoOverlayLegend(overlays, options.overlayTones, options.overlayMeasure, data.overlays ?? [], options);
  pushAll(warnings, overlayLegend.warnings);
  const legendOptions = legendRequired(options.legend, warnings, 'choropleth', theme);
  const occupied = createOccupiedIndex({ x: 0, y: 0, w: size.width, h: size.height });
  const userSource = options.source ? chartString(options, 'userSourceClause', { v1: options.source }) : '';
  const frameResult = solveFrame(
    {
      size,
      margin: { ...margin, ...options.margin },
      textSides: { left: canvasMargin(theme, size.width).left, right: margin.right, ...options.margin },
      ...frameTextOptions(options),
      // Footer rule: the author's source line, and the pack's licence credit
      // apart, which the frame keeps visible where the licence requires it.
      source: options.source,
      ...(pack.meta.credit ? { credit: pack.meta.credit } : { source: `${pack.meta.attribution}${userSource}` }),
      footnotes: [
        ...noteLine(chartString(options, 'regionsLeftOutNote'), leftOut, options).map(disclosureNote),
        ...(pack.meta.insetScaleNote ? [pack.meta.insetScaleNote] : []),
        ...authoredNotes(options),
      ],
      // The colour key is drawn by layoutMapKeys beside the small members; the frame keeps the overlay key.
      // The map draws its own key beside itself; the overlay entries keep the row above the plot.
      legend: { options: legendOptions.position === 'right' || legendOptions.position === 'left' ? { ...legendOptions, position: 'top' } : legendOptions, items: overlayLegend.items },
      theme,
      measure,
    },
    occupied,
  );
  return { options, warnings, idIndex, pack, valuesById, statesById, ranks: valueRanks(valuesById), explicitLabelIds, labelPolicy, visibleMarkerIds, theme, size, pinnedHeight,
    compactCard, compactPadding, tableGap, measure, numericValues, fmt, scale, visibleStates, landPaint, overlays, legendOptions, frameResult, occupied };
}

function layoutMapPass(
  data: ChoroplethData,
  options: ChoroplethOptions,
  /** Regions an earlier pass could not label on the map, or only on a long leader; they join the lookup table. */
  listed?: ReadonlySet<string>,
  pass = 0,
  /** The listed passes this frame has laid out, by pass and listed set. */
  passes = new Map<string, Geometry<ChoroplethMarks, ChoroplethDerived>>(),
  omittedOverlays: ReadonlySet<string> = new Set(),
  noteTrial?: MapNoteTrial,
  checkListedKey?: { taller?: number },
  rootFrameProbe?: FrameFitProbe,
  /** The map stands in for a value table that found no place: it keeps the plain list, and the table is its other form. */
  forTable = false,
  /** The least width of the drawn map: a narrower map, or one whose list does not fit, stops with `roomyMiss`. */
  minMapW?: number,
): Geometry<ChoroplethMarks, ChoroplethDerived> {
  // A taller listed alternative, a changed table or a map grown by its rows
  // can change the winning drawing. The one-frame shortcut excludes these.
  if (noteTrial && noteTrial.options !== options) noteTrial.oneFrame = false;
  const inputs = requestMemo(options, `choropleth:inputs:${JSON.stringify([...omittedOverlays])}`, () => mapInputs(data, options, omittedOverlays));
  options = inputs.options;
  const { idIndex, pack, valuesById, statesById, ranks, explicitLabelIds, labelPolicy, visibleMarkerIds, theme, size, pinnedHeight, compactCard, compactPadding,
    tableGap, measure, numericValues, fmt, scale, visibleStates, landPaint, overlays, legendOptions } = inputs;
  // The registry and a grid write into the frame of the drawing they take.
  const frameResult = { ...inputs.frameResult, frame: copyFrame(inputs.frameResult.frame) };
  const warnings = [...inputs.warnings];
  let minMapHeight = compactPadding !== undefined ? 68 : compactCard ? 80 : MIN_MAP_AREA_H;
  let occupied = createOccupiedIndex({ x: 0, y: 0, w: size.width, h: size.height });
  inputs.occupied.copyTo!(occupied);

  if (noteTrial?.oneFrame && !pass) {
    const frame = mapFrameBody(frameResult);
    const claims = occupied.snapshot();
    const prior = noteTrial.previous;
    if (prior && sameContent(frame, prior.frame) && sameContent(claims, prior.claims)) {
      return { ...copyFitDrawing(prior.geometry), frame: frameResult.frame };
    }
    noteTrial.frame = frame;
    noteTrial.claims = claims;
  }

  const solveCtx: SolveCtx = labelCtx(theme, size, options, {
    measure,
    plot: frameResult.plot,
    labelPad: 0,
  });
  // The value table: every region with its swatch,
  // code and value beside the map, or under it when the width is short. With
  // it the map prints codes only and needs no list of small or dropped
  // regions: the table names them all.
  const tableMode = options.valueTable ?? 'auto';
  const tableIds = pack.regions
    .filter((region) => valuesById.has(region.id) && (region.polygons.length > 0 || visibleMarkerIds.has(region.id)))
    .map((region) => region.id);
  // The top quarter by value, at most five, in the emphasis weight.
  const topIds = new Set([...ranks].filter(([, rank]) => tableIds.length >= 4 && rank < Math.min(5, Math.ceil(tableIds.length / 4))).map(([id]) => id));
  // Hidden rows leave the table only: the map, the ranks and the top group still read every region.
  const canonicalRow = (id: string) => { const resolved = resolveGeoRegionId(idIndex, id); return resolved.kind === 'resolved' ? resolved.id : undefined; };
  const hiddenRows = new Set(Object.entries(options.rowVisibility ?? {}).flatMap(([id, shown]) => (shown === false ? [canonicalRow(id) ?? id] : [])));
  const drawnIds = hiddenRows.size > 0 ? tableIds.filter((id) => !hiddenRows.has(id)) : tableIds;
  const boldIds = options.valueTableEmphasis === false ? new Set<string>() : hiddenRows.size > 0 ? new Set([...topIds].filter((id) => !hiddenRows.has(id))) : topIds;
  const mapEmphasis = options.valueTableEmphasis === false ? boldIds : topIds;
  const lookupColumns = options.columnVisibility || options.columnOverrides
    ? { swatch: options.columnVisibility?.swatch, value: options.columnVisibility?.value, ...(options.columnOverrides ? { overrides: options.columnOverrides } : {}) }
    : undefined;
  // A table forced beside the map leaves the map its share: authored widths give way, and the columns stay as wide as their text.
  const sideTableColumns = Math.ceil(drawnIds.length / SIDE_ROWS);
  const forcedSideColumnW = tableMode === 'side' ? (frameResult.plot.w * (1 - SIDE_MIN_SHARE) - (sideTableColumns - 1) * TABLE_GAP) / sideTableColumns : undefined;
  // An authored 'auto' that the region count turns off says so, and names the values that draw the table.
  if (options.valueTable === 'auto' && drawnIds.length > VALUE_TABLE_MAX_ROWS && numericValues.length > 0) warnings.push({
    code: 'option-ignored', severity: 'warn', field: ['options', 'valueTable'],
    message: `options.valueTable 'auto' has no effect on choropleth with more than ${VALUE_TABLE_MAX_ROWS} regions and is ignored. This map has ${drawnIds.length}, so it draws no value table.`,
    suggest: "Set valueTable to 'below' or 'side' to draw the table, or remove valueTable.",
    fix: [{ op: 'remove', path: '/options/valueTable' }],
  });
  const table =tableMode !== false && drawnIds.length > 0 &&
    (tableMode !== 'auto' || (drawnIds.length <= VALUE_TABLE_MAX_ROWS && numericValues.length > 0))
    ? valueTable({ options,
        ids: drawnIds, pack, values: valuesById, states: statesById, scale, fmt, theme, measure,
        ...(options.rowOrder ? { rowOrder: options.rowOrder.flatMap((id) => canonicalRow(id) ?? []) } : {}),
        ...(lookupColumns ? { columns: lookupColumns, maxColumnW: forcedSideColumnW ?? frameResult.plot.w } : {}),
        unit: compactCard && unitPrinted({ subtitle: resolveSubtitle(options.subtitle), unit: options.unit, unitShown: options.unitShown }) ? undefined : options.unit,
        compact: compactCard,
        bold: boldIds,
      })
    : undefined;
  const baseSmallIds = table ? new Set<string>() : smallRegionIds(pack, labelPolicy.eligibleIds, explicitLabelIds, options);
  const smallIds = new Set([...baseSmallIds, ...(table ? [] : listed ?? [])]);
  // The subtitle (or the unit line) already names the measure and its
  // unit, so the key carries a title only when the author gives one.
  const keyTitle = options.keyTitle;
  // The key sits in the row above the map when nothing decided its place:
  // no legend option, or 'auto', and no theme position. Any other
  // option, 'none' included, has already resolved to a position through
  // legendRequired (whose warning says the key stays), and that position wins.
  const named = (options.legend !== undefined && options.legend !== 'auto') || theme.legend?.required !== undefined;
  const plot0 = frameResult.plot;
  const yPad = pack.id === 'us-states' ? US_MAP_PAD_Y : MAP_PAD;
  const packAspect = (pack.bounds[3] - pack.bounds[1]) / (pack.bounds[2] - pack.bounds[0]);
  // The side form: the map takes the row beside the
  // table's own width, never taller than a slide; the key and the table stand
  // in one block beside it, spread to the room the map leaves and centred on
  // the map's height. Without the room for it the table goes under the map,
  // and the key spans the row over the map.
  const sideCapH = Math.min(MAP_MAX_HEIGHT * size.width, SIDE_MAP_MAX_PX);
  const sideNaturalW = table ? Math.max(SIDE_KEY_MIN_W, table.size(Math.ceil(table.rowCount / Math.ceil(table.rowCount / SIDE_ROWS))).w) : 0;
  let sideMapW = Math.min(plot0.w - tableGap - sideNaturalW, sideCapH / packAspect + 2 * MAP_PAD);
  let sideBlockW = plot0.w - sideMapW - tableGap;
  let sideMaxColumns = table ? table.columnsIn(sideBlockW) : 0;
  let sideColumns = table ? Math.min(sideMaxColumns, Math.ceil(table.rowCount / SIDE_ROWS)) : 0;
  let sideWanted = table !== undefined && !named && tableMode !== 'below' && sideColumns >= 1 &&
    (tableMode === 'side' || sideMapW >= SIDE_MIN_MAP_W);
  const keyBase = { options,
    target: options.target,
    textScale: textScaleOf(options),
    compact: compactCard,
    title: keyTitle,
    scale,
    classes: options.classes,
    // A classed key labels its class joins on boundary ticks.
    classRanges: false,
    midpointLabel: options.scale?.kind === 'diverging' ? options.scale.midpointLabel : undefined,
    // A small region the data never names has nothing to list: the map does not label it either.
    smallIds: new Set([...smallIds].filter((id) => valuesById.has(id))), pack, values: valuesById, states: statesById, theme, measure, fmt, occupied, solveCtx,
    ...(pass === COUNTED_PASS ? { more: labelPolicy.eligibleIds.size } : {}),
    // One list title at every width, for small regions and dropped labels alike.
    smallTitle: chartString(options, 'hiddenMapLabels'),
  } as const;
  const widthBound = (options as ChoroplethOptions & MapWidthProbe)[MAP_WIDTH_BOUND];
  // At a width-only probe, a horizontal key never takes a side column. Its listed
  // regions wrap in the width left by the frame, for every later subset and height.
  // A heading or single member wider than that room still needs a regular layout.
  const widthKnown = widthBound?.width === size.width && !data.overlays?.length && plot0.w >= 200
    && (measure === defaultMeasurer || hasCompleteTableWidths(measure))
    && (!named || (legendOptions.position !== 'left' && legendOptions.position !== 'right'))
    && mapMemberColumnWidth({ ...keyBase, smallIds: new Set(valuesById.keys()), plot: plot0, position: 'top' }) <= plot0.w;
  if (widthKnown && !pinnedHeight) throw widthBound;
  // An unnamed key stands in a column beside the map, instead of a row above it, when the map
  // comes out clearly larger that way: a wide slot of a set height, which the key row would eat. The
  // choice counts the small regions only, so a later pass that lists more labels keeps it; in a roomy
  // pass the longer list may move the key into the column too.
  let position: 'right' | 'left' | 'bottom' | 'top' | 'auto' = named ? legendOptions.position : 'auto';
  const widthFloor = PLOT_W_FLOOR_DEMOTED * size.width;
  const keyMaxW = Math.max(1, plot0.w - MAP_GAP - widthFloor);
  const drawnWidth = ({ w, h }: { w: number; h: number }) => Math.min(w, h / packAspect);
  const mapWidthFor = (w: number, h: number) => Math.min(w - 2 * MAP_PAD, (Math.min(h, sideCapH) - 2 * yPad) / packAspect);
  // Without a width floor the side column must beat the row. With one, either form can qualify.
  const keyFits = (ids: ReadonlySet<string>, more?: number, floor?: number) => {
    const list = ids !== baseSmallIds;
    const keys = { ...keyBase, more, ...(list ? { keyMaxW } : {}), smallIds: new Set([...ids].filter((id) => valuesById.has(id))) };
    const widthAt = (position: 'right' | 'top') => {
      try {
        const { w, h } = mapKeysSize({ ...keys, position, plot: plot0 });
        // A key column that leaves the map under the width floor of a side key stays a row. A list may
        // take more: a roomy pass has a floor of its own for the drawn map.
        return position === 'top' ? mapWidthFor(plot0.w, plot0.h - h - MAP_GAP)
          : plot0.w - w - (list ? 0 : MAP_GAP) >= (list ? MIN_MAP_W : widthFloor) && (!list || h <= plot0.h) ? mapWidthFor(plot0.w - w - MAP_GAP, plot0.h) : 0;
      } catch (error) {
        // A key that does not fit the column keeps its row.
        if (!(error instanceof NormalizeError) || error.code !== 'geo-key-overflow') throw error;
        return 0;
      }
    };
    const beside = widthAt('right');
    if (measure === defaultMeasurer && floor !== undefined && beside >= floor) return true;
    const under = widthAt('top');
    return floor === undefined ? beside > Math.max(0, KEY_BESIDE_GAIN * under) : Math.max(beside, under) >= floor;
  };
  if (!named && !table && pinnedHeight && plot0.w >= WIDE_SLOT * plot0.h) {
    // All lists of this frame first ask the same question about its original key.
    const beside = measure === defaultMeasurer ? requestMemo(inputs, 'baseKey', () => keyFits(baseSmallIds)) : keyFits(baseSmallIds);
    if (beside || pass >= ROOMY_PASS && keyFits(smallIds, keyBase.more)) position = 'right';
  }
  // A key the spec put beside the map stays there while the map keeps its share of the width; else it stands in the row above.
  if (named && (position === 'right' || position === 'left')) {
    let columnW = Infinity;
    try {
      columnW = mapKeysSize({ ...keyBase, smallIds: new Set([...baseSmallIds].filter((id) => valuesById.has(id))), position, plot: plot0 }).w;
    } catch (error) {
      if (!(error instanceof NormalizeError) || error.code !== 'geo-key-overflow') throw error;
    }
    const share = (plot0.w - columnW - MAP_GAP) / size.width;
    if (!(share >= SIDE_KEY_PLOT_SHARE)) {
      warnings.push({
        code: 'legend-side-fallback', severity: 'warn', field: ['options', 'legend'],
        message: `the key stays in the row above the map: a column beside it would leave the map ${Math.round(Math.max(0, share) * 100)}% of the width, under ${Math.round(SIDE_KEY_PLOT_SHARE * 100)}%`,
        suggest: 'Give the chart more width to keep the key beside the map.',
      });
      position = 'top';
    }
  }
  const keyInput = { ...keyBase, position, ...(!named && pass >= ROOMY_PASS ? { keyMaxW } : {}) } as const;
  let sideKeyH = 0;
  // A key whose labels do not fit the block keeps the row over the map.
  if (sideWanted) try {
    sideKeyH = mapKeysSize({ ...keyInput, plot: { x: plot0.x + sideMapW + tableGap, y: plot0.y, w: sideBlockW, h: plot0.h }, keyWidth: sideBlockW }).h;
  } catch (error) {
    if (!(error instanceof NormalizeError) || error.code !== 'geo-key-overflow') throw error;
    sideWanted = false;
  }
  const sideBlockFor = (columns: number) => sideKeyH + KEY_TABLE_GAP + table!.size(Math.ceil(table!.rowCount / columns), sideBlockW, true).h;
  // A pinned canvas too short for the block opens more columns, else the table goes under the map.
  // The map may give up width for that column down to SIDE_MIN_SHARE of the row.
  if (sideWanted && pinnedHeight) while (sideBlockFor(sideColumns) > plot0.h) {
    if (sideColumns < sideMaxColumns) { sideColumns++; continue; }
    const wider = table!.size(Math.ceil(table!.rowCount / (sideColumns + 1))).w;
    if (sideColumns + 1 > table!.rowCount || plot0.w - tableGap - wider < SIDE_MIN_SHARE * plot0.w) break;
    sideBlockW = wider;
    sideMapW = plot0.w - tableGap - wider;
    sideMaxColumns = table!.columnsIn(sideBlockW);
    sideColumns++;
  }
  const sideForm = sideWanted && (tableMode === 'side' || !pinnedHeight || sideBlockFor(sideColumns) <= plot0.h);
  const sidePerColumn = sideForm ? Math.ceil(table!.rowCount / sideColumns) : 0;
  const sideMapH = Math.min(sideCapH, (sideMapW - 2 * MAP_PAD) * packAspect) + 2 * yPad;
  const sideBlockH = sideForm ? sideBlockFor(sideColumns) : 0;
  const sideBlockY = plot0.y + Math.max(0, (Math.min(plot0.h, sideMapH) - sideBlockH) / 2);
  const naturalMapH = (width: number, share = MAP_MAX_HEIGHT) => Math.min((width - 2 * MAP_PAD) * packAspect, share * size.width, MAP_MAX_HEIGHT_PX) + 2 * yPad;
  const mapLabels = { ...labelPolicy, eligibleIds: new Set([...labelPolicy.eligibleIds].filter((id) => !smallIds.has(id))),
    leaderIds: new Set([...labelPolicy.leaderIds].filter((id) => !smallIds.has(id))) };
  // Count before labels drop for room so the default stays stable across frame passes.
  const autoLabelled = [...labelPolicy.eligibleIds].filter((id) => !baseSmallIds.has(id)).length;
  const showValues = (table: boolean) => options.regionValues ?? defaultRegionValues(pack, size, autoLabelled, table);
  const texts = (show: boolean) => requestMemo(valuesById, 'regionValues:' + show, () => new Map<string, string>(show
    ? [...valuesById].flatMap(([id, value]) => (value === null ? [] : [[id, fmt(value)] as [string, string]]))
    : []));
  const small = layoutMapKeys({ ...keyInput,
    // A side list must leave the map its width even with just the mandatory marker leaders.
    ...(minMapW !== undefined && !table && !overlays.length && measure === defaultMeasurer
      && (position === 'right' || position === 'left') && mapLabels.eligibleIds.size ? {
      checkHeight(_: number, plot: Rect) {
        const ids = markerLeaders(pack, mapLabels.leaderIds);
        const gutter = ids.size ? measuredLeaderGutter(decodeGeoPack(pack).regions, ids, plot, theme, measure, texts(showValues(false))) : 0;
        if (drawnWidth(choroplethMapFrame(plot, gutter, pack.id)) < minMapW) throw roomyMiss;
      },
    } : {}),
    ...(checkListedKey && !table && options.size !== undefined && !data.overlays?.length
      && (measure === defaultMeasurer || hasCompleteTableWidths(measure)) ? {
      checkHeight(minPlotH: number, mapPlot: Rect) {
        // Longer lists only narrow the map, but for the smaller column gap past VALUE_TABLE_MAX_ROWS.
        const listed = keyInput.smallIds.size;
        if (pinnedHeight && (position === 'right' || position === 'left')
          && mapPlot.w + (listed > VALUE_TABLE_MAX_ROWS ? 0 : listed * MAP_GAP / 2) < widthFloor) throw listedKeyMisses;
        const maxHeight = (options as TargetSizeOptions)[TARGET_SIZE]?.fixed.height === false ? Math.max(size.height, 1400) : size.height;
        const keyFloor = size.height - frameResult.plot.h + minPlotH;
        if (keyFloor > maxHeight + 1) throw listedKeyMisses;
        // This list alone rules out the short drawing. If the key floor also
        // covers the map's largest minimum, the remaining height is exact.
        if (keyFloor > size.height + 1 && !pinnedHeight && pack.id === 'world' && labelPolicy.mode === 'all'
          && measure === defaultMeasurer && !(COLLECT_IDENTITIES in options) && !(HOST_CLAIMS in options)
          && keyFloor >= size.height - mapPlot.h + minMapHeight) {
          const naturalHeight = Math.ceil(size.height - mapPlot.h + naturalMapH(mapPlot.w) - 1e-6);
          const height = resolveSizing(chartSizing('choropleth'), size, { minHeight: keyFloor, naturalHeight }).naturalHeight;
          if (height <= 1400) {
            checkListedKey.taller = height;
            throw checkListedKey;
          }
        }
      },
    } : {}),
    plot: sideForm ? { x: plot0.x + sideMapW + tableGap, y: sideBlockY, w: sideBlockW, h: sideBlockH } : plot0,
    // Over a stacked table the key spans the row; beside the map it spans the block.
    ...(sideForm ? { keyWidth: sideBlockW } : table && !named ? { keyWidth: plot0.w } : {}),
  });
  // An automatic side table that cannot fit the row moves under the map
  // only when a pinned canvas leaves enough height for the map.
  const area = sideForm ? plot0 : small.mapPlot;
  const besideWanted = table !== undefined && !sideForm && tableMode !== 'below' &&
    // A named legend, or a pinned canvas too short for the side block, keeps the older side table.
    (tableMode === 'side' || ((named || sideWanted) && size.width >= 480 && table.size(table.rowCount).w + tableGap <= TABLE_MAX_SHARE * area.w));
  // The height a map takes when its host leaves the height open: the
  // text around it plus the map at the pack's aspect for the width it gets,
  // never taller than MAP_MAX_HEIGHT of the canvas width or MAP_MAX_HEIGHT_PX, and the table.
  // A map stacked over its table may reach STACKED_MAP_MAX_HEIGHT of the width.
  const stackedShare = table && !named ? STACKED_MAP_MAX_HEIGHT : MAP_MAX_HEIGHT;
  let naturalAreaH = !table ? naturalMapH(area.w)
    : sideForm ? Math.max(sideMapH, sideBlockH)
    : besideWanted ? Math.max(naturalMapH(area.w - table.size(table.rowCount).w - tableGap), table.size(table.rowCount).h)
    : naturalMapH(area.w, stackedShare) + tableGap + table.size(table.rowsAcross(area.w), area.w).h;
  // A frame taller than the map needs keeps the map at its natural height at
  // the top; the rest stays empty above the footer. So a pinned frame and the
  // natural frame draw the same map with the same labels.
  let mapArea = { ...area, h: Math.min(area.h, naturalAreaH) };
  let tablePlace: { x: number; y: number; perColumn: number; width?: number; full?: boolean } | undefined;
  if (sideForm) {
    mapArea = { ...plot0, w: sideMapW, h: Math.min(plot0.h, sideMapH) };
    tablePlace = { x: small.blocks.x, y: small.blocks.y + small.blocks.h + KEY_TABLE_GAP, perColumn: sidePerColumn, width: sideBlockW, full: true };
  }
  if (table && besideWanted) {
    const perColumn = Math.max(1, Math.min(table.rowCount, table.rowsIn(area.h)));
    const block = table.size(perColumn);
    if (tableMode === 'side' || (perColumn === table.rowCount && block.w + tableGap <= TABLE_MAX_SHARE * area.w)) {
      // The map takes the width its height needs, and the table stands right beside it.
      const mapW = Math.min(area.w - block.w - tableGap, (mapArea.h - 2 * yPad) / packAspect + 2 * MAP_PAD);
      const offset = Math.max(0, (area.w - mapW - tableGap - block.w) / 2);
      mapArea = { ...mapArea, x: area.x + offset, w: Math.max(10, mapW), h: Math.min(mapArea.h, naturalMapH(area.w - block.w - tableGap)) };
      tablePlace = { x: mapArea.x + mapArea.w + tableGap, y: area.y, perColumn };
    }
  }
  if (table && !tablePlace && tableMode !== 'side') {
    let perColumn = table.rowsAcross(area.w);
    // A pinned canvas too short for the grouped columns spreads the rows over every column that fits.
    if (pinnedHeight && area.h - table.size(perColumn, area.w).h - tableGap < minMapHeight) perColumn = table.rowsAcross(area.w, false);
    const block = table.size(perColumn, area.w);
    // On a pinned canvas an automatic table goes under the map only when the map keeps its full natural height.
    if (tableMode === 'below' || !pinnedHeight || area.h - block.h - tableGap >= Math.max(minMapHeight, naturalMapH(area.w, stackedShare) - 1e-6)) {
      naturalAreaH = naturalMapH(area.w, stackedShare) + tableGap + block.h;
      mapArea = { ...area, h: Math.max(10, Math.min(area.h - block.h - tableGap, naturalMapH(area.w, stackedShare))) };
      tablePlace = { x: area.x + Math.max(0, (area.w - block.w) / 2), y: area.y + mapArea.h + tableGap, perColumn, width: area.w };
    }
  }
  // An automatic table that found no place is no table: the small-member list
  // and the listed passes take over. When they do not fit, or a region would
  // lose its value, the table goes under the map: values before map size.
  if (table && !tablePlace && tableMode === 'auto') {
    const fallback = layoutMapPass(data, { ...options, valueTable: false }, listed, pass, new Map(), omittedOverlays, noteTrial, undefined, undefined, true);
    const valueLost = (geometry: typeof fallback) => geometry.labels.some(label => label.kind === 'category' && label.hidden && label.hidden !== 'redundant'
      && valuesById.get(label.owner.categoryId!) != null
      && !geometry.labels.some(cell => cell.id === `small-member-value:${label.owner.categoryId}` && !cell.hidden));
    if (!fallback.refused && (fallback.sizing?.minHeight ?? 0) <= size.height && (fallback.sizing?.minWidth ?? 0) <= size.width && !valueLost(fallback)) return fallback;
    return layoutMapPass(data, { ...options, valueTable: 'below' }, listed, pass, new Map(), omittedOverlays, noteTrial);
  }
  if (table && !tablePlace) mapArea = { ...area, h: Math.min(area.h, naturalMapH(area.w)) };
  const tableDrawn = table && tablePlace ? table.draw(tablePlace.x, tablePlace.y, tablePlace.perColumn, occupied, solveCtx, tablePlace.width, tablePlace.full) : undefined;
  // Callouts stay in the band the map stands in, not in the empty rest of a tall frame.
  // Beside a list they keep the list's gap, so no callout reads as a part of it.
  const listBeside = pass >= ROOMY_PASS && (small.position === 'right' || small.position === 'left');
  const mapCtx: SolveCtx = { ...solveCtx, plot: { ...solveCtx.plot, ...(listBeside ? { x: mapArea.x, w: mapArea.w } : {}), h: mapArea.y + mapArea.h - solveCtx.plot.y } };
  const naturalHeight = Math.ceil(size.height - area.h + naturalAreaH - 1e-6);
  if (smallIds.size && mapLabels.eligibleIds.size === 0) {
    minMapHeight = Math.min(minMapHeight, 2 * (compactPadding ?? MAP_PAD) + 2 * theme.type.label.size);
  }
  // A short map uses the complete code/value table instead of crowded duplicate leaders.
  if (tableDrawn && mapArea.h < MIN_MAP_AREA_H + theme.type.label.size * 6) {
    mapLabels.eligibleIds.clear();
    mapLabels.leaderIds.clear();
    // The complete table names the regions; the map needs only its thumbnail reserve.
    minMapHeight = Math.min(minMapHeight, 2 * (compactPadding ?? MAP_PAD) + 2 * theme.type.label.size);
  }
  const sizing = resolveSizing(chartSizing('choropleth'), size, {
    ...(smallIds.size ? { minWidth: size.width - frameResult.plot.w +
      (small.position === 'right' || small.position === 'left' ? small.blocks.w + MIN_MAP_W : Math.max(MIN_MAP_W, small.blocks.w)) } : {}),
    minHeight: Math.max(size.height - frameResult.plot.h + small.minPlotH,
      size.height - area.h + (table && tablePlace ? sideForm ? Math.max(minMapHeight, sideBlockH)
        : tablePlace.y === area.y ? Math.max(minMapHeight, table.size(tablePlace.perColumn).h)
        : minMapHeight + tableGap + table.size(table.rowsAcross(area.w), area.w).h : minMapHeight)),
    naturalHeight,
  });
  // On a set height the key first takes its place. In a row it holds the width bound here too.
  if (widthKnown && small.position !== 'right' && small.position !== 'left' && sizing.minHeight <= size.height && !forTable) throw widthBound;
  // The short first drawing returns its own floor before it can try
  // listed regions. The registry checks that same floor and frame.
  if (rootFrameProbe && data.pack === 'world' && options.labels === 'all' && !table && !data.overlays?.length
    && !(options as { annotations?: readonly unknown[] }).annotations?.length
    && !options.labelPlacements && !options.labelOffsets && !(COLLECT_IDENTITIES in options) && !(HOST_CLAIMS in options)
    && !warnings.some(warning => warning.code === 'invalid-options') && sizing.minHeight > size.height + 1) {
    const refusal = rootFrameProbe(size, sizing, frameResult.frame);
    if (refusal) throw refusal;
  }
  const regionValues = showValues(Boolean(tableDrawn));
  // The table's top group is bold on the map too, so the two read as one key.
  const withTable: TableLabels = tableDrawn ? { emphasis: mapEmphasis } : undefined;
  // Each key warns on the pass that draws, with the rows and columns that pass has.
  const rowsDrawn = (authored: Readonly<Record<string, unknown>> | readonly string[] | undefined) => (authored === undefined ? [] : tableDrawn
    ? (Array.isArray(authored) ? authored as readonly string[] : Object.keys(authored)).filter((id) => { const canonical = canonicalRow(id); return canonical !== undefined && tableIds.includes(canonical); })
    : []);
  const columnsDrawn = !tableDrawn ? [] : [...(options.columnVisibility?.swatch !== false ? ['swatch'] : []), 'code', ...(options.columnVisibility?.value !== false ? ['value'] : [])];
  warnings.push(
    ...generatedIdWarnings('choropleth', 'columnVisibility', options.columnVisibility, tableDrawn ? ['swatch', 'code', 'value'] : []),
    ...generatedIdWarnings('choropleth', 'columnOverrides', options.columnOverrides, columnsDrawn),
    ...generatedIdWarnings('choropleth', 'rowVisibility', options.rowVisibility, rowsDrawn(options.rowVisibility)),
    ...generatedIdWarnings('choropleth', 'rowOrder', options.rowOrder, rowsDrawn(options.rowOrder)),
    // A new name reaches the map label and the record, with or without a table.
    ...generatedIdWarnings('choropleth', 'rowOverrides', options.rowOverrides, Object.keys(options.rowOverrides ?? {}).filter((id) => canonicalRow(id) !== undefined)),
  );
  if (table?.widthFloored) warnings.push({ code: 'generated-column-width-floored', severity: 'warn', field: ['options', 'columnOverrides'],
    message: 'an authored lookup column width is narrower than its text, so it was raised', suggest: 'Use a larger width, or leave the width out.' });
  if (table?.widthCapped) warnings.push({ code: 'generated-column-width-capped', severity: 'warn', field: ['options', 'columnOverrides'],
    message: `the authored lookup column widths do not fit the ${Math.round(frameResult.plot.w)} px plot, so they were reduced`, suggest: 'Use smaller widths, or give the chart more width.' });
  // The lookup is where a reader decodes a map code and reads its value.
  if (tableDrawn && (options.columnVisibility?.value === false || drawnIds.length < tableIds.length)) warnings.push({ code: 'choropleth-lookup-partial', severity: 'warn', field: ['options', options.columnVisibility?.value === false ? 'columnVisibility' : 'rowVisibility'],
    message: options.columnVisibility?.value === false ? 'the lookup prints no values, so the map colours are the only print of them' : 'a hidden lookup row leaves its map code without a name or a printed value',
    suggest: 'Keep the column or the rows, or name the regions in the text around the map.' });
  // Under an authored format a region states the text its value label would print, for a value no label draws.
  const valueDisplay = (text: string) => (options.format !== undefined ? { value: text, shows: { value: text } } : { value: text });
  const valueTexts = texts(regionValues);
  // The leader lane column sits right of the map. Beside a key strip that
  // leaves the right edge free, the lanes may run the full plot height, so a
  // long lane stack does not spill into the footer.
  const plot = frameResult.plot;
  const laneSpan = !tableDrawn && small.position !== 'right' && small.position !== 'left' && small.blocks.x + small.blocks.w <= plot.x + plot.w - LEADER_GUTTER
    ? { y: plot.y, h: mapArea.y + mapArea.h - plot.y } : { y: mapArea.y, h: mapArea.h };
  // The key row may stand over the map's empty corner. The map rises into
  // the row as far as no region or dot of it lies under the key.
  const keyArea: Rect = { x: small.blocks.x - MAP_GAP, y: small.blocks.y - MAP_GAP, w: small.blocks.w + 2 * MAP_GAP, h: small.blocks.h + 2 * MAP_GAP };
  const padding = mapLabels.eligibleIds.size ? undefined : compactPadding;
  const listMisses = sizing.minHeight > size.height || (sizing.minWidth ?? 0) > size.width;
  // A glyph this pass leaves out changes the key, so a map with overlays waits for its glyphs.
  const checkWidth = minMapW === undefined || overlays.length ? undefined : (frame: Rect) => {
    if (listMisses || drawnWidth(frame) < minMapW) throw roomyMiss;
  };
  const prepare = (rect: Rect, last = false, fills?: ReadonlyMap<string, Paint>) => {
    // The map without a gutter is the widest one, and each later rect is shorter.
    checkWidth?.(choroplethMapFrame(rect, 0, pack.id, padding));
    return prepareMapLayout(pack, rect, laneSpan, occupied, valuesById, ranks, mapLabels,
      visibleMarkerIds, theme, measure, mapCtx, valueTexts, padding, withTable, fills, last ? checkWidth : undefined);
  };
  const reserved = mapArea.y - plot.y;
  let prepared: ReturnType<ReturnType<typeof prepare>['draw']> | undefined;
  if (small.position === 'top' && reserved > 0) {
    const gutters = possibleLeaderGutters(pack, mapArea.w, mapLabels.leaderIds, theme, measure, valueTexts);
    let witness: GeoPoint | undefined;
    for (const share of [0, 0.25, 0.5, 0.75]) {
      const top = plot.y + share * reserved;
      const rect = { ...mapArea, y: top, h: mapArea.y + mapArea.h - top };
      const overlap = new Map<number, boolean>();
      const underKey = (gutter: number) => {
        let hit = overlap.get(gutter);
        if (hit === undefined) {
          const point = pointUnderKey(pack, rect, padding, keyArea, gutter, witness);
          hit = point !== undefined;
          if (point) witness = point;
          overlap.set(gutter, hit);
        }
        return hit;
      };
      if (gutters?.every(underKey)) continue;
      const trial = prepare(rect);
      if (gutters) {
        if (underKey(trial.gutter)) continue;
        prepared = trial.draw();
      } else {
        // Custom measurers can have side effects. Keep their original fit and call order.
        const candidate = trial.draw();
        if (candidate.fitted.regions.some(region =>
          region.polygons.some(polygon => polygon.some(ring => ring.some(([x, y]) => pointInRect(x, y, keyArea)))) ||
          (region.marker !== undefined && pointInRect(region.marker.x, region.marker.y, keyArea)))) continue;
        prepared = candidate;
      }
      break;
    }
  }
  // On ordinary numeric polygons the gutter search and drawing see the same obstacles.
  // The selected map can solve its real labels once and keep the resulting occupied index.
  const fills = !prepared && !overlays.length && !statesById.size && mapLabels.eligibleIds.size
    && (measure === defaultMeasurer || hasCompleteTableWidths(measure))
    && pack.regions.every(region => region.polygons.length && valuesById.get(region.id) != null)
    ? new Map(pack.regions.map(region => [region.id, scale.paint(valuesById.get(region.id)!)])) : undefined;
  const { labelLayout, mapFrame, fitted, leaderLanes, outsideFits, drawnLabels } = prepared ?? prepare(mapArea, true, fills).draw();
  if (drawnLabels) occupied = drawnLabels.occupied;
  // A footer below the map leaves the first move unchanged. Only a list that still fits
  // and prints every label can win here. A fixed frame still tries the wider map.
  const moveCache = (pinnedHeight ? pass < LISTED_PASSES && !forTable : !pass && !listed && !staticFrame.pinned)
    && !drawnLabels && !table && !data.overlays?.length
    && size.width >= 480 && size.height >= naturalHeight && sizing.minHeight <= size.height
    && typeof options.size === 'object' && options.size.width === size.width && options.size.height === size.height
    && pack.id === 'world' && labelPolicy.mode === 'all' && !baseSmallIds.size && small.position === 'top'
    && (pinnedHeight || (options as TargetSizeOptions)[TARGET_SIZE]?.fixed.height === false) && !options.columnOverrides
    && !options.labelPlacements && !options.labelOffsets && !options.focus && !staticFrame.live
    && !(COLLECT_IDENTITIES in options) && !(HOST_CLAIMS in options) && measure === defaultMeasurer
    ? requestMemo<FirstListedMove[]>(data, 'world-map-first-list', () => []) : undefined;
  const moveInputs = moveCache && { options: { ...options, size: size.width }, plot: mapCtx.plot, mapFrame, laneSpan,
    leaders: [...labelLayout.leaderIds], regionValues, pass, listed: [...smallIds] };
  const obstacles = moveCache ? occupied.snapshot() : undefined;
  if (moveCache && moveInputs && obstacles) {
    const prior = moveCache.find(entry => size.height >= entry.bottom && sameContent(entry.inputs, moveInputs)
      && sameContent(entry.obstacles, obstacles.filter(c => c.kind !== 'frame' || c.rect.y <= entry.bottom)));
    if (prior) {
      const trial: { taller?: number } = {};
      try {
        const winner = layoutMapPass(data, options, prior.ids, pass + 1, new Map(), omittedOverlays, undefined, trial);
        if (winner.size.height === size.height && winner.sizing!.naturalHeight <= size.height
          && winner.sizing!.minHeight <= size.height && winner.labels.every(label => !label.hidden))
          return pinnedHeight && !pass ? roomier(winner, prior.lost) : winner;
      } catch (error) {
        if (error !== listedKeyMisses && error !== trial) throw error;
      }
    }
  }
  // A map its host did not size takes its natural height.
  const grow = rowDrivenHeight({ options, width: size.width, height: size.height, chromeH: 0, rowsH: naturalHeight });
  if (grow !== undefined) return layoutMapPass(data, { ...options, size: { width: size.width, height: grow } }, listed, pass, passes, omittedOverlays, noteTrial);

  // Crowded glyphs keep their geographic anchors; the later glyph moves to the note. So does a glyph whose
  // anchor the map crop leaves outside the map frame.
  const glyphDiscs: { x: number; y: number; radius: number }[] = [];
  const nextOmitted = new Set(omittedOverlays);
  // The automatic height probe is too short to decide which geographic glyphs fit. A glyph outside the frame
  // is outside at every height, so that test also runs on the probe: otherwise a taller pass omits the glyph,
  // drops its tone key and the natural height, and the final pass is no longer ready to find it again.
  const heightReady = (options as TargetSizeOptions)[TARGET_SIZE]?.fixed.height !== false || size.height >= naturalHeight - 2;
  overlays.forEach((overlay, index) => {
    const anchor = resolveChoroplethOverlayAnchor(overlay, index, fitted, idIndex, pack);
    const diameter = geoOverlayDiameter(overlay);
    const radius = diameter / 2 * (overlay.glyph.kind === 'marker' && overlay.glyph.shape === 'square' ? Math.SQRT2 : 1);
    if (!geoOverlayInFrame(anchor, mapFrame) || (heightReady && glyphDiscs.some(prior => Math.hypot(anchor.x - prior.x, anchor.y - prior.y) < radius + prior.radius))) nextOmitted.add(overlay.id);
    else glyphDiscs.push({ ...anchor, radius });
  });
  if (nextOmitted.size > omittedOverlays.size) return layoutMapPass(data, options, listed, pass, new Map(), nextOmitted, noteTrial, undefined, undefined, forTable, minMapW);
  if (minMapW !== undefined && (listMisses || drawnWidth(mapFrame) < minMapW)) throw roomyMiss;

  const nodes: SceneNode[] = [...frameResult.nodes];
  // Region outline, the grammar's hair stroke. It is centred on the path, so a
  // region paints half of it OUTSIDE the geometry — see `markerPath`.
  const regionStroke = strokeToken(theme, 'hair');
  pushAll(warnings, small.warnings);
  const marks: ChoroplethMarks = { regions: [], boundaries: [] };
  const labelPlans: RegionLabelPlan[] = [];

  // Visible no-data regions too small to contain hatch ink (desc discloses).
  const chipOnlyNoData: string[] = [];
  let undrawnUnlisted = 0;
  // Regions the data never names draw first, as quiet land under the data regions' outlines.
  const landStart = nodes.length;
  const landNodes: SceneNode[] = [];
  for (const region of fitted.regions) {
    const value = valuesById.get(region.id) ?? null;
    const unlisted = !valuesById.has(region.id);
    const state = statesById.get(region.id);
    const noData = !unlisted && value === null && !state;
    const owner = { categoryId: region.id };
    const pathNodeId = `region:${region.id}`;
    const regionVisible = region.polygons.length > 0 || visibleMarkerIds.has(region.id);
    // A region the data never names and that has no outline to draw (a pack's
    // marker-only place) leaves nothing in the scene: no empty path, no mark.
    if (unlisted && !regionVisible) {
      undrawnUnlisted += 1;
      continue;
    }
    // Listed and sizing passes can discard this scene. Format its coordinates only when read.
    let d: string | undefined;
    const fill: Paint = state ? { token: 'inkMuted' } : noData ? { token: 'background' } : unlisted ? landPaint : fills?.get(region.id) ?? scale.paint(value);
    (unlisted ? landNodes : nodes).push({
      t: 'path',
      id: pathNodeId,
      get d() {
        return d ??= regionVisible
          ? region.polygons.length > 0
            ? polygonsPath(region.polygons)
            : markerPath(
                region.marker?.x ?? region.anchor.x,
                region.marker?.y ?? region.anchor.y,
                region.marker?.radius ?? 2.5,
                regionStroke,
              )
          : '';
      },
      set d(value: string) { d = value; },
      fill,
      stroke: unlisted ? { token: 'background' } : { token: 'inkMuted' },
      width: regionStroke,
      owner,
      part: 'region',
      ...(state ? { pattern: geoStatePattern(state) } : {}),
      display: state ? { state: geoStateLabel(state, options) } : unlisted ? { state: chartString(options, 'notInData') } : noData ? { state: chartString(options, 'valueMissing') } : valueDisplay(fmt(value!)),
    });
    if (!drawnLabels && regionVisible) claimRegionMark(region, occupied);

    let hatchNodeId: string | undefined;
    if (noData) {
      const segments = regionVisible ? hatchSegments(region, regionStroke) : [];
      if (regionVisible && segments.length === 0) {
        // A visible region too small to CONTAIN hatch ink gets no hatch node
        // at all — an empty-d path under a desc claiming hatch was the
        // original Malta lie, and ink that crosses into a valued neighbour
        // is worse. The label chip marks it; the desc discloses the count.
        chipOnlyNoData.push(region.id);
      } else {
        hatchNodeId = `region-hatch:${region.id}`;
        nodes.push({
          t: 'path',
          id: hatchNodeId,
          d: segmentsPath(segments),
          stroke: { token: 'neutral' },
          width: strokeToken(theme, 'hair'),
          owner,
          part: 'noDataHatch',
        });
        claimHatchSegments(segments, occupied, region.id);
      }
    }
    marks.regions.push({
      id: region.id,
      // The pack's name for the region, which the card and the accessible text print.
      name: region.anchor.name,
      pathNodeId,
      ...(hatchNodeId ? { hatchNodeId } : {}),
      value,
      state: state ?? (unlisted ? 'not-in-data' : noData ? 'no-data' : 'value'),
      fill,
    });

    if (!drawnLabels && mapLabels.eligibleIds.has(region.id)) {
      labelPlans.push(labelPlanForRegion(
        region,
        leaderLanes.get(region.id),
        theme,
        measure,
        fill,
        labelPolicy.inlineMarkerIds.has(region.id),
        valueTexts,
        ranks.get(region.id) ?? ranks.size,
        outsideFits,
        state ? geoStatePattern(state) : undefined,
        withTable?.emphasis.has(region.id) ?? false,
        withTable !== undefined,
        hatchNodeId !== undefined,
      ));
    }
  }
  nodes.splice(landStart, 0, ...landNodes);
  for (const boundary of fitted.boundaries) {
    const pathNodeId = `boundary:${boundary.id}`;
    const stroke: Paint = { token: 'leader' };
    nodes.push({
      t: 'path',
      id: pathNodeId,
      d: boundaryPath(boundary),
      stroke,
      width: strokeToken(theme, 'rule'),
      dash: dashToken(theme, 'reference'),
      owner: {},
      part: 'disputedBoundary',
    });
    if (!drawnLabels) claimBoundaryMark(boundary, occupied);
    marks.boundaries.push({
      id: boundary.id,
      pathNodeId,
      geometryClass: boundary.geometryClass,
      stroke,
      dash: dashToken(theme, 'reference'),
    });
  }
  if (!drawnLabels) claimLeaderAnchors(fitted.regions, labelLayout.leaderIds, occupied);

  reserveGeoOverlayGlyphs(overlays,
    (overlay, index) => resolveChoroplethOverlayAnchor(overlay, index, fitted, idIndex, pack), occupied);

  const solved = drawnLabels?.solved ?? solveRegionLabels(labelPlans, occupied, mapCtx, outsideFits);
  shareDarkInk(solved.placed);
  // A list without the room for every region counts the regions it leaves out, once the map has its labels.
  const moreRow = small.placed.find((label) => label.id === MORE_MEMBERS);
  if (moreRow) {
    const count = solved.placed.filter((label) => label.hidden).length;
    if (count) {
      moreRow.text = sharedString(options, 'moreListed', { count });
      moreRow.lines = [moreRow.text];
    } else small.placed.splice(small.placed.indexOf(moreRow), 1);
  }
  // The complete value table is already the second home for an unplaced map label.
  if (tableDrawn) for (const label of solved.placed) {
    const id = label.owner.categoryId;
    if (label.hidden && ['code', 'value'].every(part => tableDrawn.placed.some(
      cell => cell.id === `value-table-${part}:${id}` && !cell.hidden))) label.hidden = 'redundant';
  }
  // A region whose name did not fit, or fits only at the end of a
  // leader across a fifth of the map, is listed with its value in the table
  // above the map instead. The table takes room from the map, so this runs
  // until no new region moves (at most four passes). Explicit regions also
  // use the table when no safe map seat exists. With a value table (drawn or not) the
  // listed set never joins smallIds, so a further pass would lay out the
  // same map again: none runs.
  const movable = (label: (typeof solved.placed)[number]) =>
    !table && pass < LISTED_PASSES && label.owner.categoryId !== undefined &&
    !smallIds.has(label.owner.categoryId);
  const lost = solved.placed.filter((label) => movable(label) && label.hidden).map((label) => label.owner.categoryId!);
  const far = solved.placed.filter((label) => movable(label) && !label.hidden && label.leader !== undefined &&
    pathLength(label.leader.d) > Math.max(LISTED_LEADER_FRACTION * mapFrame.w, CALLOUT_MAX_LEADER)).map((label) => label.owner.categoryId!);
  if (moveCache && moveInputs && obstacles && (lost.length || far.length)) {
    // A generated callout stays inside the plot and checks fixed obstacles
    // with 2 px padding. Inline and lane seats use their actual rectangles.
    // Backed variants check at 4 px. A seat, request or solver can ask for more.
    // Only frame claims entirely below every such check can move independently.
    let bottom = mapCtx.plot.y + mapCtx.plot.h + 2;
    for (const plan of labelPlans) for (const { request } of plan.variants) for (const seat of request.candidates) {
      bottom = Math.max(bottom, seat.rect.y + seat.rect.h + Math.max(4, seat.pad ?? 0, request.pad ?? 0, mapCtx.labelPad ?? 2));
    }
    if (size.height >= bottom) moveCache.push({ inputs: moveInputs, bottom,
      ids: new Set([...(listed ?? []), ...lost, ...far]), lost: lost.filter(id => valuesById.has(id)),
      obstacles: obstacles.filter(c => c.kind !== 'frame' || c.rect.y <= bottom) });
  }
  pushAll(warnings, solved.warnings);
  pushAll(warnings, tableDrawn?.warnings ?? []);
  const drawOverlays = (occupied: OccupiedIndex, under?: Parameters<typeof renderGeoOverlays>[0]['under']) => renderGeoOverlays({ options,
    overlays: data.overlays ?? [],
    omitted: omittedOverlays,
    frame: mapFrame,
    toneNames: options.overlayTones,
    overlayMeasure: options.overlayMeasure,
    regionName: (overlay) => {
      if (!('region' in overlay.at)) return undefined;
      const resolution = resolveGeoRegionId(idIndex, overlay.at.region);
      return resolution.kind === 'resolved' ? fitted.regions.find((region) => region.id === resolution.id)?.anchor.name : undefined;
    },
    resolveAnchor: (overlay, index) =>
      resolveChoroplethOverlayAnchor(overlay, index, fitted, idIndex, pack),
    occupied,
    solveCtx,
    theme,
    measure,
    ignoredBaseParts: new Set(['region', 'noDataHatch']),
    regionLabels: solved.placed,
    under,
  });
  const nearest = overlays.length ? createOccupiedIndex({ x: 0, y: 0, w: size.width, h: size.height }) : occupied;
  if (overlays.length) occupied.copyTo!(nearest);
  let overlayResult = drawOverlays(nearest);
  const regionsById = new Map(overlays.length ? fitted.regions.map((region) => [region.id, region]) : []);
  const filled = overlays.length ? marks.regions.filter((mark) => mark.state !== 'not-in-data')
    .map((mark) => { const region = regionsById.get(mark.id)!; return { mark, region, bounds: boundsOfPolygons(region.polygons) }; }) : [];
  const onOneFill = overlays.length ? drawOverlays(occupied, (rect) => {
    const box = { x: rect.x - 1, y: rect.y, w: rect.w + 2, h: rect.h };
    for (const { mark, region, bounds: [minX, minY, maxX, maxY] } of filled) {
      if (box.x > maxX || box.x + box.w < minX || box.y > maxY || box.y + box.h < minY) continue;
      if (candidatesMeetingOutline([{ slot: '', rect: box, penalty: 0 }], region)[0]) return 'edge';
      if (region.polygons.some((polygon) => inPolygon(rect, polygon))) return mark.state !== 'value' ? 'edge' : { insideFill: paintColor(theme, mark.fill), insidePaint: mark.fill };
    }
    return undefined;
  }) : undefined;
  // A marker text that keeps off the outlines can take the seat of another one, and the count of printed
  // texts chooses the list and the map size. So the texts move only where the same ones print.
  if (onOneFill?.labels.every((label, index) => !label.hidden === !overlayResult.labels[index]!.hidden)) overlayResult = onOneFill;
  else occupied = nearest;
  pushAll(warnings, overlayResult.warnings);
  if (overlayResult.marks.length) marks.overlays = overlayResult.marks;

  // The count metadata tracks the regions shown. The derived record covers the whole map pack.
  const noDataCount = marks.regions.filter((mark) => mark.value === null).length + undrawnUnlisted;
  const missingCount = marks.regions.filter((mark) => mark.state === 'no-data').length;
  const drawnUnlistedCount = marks.regions.filter((mark) => mark.state === 'not-in-data').length;
  const unlistedCount = drawnUnlistedCount + undrawnUnlisted;
  const geometry: Geometry<ChoroplethMarks, ChoroplethDerived> = {
    type: 'choropleth',
    size,
    // Every choropleth draws the colour key, so its measured height is always
    // published; the width only grows for a small-members block.
    sizing,
    plot: sideForm ? mapArea : small.mapPlot,
    scene: nodes,
    labels: [...solved.placed, ...small.placed, ...(tableDrawn?.placed ?? []), ...overlayResult.labels],
    axes: [],
    annotations: [],
    legend: frameResult.legend
      ? { rect: unionRect(small.legend.rect, frameResult.legend.rect), items: [...small.legend.items, ...frameResult.legend.items] }
      : small.legend,
    frame: frameResult.frame,
    marks,
    derived: {
      domain: { min: scale.min, max: scale.max, midpoint: scale.midpoint, polarity: scale.polarity },
      legendRange: { min: scale.min, max: scale.max },
      ...(scale.edges ? { classEdges: scale.edges } : {}),
      noDataCount,
      unlistedCount,
      ...(overlayResult.descriptions.length
        ? { overlayDescriptions: overlayResult.descriptions }
        : {}),
      mapFrame,
      pack: {
        id: pack.id,
        hash: pack.meta.hash,
        packRev: pack.meta.packRev,
        worldview: pack.meta.worldview,
        attribution: pack.meta.attribution,
      },
    },
    a11y: a11yDescription(options, ['Choropleth map', 'Flächenkarte'], [structureCount('regions', pack.regions.length, undefined, options)], {
      counts: [...geoStateCounts(visibleStates, options), structureCount('regions', pack.regions.length, chartString(options, 'regionCountPrefix', { v1: pack.regions.length })),
        structureCount('regions', missingCount, chartString(options, 'listedRegions', { v1: missingCount })),
        ...(drawnUnlistedCount ? [structureCount('regions', drawnUnlistedCount, undefined, options)] : []),
        ...(smallIds.size ? [structureCount('regions', smallIds.size, chartString(options, 'regionsCount', { v1: smallIds.size }))] : []),
        ...(missingCount && chipOnlyNoData.length ? [structureCount('regions', chipOnlyNoData.length, chartString(options, 'regionsPlural', { v1: chipOnlyNoData.length, v2: chipOnlyNoData.length === 1 ? '' : 's' }))] : [])],
    }),
    warnings,
    debug: {
      occupied: [],
      decisions: [...solved.decisions, ...small.decisions, ...(tableDrawn?.decisions ?? []), ...overlayResult.decisions],
    },
  };
  const debug = geometry.debug!;
  finishSelectedMap.set(debug, () => {
    // Every text of the map has its seat by now, so a region label that moves takes none from a marker text.
    solved.shorten?.(occupied);
    small.appendNodes(nodes);
    pushAll(nodes, tableDrawn?.nodes ?? []);
    for (const node of labelsToNodes(theme, solved.placed, (label) => solved.fontByLabel.get(label.id)!)) {
      if (node.t === 'path' && node.part === 'leader') {
        nodes.push({ ...node, id: `${node.id}:casing`, stroke: { token: 'background' }, width: strokeToken(theme, 'rule') + 2 * strokeToken(theme, 'hair'), part: 'leaderCasing' });
        node.stroke = { token: 'ink' };
      }
      nodes.push(node);
    }
    pushAll(nodes, overlayResult.nodes);
    debug.occupied = visibleOccupiedSnapshot(occupied.snapshot(), geometry.labels);
  });
  // The table takes its room from the map. The next pass stands only when
  // the frame holds its table (no value hidden, no height the canvas lacks)
  // and it names more regions than this one; else it is tried with the lost
  // names alone, and else this pass stands.
  const hidden = (result: typeof geometry) => result.labels.filter((label) => label.hidden).length;
  // A frame below its own floor is refused whatever a later pass lists, so the
  // passes would only cost time: the size search moves on to a taller frame.
  if ((geometry.sizing?.minHeight ?? 0) > size.height + 1) return geometry;
  // Both moves, and passes below them, can reach the same listed set; each
  // set is laid out once per frame.
  let rejectedKey: string | undefined;
  let drawn = geometry;
  for (const move of [[...lost, ...far], lost, lost.length ? [...labelPolicy.eligibleIds] : []]) {
    if (!move.length) continue;
    const ids = new Set([...(listed ?? []), ...move]);
    const key = `${pass + 1}:${[...ids].sort().join(',')}`;
    if (key === rejectedKey) continue;
    let next = passes.get(key);
    const trial: { taller?: number } = {};
    if (!next) {
      try {
        next = layoutMapPass(data, options, ids, pass + 1, passes, omittedOverlays, noteTrial, trial);
      } catch (error) {
        if (error === listedKeyMisses) {
          rejectedKey = key;
          continue;
        }
        if (error !== trial) throw error;
      }
    }
    // An automatic frame can take the list's measured height when it keeps more names.
    const height = trial.taller ?? Math.ceil(Math.max(next?.sizing?.minHeight ?? 0, next?.sizing?.naturalHeight ?? 0));
    if ((options as TargetSizeOptions)[TARGET_SIZE]?.fixed.height === false && height > (next?.size.height ?? size.height) && height <= 1400) {
      const taller = layoutMapPass(data, { ...options, size: { width: size.width, height } }, ids, pass + 1, new Map(), omittedOverlays, noteTrial);
      if (hidden(taller) < hidden(geometry)) next = taller;
    }
    // If its taller drawing did not improve the starting map, the short
    // alternative cannot fit its own key. The original search tries the next list.
    if (!next) { rejectedKey = key; continue; }
    passes.set(key, next);
    const fits = !next.labels.some((label) => label.hidden && label.slot === 'smallMember') &&
      // A longer list must not widen a side key past the width floor.
      ((position !== 'right' && position !== 'left') || next.plot.w >= widthFloor) &&
      (next.sizing?.minHeight ?? 0) <= next.size.height && hidden(next) <= hidden(geometry);
    if (fits) { drawn = next; break; }
  }
  return pass || !pinnedHeight || table || forTable ? drawn : roomier(drawn, unlabelled(geometry));

  function unlabelled(from: MapDrawing) {
    return from.labels.flatMap(({ id, owner: { categoryId }, hidden }) =>
      hidden && id === `category:${categoryId}` && valuesById.has(categoryId!) ? [categoryId!] : []);
  }
  function roomier(drawn: MapDrawing, missingIds: string[]) {
    // On a set height the list takes its room from the map. A roomy pass gives the map more of it, and
    // stands only where it prints every region name, value and marker text of the drawing above.
    const printed = (from: MapDrawing) => new Set(from.labels.flatMap(({ id, owner, hidden, shows, text }) => {
      const region = owner.categoryId;
      return hidden ? [] : id === `category:${region}` ? shows ? [region!, `${region}=`] : [region!]
        : id === `small-member-value:${region}` ? [`${region}=`] : id.startsWith('overlay:') ? [`${id}:${text}`] : [];
    }));
    const required = printed(drawn);
    const left = unlabelled(drawn).sort(compareText);
    // The second floor is lower than the first, so a map drawn for the first one holds there too.
    const counted = new Map<string, MapDrawing>();
    /** The map, at least `floor` wide, with a list of these regions and of each region it then loses. A list with a `count` fills up to it, and its last row counts the rest. */
    const listOf = (must: readonly string[], count?: number) =>
      [...new Set([...must, ...(count === undefined ? [] : left)])].slice(0, Math.max(must.length, count ?? 0));
    const leavesWidth = (floor: number, ids: readonly string[], count?: number) =>
      keyFits(new Set([...baseSmallIds, ...ids]), count === undefined ? undefined : left.length, floor);
    const roomy = (floor: number, must: readonly string[], count?: number) => {
      for (;;) {
        const ids = listOf(must, count);
        if (!leavesWidth(floor, ids, count)) return undefined;
        const key = ids.join();
        let next = count === undefined ? undefined : counted.get(key);
        if (!next) try {
          next = layoutMapPass(data, options, new Set(ids), count === undefined ? ROOMY_PASS : COUNTED_PASS, new Map(), omittedOverlays, noteTrial, undefined, undefined, false, floor);
        } catch (error) {
          if (error !== roomyMiss) throw error;
          return undefined;
        }
        if (count !== undefined) counted.set(key, next);
        if (next.labels.some((label) => label.hidden && label.slot === 'smallMember')) return undefined;
        const shown = printed(next);
        const missing = new Set([...[...required].filter((item) => !shown.has(item)).map((item) => item.replace(/=$/, '')), ...(count === undefined ? unlabelled(next) : [])]);
        if (!missing.size) return next;
        if ([...missing].some((id) => !valuesById.has(id) || ids.includes(id))) return undefined;
        must = [...must, ...missing];
      }
    };
    // A list that names more regions takes room from the map down to the floor of a side key; else the map must come out clearly larger.
    const least = Math.min(PLOT_W_FLOOR_DEMOTED * drawnWidth(mapFrame), drawnWidth(drawn.derived.mapFrame));
    const complete = left.length || drawnWidth(drawn.derived.mapFrame) < drawnWidth(mapFrame)
      ? roomy(left.length ? least : KEY_BESIDE_GAIN * drawnWidth(drawn.derived.mapFrame), missingIds) : undefined;
    if (complete || !left.length) return complete ?? drawn;
    // No list holds every region: the longest one that fits keeps the list's order and counts the others.
    // It takes the room the map leaves free, and room from the map only where that holds no list.
    const held = drawn.labels.flatMap(({ id, owner }) => (id === `small-member-value:${owner.categoryId}` ? [owner.categoryId!] : []));
    for (const floor of new Set([drawnWidth(drawn.derived.mapFrame), least])) {
      let best: MapDrawing | undefined, low = Math.max(1, held.length), high = valuesById.size;
      // A list that is too long for its room costs no drawing, and one that fits costs two. So the search starts at the longest
      // list the widths allow and comes down until one is drawn. Where that one fails, it goes on by halves.
      for (let from = low; from <= high;) {
        const count = (from + high) >> 1;
        if (leavesWidth(floor, listOf(held, count), count)) from = count + 1; else high = count - 1;
      }
      for (let halves = false; low <= high;) {
        const count = halves ? (low + high) >> 1 : high, drawings = counted.size;
        const next = roomy(floor, held, count);
        if (next) { best = next; low = count + 1; } else { high = count - 1; halves ||= counted.size > drawings; }
      }
      if (best) return best;
    }
    return drawn;
  }
}

function prepareMapLayout(pack: GeoPack, plot: Rect, laneSpan: { y: number; h: number }, occupied: OccupiedIndex, valuesById: Map<string, number | null>, ranks: ReadonlyMap<string, number>, labelPolicy: RegionLabelPolicy, visibleMarkerIds: Set<string>, theme: Theme,
  measure: typeof defaultMeasurer, solveCtx: SolveCtx, valueTexts: ReadonlyMap<string, string>, padding?: number,
  withTable?: TableLabels, fills?: ReadonlyMap<string, Paint>,
  /** Stops the search at the first map frame that is too narrow: a gutter only grows. */
  checkWidth?: (frame: Rect) => void) {
  // The probes and final marks share a fit. The projected outlines own the guard cache.
  const fits = new Map<string, PreparedMapFit>();
  const fitMap = (frame: Rect): PreparedMapFit => {
    checkWidth?.(frame);
    const key = `${frame.x},${frame.y},${frame.w},${frame.h}`;
    let prepared = fits.get(key);
    if (!prepared) {
      const fitted = fitGeoPack(pack, frame);
      const createGuard = (): ReturnType<typeof outsideLabelGuard> => {
        let guard: ReturnType<typeof outsideLabelGuard> | undefined;
        return (id, rect, from, to) =>
          (guard ??= outsideLabelGuard(fitted.regions.filter(region => region.polygons.length > 0 || visibleMarkerIds.has(region.id))))(id, rect, from, to);
      };
      // Repeated frames share the check against the same projected countries and markers.
      // Each placement pass still checks its current labels and connectors.
      const outsideFits = measure === defaultMeasurer && !withTable && pack.id === 'world' && solveCtx.canvas
        && solveCtx.canvas.w >= 480 && rectContains(solveCtx.canvas, solveCtx.plot)
        ? requestMemo(pack, 'choropleth:outside:' + key + ':' + JSON.stringify([...visibleMarkerIds]), createGuard)
        : createGuard();
      prepared = { fitted, outsideFits };
      fits.set(key, prepared);
    }
    return prepared;
  };
  const labelLayout = labelPolicy.eligibleIds.size > 0
    ? resolveRegionLabelLayout(
        pack,
        plot,
        { ...plot, ...laneSpan },
        occupied.snapshot(),
        valuesById,
        ranks,
        labelPolicy.eligibleIds,
        labelPolicy.leaderIds,
        labelPolicy.inlineMarkerIds,
        visibleMarkerIds,
        theme,
        measure,
        solveCtx,
        valueTexts,
        fitMap,
        withTable,
        fills,
      )
    : { gutter: 0, leaderIds: new Set<string>() };
  // A rejected key position needs the chosen gutter, but never draws its map or lanes.
  function draw() {
    const mapFrame = choroplethMapFrame(plot, labelLayout.gutter, pack.id, padding);
    const mapFit = fitMap(mapFrame);
    const { fitted, outsideFits } = mapFit;
    const leaderLanes = buildLeaderLanes(
      mapFit,
      labelLayout.leaderIds,
      { ...plot, ...laneSpan },
      theme,
      measure,
      valueTexts,
    );

    return { labelLayout, mapFrame, fitted, leaderLanes, outsideFits, drawnLabels: mapFit.drawnLabels };
  }
  return { gutter: labelLayout.gutter, draw };
}

function resolveChoroplethOverlayAnchor(
  overlay: GeoOverlay,
  index: number,
  fitted: ReturnType<typeof fitGeoPack>,
  idIndex: GeoRegionIdIndex,
  pack: GeoPack,
): { x: number; y: number } {
  if ('lon' in overlay.at) {
    let point: ReturnType<typeof fitGeoLonLat>;
    try {
      point = fitGeoLonLat(fitted, overlay.at.lon, overlay.at.lat);
    } catch (error) {
      throw new NormalizeError(
        'overlay-coordinate-invalid',
        `overlays[${index}].at`,
        `overlay '${overlay.id}' cannot be projected through pack '${pack.id}': ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (!point) {
      throw new NormalizeError(
        'overlay-coordinate-unowned',
        `overlays[${index}].at`,
        `overlay '${overlay.id}' at longitude ${overlay.at.lon}, latitude ${overlay.at.lat} is not owned by any projection branch in pack '${pack.id}'`,
      );
    }
    return point;
  }
  const resolution = resolveGeoRegionId(idIndex, overlay.at.region);
  if (resolution.kind !== 'resolved') {
    throw new NormalizeError(
      'overlay-unknown-region',
      `overlays[${index}].at.region`,
      `overlay region '${overlay.at.region}' is not uniquely present in pack '${pack.id}'`,
      resolution.kind === 'ambiguous'
        ? `use one of ${resolution.candidates.join(', ')}`
        : undefined,
    );
  }
  const region = fitted.regions.find((candidate) => candidate.id === resolution.id);
  if (!region) {
    throw new NormalizeError(
      'overlay-unknown-region',
      `overlays[${index}].at.region`,
      `overlay region '${overlay.at.region}' is not present in fitted pack '${pack.id}'`,
    );
  }
  return { x: region.anchor.x, y: region.anchor.y };
}

function solveRegionLabels(
  plans: RegionLabelPlan[],
  occupied: OccupiedIndex,
  ctx: SolveCtx,
  outsideFits: ReturnType<typeof outsideLabelGuard>,
  /** A probe that reads only these regions' labels: the escalation stops after the last of them. */
  reads?: (regionId: string) => boolean,
): RegionLabelSolveResult {
  const allOccupied = occupied;
  let labelOccupied: OccupiedIndex | undefined;
  occupied = {
    ...allOccupied,
    claim(rect, kind, owner, part, polygon) {
      allOccupied.claim(rect, kind, owner, part, polygon);
      if (kind === 'label' || part === 'regionLeader') labelOccupied?.claim(rect, kind, owner, part, polygon);
    },
  };
  const pinOf = (plan: RegionLabelPlan) => ctx.pins[`category:${plan.region.id}`];
  const ordered = [...plans].sort((a, b) => {
    const aPinned = pinOf(a) ? 1 : 0;
    const bPinned = pinOf(b) ? 1 : 0;
    if (aPinned !== bPinned) return bPinned - aPinned;
    return b.priority - a.priority || compareText(a.region.id, b.region.id);
  });
  const result: RegionLabelSolveResult = {
    placed: [],
    decisions: [],
    warnings: [],
    fontByLabel: new Map(),
  };
  // Gutter probes only read placed labels. The drawn map also publishes slots, fonts and diagnostics.
  const record: typeof appendRegionSolve = reads
    ? (result, next) => { if (next.placed[0]) result.placed.push(next.placed[0]); }
    : appendRegionSolve;
  const solveCtx = { ...ctx, pins: {} };
  const unresolved: {
    plan: RegionLabelPlan;
    tried: string[];
    fallback?: ReturnType<typeof solveLabels>;
  }[] = [];

  for (const plan of ordered) {
    const requestedPin = pinOf(plan);
    if (requestedPin) {
      const pinnedVariant = plan.variants.find((variant) =>
        variant.request.candidates.some((candidate) => candidate.slot === requestedPin)
      );
      if (pinnedVariant) {
        // A pinned variant must face EXACTLY the conditions the automatic path
        // below would have given it: a backed label sits on its own backing
        // rect, so region fills do not block it and the wider pad applies.
        // While pins were honoured blind this asymmetry was invisible; once
        // pins are collision-checked, judging a backed pin against region
        // marks hides labels that automatic placement would have drawn.
        const backed = pinnedVariant.request.candidates.some((candidate) => candidate.needsBacking);
        const pinned = solveLabels(
          [{ ...pinnedVariant.request, pinnedSlot: requestedPin }],
          backed ? withoutRegionMarks(occupied) : occupied,
          backed ? { ...solveCtx, labelPad: 4 } : solveCtx,
        );
        record(result, pinned, pinnedVariant.font, plan);
        claimLabelBacking(pinned.placed[0], occupied);
        claimSolvedLeader(pinned.placed[0], plan.region, occupied);
        continue;
      }
      result.warnings.push({
        code: 'unknown-slot',
        severity: 'warn',
        message: `label 'category:${plan.region.id}': unknown slot '${requestedPin}' — using automatic placement`,
        owner: { categoryId: plan.region.id },
        suggest: allPlanSlots(plan).join(', '),
      });
    }

    const { request, font } = plan.variants[0]!;
    // An empty inline form claims nothing. Only a region without a callout or leader needs its hidden result.
    if (!request.candidates.length && ctx.measure === defaultMeasurer && !ctx.labelOffsets && !(HOST_CLAIMS in ctx)) {
      unresolved.push({ plan, tried: [] });
      continue;
    }
    const backed = request.candidates.some((candidate) => candidate.needsBacking);
    const next = solveLabels([request], backed ? withoutRegionMarks(occupied) : occupied, backed ? { ...solveCtx, labelPad: 4 } : solveCtx);
    const tried = next.decisions[0]?.tried ?? [];
    if (next.placed[0]?.hidden) unresolved.push({ plan, tried, fallback: next });
    else {
      record(result, next, font, plan, tried);
      claimLabelBacking(next.placed[0], occupied);
    }
  }

  // The regions that could not label on their own fill take a callout in
  // value order, so the highest values keep their names when room runs out.
  unresolved.sort(
    (a, b) => b.plan.priority - a.plan.priority || compareText(a.plan.region.id, b.plan.region.id),
  );
  // A label escalated later claims room only after the ones before it, so
  // a probe's answer does not depend on the labels after its last region.
  let escalated = unresolved.length;
  if (reads) while (escalated > 0 && !reads(unresolved[escalated - 1]!.plan.region.id)) escalated--;
  // Compare the occupied geometry once, after inline placement. Reuse stops at the first
  // different earlier label or request. The solver still places and claims every label.
  const previous = calloutPasses.get(outsideFits);
  const calloutPass: CalloutPass | undefined = escalated > 0 && ctx.measure === defaultMeasurer
    ? { claims: occupied.snapshot(), plot: { ...ctx.plot }, labels: [], calls: [] } : undefined;
  let samePass = calloutPass !== undefined && previous !== undefined && sameCalloutRect(previous.plot, ctx.plot)
    && previous.claims.length === calloutPass.claims.length
    && previous.claims.every((claim, i) => {
      const next = calloutPass.claims[i]!;
      if (sameCalloutClaim(claim, next)) return true;
      // Every seat ends within the plot. Frames affect only the box test at pad 2.
      const bottom = ctx.plot.y + ctx.plot.h + 2;
      return claim.kind === 'frame' && next.kind === 'frame' && !claim.part && !next.part
        && claim.rect.y >= bottom && next.rect.y >= bottom;
    });
  let removedHatches = false;
  if (!samePass && previous && calloutPass && sameCalloutRect(previous.plot, ctx.plot)
    && !calloutPass.claims.some(claim => claim.kind === 'mark' && claim.part === 'noDataHatch')) {
    let matched = 0;
    let compatible = true;
    for (const claim of previous.claims) {
      if (claim.kind === 'mark' && claim.part === 'noDataHatch') continue;
      const next = calloutPass.claims[matched];
      if (!next || !sameCalloutClaim(claim, next)) { compatible = false; break; }
      matched++;
    }
    // Removing hatches cannot change a search whose blocked seats all hit other claims.
    removedHatches = samePass = compatible && matched === calloutPass.claims.length;
  }
  const inlineCount = result.placed.length;
  const calloutLabels = () => {
    if (!labelOccupied) {
      labelOccupied = createOccupiedIndex(ctx.canvas ?? ctx.plot);
      const claims = calloutPass && result.placed.length === inlineCount
        ? calloutPass.claims.filter(isLabelOrLeader) : occupied.snapshot(isLabelOrLeader);
      for (const claim of claims) {
        labelOccupied.claim(claim.rect, claim.kind, claim.owner, claim.part, claim.polygon);
      }
    }
    return labelOccupied;
  };
  const regionHit = calloutPass && escalated >= 12 ? regionWitnesses(calloutPass.claims, ctx.plot) : undefined;
  const solvedLeaders: { placed: ReturnType<typeof solveLabels>['placed'][number]; region: FittedGeoRegion }[] = [];
  const placedCallouts: Parameters<typeof shortenCallout>[0][] = [];
  for (const item of unresolved.slice(0, escalated)) {
    const callout = item.plan.variants.find((variant) => variant.callout);
    if (callout) {
      if (calloutPass) for (let i = calloutPass.labels.length; i < result.placed.length - inlineCount; i++) {
        const label = result.placed[inlineCount + i]!;
        const old = previous?.labels[i];
        samePass = samePass && old !== undefined && old.id === label.id && old.kind === label.kind && old.hidden === label.hidden
          && sameCalloutRect(old.rect, label.rect) && sameCalloutRect(old.backing, label.backing) && old.leader?.d === label.leader?.d;
        calloutPass.labels.push({ id: label.id, kind: label.kind, hidden: label.hidden, rect: { ...label.rect },
          backing: label.backing ? { ...label.backing } : undefined, leader: label.leader ? { ...label.leader } : undefined });
      }
      const cached = calloutPass && previous?.calls[calloutPass.calls.length];
      samePass = samePass && cached !== undefined && cached.id === item.plan.region.id && cached.text === callout.request.text
        && Object.keys(callout.font).length === Object.keys(cached.font).length
        && (Object.keys(callout.font) as (keyof FontSpec)[]).every(key => Object.is(callout.font[key], cached.font[key]));
      const search = samePass && (!removedHatches || !cached!.hatchBlocked)
        ? cached! : callout.callout!(occupied, ctx.plot, calloutLabels(), ctx.canvas, regionHit);
      const { candidates } = search;
      calloutPass?.calls.push({ id: item.plan.region.id, text: callout.request.text, font: { ...callout.font }, candidates, hatchBlocked: search.hatchBlocked });
      // An empty callout claims nothing and adds no tried slots; its hidden result is discarded.
      if (candidates.length > 0) {
        const next = solveLabels([{ ...callout.request, candidates }], occupied, solveCtx);
        const placed = next.placed[0];
        item.tried.push(...(next.decisions[0]?.tried ?? []));
        if (placed && !placed.hidden) {
          record(result, next, callout.font, item.plan, item.tried);
          const from: GeoPoint = [item.plan.region.anchor.x, item.plan.region.anchor.y];
          const to = calloutTerminus(from, placed.rect);
          placed.leader = { d: polylinePath([from, to]), curved: false };
          claimLeaderRoute([from, to], occupied, item.plan.region.id);
          placedCallouts.push({ placed, region: item.plan.region, search: (start, occupied, labels) => callout.callout!(occupied, ctx.plot, labels, ctx.canvas, regionHit, start) });
          continue;
        }
      }
    }
    const leaderVariant = item.plan.variants.find((variant) => variant.leader);
    if (!leaderVariant) {
      const fallback = item.fallback ?? solveLabels([item.plan.variants[0]!.request], occupied, solveCtx);
      record(result, fallback, item.plan.variants.at(-1)!.font, item.plan, item.tried);
      continue;
    }
    const next = solveLabels([leaderVariant.request], occupied, solveCtx);
    const tried = [...item.tried, ...(next.decisions[0]?.tried ?? [])];
    record(result, next, leaderVariant.font, item.plan, tried);
    const placed = next.placed[0];
    if (placed && !placed.hidden && placed.leader) {
      claimLabelBacking(placed, occupied);
      solvedLeaders.push({ placed, region: item.plan.region });
    }
  }
  if (calloutPass) calloutPasses.set(outsideFits, calloutPass);
  // A gutter probe reads only hidden labels once placement ends.
  if (!reads) routeAndClaimLeaders(solvedLeaders, result.placed, ctx.plot, occupied, outsideFits);
  if (!reads && placedCallouts.length) result.shorten = (occupied) => {
    for (const callout of placedCallouts) shortenCallout(callout, outsideFits, occupied);
  };
  return result;
}

function withoutRegionMarks(occupied: OccupiedIndex): OccupiedIndex {
  const regionMark = (claim: OccupiedRect) =>
    claim.kind === 'mark' && (claim.part === 'region' || claim.part === 'noDataHatch');
  return {
    claim: (rect, kind, owner, part) => occupied.claim(rect, kind, owner, part),
    hits: (rect, pad = 0) => occupied.hits(rect, pad, regionMark),
    hitsWhich: (rect, pad = 0) => occupied.hitsWhich(rect, pad, regionMark),
    some: (rect, pad, test) => occupied.some(rect, pad, (claim) => !regionMark(claim) && test(claim)),
    snapshot: () => occupied.snapshot(),
  };
}

function claimLabelBacking(
  placed: ReturnType<typeof solveLabels>['placed'][number] | undefined,
  occupied: OccupiedIndex,
): void {
  if (placed?.backing && !placed.hidden) {
    occupied.claim(placed.backing, 'reserved', placed.owner, 'labelBacking');
  }
}

function appendRegionSolve(
  result: RegionLabelSolveResult,
  next: ReturnType<typeof solveLabels>,
  font: FontSpec,
  plan: RegionLabelPlan,
  tried?: string[],
): void {
  const placed = next.placed[0];
  const decision = next.decisions[0];
  if (!placed || !decision) return;
  placed.slots = allPlanSlots(plan);
  result.placed.push(placed);
  result.decisions.push(
    tried === undefined
      ? decision
      : {
          ...decision,
          tried,
          reason: placed.hidden
            ? 'full, compact, and leader escalation exhausted'
            : `candidate ${tried.length} free in full → compact → leader escalation`,
        },
  );
  result.warnings.push(...next.warnings);
  result.fontByLabel.set(placed.id, font);
}

function claimSolvedLeader(
  placed: ReturnType<typeof solveLabels>['placed'][number] | undefined,
  region: FittedGeoRegion,
  occupied: OccupiedIndex,
): void {
  if (!placed || placed.hidden || !placed.leader) return;
  placed.leader = { d: polylinePath([[region.anchor.x, region.anchor.y], leaderTarget([region.anchor.x, region.anchor.y], placed.rect)]), curved: false };
  claimLeader(
    [region.anchor.x, region.anchor.y],
    leaderTarget([region.anchor.x, region.anchor.y], placed.rect),
    occupied,
    region.id,
  );
}

function routeAndClaimLeaders(
  leaders: { placed: ReturnType<typeof solveLabels>['placed'][number]; region: FittedGeoRegion }[],
  labels: ReturnType<typeof solveLabels>['placed'],
  plot: Rect,
  occupied: OccupiedIndex,
  outsideFits: ReturnType<typeof outsideLabelGuard>,
): void {
  const obstacles = labels.filter((label) => !label.hidden);
  for (const { placed, region } of leaders) {
    const from: GeoPoint = [region.anchor.x, region.anchor.y];
    const route = leastCrossingLeaderRoute(
      from,
      leaderTarget(from, placed.rect),
      obstacles,
      region.id,
      plot,
      placed.rect,
      outsideFits,
    );
    placed.leader = { d: polylinePath(route), curved: false };
    claimLeaderRoute(route, occupied, region.id);
  }
}

function leastCrossingLeaderRoute(
  from: GeoPoint,
  to: GeoPoint,
  labels: ReturnType<typeof solveLabels>['placed'],
  regionId: string,
  plot: Rect,
  rect: Rect,
  outsideFits: ReturnType<typeof outsideLabelGuard>,
): GeoPoint[] {
  const gutterX = to[0] - 6;
  const corridorY = new Set<number>([
    plot.y + 1,
    plot.y + plot.h - 1,
    from[1],
    to[1],
  ]);
  for (const label of labels) {
    if (label.owner.categoryId === regionId) continue;
    const rect = label.backing ?? label.rect;
    corridorY.add(Math.max(plot.y + 1, rect.y - 3));
    corridorY.add(Math.min(plot.y + plot.h - 1, rect.y + rect.h + 3));
  }
  const candidates: GeoPoint[][] = [
    [from, to],
    [from, [gutterX, from[1]], [gutterX, to[1]], to],
  ];
  for (const y of [...corridorY].sort((a, b) => a - b)) {
    candidates.push(
      [from, [from[0], y], [gutterX, y], [gutterX, to[1]], to],
      [from, [from[0] - 6, from[1]], [from[0] - 6, y], [gutterX, y], [gutterX, to[1]], to],
      [from, [from[0] + 6, from[1]], [from[0] + 6, y], [gutterX, y], [gutterX, to[1]], to],
    );
  }
  // Walk candidates shortest first; the first one with the fewest crossings is the
  // same pick as sorting by (crossings, length, points, index), and a zero-crossing
  // route ends the search.
  const obstacles = labels.filter((label) => label.owner.categoryId && label.owner.categoryId !== regionId && !label.hidden);
  const ranked = candidates
    .map((points, index) => ({ raw: points, points: dedupeRoute(points), length: routeLength(points), index }))
    .sort((a, b) => a.length - b.length || a.points.length - b.points.length || a.index - b.index);
  let best = ranked[0]!;
  let fewest = Infinity;
  for (const candidate of ranked) {
    if (!candidate.points.slice(1).every((point, index) => outsideFits(regionId, rect, candidate.points[index]!, point))) continue;
    const crossings = routeLabelCrossings(candidate.raw, obstacles, regionId, fewest);
    if (crossings < fewest) {
      best = candidate;
      fewest = crossings;
      if (fewest === 0) break;
    }
  }
  return best.points;
}

function routeLabelCrossings(
  points: GeoPoint[],
  labels: ReturnType<typeof solveLabels>['placed'],
  regionId: string,
  stopAt = Infinity,
): number {
  const crossed = new Set<string>();
  for (let index = 1; index < points.length; index++) {
    const segmentRect = rectForSegment(points[index - 1]!, points[index]!);
    for (const label of labels) {
      const id = label.owner.categoryId;
      if (!id || id === regionId || label.hidden) continue;
      if (rectsIntersect(segmentRect, label.backing ?? label.rect)) {
        crossed.add(id);
        if (crossed.size >= stopAt) return crossed.size;
      }
    }
  }
  return crossed.size;
}

function routeLength(points: GeoPoint[]): number {
  let length = 0;
  for (let index = 1; index < points.length; index++) {
    length += Math.hypot(
      points[index]![0] - points[index - 1]![0],
      points[index]![1] - points[index - 1]![1],
    );
  }
  return length;
}

function dedupeRoute(points: GeoPoint[]): GeoPoint[] {
  return points.filter(
    (point, index) =>
      index === 0 ||
      point[0] !== points[index - 1]![0] ||
      point[1] !== points[index - 1]![1],
  );
}

function polylinePath(points: GeoPoint[]): string {
  return points
    .map((point, index) => `${index === 0 ? 'M' : 'L'}${coord(point)}`)
    .join('');
}

function claimLeaderRoute(
  points: GeoPoint[],
  occupied: OccupiedIndex,
  regionId: string,
): void {
  for (let index = 1; index < points.length; index++) {
    claimSegment(
      { a: points[index - 1]!, b: points[index]! },
      occupied,
      regionId,
      'regionLeader',
    );
  }
}

function rectForSegment(a: GeoPoint, b: GeoPoint): Rect {
  return {
    x: Math.min(a[0], b[0]) - 0.6,
    y: Math.min(a[1], b[1]) - 0.6,
    w: Math.abs(b[0] - a[0]) + 1.2,
    h: Math.abs(b[1] - a[1]) + 1.2,
  };
}

function unionRect(a: Rect, b: Rect): Rect {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}

function rectsIntersect(a: Rect, b: Rect): boolean {
  return !(
    a.x + a.w <= b.x ||
    b.x + b.w <= a.x ||
    a.y + a.h <= b.y ||
    b.y + b.h <= a.y
  );
}

function allPlanSlots(plan: RegionLabelPlan): string[] {
  return plan.variants.flatMap((variant) =>
    variant.request.candidates.map((candidate) => candidate.slot)
  );
}

function resolveLabelRegionIds(
  requested: string[],
  idIndex: GeoRegionIdIndex,
  pack: GeoPack,
): Set<string> {
  const canonicalIds = idIndex.canonical;
  const resolved = new Set<string>();
  requested.forEach((id, index) => {
    const resolution = resolveGeoRegionId(idIndex, id);
    if (resolution.kind === 'ambiguous') {
      // A label request names one region; an ambiguous spelling names several.
      // Fail closed rather than label a region the author did not ask for.
      throw new NormalizeError(
        'choropleth-ambiguous-region',
        `labelRegions[${index}]`,
        `region '${id}' is ambiguous in pack '${pack.id}' — ` +
          `${resolution.candidates.join(', ')} all answer to it`,
        `use one of ${resolution.candidates.join(', ')}`,
        undefined, ['options', 'labelRegions', index],
      );
    }
    if (resolution.kind === 'unknown') {
      const suggestion = nearestRegionId(id, [...canonicalIds.keys()], canonicalIds);
      throw new NormalizeError(
        'choropleth-unknown-region',
        `labelRegions[${index}]`,
        `region '${id}' is not present in pack '${pack.id}'`,
        suggestion ? `did you mean '${suggestion}'?` : undefined,
        undefined, ['options', 'labelRegions', index],
      );
    }
    resolved.add(resolution.id);
  });
  return resolved;
}

function resolveRegionLabelPolicy(
  pack: GeoPack,
  valuesById: Map<string, number | null>,
  explicitIds: Set<string>,
  option: ChoroplethOptions['labels'],
  requestedTopN: number | undefined,
): RegionLabelPolicy {
  const mode = option === false ? 'none' : option ?? 'auto';
  const topN = pack.id === 'world'
    ? Math.min(pack.regions.length, requestedTopN ?? WORLD_AUTO_LABEL_COUNT)
    : pack.regions.length;
  if (mode === 'none') {
    return {
      mode,
      eligibleIds: new Set(),
      leaderIds: new Set(),
      inlineMarkerIds: new Set(),
      topN,
    };
  }
  if (mode === 'all' || pack.id !== 'world') {
    // Automatic codes name the regions the data lists; a region the data never
    // names stays quiet land unless `labels: 'all'` or `labelRegions` asks for it.
    const eligibleIds = new Set(pack.regions.flatMap((region) =>
      mode === 'all' || valuesById.has(region.id) || explicitIds.has(region.id) ? [region.id] : []));
    return {
      mode,
      eligibleIds,
      leaderIds: new Set(eligibleIds),
      inlineMarkerIds: new Set(),
      topN,
    };
  }

  const rankedIds = pack.regions
    .flatMap((region) => {
      const value = valuesById.get(region.id) ?? null;
      return value === null ? [] : [{ id: region.id, value }];
    })
    .sort(
      (a, b) =>
        Math.abs(b.value) - Math.abs(a.value) ||
        compareText(a.id, b.id),
    )
    .slice(0, topN)
    .map((region) => region.id);
  const largeRegionIds = pack.regions.flatMap((region) => {
    const value = valuesById.get(region.id) ?? null;
    return value !== null &&
        region.polygons.length > 0 &&
        region.anchor.clearance >= WORLD_LARGE_REGION_CLEARANCE
      ? [region.id]
      : [];
  });
  const eligibleIds = new Set([...explicitIds, ...rankedIds, ...largeRegionIds]);
  const inlineMarkerIds = new Set(
    pack.regions
      .filter(
        (region) =>
          region.polygons.length === 0 &&
          eligibleIds.has(region.id) &&
          !explicitIds.has(region.id),
      )
      .map((region) => region.id),
  );
  return {
    mode,
    eligibleIds,
    leaderIds: new Set(explicitIds),
    inlineMarkerIds,
    topN,
  };
}


type LeaderLayout = { gutter: number; leaderIds: Set<string> };
// Only the width and IDs leave this search. Every drawing still gets its own labels and paint.
const leaderLayouts = new WeakMap<GeoPack, { geometry: string; byMeasure: WeakMap<typeof defaultMeasurer, Map<string, LeaderLayout>> }>();
function leaderLayoutCache(pack: GeoPack, measure: typeof defaultMeasurer) {
  // Bounds, names, clearances and markers can change between public requests.
  const geometry = requestMemo(pack, 'choropleth:leader-geometry', () => JSON.stringify([
    pack.id, pack.bounds, pack.regions.map(r => [r.id, r.microState, !r.polygons.length, !!r.marker]),
    decodeGeoPack(pack).regions.map(r => [r.id, r.microState, r.anchor, r.marker]),
  ]));
  let entry = leaderLayouts.get(pack);
  if (entry?.geometry !== geometry) leaderLayouts.set(pack, entry = { geometry, byMeasure: new WeakMap() });
  let layouts = entry.byMeasure.get(measure);
  if (!layouts) entry.byMeasure.set(measure, layouts = new Map());
  return layouts;
}

function markerLeaders(pack: GeoPack, eligible: ReadonlySet<string>) {
  return new Set(pack.regions.filter(r => r.marker && !r.polygons.length && eligible.has(r.id)
    && (pack.id !== 'world' || r.microState)).map(r => r.id));
}

function resolveRegionLabelLayout(
  pack: GeoPack,
  plot: Rect,
  lanePlot: Rect,
  frameClaims: OccupiedRect[],
  valuesById: Map<string, number | null>,
  ranks: ReadonlyMap<string, number>,
  labelIds: Set<string>,
  leaderEligibleIds: Set<string>,
  inlineMarkerIds: Set<string>,
  visibleMarkerIds: Set<string>,
  theme: Theme,
  measure: typeof defaultMeasurer,
  solveCtx: SolveCtx,
  valueTexts: ReadonlyMap<string, string>,
  fitMap: (frame: Rect) => PreparedMapFit,
  withTable: TableLabels,
  fills?: ReadonlyMap<string, Paint>,
): { gutter: number; leaderIds: Set<string> } {
  let leaderIds = markerLeaders(pack, leaderEligibleIds);
  let gutter = leaderIds.size ? measuredLeaderGutter(decodeGeoPack(pack).regions, leaderIds, plot, theme, measure, valueTexts) : 0;
  // A probe can only add an eligible leader. With none left, every iteration returns this gutter.
  if (!pack.regions.some(region => labelIds.has(region.id) && leaderEligibleIds.has(region.id) && !leaderIds.has(region.id)
    && (pack.id !== 'world' || region.microState))) return { gutter, leaderIds };
  // A gutter probe uses font metrics, obstacles and rank. Inks affect only the discarded paint.
  // Custom measurers and authored placement keep their ordinary solver path.
  const cache = (measure === defaultMeasurer || hasCompleteTableWidths(measure)) && !solveCtx.focus
    && !solveCtx.labelOffsets && !Object.keys(solveCtx.pins).length && !Object.getOwnPropertySymbols(solveCtx).length
    ? leaderLayoutCache(pack, measure) : undefined;
  const key = cache && JSON.stringify([
    plot, lanePlot, solveCtx.plot, solveCtx.canvas, solveCtx.density, solveCtx.labelPad, frameClaims,
    geoLabelFont(theme), emphasisWeight(theme), strokeToken(theme, 'hair'), [...valuesById], [...valueTexts],
    [...labelIds], [...leaderEligibleIds], [...inlineMarkerIds], [...visibleMarkerIds], withTable && [...withTable.emphasis],
  ]);
  const previous = key && cache?.get(key);
  if (previous) return previous;
  const finish = (): LeaderLayout => {
    const result = { gutter, leaderIds };
    if (cache && key) {
      if (cache.size >= 96) cache.delete(cache.keys().next().value!);
      cache.set(key, result);
    }
    return result;
  };
  for (let iteration = 0; iteration <= pack.regions.length; iteration++) {
    const mapFrame = choroplethMapFrame(plot, gutter, pack.id);
    const mapFit = fitMap(mapFrame);
    const { fitted, outsideFits } = mapFit;
    const lanes = buildLeaderLanes(mapFit, leaderIds, lanePlot, theme, measure, valueTexts);
    const regionsById = new Map(fitted.regions.map(region => [region.id, region]));
    const eligible = (id: string) => leaderEligibleIds.has(id) && (pack.id !== 'world' || regionsById.get(id)?.microState);
    const safe = (id: string, rect: Rect) => {
      const { anchor } = regionsById.get(id)!;
      const from: GeoPoint = [anchor.x, anchor.y];
      return outsideFits(id, rect, from, leaderTarget(from, rect));
    };
    // When the marker column overflows, each row starts immediately below the last.
    // Check the backward limit at every row. Adding entries only lowers that limit.
    const first = lanes.values().next().value?.rect;
    if (measure === defaultMeasurer && pack.id === 'world' && first && first.h * lanes.size > lanePlot.h) {
      let limit = lanePlot.y + lanePlot.h - first.h;
      if ([...lanes.values()].reverse().every(({ rect }) => {
        const fixed = rect.y > limit;
        limit -= first.h;
        return fixed;
      })) {
        const ids = [...labelIds].filter(eligible);
        const all = buildLeaderLanes(mapFit, new Set([...leaderIds, ...ids]), lanePlot, theme, measure, valueTexts);
        // Same x at either extreme. Each earlier optional region can shift a name by one row.
        const rows = [...all.values()];
        let required = 0;
        if (rows[0]!.rect.x === first.x && ![...all].some(([id, { index, rect }]) => {
          if (leaderIds.has(id)) { required++; return false; }
          for (let i = required; i <= index; i++) if (safe(id, { ...rect, y: rows[i]!.rect.y })) return true;
          return false;
        })) return finish();
      }
    }
    const probeOccupied = createOccupiedIndex(solveCtx.canvas ?? plot);
    for (const claim of frameClaims) probeOccupied.claim(claim.rect, claim.kind, claim.owner, claim.part);
    // Listed regions on a hatch or state pattern, whose labels take a halo as in the drawn map.
    const hatchedIds = new Set<string>();
    for (const region of fitted.regions) {
      const regionVisible = region.polygons.length > 0 || visibleMarkerIds.has(region.id);
      if (regionVisible) claimRegionMark(region, probeOccupied);
      if (regionVisible && (valuesById.get(region.id) ?? null) === null) {
        const segments = hatchSegments(region, strokeToken(theme, 'hair'));
        claimHatchSegments(segments, probeOccupied, region.id);
        if (segments.length > 0 && valuesById.has(region.id)) hatchedIds.add(region.id);
      }
    }
    for (const boundary of fitted.boundaries) claimBoundaryMark(boundary, probeOccupied);
    claimLeaderAnchors(fitted.regions, leaderIds, probeOccupied);
    // Without lanes, every eligible label is probed against exactly the drawing's claims.
    // Other gutter probes retain only the decisions they need.
    const drawHere = fills && cache && !leaderIds.size && labelIds.size === leaderEligibleIds.size
      && [...labelIds].every(id => leaderEligibleIds.has(id)) && !frameClaims.some(claim => 'polygon' in claim);
    const plans = fitted.regions.filter(region => labelIds.has(region.id)).map(region =>
      labelPlanForRegion(region, lanes.get(region.id), theme, measure,
        drawHere ? fills.get(region.id)! : { token: 'background' }, inlineMarkerIds.has(region.id),
        valueTexts, ranks.get(region.id) ?? ranks.size, outsideFits, undefined,
        withTable?.emphasis.has(region.id) ?? false, withTable !== undefined, hatchedIds.has(region.id)));
    // Only a region not yet on a leader can add one.
    const solved = solveRegionLabels(plans, probeOccupied, solveCtx, outsideFits, drawHere ? undefined : (id) => leaderEligibleIds.has(id) && !leaderIds.has(id));
    const hiddenIds = solved.placed.flatMap(label => {
      const id = label.owner.categoryId;
      return label.hidden === 'collision' && id && eligible(id) ? [id] : [];
    });
    const candidateLanes = buildLeaderLanes(mapFit, new Set([...leaderIds, ...hiddenIds]), lanePlot, theme, measure, valueTexts);
    const safeIds = hiddenIds.filter(id => safe(id, candidateLanes.get(id)!.rect));
    const nextLeaderIds = new Set([...leaderIds, ...safeIds]);
    if (nextLeaderIds.size === leaderIds.size) {
      if (drawHere) mapFit.drawnLabels = { solved, occupied: probeOccupied };
      return finish();
    }
    leaderIds = nextLeaderIds;
    gutter = measuredLeaderGutter(fitted.regions, leaderIds, plot, theme, measure, valueTexts);
  }
  return finish();
}

function claimLeaderAnchors(
  regions: FittedGeoRegion[],
  leaderIds: Set<string>,
  occupied: OccupiedIndex,
): void {
  for (const region of regions) {
    if (!leaderIds.has(region.id)) continue;
    occupied.claim(
      {
        x: region.anchor.x - 2,
        y: region.anchor.y - 2,
        w: 4,
        h: 4,
      },
      'reserved',
      { categoryId: region.id },
      'leaderAnchor',
    );
  }
}

function visibleOccupiedSnapshot(
  claims: OccupiedRect[],
  labels: ReturnType<typeof solveLabels>['placed'],
): OccupiedRect[] {
  const backings = labels.flatMap((label) =>
    !label.hidden && label.backing
      ? [{ rect: label.backing, ownerId: label.owner.categoryId }]
      : []
  );
  return claims.flatMap((claim) => {
    if (
      claim.kind !== 'mark' ||
      (claim.part !== 'region' && claim.part !== 'noDataHatch')
    ) {
      return [claim];
    }
    let visible = [claim.rect];
    for (const backing of backings) {
      if (backing.ownerId === claim.owner.categoryId) continue;
      visible = visible.flatMap((rect) => subtractRect(rect, backing.rect));
    }
    return visible.map((rect) => ({ ...claim, rect }));
  });
}

function subtractRect(rect: Rect, cut: Rect): Rect[] {
  const x1 = Math.max(rect.x, cut.x);
  const y1 = Math.max(rect.y, cut.y);
  const x2 = Math.min(rect.x + rect.w, cut.x + cut.w);
  const y2 = Math.min(rect.y + rect.h, cut.y + cut.h);
  if (x1 >= x2 || y1 >= y2) return [rect];
  const pieces: Rect[] = [];
  if (rect.y < y1) pieces.push({ x: rect.x, y: rect.y, w: rect.w, h: y1 - rect.y });
  if (y2 < rect.y + rect.h) {
    pieces.push({ x: rect.x, y: y2, w: rect.w, h: rect.y + rect.h - y2 });
  }
  if (rect.x < x1) pieces.push({ x: rect.x, y: y1, w: x1 - rect.x, h: y2 - y1 });
  if (x2 < rect.x + rect.w) {
    pieces.push({ x: x2, y: y1, w: rect.x + rect.w - x2, h: y2 - y1 });
  }
  return pieces;
}

// The widest mandatory marker sets the minimum. Only an eligible wider name can increase it.
function possibleLeaderGutters(pack: GeoPack, width: number, ids: ReadonlySet<string>, theme: Theme,
  measure: typeof defaultMeasurer, valueTexts: ReadonlyMap<string, string>): number[] | undefined {
  if (measure !== defaultMeasurer && !hasCompleteTableWidths(measure)) return undefined;
  if (!(pack.bounds[2] > pack.bounds[0] && pack.bounds[3] > pack.bounds[1])) return undefined;
  const font = geoLabelFont(theme);
  const mandatory = markerLeaders(pack, ids);
  const gutters = new Set<number>();
  let minimum = 0;
  for (const region of decodeGeoPack(pack).regions) {
    if (!ids.has(region.id) || pack.id === 'world' && !region.microState && !mandatory.has(region.id)) continue;
    const gutter = leaderGutterForWidth(width, measure(regionLabelText(region, font, measure, valueTexts), font).width);
    if (mandatory.has(region.id)) minimum = Math.max(minimum, gutter);
    else gutters.add(gutter);
  }
  return [minimum, ...[...gutters].filter(gutter => gutter > minimum)];
}

// Use the same point transform and inclusive key rectangle as the final overlap
// test. Different regions can establish the collision at different gutter widths.
function pointUnderKey(pack: GeoPack, rect: Rect, padding: number | undefined, keyArea: Rect,
  gutter: number, witness?: GeoPoint): GeoPoint | undefined {
  const [minX, minY, maxX, maxY] = pack.bounds;
  const bw = maxX - minX;
  const bh = maxY - minY;
  const regions = decodeGeoPack(pack).regions;
  const frame = choroplethMapFrame(rect, gutter, pack.id, padding);
  const sx = frame.w / bw;
  const sy = frame.h / bh;
  const scale = sx < sy ? sx : sy;
  const ox = frame.x + (frame.w - bw * scale) / 2 - minX * scale;
  const oy = frame.y + (frame.h - bh * scale) / 2 - minY * scale;
  // Nearby gutter widths often keep the same vertex under the key.
  if (witness && pointInRect(witness[0] * scale + ox, witness[1] * scale + oy, keyArea)) return witness;
  for (const region of regions) {
    if (region.marker && pointInRect(region.marker.x * scale + ox, region.marker.y * scale + oy, keyArea)) {
      return [region.marker.x, region.marker.y];
    }
    const [x0, y0, x1, y1] = boundsOfPolygons(region.polygons);
    if (x1 * scale + ox < keyArea.x || x0 * scale + ox > keyArea.x + keyArea.w
      || y1 * scale + oy < keyArea.y || y0 * scale + oy > keyArea.y + keyArea.h) continue;
    for (const polygon of region.polygons) for (const ring of polygon) for (const point of ring) {
      if (pointInRect(point[0] * scale + ox, point[1] * scale + oy, keyArea)) return point;
    }
  }
  return undefined;
}

function leaderGutterForWidth(plotWidth: number, labelWidth: number): number {
  return Math.min(LEADER_GUTTER, plotWidth * LEADER_GUTTER_SHARE, Math.max(28, labelWidth + 24));
}

function choroplethMapFrame(plot: Rect, gutter: number, packId: GeoPack['id'], padding?: number): Rect {
  const xPad = padding ?? MAP_PAD;
  const yPad = padding ?? (packId === 'us-states' ? US_MAP_PAD_Y : MAP_PAD);
  return {
    x: plot.x + xPad,
    y: plot.y + yPad,
    w: Math.max(10, plot.w - xPad * 2 - gutter),
    h: Math.max(10, plot.h - yPad * 2),
  };
}

function measuredLeaderGutter(
  regions: Pick<FittedGeoRegion, 'id' | 'anchor'>[],
  leaderIds: Set<string>,
  plot: Rect,
  theme: Theme,
  measure: typeof defaultMeasurer,
  valueTexts: ReadonlyMap<string, string>,
): number {
  const compactFont = geoLabelFont(theme);
  const maxWidth = regions
    .filter((region) => leaderIds.has(region.id))
    .reduce(
      (largest, region) =>
        Math.max(largest, measure(regionLabelText(region, compactFont, measure, valueTexts), compactFont).width),
      0,
    );
  return leaderGutterForWidth(plot.w, maxWidth);
}

function buildLeaderLanes(
  prepared: PreparedMapFit,
  leaderIds: Set<string>,
  plot: Rect,
  theme: Theme,
  measure: typeof defaultMeasurer,
  valueTexts: ReadonlyMap<string, string>,
): Map<string, LeaderLane> {
  const { regions } = prepared.fitted;
  const compactFont = geoLabelFont(theme);
  const h = compactFont.size * (compactFont.lineHeight ?? 1.2);
  const ordered = regions
    .filter((region) => leaderIds.has(region.id))
    .sort((a, b) => a.anchor.y - b.anchor.y || compareText(a.id, b.id));
  if (ordered.length === 0) return new Map();

  const availableGap = ordered.length === 1
    ? LEADER_LANE_GAP
    : (plot.h - ordered.length * h) / (ordered.length - 1);
  const gap = Math.max(0, Math.min(LEADER_LANE_GAP, availableGap));
  const top = plot.y;
  const bottom = plot.y + plot.h - h;
  const y = ordered.map((region) =>
    Math.max(top, Math.min(bottom, region.anchor.y - h / 2))
  );
  for (let index = 1; index < y.length; index++) {
    y[index] = Math.max(y[index]!, y[index - 1]! + h + gap);
  }
  if (y[y.length - 1]! > bottom) {
    y[y.length - 1] = bottom;
    for (let index = y.length - 2; index >= 0; index--) {
      y[index] = Math.min(y[index]!, y[index + 1]! - h - gap);
    }
  }
  if (y[0]! < top) {
    y[0] = top;
    for (let index = 1; index < y.length; index++) {
      y[index] = Math.max(y[index]!, y[index - 1]! + h + gap);
    }
  }

  const contentRight = prepared.contentRight ??= regions.reduce((right, region) => {
    if (region.polygons.length > 0) {
      return Math.max(right, boundsOfPolygons(region.polygons)[2]);
    }
    const marker = region.marker ?? {
      x: region.anchor.x,
      y: region.anchor.y,
      radius: 2.5,
    };
    return Math.max(right, marker.x + marker.radius);
  }, plot.x);
  const maxLabelWidth = ordered.reduce(
    (width, region) =>
      Math.max(
        width,
        measure(regionLabelText(region, compactFont, measure, valueTexts), compactFont).width,
      ),
    0,
  );
  const laneX = Math.min(plot.x + plot.w - maxLabelWidth, contentRight + 16);
  return new Map(
    ordered.map((region, index) => {
      const text = regionLabelText(region, compactFont, measure, valueTexts);
      return [
        region.id,
        {
          index,
          rect: {
            x: laneX,
            y: y[index]!,
            w: measure(text, compactFont).width,
            h,
          },
        },
      ];
    }),
  );
}

function labelPlanForRegion(
  region: FittedGeoRegion,
  leaderLane: LeaderLane | undefined,
  theme: Theme,
  measure: typeof defaultMeasurer,
  insidePaint: Paint,
  markerInline: boolean,
  valueTexts: ReadonlyMap<string, string>,
  /** The region's place by value, highest first. */
  rank: number,
  outsideFits: ReturnType<typeof outsideLabelGuard>,
  pattern?: import('../../types/scene').HatchPattern,
  /** The region leads the value table: its label takes the emphasis weight. */
  emphasized = false,
  /**
   * The value table names every region: an enclave whose label fits nowhere
   * else may take a callout whose leader crosses a neighbour.
   */
  crossingCallouts = false,
  /** The region draws the no-data hatch, whose strokes cross a label as a state pattern does. */
  noDataHatch = false,
): RegionLabelPlan {
  /*
   * ONE vocabulary per map, decided before placement.
   *
   * No full-name variant is tried per region: a region whose interior clearance
   * holds its full name would get "Texas" while its neighbours get "TX". The
   * vocabulary would then be a function of polygon geometry, which manufactures
   * a visual distinction out of nothing — a reader sees two kinds of label and
   * looks for the data difference behind them.
   *
   * The generic degradation ladder abbreviates AFTER trying a leader line; on a map that
   * order is wrong, because abbreviating is what makes the map uniform and the
   * leader is what makes it messy. Maps abbreviate up front.
   *
   * Note what is NOT here: a runtime chooser that picks a vocabulary for the
   * whole map. `shortestRegionName` decides per region, and on all five shipped
   * packs it already returns the same field for every region in the pack
   * (de-states and us-states return shortName, eu27 and dach return id,
   * world returns shortName === id). A chooser
   * would be a branch with zero live instances.
   */
  const tierFont = geoLabelFont(theme);
  const compactFont = emphasized ? { ...tierFont, weight: emphasisWeight(theme) } : tierFont;
  const compactText = regionLabelText(region, compactFont, measure, valueTexts);
  const valueText = valueTexts.get(region.id);
  // Labels claim room in value order, so the highest values keep theirs.
  const priority = PRIORITY.interior + Math.max(0, 300 - rank);
  const inlineCandidates = inlineRegionCandidates(region, compactText, compactFont, effectiveFill(paintColor(theme, insidePaint), pattern, theme), measure, insidePaint, pattern, noDataHatch);
  const compact = regionLabelRequest(
    region,
    compactText,
    compactFont,
    priority,
    valueText !== undefined
      // A value label is wide enough to reach a coastline from inside its region. A seat whose
      // box meets the region's outline puts a line through the figures, so the label takes a
      // callout or the list, which carries the value.
      ? candidatesOffOutline(inlineCandidates, region)
      : inlineCandidates,
    valueText,
  );
  const markerNeedsLeader = region.marker !== undefined && region.polygons.length === 0;
  // Marker records stay visible as marks; their labels must not cover the marker.
  const variants: RegionLabelVariant[] = markerNeedsLeader
    ? [{
        request: {
          ...compact,
          candidates: markerInline
            ? inlineMarkerCandidates(region, compactText, compactFont, measure).filter(candidate => outsideFits(region.id, candidate.rect))
            : [],
        },
        font: compactFont,
        leader: false,
      }]
    : [
        { request: compact, font: compactFont, leader: false },
        /**
         * A region whose label does not fit on its own fill gets a callout
         * on the free side nearest it, on a short straight leader that
         * crosses no other region when a free side allows. A backed chip
         * beside the anchor would hide the neighbours' fill.
         */
        {
          request: regionLabelRequest(region, compactText, compactFont, priority, [], valueText),
          font: compactFont,
          leader: false,
          callout: (occupied: OccupiedIndex, plot: Rect, labels: OccupiedIndex, canvas?: Rect, regionHit?: RegionHit, start = region) =>
            calloutCandidates(start, compactText, compactFont, measure, occupied, plot, outsideFits, crossingCallouts, labels, canvas, regionHit),
        },
      ];
  if (leaderLane) {
    variants.push({
      request: regionLabelRequest(
        region,
        compactText,
        compactFont,
        priority,
        [{
          slot: `leaderLane:${leaderLane.index + 1}`,
          rect: leaderLane.rect,
          penalty: 10,
          leaderFrom: { x: region.anchor.x, y: region.anchor.y },
        }].filter(candidate => outsideFits(region.id, candidate.rect,
          [region.anchor.x, region.anchor.y], leaderTarget([region.anchor.x, region.anchor.y], candidate.rect))),
        valueText,
      ),
      font: compactFont,
      leader: true,
    });
  }
  return { region, priority, variants };
}

/** The region's code, followed by its value when `regionValues` prints them. */
function regionLabelText(
  region: Pick<FittedGeoRegion, 'id' | 'anchor'>,
  font: FontSpec,
  measure: typeof defaultMeasurer,
  valueTexts: ReadonlyMap<string, string>,
): string {
  const code = shortestRegionName(region, font, measure);
  const value = valueTexts.get(region.id);
  return value === undefined ? code : `${code} ${value}`;
}



/**
 * The four backed slots adjacent to a point — right, left, above, below, in
 * that penalty order. One shape for both users (marker labels and the
 * near-region chip variant) so the backed-chip geometry cannot drift apart
 * between them.
 */
function backedSlotsAround(
  cx: number,
  cy: number,
  gap: number,
  text: string,
  font: FontSpec,
  measure: typeof defaultMeasurer,
  slotPrefix: string,
  basePenalty: number,
): LabelRequest['candidates'] {
  const w = measure(text, font).width;
  const h = font.size * (font.lineHeight ?? 1.2);
  return [
    {
      slot: `${slotPrefix}Right`,
      rect: { x: cx + gap, y: cy - h / 2, w, h },
      penalty: basePenalty,
      needsBacking: true,
      contrast: 'box',
    },
    {
      slot: `${slotPrefix}Left`,
      rect: { x: cx - gap - w, y: cy - h / 2, w, h },
      penalty: basePenalty + 1,
      needsBacking: true,
      contrast: 'box',
    },
    {
      slot: `${slotPrefix}Above`,
      rect: { x: cx - w / 2, y: cy - gap - h, w, h },
      penalty: basePenalty + 2,
      needsBacking: true,
      contrast: 'box',
    },
    {
      slot: `${slotPrefix}Below`,
      rect: { x: cx - w / 2, y: cy + gap, w, h },
      penalty: basePenalty + 3,
      needsBacking: true,
      contrast: 'box',
    },
  ];
}

function inlineMarkerCandidates(
  region: FittedGeoRegion,
  text: string,
  font: FontSpec,
  measure: typeof defaultMeasurer,
): LabelRequest['candidates'] {
  const marker = region.marker ?? {
    x: region.anchor.x,
    y: region.anchor.y,
    radius: 2.5,
  };
  return backedSlotsAround(marker.x, marker.y, marker.radius + 6, text, font, measure, 'marker', 0);
}

function inlineRegionCandidates(
  region: FittedGeoRegion,
  text: string,
  font: FontSpec,
  insideFill: string,
  measure: typeof defaultMeasurer,
  insidePaint: Paint,
  insidePattern?: import('../../types/scene').HatchPattern,
  noDataHatch = false,
): LabelRequest['candidates'] {
  // A label sits on its own fill without a box, and only where it covers at
  // most LABEL_MAX_COVER of the region; else it takes a callout. The slot
  // names keep the 'Compact' wording because 'insideCompactAboveRight' is part
  // of the public placement contract.
  const measured = measure(text, font);
  const lineH = font.size * (font.lineHeight ?? 1.2);
  const w = measured.width;
  const h = lineH;
  const availableSpan = region.anchor.clearance * CLEARANCE_TEXT_SPAN;
  if (w > availableSpan || h > availableSpan || w * h > LABEL_MAX_COVER * polygonsArea(region.polygons)) return [];
  const decorate = (
    candidate: Omit<LabelRequest['candidates'][number], 'insideFill' | 'needsBacking'>,
  ): LabelRequest['candidates'][number] =>
    // Pattern and no-data hatch strokes need the same page-colour halo as a hatched tile.
    ({
      ...candidate,
      insideFill,
      insidePaint,
      ...(insidePattern ? { insidePattern } : {}),
      ...(insidePattern || noDataHatch ? { needsBacking: true } : {}),
    });
  const gap = 3;
  const center = {
    x: region.anchor.x - w / 2,
    y: region.anchor.y - h / 2,
    w,
    h,
  };
  const prefix = 'insideCompact';
  const candidates: LabelRequest['candidates'] = [
    decorate({ slot: `${prefix}Center`, rect: center, penalty: 3 }),
    decorate({
      slot: `${prefix}Above`,
      rect: { x: center.x, y: region.anchor.y - h - gap, w, h },
      penalty: 4,
    }),
    decorate({
      slot: `${prefix}Below`,
      rect: { x: center.x, y: region.anchor.y + gap, w, h },
      penalty: 5,
    }),
  ];
  {
    const nudges = [
      ['Up', 0, -3],
      ['Down', 0, 3],
      ['NudgeLeft', -3, 0],
      ['NudgeRight', 3, 0],
      ['UpLeft', -3, -3],
      ['UpRight', 3, -3],
      ['DownLeft', -3, 3],
      ['DownRight', 3, 3],
      ['FarUp', 0, -6],
      ['FarDown', 0, 6],
      ['FarLeft', -6, 0],
      ['FarRight', 6, 0],
    ] as const;
    nudges.forEach(([name, dx, dy], index) => {
      candidates.push(decorate({
        slot: `insideCompact${name}`,
        rect: { x: center.x + dx, y: center.y + dy, w, h },
        penalty: 6 + index,
      }));
    });
    candidates.push(
      decorate({
        slot: 'insideCompactLeft',
        rect: { x: region.anchor.x - w - gap, y: center.y, w, h },
        penalty: 18,
      }),
      decorate({
        slot: 'insideCompactRight',
        rect: { x: region.anchor.x + gap, y: center.y, w, h },
        penalty: 19,
      }),
      decorate({
        slot: 'insideCompactAboveLeft',
        rect: { x: region.anchor.x - w - gap, y: region.anchor.y - h - gap, w, h },
        penalty: 20,
      }),
      decorate({
        slot: 'insideCompactAboveRight',
        rect: { x: region.anchor.x + gap, y: region.anchor.y - h - gap, w, h },
        penalty: 21,
      }),
      decorate({
        slot: 'insideCompactBelowLeft',
        rect: { x: region.anchor.x - w - gap, y: region.anchor.y + gap, w, h },
        penalty: 22,
      }),
      decorate({
        slot: 'insideCompactBelowRight',
        rect: { x: region.anchor.x + gap, y: region.anchor.y + gap, w, h },
        penalty: 23,
      }),
    );
  }
  return candidates;
}

function regionLabelRequest(
  region: FittedGeoRegion,
  text: string,
  font: FontSpec,
  priority: number,
  candidates: LabelRequest['candidates'],
  /** The region's value text the label prints after its code (regionValues). */
  value?: string,
): LabelRequest {
  return {
    id: `category:${region.id}`,
    kind: 'category', typeRole: 'label',
    owner: { categoryId: region.id },
    text,
    ...(value === undefined ? {} : { shows: { value } }),
    lines: [text],
    font,
    priority,
    candidates,
  };
}

// Fits of one frame share their polygons (geo/decode), and a layout draws the same frame several
// times, so a region's path, fill strips and raster hatch are kept with its polygons. Each is a
// pure function of the polygons.
const regionPaths = new WeakMap<object, string>();
const regionStrips = new WeakMap<object, Rect[]>();
const regionHatches = new WeakMap<GeoPoint[][][], HatchSegment[]>();
const regionAreas = new WeakMap<object, number>();

function polygonsPath(polygons: GeoPoint[][][]): string {
  const key = projectionOf(polygons).key;
  let d = regionPaths.get(key);
  if (d === undefined) regionPaths.set(key, d = polygonsPathOf(polygons));
  return d;
}

function polygonsPathOf(polygons: GeoPoint[][][]): string {
  // Write the rounded hundredths as ASCII digits. One buffer holds part of a path,
  // so the outline does not allocate a separate string for every projected coordinate.
  const bytes = new Uint8Array(2048);
  const decoder = typeof TextDecoder === 'undefined' ? undefined : new TextDecoder();
  let used = 0;
  let path = '';
  const flush = () => {
    const chunk = bytes.subarray(0, used);
    path += decoder ? decoder.decode(chunk) : String.fromCharCode(...chunk);
    used = 0;
  };
  const number = (hundredths: number) => {
    if (hundredths < 0) { bytes[used++] = 45; hundredths = -hundredths; }
    const whole = Math.floor(hundredths / 100);
    if (whole >= 1000) bytes[used++] = 48 + Math.floor(whole / 1000);
    if (whole >= 100) bytes[used++] = 48 + Math.floor(whole / 100) % 10;
    if (whole >= 10) bytes[used++] = 48 + Math.floor(whole / 10) % 10;
    bytes[used++] = 48 + whole % 10;
    const fraction = hundredths % 100;
    if (fraction) {
      bytes[used++] = 46;
      bytes[used++] = 48 + Math.floor(fraction / 10);
      if (fraction % 10) bytes[used++] = 48 + fraction % 10;
    }
  };
  polygons.forEach(polygon => polygon.forEach(ring => {
    if (!ring.length) return;
    for (let i = 0; i < ring.length; i++) {
      if (i && !(i in ring)) continue;
      const point = ring[i]!;
      const x = Math.round(point[0] * 100), y = Math.round(point[1] * 100);
      // Two signed coordinates below 10,000 px, the command, comma and closing Z take at most 19 bytes.
      if (!(Math.abs(x) < 1_000_000 && Math.abs(y) < 1_000_000)) {
        flush();
        path += `${i ? 'L' : 'M'}${x / 100},${y / 100}`;
        continue;
      }
      if (used + 19 > bytes.length) flush();
      bytes[used++] = i ? 76 : 77;
      number(x);
      bytes[used++] = 44;
      number(y);
    }
    bytes[used++] = 90;
  }));
  flush();
  return path;
}

/**
 * `radius` is the marker's PAINTED extent — what the pack spaces micro-states
 * by and what `claimRegionMark` reserves. The outline is centred on the path,
 * so the path itself must be drawn half a stroke smaller; otherwise two markers
 * whose centres are further apart than the sum of their radii still touch in
 * ink (world pack GU/MP: centres 6.446pt apart, radii 6.180pt, painted disks
 * 6.830pt). The guarantee is about ink, not about geometric radius.
 */
function markerPath(cx: number, cy: number, radius: number, strokeWidth: number): string {
  const r = round2(Math.max(radius - strokeWidth / 2, strokeWidth / 2));
  return (
    `M${coord([cx - r, cy])}` +
    `A${r},${r} 0 1 0 ${coord([cx + r, cy])}` +
    `A${r},${r} 0 1 0 ${coord([cx - r, cy])}Z`
  );
}

function boundaryPath(boundary: FittedGeoBoundary): string {
  return boundary.lines.map((line) => polylinePath(line)).join('');
}

/** The one diagonal tick that stands in for a full hatch — same slope as the
 *  x+y=const hatch diagonals, centred on the anchor. */
function minimumHatchTick(anchor: { x: number; y: number }, radius: number): HatchSegment[] {
  return [{
    a: [anchor.x - radius, anchor.y + radius],
    b: [anchor.x + radius, anchor.y - radius],
  }];
}

/** Read-only: regions of one fitted frame share their raster hatch. */
function hatchSegments(region: FittedGeoRegion, strokeWidth: number): HatchSegment[] {
  if (region.polygons.length === 0) {
    // Marker-only regions obey the same contained-ink rule with the painted
    // marker disc as the budget. r = sqrt((R^2-0.25)/2)
    // keeps the 1px-stroke tick inside a disc of radius R; below R = 0.75
    // no visible ink fits and the marker itself carries the no-data state.
    const markerRadius = region.marker?.radius ?? 2.5;
    if (markerRadius < Math.max(0.75, strokeWidth / 2)) return [];
    // The budget is the SERIALIZED disc: markerPath draws its circle at
    // radius - stroke/2 (paint lands back on the nominal radius), so the
    // tick fits the strictest standard — centreline within the path disc,
    // sqrt(2)*r <= pathR — which implies painted-within-painted too. The
    // serialization eps covers two-decimal path rounding.
    const pathRadius = Math.max(markerRadius - strokeWidth / 2, strokeWidth / 2);
    return minimumHatchTick(
      // centre on the DISC, not the anchor — the two can differ by a
      // fraction of a pixel and the budget is the disc.
      { x: region.marker?.x ?? region.anchor.x, y: region.marker?.y ?? region.anchor.y },
      Math.min(pathRadius / Math.SQRT2 - TICK_SERIALIZATION_EPS, HATCH_STEP / 2),
    );
  }
  // Contained-ink gate FIRST, for every path: the anchor clearance is the
  // largest inscribed radius, so clearance < 0.75 means the region is
  // thinner than a 1px stroke plus visible core EVERYWHERE — raster chords
  // of such a region leak into its neighbours. No contained ink is possible,
  // so none is emitted. Large regions pass untouched; their raster
  // half-stroke edge is a known limitation.
  if (region.anchor.clearance < Math.max(0.75, strokeWidth / 2)) return [];
  let segments = regionHatches.get(region.polygons);
  if (!segments) regionHatches.set(region.polygons, segments = polygonHatchSegments(region.polygons, boundsOfPolygons(region.polygons)));
  if (segments.length > 0) return segments;
  // A polygon smaller than the hatch raster (eu27 Malta) intersects no
  // diagonal, yet the a11y desc claims hatched no-data geometry for every
  // visible region. The desc's claim is the contract, so the region still
  // gets one diagonal tick through its anchor, and no-data ink never
  // crosses into a neighbour that HAS data.
  // Containment is PROVABLE only for anchor-centred ink: the clearance is by
  // definition the anchor's distance to the nearest boundary, so any painted
  // point within `clearance` of the anchor is inside the region. Chord
  // fallbacks cannot make that promise — their endpoints sit ON the boundary
  // and the 1px stroke paints past every inset that only follows the chord
  // direction. A butt-capped tick with half-length r·√2 and
  // a 1px stroke paints no farther than √(2r²+0.25) from the anchor, so
  // r = √((c²−0.25)/2) is the largest contained radius. Below c = 0.75 that
  // radius drops under 0.25px — no visible ink can be contained, so NO ink
  // is emitted: the near-region label chip marks the region and the a11y
  // desc says so instead of claiming a hatch that would have to lie.
  const clearance = region.anchor.clearance;
  if (clearance < Math.max(0.75, strokeWidth / 2)) return [];
  return minimumHatchTick(
    region.anchor,
    // Same two-decimal serialization reserve as the marker tick.
    Math.min(
      Math.sqrt((clearance * clearance - (strokeWidth / 2) ** 2) / 2) - TICK_SERIALIZATION_EPS,
      HATCH_STEP / 2,
    ),
  );
}

/** Two-decimal path serialization can move a tick endpoint by 0.005*sqrt(2);
 *  the radius reserves double that so the PAINTED reach stays inside the
 *  budget after rounding. */
const TICK_SERIALIZATION_EPS = 0.015;

function polygonHatchSegments(
  polygons: FittedGeoRegion['polygons'],
  bounds: [number, number, number, number],
): HatchSegment[] {
  const segments: HatchSegment[] = [];
  const start = Math.floor((bounds[0] + bounds[1]) / HATCH_STEP) * HATCH_STEP;
  const end = bounds[2] + bounds[3];
  for (let diagonal = start; diagonal <= end; diagonal += HATCH_STEP) {
    pushAll(segments, diagonalChords(polygons, diagonal));
  }
  return segments;
}

/** The chords of one x+y=diagonal line inside the polygons — hatch ink is
 *  inside the region by construction, for raster lines and the minimum-tick
 *  fallback alike. */
function diagonalChords(
  polygons: FittedGeoRegion['polygons'],
  diagonal: number,
): HatchSegment[] {
  const segments: HatchSegment[] = [];
  for (const polygon of polygons) {
    const intersections: GeoPoint[] = [];
    for (const ring of polygon) {
      for (let i = 1; i < ring.length; i++) {
        const a = ring[i - 1]!;
        const b = ring[i]!;
        const fa = a[0] + a[1] - diagonal;
        const fb = b[0] + b[1] - diagonal;
        if ((fa <= 0 && fb > 0) || (fb <= 0 && fa > 0)) {
          const t = fa / (fa - fb);
          intersections.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]);
        }
      }
    }
    intersections.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    for (let i = 0; i + 1 < intersections.length; i += 2) {
      segments.push({ a: intersections[i]!, b: intersections[i + 1]! });
    }
  }
  return segments;
}

function segmentsPath(segments: HatchSegment[]): string {
  return segments.map((segment) => `M${coord(segment.a)}L${coord(segment.b)}`).join('');
}

function claimPolygonFill(
  polygons: GeoPoint[][][],
  occupied: OccupiedIndex,
  regionId: string,
): void {
  const key = projectionOf(polygons).key;
  let strips = regionStrips.get(key);
  if (!strips) regionStrips.set(key, strips = polygonFillStrips(polygons));
  const owner = { categoryId: regionId };
  for (const strip of strips) occupied.claim(strip, 'mark', owner, 'region');
}

/** The CLAIM_STEP strips that cover the polygons, in claim order. */
function polygonFillStrips(polygons: GeoPoint[][][]): Rect[] {
  const strips: Rect[] = [];
  for (const polygon of polygons) {
    // Collect crossings as we visit each edge. A scan row goes through its pixel band's center.
    const crossings = new Map<number, number[]>();
    for (const ring of polygon) {
      for (let i = 1; i < ring.length; i++) {
        const a = ring[i - 1]!;
        const b = ring[i]!;
        const low = Math.min(a[1], b[1]);
        const high = Math.max(a[1], b[1]);
        let y = Math.floor(low / CLAIM_STEP) * CLAIM_STEP + CLAIM_STEP / 2;
        if (y < low) y += CLAIM_STEP;
        for (; y < high; y += CLAIM_STEP) {
          let row = crossings.get(y);
          if (!row) crossings.set(y, row = []);
          const t = (y - a[1]) / (b[1] - a[1]);
          row.push(a[0] + t * (b[0] - a[0]));
        }
      }
    }
    for (const y of [...crossings.keys()].sort((a, b) => a - b)) {
      const intersections = crossings.get(y)!;
      intersections.sort((a, b) => a - b);
      for (let i = 0; i + 1 < intersections.length; i += 2) {
        const x1 = intersections[i]!;
        const x2 = intersections[i + 1]!;
        strips.push({ x: x1, y: y - CLAIM_STEP / 2, w: Math.max(0.5, x2 - x1), h: CLAIM_STEP });
      }
    }
  }
  return strips;
}

function claimRegionMark(region: FittedGeoRegion, occupied: OccupiedIndex): void {
  if (region.polygons.length > 0) {
    claimPolygonFill(region.polygons, occupied, region.id);
    return;
  }
  const marker = region.marker ?? {
    x: region.anchor.x,
    y: region.anchor.y,
    radius: 2.5,
  };
  occupied.claim(
    {
      x: marker.x - marker.radius,
      y: marker.y - marker.radius,
      w: marker.radius * 2,
      h: marker.radius * 2,
    },
    'mark',
    { categoryId: region.id },
    'region',
  );
}

function claimHatchSegments(
  segments: HatchSegment[],
  occupied: OccupiedIndex,
  regionId: string,
): void {
  for (const segment of segments) claimSegment(segment, occupied, regionId, 'noDataHatch');
}

function claimSegment(
  segment: HatchSegment,
  occupied: OccupiedIndex,
  regionId: string,
  part: string,
): void {
  claimOwnedSegment(segment, occupied, { categoryId: regionId }, part);
}

function claimOwnedSegment(
  segment: HatchSegment,
  occupied: OccupiedIndex,
  owner: OwnerRef,
  part: string,
): void {
  const dx = segment.b[0] - segment.a[0];
  const dy = segment.b[1] - segment.a[1];
  const slices = Math.max(1, Math.ceil(Math.hypot(dx, dy) / CLAIM_STEP));
  for (let index = 0; index < slices; index++) {
    const t1 = index / slices;
    const t2 = (index + 1) / slices;
    const a: GeoPoint = [segment.a[0] + dx * t1, segment.a[1] + dy * t1];
    const b: GeoPoint = [segment.a[0] + dx * t2, segment.a[1] + dy * t2];
    occupied.claim(
      {
        x: Math.min(a[0], b[0]) - 0.6,
        y: Math.min(a[1], b[1]) - 0.6,
        w: Math.abs(b[0] - a[0]) + 1.2,
        h: Math.abs(b[1] - a[1]) + 1.2,
      },
      'mark',
      owner,
      part,
    );
  }
}

function claimBoundaryMark(
  boundary: FittedGeoBoundary,
  occupied: OccupiedIndex,
): void {
  for (const line of boundary.lines) {
    for (let index = 1; index < line.length; index++) {
      claimOwnedSegment(
        { a: line[index - 1]!, b: line[index]! },
        occupied,
        {},
        'disputedBoundary',
      );
    }
  }
}

function leaderTarget(from: GeoPoint, rect: Rect): GeoPoint {
  return [
    from[0] <= rect.x ? rect.x : rect.x + rect.w,
    rect.y + rect.h / 2,
  ];
}

function leaderPolyline(from: GeoPoint, to: GeoPoint): GeoPoint[] {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  if (Math.abs(dx) <= 8 || Math.abs(dy) <= 8) return [from, to];
  const midpointX = from[0] + dx / 2;
  return Array.from({ length: 13 }, (_, index) => {
    const t = index / 12;
    const inv = 1 - t;
    return [
      inv ** 3 * from[0] +
        3 * inv ** 2 * t * midpointX +
        3 * inv * t ** 2 * midpointX +
        t ** 3 * to[0],
      inv ** 3 * from[1] +
        3 * inv ** 2 * t * from[1] +
        3 * inv * t ** 2 * to[1] +
        t ** 3 * to[1],
    ];
  });
}

function claimLeader(
  from: GeoPoint,
  to: GeoPoint,
  occupied: OccupiedIndex,
  regionId: string,
): void {
  const points = leaderPolyline(from, to);
  for (let index = 1; index < points.length; index++) {
    claimSegment(
      { a: points[index - 1]!, b: points[index]! },
      occupied,
      regionId,
      'regionLeader',
    );
  }
}

// Which seats of a label cross the outline is a function of the polygons, the anchor and the
// label's size. A layout asks again for the same label in every pass, so the answer is kept.
const outlineMasks = new WeakMap<GeoPoint[][][], Map<string, boolean[]>>();

/**
 * The candidates whose box meets no edge of the region's outline. A box that lies inside the
 * anchor's clearance disc cannot meet the outline, so it needs no edge test. One pass over the
 * edges collects those that reach the boxes still in question; each box is tested against them.
 */
function candidatesOffOutline(
  candidates: LabelRequest['candidates'],
  region: Pick<FittedGeoRegion, 'anchor' | 'polygons'>,
): LabelRequest['candidates'] {
  if (candidates.length === 0) return candidates;
  const first = candidates[0]!.rect;
  const key = `${first.w}|${first.h}|${region.anchor.x}|${region.anchor.y}`;
  let masks = outlineMasks.get(region.polygons);
  if (masks === undefined) outlineMasks.set(region.polygons, masks = new Map());
  let meets = masks.get(key);
  if (meets === undefined || meets.length !== candidates.length) {
    meets = candidatesMeetingOutline(candidates, region);
    masks.set(key, meets);
  }
  const mask = meets;
  return mask.some(Boolean) ? candidates.filter((_, index) => !mask[index]) : candidates;
}

function candidatesMeetingOutline(
  candidates: LabelRequest['candidates'],
  region: Pick<FittedGeoRegion, 'anchor' | 'polygons'>,
): boolean[] {
  const { x: ax, y: ay, clearance } = region.anchor;
  const reach = clearance * clearance;
  const none = candidates.map(() => false);
  const open = candidates.filter(({ rect }) => {
    const dx = Math.max(Math.abs(rect.x - ax), Math.abs(rect.x + rect.w - ax));
    const dy = Math.max(Math.abs(rect.y - ay), Math.abs(rect.y + rect.h - ay));
    return dx * dx + dy * dy >= reach;
  });
  if (open.length === 0) return none;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const { rect } of open) {
    x0 = Math.min(x0, rect.x);
    y0 = Math.min(y0, rect.y);
    x1 = Math.max(x1, rect.x + rect.w);
    y1 = Math.max(y1, rect.y + rect.h);
  }
  const [minX, minY, maxX, maxY] = boundsOfPolygons(region.polygons);
  if (x1 < minX || x0 > maxX || y1 < minY || y0 > maxY) return none;
  const edges: number[] = [];
  for (const polygon of region.polygons) {
    for (const ring of polygon) {
      let previous = ring[ring.length - 1];
      for (const point of ring) {
        if (
          previous !== undefined
          && Math.max(previous[0], point[0]) >= x0 && Math.min(previous[0], point[0]) <= x1
          && Math.max(previous[1], point[1]) >= y0 && Math.min(previous[1], point[1]) <= y1
        ) edges.push(previous[0], previous[1], point[0], point[1]);
        previous = point;
      }
    }
  }
  if (edges.length === 0) return none;
  return candidates.map(({ rect }) => {
    for (let i = 0; i < edges.length; i += 4) {
      if (segmentMeetsRect(edges[i]!, edges[i + 1]!, edges[i + 2]!, edges[i + 3]!, rect.x, rect.y, rect.x + rect.w, rect.y + rect.h)) return true;
    }
    return false;
  });
}

/** Liang-Barsky clip of the segment (ax, ay)-(bx, by) against the box. */
function segmentMeetsRect(ax: number, ay: number, bx: number, by: number, x0: number, y0: number, x1: number, y1: number): boolean {
  const dx = bx - ax;
  const dy = by - ay;
  let t0 = 0;
  let t1 = 1;
  for (let side = 0; side < 4; side++) {
    const p = side === 0 ? -dx : side === 1 ? dx : side === 2 ? -dy : dy;
    const q = side === 0 ? ax - x0 : side === 1 ? x1 - ax : side === 2 ? ay - y0 : y1 - ay;
    if (p === 0) {
      if (q < 0) return false;
      continue;
    }
    const t = q / p;
    if (p < 0) {
      if (t > t1) return false;
      if (t > t0) t0 = t;
    } else {
      if (t < t0) return false;
      if (t < t1) t1 = t;
    }
  }
  return true;
}

function boundsOfPolygons(polygons: GeoPoint[][][]): [number, number, number, number] {
  return geoPolygonExtrema(polygons).bounds;
}


function pointInRect(x: number, y: number, rect: Rect): boolean {
  return x >= rect.x && x <= rect.x + rect.w && y >= rect.y && y <= rect.y + rect.h;
}

/** The drawn length of a leader path through its points (control points of a curve count as corners). */
function pathLength(d: string): number {
  const numbers = (d.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
  let length = 0;
  for (let index = 2; index + 1 < numbers.length; index += 2) {
    length += Math.hypot(numbers[index]! - numbers[index - 2]!, numbers[index + 1]! - numbers[index - 1]!);
  }
  return length;
}

/** Each region's place by absolute value, highest first; regions without a value follow. */
function valueRanks(valuesById: ReadonlyMap<string, number | null>): Map<string, number> {
  return new Map([...valuesById]
    .flatMap(([id, value]) => (value === null ? [] : [{ id, value }]))
    .sort((a, b) => Math.abs(b.value) - Math.abs(a.value) || compareText(a.id, b.id))
    .map(({ id }, index) => [id, index]));
}

function polygonsArea(polygons: GeoPoint[][][]): number {
  const key = projectionOf(polygons).key;
  const known = regionAreas.get(key);
  if (known !== undefined) return known;
  const area = polygons.reduce((total, polygon) => total + polygon.reduce((sum, ring, index) => {
    let twice = 0;
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i]!;
      const b = ring[(i + 1) % ring.length]!;
      twice += a[0] * b[1] - b[0] * a[1];
    }
    return sum + (index === 0 ? 1 : -1) * Math.abs(twice) / 2;
  }, 0), 0);
  regionAreas.set(key, area);
  return area;
}

/** Where a callout's leader stops: the label box's nearest point, 2 px short of it. */
function calloutTerminus(from: GeoPoint, rect: Rect): GeoPoint {
  const x = rect.x - 2, y = rect.y - 2;
  return [Math.max(x, Math.min(from[0], x + (rect.w + 4))), Math.max(y, Math.min(from[1], y + (rect.h + 4)))];
}

const isLabelOrLeader = (claim: OccupiedClaim) => claim.kind === 'label' || claim.part === 'regionLeader';

type RegionHit = (rect: Rect) => OccupiedClaim | undefined;

/** A cell suggests one fixed region rectangle. Only an exact padded overlap can block a seat. */
function regionWitnesses(claims: OccupiedClaim[], plot: Rect): RegionHit | undefined {
  const cell = 4;
  const nx = Math.ceil(plot.w / cell) + 1, ny = Math.ceil(plot.h / cell) + 1;
  if (!(nx > 0 && ny > 0 && nx * ny <= 100000)) return undefined;
  const land = new Array<OccupiedClaim | undefined>(nx * ny);
  for (const claim of claims) {
    if (claim.kind !== 'mark' || claim.part !== 'region' || claim.polygon) continue;
    const r = claim.rect;
    const left = Math.max(0, Math.floor((r.x - plot.x) / cell)), right = Math.min(nx - 1, Math.floor((r.x + r.w - plot.x) / cell));
    const top = Math.max(0, Math.floor((r.y - plot.y) / cell)), bottom = Math.min(ny - 1, Math.floor((r.y + r.h - plot.y) / cell));
    for (let y = top; y <= bottom; y++) land.fill(claim, y * nx + left, y * nx + right + 1);
  }
  return rect => {
    const y = Math.floor((rect.y + rect.h / 2 - plot.y) / cell) * nx;
    const x = rect.x - plot.x;
    const mid = land[y + Math.floor((x + rect.w / 2) / cell)];
    if (mid && rectsOverlap(mid.rect, rect, 2)) return mid;
    const left = land[y + Math.floor(x / cell)];
    if (left && rectsOverlap(left.rect, rect, 2)) return left;
    const right = land[y + Math.floor((x + rect.w) / cell)];
    return right && rectsOverlap(right.rect, rect, 2) ? right : undefined;
  };
}

/**
 * The seats of a callout. In each of CALLOUT_DIRECTIONS directions the
 * label walks out from the anchor to the first spot that is free (off every
 * region and label) inside the plot. A seat whose leader crosses a label,
 * another leader or a foreign region is dropped. The label must be nearest
 * its own region. A leader beyond CALLOUT_MAX_LEADER costs more, so a
 * nearby free side wins before the region moves to the value list.
 */
function calloutCandidates(
  region: FittedGeoRegion,
  text: string,
  font: FontSpec,
  measure: typeof defaultMeasurer,
  occupied: OccupiedIndex,
  plot: Rect,
  outsideFits: ReturnType<typeof outsideLabelGuard>,
  crossingCallouts: boolean,
  labelOccupied: OccupiedIndex,
  canvas: Rect | undefined,
  regionHit?: RegionHit,
): RegionCallout {
  const w = measure(text, font).width;
  const h = font.size * (font.lineHeight ?? 1.2);
  const from: GeoPoint = [region.anchor.x, region.anchor.y];
  const candidates: LabelRequest['candidates'] = [];
  const crossingCandidates: LabelRequest['candidates'] = [];
  const rect = { x: 0, y: 0, w, h };
  const right = plot.x + plot.w, bottom = plot.y + plot.h;
  // A seat clear at pad 2 is clear at the solver's pad 0. When the plot fits the canvas,
  // the first sorted callout always places, and the chart replaces its published slot list.
  const bestOnly = (!canvas || rectContains(canvas, plot)) && w >= 0 && h >= 0
    && Math.max(Math.abs(from[0]), Math.abs(from[1]), w, h, Math.abs(plot.x), Math.abs(plot.y), Math.abs(right), Math.abs(bottom)) <= 2 ** 40;
  let best: LabelRequest['candidates'][number] | undefined;
  // The claim that blocked the last seat tried. The next seat out often meets
  // it again, and a box it meets is taken whatever else is near (a measure
  // runs this search some 15,000 times).
  let blocker: OccupiedClaim | undefined;
  let hatchBlocked = false;
  const taken = (claim: OccupiedClaim) => {
    blocker = claim;
    if (claim.kind === 'mark' && claim.part === 'noDataHatch') hatchBlocked = true;
    return true;
  };
  // Skip leaders before the index checks their geometry. Crowding concerns labels only.
  const skipUncrowdedLabel = (claim: OccupiedClaim) => !(claim.kind === 'label' &&
    Math.abs(rect.y + h / 2 - claim.rect.y - claim.rect.h / 2) < Math.min(h, claim.rect.h) / 2 && boxGap(rect, claim.rect) < 8);
  for (let k = 0; k < CALLOUT_DIRECTIONS; k++) {
    const angle = (2 * Math.PI * k) / CALLOUT_DIRECTIONS;
    const dx = Math.cos(angle);
    const dy = Math.sin(angle);
    const reach = Math.abs(dx) * (w / 2) + Math.abs(dy) * (h / 2);
    for (let d = Math.max(2, region.anchor.clearance); d <= 2 * CALLOUT_MAX_LEADER; d += Math.max(CALLOUT_STEP, d / 8)) {
      // Projection onto this direction puts the expanded label at least d - 2*sqrt(2)
      // away. Using d - 4 and flooring leaves room for floating-point error.
      const lower = d - 4;
      if (bestOnly && best && Math.floor(lower + (lower > CALLOUT_MAX_LEADER ? 1000 : 0)) > best.penalty) break;
      rect.x = from[0] + dx * (d + reach) - w / 2;
      rect.y = from[1] + dy * (d + reach) - h / 2;
      if (rect.x < plot.x || rect.y < plot.y || rect.x + rect.w > right || rect.y + rect.h > bottom) break;
      if (blocker && !blocker.polygon && rectsOverlap(blocker.rect, rect, 2)) continue;
      const land = regionHit?.(rect);
      if (land) { blocker = land; continue; }
      if (occupied.some(rect, 2, taken)) continue;
      if (labelOccupied.hits(rect, 8, skipUncrowdedLabel)) continue;
      const to = calloutTerminus(from, rect);
      const fits = outsideFits(region.id, rect, from, to);
      if (!fits && (!crossingCallouts || candidates.length > 0)) break;
      const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
      let crossesLabel = false;
      const samples = Math.max(1, Math.ceil(length / 3));
      // The leader is sampled every 3 px. Its padded box contains every sample.
      // Only a label or leader ends the query; visiting the claims in cell order
      // avoids collecting and sorting them. The outline guard checked regions.
      labelOccupied.hits(
        { x: Math.min(from[0], to[0]) - 0.5, y: Math.min(from[1], to[1]) - 0.5, w: Math.abs(to[0] - from[0]) + 1, h: Math.abs(to[1] - from[1]) + 1 },
        1,
        (claim) => {
          if (claim.kind !== 'label' && claim.part !== 'regionLeader') return true;
          // Only the samples near the claim can meet it; one sample of slack on each side.
          const [x0, x1] = sampleSpan(from[0], to[0] - from[0], samples, claim.rect.x, claim.rect.x + claim.rect.w);
          const [y0, y1] = sampleSpan(from[1], to[1] - from[1], samples, claim.rect.y, claim.rect.y + claim.rect.h);
          for (let i = Math.max(x0, y0); i <= Math.min(x1, y1); i++) {
            const x = from[0] + ((to[0] - from[0]) * i) / samples;
            const y = from[1] + ((to[1] - from[1]) * i) / samples;
            const box = { x: x - 0.5, y: y - 0.5, w: 1, h: 1 };
            if (!rectsOverlap(claim.rect, box, 0) || (claim.polygon !== undefined && !rectHitsConvexPolygon(box, claim.polygon, 0))) continue;
            crossesLabel = true;
            break;
          }
          return !crossesLabel;
        },
      );
      if (!crossesLabel) {
        const candidate = {
          slot: `callout${k}`,
          rect: { ...rect },
          penalty: Math.round(length + (length > CALLOUT_MAX_LEADER ? 1000 : 0)),
        };
        (fits ? candidates : crossingCandidates).push(candidate);
        if (fits && (!best || candidate.penalty < best.penalty || (candidate.penalty === best.penalty && compareText(candidate.slot, best.slot) < 0))) best = candidate;
      }
      break;
    }
  }
  const sorted = (candidates.length ? candidates : crossingCandidates).sort((a, b) => a.penalty - b.penalty || compareText(a.slot, b.slot));
  return { candidates: bestOnly && sorted.length ? [sorted[0]!] : sorted, hatchBlocked };
}

/**
 * A leader that leaves its region and crosses it again (an island, a bay's far shore) starts at
 * another inner point of the region's main shape, where that gives a shorter leader over one shore.
 */
function shortenCallout(
  { placed, region, search }: { placed: ReturnType<typeof solveLabels>['placed'][number]; region: FittedGeoRegion; search: (start: FittedGeoRegion, occupied: OccupiedIndex, labels: OccupiedIndex) => RegionCallout },
  outsideFits: ReturnType<typeof outsideLabelGuard>,
  occupied: OccupiedIndex,
): void {
  const { anchor } = region;
  if (!recrossed(region, anchor, placed.rect)) return;
  const main = region.polygons.find((polygon) => inPolygon(anchor, polygon));
  if (!main) return;
  const labels = createOccupiedIndex({ x: 0, y: 0, w: 0, h: 0 });
  for (const claim of occupied.snapshot(isLabelOrLeader)) labels.claim(claim.rect, claim.kind, claim.owner, claim.part, claim.polygon);
  const old = calloutTerminus([anchor.x, anchor.y], placed.rect);
  let best = Math.hypot(old[0] - anchor.x, old[1] - anchor.y);
  let route: GeoPoint[] | undefined;
  const step = CALLOUT_MAX_LEADER / 3;
  for (let i = -6; i <= 6; i++) for (let j = -6; j <= 6; j++) {
    const x = anchor.x + i * step, y = anchor.y + j * step;
    if (![[0, 0], [4, 0], [-4, 0], [0, 4], [0, -4]].every(([dx, dy]) => inPolygon({ x: x + dx!, y: y + dy! }, main))) continue;
    const seat = search({ ...region, anchor: { ...anchor, x, y, clearance: 0 } }, occupied, labels).candidates[0];
    if (!seat || recrossed(region, { x, y }, seat.rect)) continue;
    const to = calloutTerminus([x, y], seat.rect);
    const length = Math.hypot(to[0] - x, to[1] - y);
    if (length >= best || !outsideFits(region.id, seat.rect, [x, y], to)) continue;
    best = length;
    placed.rect = { ...seat.rect };
    placed.slot = seat.slot;
    route = [[x, y], to];
  }
  if (!route) return;
  placed.leader = { d: polylinePath(route), curved: false };
  occupied.claim(placed.rect, 'label', placed.owner);
  claimLeaderRoute(route, occupied, region.id);
}

/** Whether the leader runs over its own region again after it left it. A fjord's edge or an islet, under 6 px, does not count. */
function recrossed(region: FittedGeoRegion, from: { x: number; y: number }, rect: Rect): boolean {
  const to = calloutTerminus([from.x, from.y], rect);
  const samples = Math.ceil(Math.hypot(to[0] - from.x, to[1] - from.y) / 2);
  let left = false, again = 0;
  for (let i = 1; i <= samples; i++) {
    const point = { x: from.x + ((to[0] - from.x) * i) / samples, y: from.y + ((to[1] - from.y) * i) / samples };
    const own = region.polygons.some((polygon) => inPolygon(point, polygon));
    if (own && left && ++again >= 3) return true;
    left ||= !own;
  }
  return false;
}

/** The sample indices 0..samples whose 1 px box can meet [lo, hi] on one axis, widened by one sample each side. */
function sampleSpan(start: number, delta: number, samples: number, lo: number, hi: number): [number, number] {
  if (delta === 0) return [0, samples];
  const a = ((lo - 0.5 - start) * samples) / delta;
  const b = ((hi + 0.5 - start) * samples) / delta;
  return [Math.max(0, Math.floor(Math.min(a, b)) - 1), Math.min(samples, Math.ceil(Math.max(a, b)) + 1)];
}

function coord(point: GeoPoint): string {
  return `${round2(point[0])},${round2(point[1])}`;
}
