/**
 * Stage (b): build the directed road graph from cantho_extract.json.
 *
 * Deterministic outputs:
 *   data/osm/cantho_graph.json
 *   data/osm/graph_stats.json
 *
 * Node ids come from the extract; edges are directed and deduplicated by
 * (from, to), keeping the shortest edge (tie-break: smaller way id, then id).
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_BBOX,
  DEFAULT_GRAPH_FILENAME,
  DEFAULT_GRAPH_STATS_FILENAME,
  DEFAULT_OSM_DIR,
  DEFAULT_EXTRACT_FILENAME,
  EARTH_RADIUS_M,
  HIGHWAY_SET,
  HIGHWAY_SPEED_KMH,
  PROFILES,
  PROFILE_MAX_SPEED_KMH,
  SCHEMA_VERSION,
  roundTo,
} from './constants.js';
import { keepLargestComponent } from './connectivity.js';
import {
  assertSafeOutputPath,
  displayPath,
  formatDurationMs,
  formatMemoryMb,
  getGeneratedAt,
  logInfo,
  readJson,
  writeJsonAtomic,
} from './io.js';

const ONEWAY_FORWARD = new Set(['yes', 'true', '1']);
const ONEWAY_REVERSE = new Set(['-1', 'reverse']);
const ONEWAY_BOTH = new Set(['no', 'false', '0']);

/**
 * Classify OSM oneway/junction tags into a direction and an optional warning
 * marker for unrecognised oneway values.
 *
 * Rules:
 *  - oneway=yes/true/1 -> forward
 *  - oneway=-1/reverse -> reverse
 *  - oneway=no/false/0 -> both
 *  - junction=roundabout with no oneway tag -> forward
 *  - highway=motorway with no oneway tag -> forward
 *  - everything else (including unknown values) -> both; unknown values are
 *    reported through `unknown`.
 *
 * @param {Record<string, string>} [tags]
 * @returns {{direction: 'forward'|'reverse'|'both', unknown: string|null}}
 */
export function classifyOneway(tags = {}) {
  const raw =
    tags && typeof tags.oneway === 'string'
      ? tags.oneway.trim().toLowerCase()
      : '';

  if (ONEWAY_FORWARD.has(raw)) {
    return { direction: 'forward', unknown: null };
  }
  if (ONEWAY_REVERSE.has(raw)) {
    return { direction: 'reverse', unknown: null };
  }
  if (ONEWAY_BOTH.has(raw)) {
    return { direction: 'both', unknown: null };
  }
  if (raw !== '') {
    return { direction: 'both', unknown: raw };
  }

  const junction =
    tags && typeof tags.junction === 'string'
      ? tags.junction.trim().toLowerCase()
      : '';
  if (junction === 'roundabout') {
    return { direction: 'forward', unknown: null };
  }

  const highway =
    tags && typeof tags.highway === 'string'
      ? tags.highway.trim().toLowerCase()
      : '';
  if (highway === 'motorway') {
    return { direction: 'forward', unknown: null };
  }

  return { direction: 'both', unknown: null };
}

/**
 * Convenience wrapper returning only the normalized direction.
 *
 * @param {Record<string, string>} [tags]
 * @returns {'forward'|'reverse'|'both'}
 */
export function normalizeOneway(tags = {}) {
  return classifyOneway(tags).direction;
}

/**
 * Great-circle distance in metres (Haversine).
 *
 * @param {number} lat1
 * @param {number} lon1
 * @param {number} lat2
 * @param {number} lon2
 * @returns {number}
 */
export function haversineM(lat1, lon1, lat2, lon2) {
  const toRad = (degrees) => (degrees * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  const clamped = Math.min(1, Math.max(0, a));
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(clamped));
}

function effectiveHighwayOf(tags) {
  const highway = typeof tags.highway === 'string' ? tags.highway.trim() : '';
  if (highway !== 'construction') {
    return highway;
  }
  const construction =
    typeof tags.construction === 'string' ? tags.construction.trim() : '';
  if (construction && HIGHWAY_SET.has(construction)) {
    return construction;
  }
  return 'construction';
}

function timeSeconds(lengthM, speedKmh) {
  if (typeof speedKmh !== 'number' || speedKmh <= 0) {
    return null;
  }
  return roundTo(lengthM / (speedKmh / 3.6), 3);
}

function compareEdgesForDedup(a, b) {
  if (a.length_m !== b.length_m) return a.length_m - b.length_m;
  if (a.way_id !== b.way_id) return a.way_id - b.way_id;
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  return 0;
}

function compareFinalEdges(a, b) {
  if (a.from !== b.from) return a.from - b.from;
  if (a.to !== b.to) return a.to - b.to;
  if (a.way_id !== b.way_id) return a.way_id - b.way_id;
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  return 0;
}

function buildProfilesMeta() {
  const profiles = {};
  for (const profile of PROFILES) {
    profiles[profile] = { maxSpeedKmh: PROFILE_MAX_SPEED_KMH[profile] };
  }
  return profiles;
}

/**
 * Pure graph construction from an extract object.
 *
 * @param {any} extract
 * @param {{
 *   generatedAt?: string,
 *   statsRef?: string|null,
 *   keepLargestComponent?: boolean,
 * }} [options]
 * @returns {{graph: any, stats: any}}
 */
export function buildGraph(extract, options = {}) {
  if (!extract || typeof extract !== 'object') {
    throw new TypeError('extract must be an object');
  }
  if (
    !extract.nodes ||
    typeof extract.nodes !== 'object' ||
    Array.isArray(extract.nodes)
  ) {
    throw new TypeError('extract.nodes must be an object map of nodeId -> [lat, lon]');
  }
  if (extract.ways !== undefined && !Array.isArray(extract.ways)) {
    throw new TypeError('extract.ways must be an array');
  }

  const nodeLookup = new Map();
  for (const [key, value] of Object.entries(extract.nodes)) {
    const id = Number(key);
    if (!Number.isSafeInteger(id)) continue;
    if (!Array.isArray(value) || value.length < 2) continue;
    const [lat, lon] = value;
    if (
      typeof lat !== 'number' ||
      !Number.isFinite(lat) ||
      typeof lon !== 'number' ||
      !Number.isFinite(lon)
    ) {
      continue;
    }
    nodeLookup.set(id, { lat, lon });
  }

  const rawWays = Array.isArray(extract.ways) ? extract.ways : [];
  const sortedWays = rawWays
    .map((way, originalIndex) => ({ way, originalIndex }))
    .sort((a, b) => {
      const idA = a.way && typeof a.way.id === 'number' ? a.way.id : NaN;
      const idB = b.way && typeof b.way.id === 'number' ? b.way.id : NaN;
      if (Number.isFinite(idA) && Number.isFinite(idB) && idA !== idB) {
        return idA - idB;
      }
      return a.originalIndex - b.originalIndex;
    })
    .map((entry) => entry.way);

  const drops = {
    invalidHighwayWays: 0,
    invalidWays: 0,
    selfLoops: 0,
    zeroLength: 0,
    missingNodeSegments: 0,
    duplicateEdges: 0,
    unreferencedNodes: 0,
  };
  const bestEdges = new Map();
  let acceptedWays = 0;
  let unknownOnewayTags = 0;

  for (const way of sortedWays) {
    if (!way || typeof way !== 'object' || !Number.isSafeInteger(way.id)) {
      drops.invalidWays++;
      continue;
    }
    const tags = way.tags && typeof way.tags === 'object' ? way.tags : {};
    const highway =
      typeof tags.highway === 'string' ? tags.highway.trim() : '';
    if (!HIGHWAY_SET.has(highway)) {
      drops.invalidHighwayWays++;
      continue;
    }
    const refs = Array.isArray(way.refs) ? way.refs : [];
    if (refs.length < 2) {
      drops.invalidWays++;
      continue;
    }

    acceptedWays++;
    const isConstruction = highway === 'construction';
    const effectiveHighway = effectiveHighwayOf(tags);
    const speedKmh = HIGHWAY_SPEED_KMH[effectiveHighway];
    const onewayInfo = classifyOneway({ ...tags, highway });
    if (onewayInfo.unknown !== null) {
      unknownOnewayTags++;
    }
    const direction = onewayInfo.direction;
    const name =
      typeof tags.name === 'string' ? tags.name.normalize('NFC') : null;
    const isOneway = direction !== 'both';

    for (let i = 0; i < refs.length - 1; i++) {
      const a = refs[i];
      const b = refs[i + 1];

      if (a === b) {
        drops.selfLoops++;
        continue;
      }
      if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b)) {
        drops.missingNodeSegments++;
        continue;
      }
      const coordA = nodeLookup.get(a);
      const coordB = nodeLookup.get(b);
      if (!coordA || !coordB) {
        drops.missingNodeSegments++;
        continue;
      }

      const rawLength = haversineM(
        coordA.lat,
        coordA.lon,
        coordB.lat,
        coordB.lon,
      );
      const lengthM = roundTo(rawLength, 3);
      if (!(lengthM > 0)) {
        drops.zeroLength++;
        continue;
      }

      const baseTimeS = {};
      for (const profile of PROFILES) {
        baseTimeS[profile] = timeSeconds(lengthM, speedKmh[profile]);
      }

      const addDirected = (from, to, suffix) => {
        const edge = {
          id: `e:${way.id}:${i}:${suffix}`,
          way_id: way.id,
          from,
          to,
          length_m: lengthM,
          base_speed_kmh: speedKmh,
          base_time_s: baseTimeS,
          highway,
          name,
          oneway: isOneway,
          is_construction: isConstruction,
        };

        const key = `${from}->${to}`;
        const existing = bestEdges.get(key);
        if (!existing) {
          bestEdges.set(key, edge);
          return;
        }
        drops.duplicateEdges++;
        if (compareEdgesForDedup(edge, existing) < 0) {
          bestEdges.set(key, edge);
        }
      };

      if (direction === 'forward') {
        addDirected(a, b, 'f');
      } else if (direction === 'reverse') {
        addDirected(b, a, 'r');
      } else {
        addDirected(a, b, 'f');
        addDirected(b, a, 'r');
      }
    }
  }

  const edges = [...bestEdges.values()].sort(compareFinalEdges);

  const usedNodeIds = new Set();
  for (const edge of edges) {
    usedNodeIds.add(edge.from);
    usedNodeIds.add(edge.to);
  }
  const sortedUsedNodeIds = [...usedNodeIds].sort((a, b) => a - b);
  drops.unreferencedNodes = nodeLookup.size - sortedUsedNodeIds.length;

  const nodes = {};
  for (const id of sortedUsedNodeIds) {
    const coord = nodeLookup.get(id);
    nodes[id] = { id, lat: coord.lat, lon: coord.lon };
  }

  const bboxSource =
    extract.meta && extract.meta.bbox ? extract.meta.bbox : DEFAULT_BBOX;
  const meta = {
    schemaVersion: SCHEMA_VERSION,
    bbox: {
      minLon: bboxSource.minLon,
      minLat: bboxSource.minLat,
      maxLon: bboxSource.maxLon,
      maxLat: bboxSource.maxLat,
    },
    sourceFile:
      extract.meta && typeof extract.meta.sourceFile === 'string'
        ? extract.meta.sourceFile
        : null,
    generatedAt: options.generatedAt || getGeneratedAt(),
    profiles: buildProfilesMeta(),
  };
  if (options.statsRef) {
    meta.statsRef = options.statsRef;
  }

  let graph = {
    meta,
    nodes,
    edges,
  };

  let componentFilter = {
    applied: false,
    keptNodes: sortedUsedNodeIds.length,
    removedNodes: 0,
    keptEdges: edges.length,
    removedEdges: 0,
    largestWccSize: null,
    largestWccNodeId: null,
  };

  if (options.keepLargestComponent) {
    const filtered = keepLargestComponent(graph);
    graph = filtered.graph;
    componentFilter = filtered.filter;
  }

  const finalEdges = graph.edges;
  const finalNodeCount = Object.keys(graph.nodes).length;
  let onewayEdges = 0;
  let constructionEdges = 0;
  const byHighwayMap = new Map();

  for (const edge of finalEdges) {
    if (edge.oneway) onewayEdges++;
    if (edge.is_construction) constructionEdges++;
    let entry = byHighwayMap.get(edge.highway);
    if (!entry) {
      entry = { ways: new Set(), edges: 0 };
      byHighwayMap.set(edge.highway, entry);
    }
    entry.ways.add(edge.way_id);
    entry.edges++;
  }

  const byHighway = {};
  for (const highway of [...byHighwayMap.keys()].sort()) {
    const entry = byHighwayMap.get(highway);
    byHighway[highway] = {
      ways: entry.ways.size,
      edges: entry.edges,
    };
  }

  const stats = {
    schemaVersion: SCHEMA_VERSION,
    generatedAt: meta.generatedAt,
    sourceFile: meta.sourceFile,
    bbox: meta.bbox,
    nodes: finalNodeCount,
    edges: finalEdges.length,
    onewayEdges,
    bidirectionalEdges: finalEdges.length - onewayEdges,
    constructionEdges,
    ways: {
      totalInExtract: rawWays.length,
      accepted: acceptedWays,
      withEdges: new Set(finalEdges.map((edge) => edge.way_id)).size,
      unknownOnewayTags,
    },
    drops,
    byHighway,
    profiles: meta.profiles,
    componentFilter,
  };

  return { graph, stats };
}

/**
 * CLI options for build-graph.js.
 *
 * @param {string[]} argv
 */
export function parseBuildArgs(argv) {
  const options = {
    extract: path.join(DEFAULT_OSM_DIR, DEFAULT_EXTRACT_FILENAME),
    outDir: DEFAULT_OSM_DIR,
    keepLargestComponent: false,
    help: false,
  };
  const resolvePath = (value) =>
    path.isAbsolute(value)
      ? path.normalize(value)
      : path.resolve(process.cwd(), value);

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--extract') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --extract');
      options.extract = resolvePath(argv[++i]);
    } else if (arg === '--out-dir') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --out-dir');
      options.outDir = resolvePath(argv[++i]);
    } else if (arg === '--keep-largest-component') {
      options.keepLargestComponent = true;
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
    'Usage: node src/build-graph.js [options]',
    '',
    'Build deterministic cantho_graph.json and graph_stats.json from cantho_extract.json.',
    '',
    'Options:',
    '  --extract <path>          Input extract JSON. Default: data/osm/cantho_extract.json',
    '  --out-dir <path>          Output directory. Default: data/osm',
    '  --keep-largest-component  Drop nodes/edges outside the largest weak component',
    '  --help, -h                Show this help',
  ].join('\n');
}

/**
 * CLI entry point.
 *
 * @param {string[]} [argv]
 */
export async function main(argv = process.argv.slice(2)) {
  const options = parseBuildArgs(argv);
  if (options.help) {
    console.log(usage());
    return;
  }

  const graphPath = path.join(options.outDir, DEFAULT_GRAPH_FILENAME);
  const statsPath = path.join(options.outDir, DEFAULT_GRAPH_STATS_FILENAME);
  assertSafeOutputPath(graphPath);
  assertSafeOutputPath(statsPath);

  const t0 = Date.now();
  logInfo(`reading ${displayPath(options.extract)}`);
  const extract = await readJson(options.extract);

  const result = buildGraph(extract, {
    generatedAt: getGeneratedAt(),
    statsRef: displayPath(statsPath),
    keepLargestComponent: options.keepLargestComponent,
  });

  await writeJsonAtomic(graphPath, result.graph, { space: 0 });
  await writeJsonAtomic(statsPath, result.stats, { space: 2 });

  logInfo(`wrote ${displayPath(graphPath)}`);
  logInfo(`wrote ${displayPath(statsPath)}`);
  logInfo(
    `summary: nodes=${result.stats.nodes} edges=${result.stats.edges} ` +
      `onewayEdges=${result.stats.onewayEdges} constructionEdges=${result.stats.constructionEdges} ` +
      `duplicatesDropped=${result.stats.drops.duplicateEdges}`,
  );
  if (result.stats.componentFilter.applied) {
    logInfo(
      `componentFilter: removedNodes=${result.stats.componentFilter.removedNodes} ` +
        `removedEdges=${result.stats.componentFilter.removedEdges}`,
    );
  }
  logInfo(
    `timing: total=${formatDurationMs(Date.now() - t0)} rss=${formatMemoryMb()}`,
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
