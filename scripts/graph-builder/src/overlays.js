/**
 * Scenario overlay layer for UrbanNav+ (Pha 2 - data & cost adapter).
 *
 * Responsibilities:
 *   - Load and validate the experimental flood scenario dataset
 *     (`data/flood/cantho_flood_scenarios.json`) and the supplementary
 *     construction event dataset (`data/construction/cantho_construction_events.json`).
 *   - Deterministically match rules into graph edges/ways, preferring explicit
 *     edge_id / way_id then bbox / road name, and report coverage
 *     (`data/osm/overlay_coverage.json`).
 *   - Return `ModifierLayers` compatible with the existing cost layer:
 *     decorated edges work with `defaultEdgeCost` / `EdgeCostFn`, and
 *     `createOverlayCostFn` supplies a ready-to-use per-edge cost function.
 *
 * Dataset semantics:
 *   - Flood zones use the maximum matched `depth_cm` when zones overlap.
 *   - Construction events: `closed` is impassable (Infinity); `slowdown`
 *     multiplies cost by `penalty_multiplier`. Multiple active events on the
 *     same edge combine deterministically: closed wins, otherwise the maximum
 *     slowdown multiplier is used.
 *   - Validity dates are inclusive. By default (no `at` option) every event is
 *     applied so matching/costing is deterministic and independent of wall
 *     clock; pass an ISO timestamp / Date to restrict to active events.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_GRAPH_FILENAME,
  DEFAULT_OSM_DIR,
  REPO_ROOT,
  validateBbox,
} from './constants.js';
import {
  DEFAULT_CONSTRUCTION_PENALTY,
  EdgeCostFn,
  defaultEdgeCost,
} from './cost.js';
import {
  assertSafeOutputPath,
  displayPath,
  logInfo,
  readJson,
  writeJsonAtomic,
} from './io.js';

export const DEFAULT_FLOOD_SCENARIOS_PATH = path.join(
  REPO_ROOT,
  'data',
  'flood',
  'cantho_flood_scenarios.json',
);

export const DEFAULT_CONSTRUCTION_EVENTS_PATH = path.join(
  REPO_ROOT,
  'data',
  'construction',
  'cantho_construction_events.json',
);

export const DEFAULT_OVERLAY_COVERAGE_FILENAME = 'overlay_coverage.json';

export const OVERLAY_SCHEMA_VERSION = 1;

const CONSTRUCTION_MODES = new Set(['slowdown', 'closed']);
const MAX_SAMPLE_EDGE_IDS = 5;

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function requireNonEmptyString(value, context) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`${context} must be a non-empty string`);
  }
  return value;
}

function normalizeBboxArray(rawBbox, context) {
  if (!Array.isArray(rawBbox) || rawBbox.length !== 4) {
    throw new Error(
      `${context} must be an array [minLon, minLat, maxLon, maxLat]`,
    );
  }
  const [minLon, minLat, maxLon, maxLat] = rawBbox;
  for (const [index, value] of rawBbox.entries()) {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new Error(`${context}[${index}] must be a finite number`);
    }
  }
  try {
    validateBbox({ minLon, minLat, maxLon, maxLat });
  } catch (error) {
    throw new Error(
      `${context} is invalid: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return [minLon, minLat, maxLon, maxLat];
}

function bboxArrayToObject(bbox) {
  return {
    minLon: bbox[0],
    minLat: bbox[1],
    maxLon: bbox[2],
    maxLat: bbox[3],
  };
}

function normalizeOptionalWayIds(value, context) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error(`${context} must be a non-empty array of positive integer way ids`);
  }
  const normalized = [];
  const seen = new Set();
  for (const [index, wayId] of value.entries()) {
    if (
      typeof wayId !== 'number' ||
      !Number.isSafeInteger(wayId) ||
      wayId <= 0
    ) {
      throw new Error(`${context}[${index}] must be a positive safe integer`);
    }
    if (!seen.has(wayId)) {
      seen.add(wayId);
      normalized.push(wayId);
    }
  }
  return normalized;
}

function normalizeOptionalEdgeIds(value, context) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error(`${context} must be a non-empty array of edge ids`);
  }
  const normalized = [];
  const seen = new Set();
  for (const [index, edgeId] of value.entries()) {
    const validString =
      typeof edgeId === 'string' && edgeId.trim().length > 0;
    const validNumber = typeof edgeId === 'number' && Number.isFinite(edgeId);
    if (!validString && !validNumber) {
      throw new Error(`${context}[${index}] must be a non-empty string or finite number`);
    }
    const key = String(edgeId);
    if (!seen.has(key)) {
      seen.add(key);
      normalized.push(key);
    }
  }
  return normalized;
}

function normalizeOptionalNameMatch(value, context) {
  if (value === undefined) return undefined;
  const values = Array.isArray(value) ? value : [value];
  if (values.length === 0) {
    throw new Error(`${context} must not be empty`);
  }
  return values.map((entry, index) =>
    requireNonEmptyString(
      entry,
      Array.isArray(value) ? `${context}[${index}]` : context,
    ),
  );
}

function normalizeOptionalRoadName(value, context) {
  if (value === undefined) return undefined;
  return requireNonEmptyString(value, context);
}

function parseTimestampMs(value, context) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`${context} must be a non-empty ISO date string`);
  }
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) {
    throw new Error(`${context} is not a valid date: "${value}"`);
  }
  return ms;
}

/**
 * Validate and normalize a flood scenarios dataset object.
 *
 * Required per scenario: `id`, `name`, `zones` (array).
 * Required per zone: `id`, `name`, `bbox`, `depth_cm`, `source_type`,
 * `confidence`.
 *
 * @param {any} data
 * @param {string} [source]
 * @returns {any}
 */
export function validateFloodScenarios(data, source = 'flood scenarios') {
  if (!isPlainObject(data)) {
    throw new Error(`${source}: root must be a JSON object`);
  }
  if (!Array.isArray(data.scenarios)) {
    throw new Error(`${source}: "scenarios" must be an array`);
  }
  if (data.scenarios.length === 0) {
    throw new Error(`${source}: "scenarios" must contain at least one scenario`);
  }

  const scenarioIds = new Set();
  const scenarios = data.scenarios.map((rawScenario, scenarioIndex) => {
    const scenarioCtx = `${source}: scenarios[${scenarioIndex}]`;
    if (!isPlainObject(rawScenario)) {
      throw new Error(`${scenarioCtx} must be an object`);
    }
    const scenarioId = requireNonEmptyString(
      rawScenario.id,
      `${scenarioCtx}.id`,
    );
    if (scenarioIds.has(scenarioId)) {
      throw new Error(`${source}: duplicate scenario id "${scenarioId}"`);
    }
    scenarioIds.add(scenarioId);
    const scenarioName = requireNonEmptyString(
      rawScenario.name,
      `${source}: scenario "${scenarioId}".name`,
    );
    if (!Array.isArray(rawScenario.zones)) {
      throw new Error(`${source}: scenario "${scenarioId}".zones must be an array`);
    }

    const zoneIds = new Set();
    const zones = rawScenario.zones.map((rawZone, zoneIndex) => {
      const zoneCtx = `${source}: scenario "${scenarioId}" zones[${zoneIndex}]`;
      if (!isPlainObject(rawZone)) {
        throw new Error(`${zoneCtx} must be an object`);
      }
      const zoneId = requireNonEmptyString(rawZone.id, `${zoneCtx}.id`);
      if (zoneIds.has(zoneId)) {
        throw new Error(
          `${source}: duplicate zone id "${zoneId}" in scenario "${scenarioId}"`,
        );
      }
      zoneIds.add(zoneId);
      const zoneName = requireNonEmptyString(rawZone.name, `${zoneCtx}.name`);
      if (rawZone.bbox === undefined) {
        throw new Error(`${zoneCtx}.bbox is required`);
      }
      const bbox = normalizeBboxArray(rawZone.bbox, `${zoneCtx}.bbox`);
      if (
        typeof rawZone.depth_cm !== 'number' ||
        !Number.isFinite(rawZone.depth_cm) ||
        rawZone.depth_cm < 0
      ) {
        throw new Error(`${zoneCtx}.depth_cm must be a finite number >= 0`);
      }
      const sourceType = requireNonEmptyString(
        rawZone.source_type,
        `${zoneCtx}.source_type`,
      );
      if (
        typeof rawZone.confidence !== 'number' ||
        !Number.isFinite(rawZone.confidence) ||
        rawZone.confidence < 0 ||
        rawZone.confidence > 1
      ) {
        throw new Error(`${zoneCtx}.confidence must be a finite number in [0, 1]`);
      }

      const zone = {
        ...rawZone,
        id: zoneId,
        name: zoneName,
        bbox,
        depth_cm: rawZone.depth_cm,
        source_type: sourceType,
        confidence: rawZone.confidence,
      };
      const wayIds = normalizeOptionalWayIds(
        rawZone.way_ids,
        `${zoneCtx}.way_ids`,
      );
      if (wayIds !== undefined) zone.way_ids = wayIds;
      const edgeIds = normalizeOptionalEdgeIds(
        rawZone.edge_ids,
        `${zoneCtx}.edge_ids`,
      );
      if (edgeIds !== undefined) zone.edge_ids = edgeIds;
      const nameMatch = normalizeOptionalNameMatch(
        rawZone.name_match,
        `${zoneCtx}.name_match`,
      );
      if (nameMatch !== undefined) zone.name_match = nameMatch;
      return zone;
    });

    return {
      ...rawScenario,
      id: scenarioId,
      name: scenarioName,
      zones,
    };
  });

  return { ...data, scenarios };
}

/**
 * Validate and normalize a construction events dataset object.
 *
 * Required per event: `id`, `mode`, `penalty_multiplier`, `valid_from`,
 * `valid_to`, `source_type`, `note`, and at least one target among
 * `way_ids`, `edge_ids`, `bbox`, `name` / `name_match`.
 *
 * @param {any} data
 * @param {string} [source]
 * @returns {any}
 */
export function validateConstructionEvents(data, source = 'construction events') {
  if (!isPlainObject(data)) {
    throw new Error(`${source}: root must be a JSON object`);
  }
  if (!Array.isArray(data.events)) {
    throw new Error(`${source}: "events" must be an array`);
  }

  const eventIds = new Set();
  const events = data.events.map((rawEvent, index) => {
    const context = `${source}: events[${index}]`;
    if (!isPlainObject(rawEvent)) {
      throw new Error(`${context} must be an object`);
    }
    const id = requireNonEmptyString(rawEvent.id, `${context}.id`);
    if (eventIds.has(id)) {
      throw new Error(`${source}: duplicate event id "${id}"`);
    }
    eventIds.add(id);
    const eventCtx = `${source}: event "${id}"`;

    if (!CONSTRUCTION_MODES.has(rawEvent.mode)) {
      throw new Error(`${eventCtx}.mode must be one of: slowdown, closed`);
    }
    if (
      typeof rawEvent.penalty_multiplier !== 'number' ||
      !Number.isFinite(rawEvent.penalty_multiplier) ||
      rawEvent.penalty_multiplier < 1
    ) {
      throw new Error(`${eventCtx}.penalty_multiplier must be a finite number >= 1`);
    }
    const validFromMs = parseTimestampMs(
      rawEvent.valid_from,
      `${eventCtx}.valid_from`,
    );
    const validToMs = parseTimestampMs(
      rawEvent.valid_to,
      `${eventCtx}.valid_to`,
    );
    if (validFromMs > validToMs) {
      throw new Error(`${eventCtx}.valid_from must be <= valid_to`);
    }
    const sourceType = requireNonEmptyString(
      rawEvent.source_type,
      `${eventCtx}.source_type`,
    );
    const note = requireNonEmptyString(rawEvent.note, `${eventCtx}.note`);

    const wayIds = normalizeOptionalWayIds(
      rawEvent.way_ids,
      `${eventCtx}.way_ids`,
    );
    const edgeIds = normalizeOptionalEdgeIds(
      rawEvent.edge_ids,
      `${eventCtx}.edge_ids`,
    );
    let bbox;
    if (rawEvent.bbox !== undefined) {
      bbox = normalizeBboxArray(rawEvent.bbox, `${eventCtx}.bbox`);
    }
    const name = normalizeOptionalRoadName(rawEvent.name, `${eventCtx}.name`);
    const nameMatch = normalizeOptionalNameMatch(
      rawEvent.name_match,
      `${eventCtx}.name_match`,
    );

    if (
      wayIds === undefined &&
      edgeIds === undefined &&
      bbox === undefined &&
      name === undefined &&
      nameMatch === undefined
    ) {
      throw new Error(
        `${eventCtx} must provide at least one target: way_ids, edge_ids, bbox or name`,
      );
    }

    const event = {
      ...rawEvent,
      id,
      mode: rawEvent.mode,
      penalty_multiplier: rawEvent.penalty_multiplier,
      valid_from: rawEvent.valid_from,
      valid_to: rawEvent.valid_to,
      source_type: sourceType,
      note,
    };
    if (wayIds !== undefined) event.way_ids = wayIds;
    if (edgeIds !== undefined) event.edge_ids = edgeIds;
    if (bbox !== undefined) event.bbox = bbox;
    if (name !== undefined) event.name = name;
    if (nameMatch !== undefined) event.name_match = nameMatch;
    return event;
  });

  return { ...data, events };
}

/**
 * @param {string} [filePath]
 * @returns {Promise<any>}
 */
export async function loadFloodScenarios(
  filePath = DEFAULT_FLOOD_SCENARIOS_PATH,
) {
  const raw = await readJson(filePath);
  return validateFloodScenarios(raw, displayPath(filePath));
}

/**
 * @param {string} [filePath]
 * @returns {Promise<any>}
 */
export async function loadConstructionEvents(
  filePath = DEFAULT_CONSTRUCTION_EVENTS_PATH,
) {
  const raw = await readJson(filePath);
  return validateConstructionEvents(raw, displayPath(filePath));
}

/**
 * Load and validate both overlay dataset files.
 *
 * @param {{floodPath?: string, constructionPath?: string}} [options]
 */
export async function loadOverlayDatasets(options = {}) {
  const floodPath = options.floodPath ?? DEFAULT_FLOOD_SCENARIOS_PATH;
  const constructionPath =
    options.constructionPath ?? DEFAULT_CONSTRUCTION_EVENTS_PATH;
  const [floodRaw, constructionRaw] = await Promise.all([
    readJson(floodPath),
    readJson(constructionPath),
  ]);
  return {
    flood: validateFloodScenarios(floodRaw, displayPath(floodPath)),
    construction: validateConstructionEvents(
      constructionRaw,
      displayPath(constructionPath),
    ),
    floodPath,
    constructionPath,
    floodFile: displayPath(floodPath),
    constructionFile: displayPath(constructionPath),
  };
}

function normalizeRoadName(name) {
  return String(name).normalize('NFC').trim().toLowerCase();
}

function edgeKeyOf(edge) {
  if (edge && edge.id !== undefined && edge.id !== null) {
    return String(edge.id);
  }
  if (edge && typeof edge === 'object') {
    return `${edge.from}->${edge.to}:${edge.way_id ?? ''}`;
  }
  return String(edge);
}

function createGraphEdgeIndex(graph) {
  if (!isPlainObject(graph)) {
    throw new Error('graph must be a JSON object');
  }
  if (!Array.isArray(graph.edges)) {
    throw new Error('graph.edges must be an array');
  }
  const nodes = isPlainObject(graph.nodes) ? graph.nodes : {};
  const nodeCoord = (nodeId) => {
    const node = nodes[String(nodeId)];
    if (
      !node ||
      typeof node.lat !== 'number' ||
      !Number.isFinite(node.lat) ||
      typeof node.lon !== 'number' ||
      !Number.isFinite(node.lon)
    ) {
      return null;
    }
    return { lat: node.lat, lon: node.lon };
  };

  const edgeInfos = [];
  const byId = new Map();
  const byWay = new Map();
  const byName = new Map();

  for (const edge of graph.edges) {
    if (!isPlainObject(edge)) continue;
    const key = edgeKeyOf(edge);
    const info = { edge, key, order: edgeInfos.length };
    edgeInfos.push(info);
    if (!byId.has(key)) byId.set(key, info);

    if (edge.way_id !== undefined && edge.way_id !== null) {
      const wayKey = String(edge.way_id);
      if (!byWay.has(wayKey)) byWay.set(wayKey, []);
      byWay.get(wayKey).push(info);
    }
    if (typeof edge.name === 'string' && edge.name.trim().length > 0) {
      const nameKey = normalizeRoadName(edge.name);
      if (!byName.has(nameKey)) byName.set(nameKey, []);
      byName.get(nameKey).push(info);
    }
  }

  return { graph, nodeCoord, edgeInfos, byId, byWay, byName };
}

/**
 * Liang-Barsky segment/AABB intersection test (inclusive corners/edges).
 * x = lon, y = lat.
 */
function segmentIntersectsBbox(lon1, lat1, lon2, lat2, bbox) {
  let t0 = 0;
  let t1 = 1;
  const dx = lon2 - lon1;
  const dy = lat2 - lat1;
  const p = [-dx, dx, -dy, dy];
  const q = [
    lon1 - bbox.minLon,
    bbox.maxLon - lon1,
    lat1 - bbox.minLat,
    bbox.maxLat - lat1,
  ];
  for (let i = 0; i < 4; i++) {
    if (p[i] === 0) {
      if (q[i] < 0) return false;
    } else {
      const r = q[i] / p[i];
      if (p[i] < 0) {
        if (r > t1) return false;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return false;
        if (r < t1) t1 = r;
      }
    }
  }
  return t0 <= t1;
}

function collectRuleNames(rule, layer) {
  const names = [];
  if (layer === 'construction' && typeof rule.name === 'string') {
    names.push(rule.name);
  }
  const nameMatch = rule.name_match;
  if (typeof nameMatch === 'string') {
    names.push(nameMatch);
  } else if (Array.isArray(nameMatch)) {
    for (const value of nameMatch) {
      if (typeof value === 'string') names.push(value);
    }
  }
  if (typeof rule.road_name === 'string') {
    names.push(rule.road_name);
  }
  const unique = new Map();
  for (const name of names) {
    if (name.trim().length === 0) continue;
    const normalized = normalizeRoadName(name);
    if (!unique.has(normalized)) unique.set(normalized, name);
  }
  return [...unique.values()];
}

function sortedMatchedInfos(matched) {
  return [...matched.values()].sort((a, b) => {
    if (a.key < b.key) return -1;
    if (a.key > b.key) return 1;
    return a.order - b.order;
  });
}

function matchRuleToEdges(rule, index, layer) {
  const matched = new Map();
  const explicitVia = new Set();

  if (Array.isArray(rule.edge_ids)) {
    for (const edgeId of rule.edge_ids) {
      const info = index.byId.get(String(edgeId));
      if (info) {
        matched.set(info.key, info);
        explicitVia.add('edge_id');
      }
    }
  }
  if (Array.isArray(rule.way_ids)) {
    for (const wayId of rule.way_ids) {
      const infos = index.byWay.get(String(wayId)) || [];
      for (const info of infos) {
        matched.set(info.key, info);
        explicitVia.add('way_id');
      }
    }
  }

  // Priority: explicit edge_id/way_id first; only fall back to bbox/name when
  // no explicit target matched.
  if (matched.size > 0) {
    return {
      matchedEdges: sortedMatchedInfos(matched),
      matchType: [...explicitVia].sort().join('+'),
    };
  }

  const fallbackVia = new Set();
  if (Array.isArray(rule.bbox)) {
    const bbox = bboxArrayToObject(rule.bbox);
    for (const info of index.edgeInfos) {
      const from = index.nodeCoord(info.edge.from);
      const to = index.nodeCoord(info.edge.to);
      if (!from || !to) continue;
      if (
        segmentIntersectsBbox(from.lon, from.lat, to.lon, to.lat, bbox)
      ) {
        matched.set(info.key, info);
        fallbackVia.add('bbox');
      }
    }
  }

  const names = collectRuleNames(rule, layer);
  if (names.length > 0) {
    for (const name of names) {
      const infos = index.byName.get(normalizeRoadName(name)) || [];
      for (const info of infos) {
        matched.set(info.key, info);
        fallbackVia.add('name');
      }
    }
  }

  if (matched.size > 0) {
    return {
      matchedEdges: sortedMatchedInfos(matched),
      matchType: [...fallbackVia].sort().join('+'),
    };
  }
  return { matchedEdges: [], matchType: null };
}

function parseAtOption(at) {
  if (at === undefined || at === null) return null;
  if (at instanceof Date) {
    const ms = at.getTime();
    if (!Number.isFinite(ms)) {
      throw new Error('Invalid at Date value');
    }
    return ms;
  }
  if (typeof at === 'number') {
    if (!Number.isFinite(at)) {
      throw new Error('Invalid at numeric timestamp');
    }
    return at;
  }
  if (typeof at === 'string') {
    const ms = Date.parse(at);
    if (!Number.isFinite(ms)) {
      throw new Error(`Invalid at timestamp: "${at}"`);
    }
    return ms;
  }
  throw new Error('at must be a Date, finite number (ms) or ISO date string');
}

/**
 * Modifier layers matched onto graph edges.
 *
 * Exposes deterministic per-edge modifiers and adapters compatible with
 * `defaultEdgeCost` / `EdgeCostFn`.
 */
export class ModifierLayers {
  constructor({
    floodScenarios = [],
    constructionEvents = [],
    floodScenarioLayers = new Map(),
    edgeConstructionEvents = new Map(),
    coverage = null,
    sources = {},
  } = {}) {
    this.schemaVersion = OVERLAY_SCHEMA_VERSION;
    this.floodScenarios = floodScenarios;
    this.constructionEvents = constructionEvents;
    this.floodScenarioLayers = floodScenarioLayers;
    this.edgeConstructionEvents = edgeConstructionEvents;
    this.coverage = coverage;
    this.sources = sources;
  }

  get scenarioIds() {
    return [...this.floodScenarioLayers.keys()];
  }

  get defaultScenarioId() {
    if (this.floodScenarioLayers.has('dry_baseline')) {
      return 'dry_baseline';
    }
    const first = this.floodScenarioLayers.keys().next();
    return first.done ? null : first.value;
  }

  hasScenario(scenarioId) {
    return this.floodScenarioLayers.has(scenarioId);
  }

  assertScenario(scenarioId) {
    if (!this.floodScenarioLayers.has(scenarioId)) {
      throw new Error(
        `Unknown flood scenario "${String(scenarioId)}". Available: ${this.scenarioIds.join(', ')}`,
      );
    }
    return scenarioId;
  }

  /**
   * @param {any} edge
   * @param {{at?: string|number|Date|null}} [options]
   */
  getActiveConstructionEvents(edge, options = {}) {
    const key = edgeKeyOf(edge);
    const events = this.edgeConstructionEvents.get(key) || [];
    const atMs = parseAtOption(options.at);
    if (atMs === null) return [...events];
    return events.filter(
      (event) => event.valid_from_ms <= atMs && atMs <= event.valid_to_ms,
    );
  }

  /**
   * Resolve all flood + construction modifiers for an edge.
   *
   * @param {any} edge
   * @param {{scenarioId?: string, at?: string|number|Date|null}} [options]
   */
  getEdgeModifiers(edge, options = {}) {
    const scenarioId =
      options.scenarioId === undefined
        ? this.defaultScenarioId
        : options.scenarioId;
    if (scenarioId === null || !this.floodScenarioLayers.has(scenarioId)) {
      throw new Error(
        `Unknown flood scenario "${String(scenarioId)}". Available: ${this.scenarioIds.join(', ')}`,
      );
    }
    if (!edge || typeof edge !== 'object') {
      throw new Error('edge must be an object');
    }
    const key = edgeKeyOf(edge);
    const floodMap = this.floodScenarioLayers.get(scenarioId);
    const flood = floodMap.get(key) || { depthCm: 0, zoneIds: [] };
    const activeEvents = this.getActiveConstructionEvents(edge, options);

    let constructionClosed = false;
    let constructionMode = null;
    let constructionPenalty = 1;
    const eventIds = new Set();
    for (const event of activeEvents) {
      eventIds.add(event.event_id);
      if (event.mode === 'closed') {
        constructionClosed = true;
        constructionMode = 'closed';
      } else if (
        event.mode === 'slowdown' &&
        constructionMode !== 'closed'
      ) {
        constructionMode = 'slowdown';
      }
      if (event.penalty_multiplier > constructionPenalty) {
        constructionPenalty = event.penalty_multiplier;
      }
    }

    return {
      edge_key: key,
      scenarioId,
      floodDepthCm: flood.depthCm,
      floodZoneIds: [...flood.zoneIds],
      constructionMode,
      constructionPenalty,
      constructionClosed,
      constructionEventIds: [...eventIds].sort(),
    };
  }

  /**
   * Decorate an edge (non-mutating) so existing `defaultEdgeCost` / `EdgeCostFn`
   * can consume it directly: flood sets `flood_depth_cm`, slowdown marks
   * `is_construction` with `construction_penalty_multiplier`, closed sets
   * `construction_closed`.
   *
   * @param {any} edge
   * @param {any} modifiers
   */
  applyEdgeModifiers(edge, modifiers) {
    if (!edge || typeof edge !== 'object') return edge;
    const decorated = { ...edge };

    const existingDepthCandidates = [
      edge.flood_depth_cm,
      edge.floodDepthCm,
    ];
    let existingDepth = 0;
    for (const value of existingDepthCandidates) {
      if (
        typeof value === 'number' &&
        Number.isFinite(value) &&
        value > existingDepth
      ) {
        existingDepth = value;
      }
    }
    const overlayDepth =
      typeof modifiers.floodDepthCm === 'number' &&
      Number.isFinite(modifiers.floodDepthCm) &&
      modifiers.floodDepthCm > 0
        ? modifiers.floodDepthCm
        : 0;
    const effectiveDepth = Math.max(existingDepth, overlayDepth);
    if (effectiveDepth > 0 || modifiers.floodDepthCm !== undefined) {
      decorated.flood_depth_cm = effectiveDepth;
    }

    if (modifiers.constructionClosed) {
      decorated.is_construction = true;
      decorated.construction_closed = true;
    } else if (modifiers.constructionMode === 'slowdown') {
      const basePenalty = edge.is_construction
        ? typeof edge.construction_penalty_multiplier === 'number' &&
          Number.isFinite(edge.construction_penalty_multiplier)
          ? edge.construction_penalty_multiplier
          : DEFAULT_CONSTRUCTION_PENALTY
        : 1;
      decorated.is_construction = true;
      decorated.construction_penalty_multiplier =
        basePenalty * modifiers.constructionPenalty;
    }
    return decorated;
  }

  /**
   * Return a new edge with overlay modifiers applied for a scenario/time.
   *
   * @param {any} edge
   * @param {{scenarioId?: string, at?: string|number|Date|null}} [options]
   */
  applyToEdge(edge, options = {}) {
    if (!edge || typeof edge !== 'object') return edge;
    return this.applyEdgeModifiers(edge, this.getEdgeModifiers(edge, options));
  }

  /**
   * Conditions usable with `defaultEdgeCost` (combined with `applyToEdge`
   * for construction slowdown/closed semantics).
   *
   * @param {any} edge
   * @param {{scenarioId?: string, at?: string|number|Date|null}} [options]
   */
  conditionsForEdge(edge, options = {}) {
    const modifiers = this.getEdgeModifiers(edge, options);
    const decorated = this.applyEdgeModifiers(edge, modifiers);
    const constructionPenalty =
      typeof decorated.construction_penalty_multiplier === 'number'
        ? decorated.construction_penalty_multiplier
        : decorated.is_construction
          ? DEFAULT_CONSTRUCTION_PENALTY
          : 1;
    return {
      floodDepthCm: modifiers.floodDepthCm,
      constructionPenalty,
      closed: Boolean(modifiers.constructionClosed),
    };
  }

  /**
   * Create an edge cost function for one flood scenario (fixed by default,
   * overridable per call with `{ scenarioId, at, ... }`).
   *
   * @param {any} [options]
   */
  createCostFn(options = {}) {
    return createOverlayCostFn(this, options);
  }
}

/**
 * Compute overlay-aware edge cost using the existing `defaultEdgeCost` rules.
 *
 * @param {ModifierLayers} layers
 * @param {any} edge
 * @param {{
 *   scenarioId?: string,
 *   at?: string|number|Date|null,
 *   profile?: string,
 *   shade?: number,
 *   floodDepthCm?: number,
 *   constructionPenalty?: number,
 * }} [options]
 * @returns {number}
 */
export function overlayEdgeCost(layers, edge, options = {}) {
  if (!edge || typeof edge !== 'object') return Infinity;
  const { scenarioId, at, profile = 'motorbike', ...baseOptions } = options;
  const modifiers = layers.getEdgeModifiers(edge, { scenarioId, at });
  if (modifiers.constructionClosed) return Infinity;
  const decorated = layers.applyEdgeModifiers(edge, modifiers);
  const conditions = {};
  if (baseOptions.shade !== undefined) conditions.shade = baseOptions.shade;
  if (baseOptions.floodDepthCm !== undefined) {
    conditions.floodDepthCm = baseOptions.floodDepthCm;
  }
  if (baseOptions.constructionPenalty !== undefined) {
    conditions.constructionPenalty = baseOptions.constructionPenalty;
  }
  return defaultEdgeCost(decorated, profile, conditions);
}

/**
 * Create an overlay-aware cost function compatible with `EdgeCostFn` usage:
 * `costFn(edge)` / `costFn(edge, { scenarioId, at, ... })`.
 *
 * @param {ModifierLayers} layers
 * @param {{
 *   scenarioId?: string,
 *   at?: string|number|Date|null,
 *   profile?: string,
 *   shade?: number,
 *   floodDepthCm?: number,
 *   constructionPenalty?: number,
 * }} [options]
 */
export function createOverlayCostFn(layers, options = {}) {
  if (!(layers instanceof ModifierLayers)) {
    throw new Error('createOverlayCostFn expects a ModifierLayers instance');
  }
  const scenarioId =
    options.scenarioId === undefined
      ? layers.defaultScenarioId
      : options.scenarioId;
  if (scenarioId === null || !layers.hasScenario(scenarioId)) {
    throw new Error(
      `Unknown flood scenario "${String(scenarioId)}". Available: ${layers.scenarioIds.join(', ')}`,
    );
  }
  const at = options.at;
  const profile = options.profile ?? 'motorbike';
  // Validate profile early via EdgeCostFn.
  const baseCostFn = EdgeCostFn({
    profile,
    ...(options.shade !== undefined ? { shade: options.shade } : {}),
    ...(options.floodDepthCm !== undefined
      ? { floodDepthCm: options.floodDepthCm }
      : {}),
    ...(options.constructionPenalty !== undefined
      ? { constructionPenalty: options.constructionPenalty }
      : {}),
  });

  const fn = (edge, override = {}) => {
    if (!edge || typeof edge !== 'object') return Infinity;
    const overrideOptions = isPlainObject(override) ? override : {};
    const effectiveScenarioId =
      overrideOptions.scenarioId === undefined
        ? scenarioId
        : overrideOptions.scenarioId;
    const effectiveAt =
      overrideOptions.at === undefined ? at : overrideOptions.at;
    const modifiers = layers.getEdgeModifiers(edge, {
      scenarioId: effectiveScenarioId,
      at: effectiveAt,
    });
    if (modifiers.constructionClosed) return Infinity;
    const decorated = layers.applyEdgeModifiers(edge, modifiers);
    const overrideConditions = {};
    if (overrideOptions.shade !== undefined) {
      overrideConditions.shade = overrideOptions.shade;
    }
    if (overrideOptions.floodDepthCm !== undefined) {
      overrideConditions.floodDepthCm = overrideOptions.floodDepthCm;
    }
    if (overrideOptions.constructionPenalty !== undefined) {
      overrideConditions.constructionPenalty =
        overrideOptions.constructionPenalty;
    }
    return baseCostFn(decorated, overrideConditions);
  };

  fn.profile = baseCostFn.profile;
  fn.scenarioId = scenarioId;
  fn.at = at;
  fn.options = Object.freeze({
    profile: baseCostFn.profile,
    scenarioId,
    ...(at !== undefined ? { at } : {}),
    ...(options.shade !== undefined ? { shade: options.shade } : {}),
    ...(options.floodDepthCm !== undefined
      ? { floodDepthCm: options.floodDepthCm }
      : {}),
    ...(options.constructionPenalty !== undefined
      ? { constructionPenalty: options.constructionPenalty }
      : {}),
  });
  fn.modifiers = layers;
  fn.cost = fn;
  fn.compute = fn;
  fn.applyToEdge = (edge, override = {}) =>
    layers.applyToEdge(edge, {
      scenarioId:
        override.scenarioId === undefined
          ? scenarioId
          : override.scenarioId,
      at: override.at === undefined ? at : override.at,
    });
  return fn;
}

/**
 * Match validated overlay datasets deterministically into graph edges.
 *
 * @param {any} graph
 * @param {{flood: any, construction: any, floodFile?: string, constructionFile?: string}} datasets
 * @param {{graphFile?: string|null}} [options]
 * @returns {{layers: ModifierLayers, coverage: any}}
 */
export function matchOverlays(graph, datasets, options = {}) {
  if (!isPlainObject(datasets)) {
    throw new Error('datasets must be an object with flood and construction');
  }
  const floodData = validateFloodScenarios(
    datasets.flood ?? datasets.floodScenarios,
    datasets.floodFile || 'flood scenarios',
  );
  const constructionData = validateConstructionEvents(
    datasets.construction ?? datasets.constructionEvents,
    datasets.constructionFile || 'construction events',
  );
  const index = createGraphEdgeIndex(graph);

  const floodScenarioLayers = new Map();
  const scenarioCoverages = [];
  const unmatched = [];
  let floodTotalRules = 0;
  let floodMatchedRules = 0;
  let floodUnmatchedRules = 0;

  for (const scenario of floodData.scenarios) {
    const edgeMap = new Map();
    const ruleCoverages = [];
    let matchedRules = 0;

    for (const zone of scenario.zones) {
      floodTotalRules++;
      const result = matchRuleToEdges(zone, index, 'flood');
      const matched = result.matchedEdges.length > 0;
      if (matched) {
        matchedRules++;
        floodMatchedRules++;
      } else {
        floodUnmatchedRules++;
        unmatched.push({
          layer: 'flood',
          scenario_id: scenario.id,
          rule_id: zone.id,
          reason: 'no_matching_edges',
        });
      }

      for (const info of result.matchedEdges) {
        const existing = edgeMap.get(info.key);
        if (!existing) {
          edgeMap.set(info.key, {
            depthCm: zone.depth_cm,
            zoneIds: new Set([zone.id]),
          });
        } else {
          if (zone.depth_cm > existing.depthCm) {
            existing.depthCm = zone.depth_cm;
          }
          existing.zoneIds.add(zone.id);
        }
      }

      ruleCoverages.push({
        rule_id: zone.id,
        name: zone.name,
        bbox: [...zone.bbox],
        depth_cm: zone.depth_cm,
        match_type: result.matchType,
        matched,
        matched_edge_count: result.matchedEdges.length,
        sample_edge_ids: result.matchedEdges
          .slice(0, MAX_SAMPLE_EDGE_IDS)
          .map((info) => info.key),
        ...(matched ? {} : { reason: 'no_matching_edges' }),
      });
    }

    let maxDepthCm = 0;
    const layerMap = new Map();
    for (const [key, entry] of edgeMap.entries()) {
      if (entry.depthCm > maxDepthCm) maxDepthCm = entry.depthCm;
      layerMap.set(key, {
        depthCm: entry.depthCm,
        zoneIds: [...entry.zoneIds].sort(),
      });
    }
    floodScenarioLayers.set(scenario.id, layerMap);

    scenarioCoverages.push({
      scenario_id: scenario.id,
      name: scenario.name,
      total_rules: scenario.zones.length,
      matched_rules: matchedRules,
      unmatched_rules: scenario.zones.length - matchedRules,
      matched_edges: edgeMap.size,
      max_depth_cm: maxDepthCm,
      rules: ruleCoverages,
    });
  }

  const edgeConstructionEvents = new Map();
  const constructionRuleCoverages = [];
  let constructionMatchedRules = 0;
  let constructionUnmatchedRules = 0;

  for (const event of constructionData.events) {
    const result = matchRuleToEdges(event, index, 'construction');
    const matched = result.matchedEdges.length > 0;
    if (matched) {
      constructionMatchedRules++;
    } else {
      constructionUnmatchedRules++;
      unmatched.push({
        layer: 'construction',
        rule_id: event.id,
        reason: 'no_matching_edges',
      });
    }

    for (const info of result.matchedEdges) {
      if (!edgeConstructionEvents.has(info.key)) {
        edgeConstructionEvents.set(info.key, []);
      }
      edgeConstructionEvents.get(info.key).push({
        event_id: event.id,
        mode: event.mode,
        penalty_multiplier: event.penalty_multiplier,
        valid_from_ms: Date.parse(event.valid_from),
        valid_to_ms: Date.parse(event.valid_to),
        source_type: event.source_type,
        note: event.note,
      });
    }

    constructionRuleCoverages.push({
      rule_id: event.id,
      mode: event.mode,
      penalty_multiplier: event.penalty_multiplier,
      valid_from: event.valid_from,
      valid_to: event.valid_to,
      ...(event.way_ids !== undefined ? { way_ids: [...event.way_ids] } : {}),
      ...(event.edge_ids !== undefined ? { edge_ids: [...event.edge_ids] } : {}),
      ...(event.bbox !== undefined ? { bbox: [...event.bbox] } : {}),
      ...(event.name !== undefined ? { name: event.name } : {}),
      ...(event.name_match !== undefined
        ? { name_match: Array.isArray(event.name_match) ? [...event.name_match] : event.name_match }
        : {}),
      match_type: result.matchType,
      matched,
      matched_edge_count: result.matchedEdges.length,
      sample_edge_ids: result.matchedEdges
        .slice(0, MAX_SAMPLE_EDGE_IDS)
        .map((info) => info.key),
      ...(matched ? {} : { reason: 'no_matching_edges' }),
    });
  }

  for (const events of edgeConstructionEvents.values()) {
    events.sort((a, b) => {
      if (a.event_id < b.event_id) return -1;
      if (a.event_id > b.event_id) return 1;
      return 0;
    });
  }

  const totalRules = floodTotalRules + constructionData.events.length;
  const matchedRules = floodMatchedRules + constructionMatchedRules;
  const unmatchedRules = floodUnmatchedRules + constructionUnmatchedRules;

  const coverage = {
    schemaVersion: OVERLAY_SCHEMA_VERSION,
    graphFile:
      options.graphFile !== undefined
        ? options.graphFile
        : datasets.graphFile !== undefined
          ? datasets.graphFile
          : null,
    floodFile: datasets.floodFile ?? null,
    constructionFile: datasets.constructionFile ?? null,
    total_rules: totalRules,
    matched_rules: matchedRules,
    unmatched_rules: unmatchedRules,
    flood: {
      total_rules: floodTotalRules,
      matched_rules: floodMatchedRules,
      unmatched_rules: floodUnmatchedRules,
      scenarios: scenarioCoverages,
    },
    construction: {
      total_rules: constructionData.events.length,
      matched_rules: constructionMatchedRules,
      unmatched_rules: constructionUnmatchedRules,
      matched_edges: edgeConstructionEvents.size,
      rules: constructionRuleCoverages,
    },
    unmatched,
  };

  const layers = new ModifierLayers({
    floodScenarios: floodData.scenarios,
    constructionEvents: constructionData.events,
    floodScenarioLayers,
    edgeConstructionEvents,
    coverage,
    sources: {
      graphFile: coverage.graphFile,
      floodFile: coverage.floodFile,
      constructionFile: coverage.constructionFile,
    },
  });

  return { layers, coverage };
}

/**
 * Write `overlay_coverage.json` atomically and safely (never under data/raw).
 *
 * @param {any} coverage
 * @param {string} [outPath]
 */
export async function writeOverlayCoverage(
  coverage,
  outPath = path.join(DEFAULT_OSM_DIR, DEFAULT_OVERLAY_COVERAGE_FILENAME),
) {
  assertSafeOutputPath(outPath);
  await writeJsonAtomic(outPath, coverage, { space: 2 });
  return outPath;
}

/**
 * CLI options for overlays.js.
 *
 * @param {string[]} argv
 */
export function parseOverlayArgs(argv) {
  const options = {
    graph: path.join(DEFAULT_OSM_DIR, DEFAULT_GRAPH_FILENAME),
    flood: DEFAULT_FLOOD_SCENARIOS_PATH,
    construction: DEFAULT_CONSTRUCTION_EVENTS_PATH,
    out: path.join(DEFAULT_OSM_DIR, DEFAULT_OVERLAY_COVERAGE_FILENAME),
    help: false,
  };
  const resolvePath = (value) =>
    path.isAbsolute(value)
      ? path.normalize(value)
      : path.resolve(process.cwd(), value);

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--graph') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --graph');
      options.graph = resolvePath(argv[++i]);
    } else if (arg === '--flood') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --flood');
      options.flood = resolvePath(argv[++i]);
    } else if (arg === '--construction') {
      if (i + 1 >= argv.length) {
        throw new Error('Missing value for --construction');
      }
      options.construction = resolvePath(argv[++i]);
    } else if (arg === '--out') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --out');
      options.out = resolvePath(argv[++i]);
    } else if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return options;
}

export function usage() {
  return [
    'Usage: node src/overlays.js [options]',
    '',
    'Load experimental flood/construction datasets, match them deterministically',
    'into cantho_graph.json edges and write overlay_coverage.json.',
    '',
    'Options:',
    '  --graph <path>          Graph JSON. Default: data/osm/cantho_graph.json',
    '  --flood <path>          Flood scenarios JSON. Default: data/flood/cantho_flood_scenarios.json',
    '  --construction <path>   Construction events JSON. Default: data/construction/cantho_construction_events.json',
    '  --out <path>            Coverage JSON. Default: data/osm/overlay_coverage.json',
    '  --help, -h              Show this help',
  ].join('\n');
}

/**
 * CLI entry point.
 *
 * @param {string[]} [argv]
 */
export async function main(argv = process.argv.slice(2)) {
  const options = parseOverlayArgs(argv);
  if (options.help) {
    console.log(usage());
    return;
  }
  assertSafeOutputPath(options.out);
  const graph = await readJson(options.graph);
  const datasets = await loadOverlayDatasets({
    floodPath: options.flood,
    constructionPath: options.construction,
  });
  const { coverage } = matchOverlays(graph, datasets, {
    graphFile: displayPath(options.graph),
  });
  await writeOverlayCoverage(coverage, options.out);

  logInfo(`wrote ${displayPath(options.out)}`);
  logInfo(
    `coverage: total_rules=${coverage.total_rules} matched_rules=${coverage.matched_rules} ` +
      `unmatched_rules=${coverage.unmatched_rules} ` +
      `flood_scenarios=${coverage.flood.scenarios.length} ` +
      `flood_matched_edges=${coverage.flood.scenarios
        .map((scenario) => `${scenario.scenario_id}:${scenario.matched_edges}`)
        .join(',')} ` +
      `construction_matched_edges=${coverage.construction.matched_edges}`,
  );
}

function isMainModule() {
  const entry = process.argv[1];
  if (!entry) return false;
  const current = fileURLToPath(import.meta.url);
  return path.resolve(entry).toLowerCase() === current.toLowerCase();
}

if (isMainModule()) {
  main().catch((error) => {
    console.error(
      `[graph-builder] ERROR: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
  });
}
