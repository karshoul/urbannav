/**
 * Load all routing data exactly once into memory and prepare read-only
 * overlay payloads for the REST API.
 *
 * This module never writes to disk (in particular never into data/raw/).
 */

import path from 'node:path';

import { REPO_ROOT } from '../../../scripts/graph-builder/src/constants.js';
import { readJson } from '../../../scripts/graph-builder/src/io.js';
import {
  ModifierLayers,
  matchOverlays,
  validateConstructionEvents,
  validateFloodScenarios,
} from '../../../scripts/graph-builder/src/overlays.js';
import { buildRouter } from '../../../scripts/graph-builder/src/routing.js';

export const GRAPH_PATH = path.join(
  REPO_ROOT,
  'data',
  'osm',
  'cantho_graph.json',
);
export const FLOOD_PATH = path.join(
  REPO_ROOT,
  'data',
  'flood',
  'cantho_flood_scenarios.json',
);
export const CONSTRUCTION_PATH = path.join(
  REPO_ROOT,
  'data',
  'construction',
  'cantho_construction_events.json',
);

function unionBboxes(bboxes) {
  let minLon = Infinity;
  let minLat = Infinity;
  let maxLon = -Infinity;
  let maxLat = -Infinity;
  let found = false;
  for (const bbox of bboxes) {
    if (!Array.isArray(bbox) || bbox.length !== 4) continue;
    const [west, south, east, north] = bbox;
    if (
      !Number.isFinite(west) ||
      !Number.isFinite(south) ||
      !Number.isFinite(east) ||
      !Number.isFinite(north)
    ) {
      continue;
    }
    found = true;
    if (west < minLon) minLon = west;
    if (south < minLat) minLat = south;
    if (east > maxLon) maxLon = east;
    if (north > maxLat) maxLat = north;
  }
  return found ? [minLon, minLat, maxLon, maxLat] : null;
}

function buildOverlayPayloads(graph, flood, construction, layers, coverage) {
  const edgeById = new Map();
  for (const edge of graph.edges) {
    if (edge && edge.id !== undefined && edge.id !== null) {
      edgeById.set(String(edge.id), edge);
    }
  }

  const nodes = graph.nodes && typeof graph.nodes === 'object' ? graph.nodes : {};

  const matchedKeysByEvent = new Map();
  for (const [edgeKey, events] of layers.edgeConstructionEvents.entries()) {
    for (const event of events) {
      if (!matchedKeysByEvent.has(event.event_id)) {
        matchedKeysByEvent.set(event.event_id, []);
      }
      matchedKeysByEvent.get(event.event_id).push(edgeKey);
    }
  }

  const computeMatchedBbox = (edgeKeys) => {
    let minLon = Infinity;
    let minLat = Infinity;
    let maxLon = -Infinity;
    let maxLat = -Infinity;
    let found = false;
    for (const key of edgeKeys) {
      const edge = edgeById.get(String(key));
      if (!edge) continue;
      for (const nodeId of [edge.from, edge.to]) {
        const node = nodes[String(nodeId)];
        if (
          !node ||
          typeof node.lat !== 'number' ||
          !Number.isFinite(node.lat) ||
          typeof node.lon !== 'number' ||
          !Number.isFinite(node.lon)
        ) {
          continue;
        }
        found = true;
        if (node.lon < minLon) minLon = node.lon;
        if (node.lat < minLat) minLat = node.lat;
        if (node.lon > maxLon) maxLon = node.lon;
        if (node.lat > maxLat) maxLat = node.lat;
      }
    }
    return found ? [minLon, minLat, maxLon, maxLat] : null;
  };

  const scenarioCoverageById = new Map(
    coverage.flood.scenarios.map((scenario) => [scenario.scenario_id, scenario]),
  );
  const zoneCoverageByKey = new Map();
  for (const scenarioCoverage of coverage.flood.scenarios) {
    for (const rule of scenarioCoverage.rules) {
      zoneCoverageByKey.set(
        `${scenarioCoverage.scenario_id}:${rule.rule_id}`,
        rule,
      );
    }
  }

  const { scenarios: rawScenarios, ...floodMeta } = flood;
  const scenarios = rawScenarios.map((scenario) => {
    const scenarioCoverage = scenarioCoverageById.get(scenario.id);
    const zones = scenario.zones.map((zone) => {
      const ruleCoverage = zoneCoverageByKey.get(
        `${scenario.id}:${zone.id}`,
      );
      return {
        ...zone,
        bbox: [...zone.bbox],
        matched: ruleCoverage ? ruleCoverage.matched : false,
        match_type: ruleCoverage ? ruleCoverage.match_type : null,
        matched_edge_count: ruleCoverage
          ? ruleCoverage.matched_edge_count
          : 0,
      };
    });
    return {
      ...scenario,
      bbox: unionBboxes(zones.map((zone) => zone.bbox)),
      zoneCount: zones.length,
      matched_rules: scenarioCoverage
        ? scenarioCoverage.matched_rules
        : 0,
      matched_edges: scenarioCoverage ? scenarioCoverage.matched_edges : 0,
      max_depth_cm: scenarioCoverage ? scenarioCoverage.max_depth_cm : 0,
      zones,
    };
  });

  const floodPayload = {
    ...floodMeta,
    scenarios,
  };

  const { events: rawEvents, ...constructionMeta } = construction;
  const constructionCoverageByRuleId = new Map(
    coverage.construction.rules.map((rule) => [rule.rule_id, rule]),
  );
  const events = rawEvents.map((event) => {
    const matchedKeys = matchedKeysByEvent.get(event.id) || [];
    const matchedBbox = computeMatchedBbox(matchedKeys);
    const ruleCoverage = constructionCoverageByRuleId.get(event.id);
    return {
      ...event,
      ...(event.bbox !== undefined ? { declared_bbox: [...event.bbox] } : {}),
      bbox: event.bbox !== undefined ? [...event.bbox] : matchedBbox,
      matched_bbox: matchedBbox,
      matched: ruleCoverage ? ruleCoverage.matched : matchedKeys.length > 0,
      match_type: ruleCoverage ? ruleCoverage.match_type : null,
      matched_edge_count: matchedKeys.length,
    };
  });

  const constructionPayload = {
    ...constructionMeta,
    events,
  };

  const coverageSummary = {
    total_rules: coverage.total_rules,
    matched_rules: coverage.matched_rules,
    unmatched_rules: coverage.unmatched_rules,
    flood: coverage.flood.scenarios.map((scenario) => ({
      scenario_id: scenario.scenario_id,
      name: scenario.name,
      total_rules: scenario.total_rules,
      matched_rules: scenario.matched_rules,
      matched_edges: scenario.matched_edges,
      max_depth_cm: scenario.max_depth_cm,
    })),
    construction: {
      total_rules: coverage.construction.total_rules,
      matched_rules: coverage.construction.matched_rules,
      unmatched_rules: coverage.construction.unmatched_rules,
      matched_edges: coverage.construction.matched_edges,
    },
  };

  return {
    graph: {
      schemaVersion: graph.meta?.schemaVersion ?? null,
      bbox: graph.meta?.bbox ?? null,
      generatedAt: graph.meta?.generatedAt ?? null,
    },
    flood: floodPayload,
    construction: constructionPayload,
    scenarios,
    events,
    coverageSummary,
  };
}

/**
 * Load graph, flood scenarios and construction events once, match overlays and
 * build the in-memory CSR router.
 *
 * @param {{graphPath?: string, floodPath?: string, constructionPath?: string}} [options]
 */
export async function loadRuntime(options = {}) {
  const graphPath = options.graphPath ?? GRAPH_PATH;
  const floodPath = options.floodPath ?? FLOOD_PATH;
  const constructionPath = options.constructionPath ?? CONSTRUCTION_PATH;

  const [graph, rawFlood, rawConstruction] = await Promise.all([
    readJson(graphPath),
    readJson(floodPath),
    readJson(constructionPath),
  ]);

  const flood = validateFloodScenarios(rawFlood, floodPath);
  const construction = validateConstructionEvents(rawConstruction, constructionPath);

  const { layers, coverage } = matchOverlays(
    graph,
    {
      flood,
      construction,
      floodFile: floodPath,
      constructionFile: constructionPath,
    },
    { graphFile: graphPath },
  );

  // Same flood layers but ignoring supplementary construction events. Used when
  // the client explicitly sets avoidConstruction=false.
  const floodOnlyLayers = new ModifierLayers({
    floodScenarios: layers.floodScenarios,
    constructionEvents: [],
    floodScenarioLayers: layers.floodScenarioLayers,
    edgeConstructionEvents: new Map(),
    coverage: null,
    sources: layers.sources,
  });

  const router = buildRouter(graph, { profile: 'motorbike' });

  const overlays = buildOverlayPayloads(
    graph,
    flood,
    construction,
    layers,
    coverage,
  );

  return {
    graph,
    flood,
    construction,
    layers,
    floodOnlyLayers,
    coverage,
    router,
    overlays,
    scenarioIds: flood.scenarios.map((scenario) => scenario.id),
    paths: { graphPath, floodPath, constructionPath },
    loadedAt: new Date().toISOString(),
  };
}
