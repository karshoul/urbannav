/**
 * Stage (c) validation: schema/invariant checks for cantho_graph.json plus
 * connectivity analysis, written to graph_validation.json.
 *
 * Exit code is non-zero when any error is found, but the report is still
 * written so the failure can be inspected.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_GRAPH_FILENAME,
  DEFAULT_OSM_DIR,
  DEFAULT_VALIDATION_FILENAME,
  HIGHWAY_SET,
  PROFILES,
  SCHEMA_VERSION,
  roundTo,
} from './constants.js';
import { analyzeConnectivity } from './connectivity.js';
import {
  assertSafeOutputPath,
  displayPath,
  logInfo,
  readJson,
  writeJsonAtomic,
} from './io.js';

const MAX_REPORTED_ERRORS = 100;
const TIME_TOLERANCE_S = 0.002;

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function validateBboxObject(bbox, addError) {
  if (!isPlainObject(bbox)) {
    addError('meta.bbox must be an object with minLon, minLat, maxLon, maxLat');
    return;
  }
  for (const key of ['minLon', 'minLat', 'maxLon', 'maxLat']) {
    if (typeof bbox[key] !== 'number' || !Number.isFinite(bbox[key])) {
      addError(`meta.bbox.${key} must be a finite number`);
    }
  }
  if (
    typeof bbox.minLon === 'number' &&
    typeof bbox.maxLon === 'number' &&
    bbox.minLon >= bbox.maxLon
  ) {
    addError('meta.bbox.minLon must be smaller than meta.bbox.maxLon');
  }
  if (
    typeof bbox.minLat === 'number' &&
    typeof bbox.maxLat === 'number' &&
    bbox.minLat >= bbox.maxLat
  ) {
    addError('meta.bbox.minLat must be smaller than meta.bbox.maxLat');
  }
}

/**
 * Validate graph schema and invariants.
 *
 * @param {any} graph
 * @returns {{
 *   ok: boolean,
 *   errors: string[],
 *   errorCount: number,
 *   warnings: string[],
 *   summary: {
 *     nodes: number,
 *     edges: number,
 *     onewayEdges: number,
 *     bidirectionalEdges: number,
 *     constructionEdges: number,
 *   },
 * }}
 */
export function validateGraph(graph) {
  const errors = [];
  let errorCount = 0;
  const warnings = [];
  const addError = (message) => {
    errorCount++;
    if (errors.length < MAX_REPORTED_ERRORS) {
      errors.push(message);
    }
  };
  const addWarning = (message) => {
    warnings.push(message);
  };

  let nodeCount = 0;
  let edgeCount = 0;
  let onewayEdges = 0;
  let bidirectionalEdges = 0;
  let constructionEdges = 0;
  const nodeLookup = new Set();

  if (!isPlainObject(graph)) {
    addError('Graph must be an object');
    return {
      ok: false,
      errors,
      errorCount,
      warnings,
      summary: {
        nodes: 0,
        edges: 0,
        onewayEdges: 0,
        bidirectionalEdges: 0,
        constructionEdges: 0,
      },
    };
  }

  // --- meta ---------------------------------------------------------------
  const meta = graph.meta;
  if (!isPlainObject(meta)) {
    addError('meta must be an object');
  } else {
    if (meta.schemaVersion !== SCHEMA_VERSION) {
      addError(`meta.schemaVersion must be ${SCHEMA_VERSION}`);
    }
    validateBboxObject(meta.bbox, addError);
    if (typeof meta.sourceFile !== 'string' || meta.sourceFile.length === 0) {
      addError('meta.sourceFile must be a non-empty string');
    }
    if (
      typeof meta.generatedAt !== 'string' ||
      Number.isNaN(Date.parse(meta.generatedAt))
    ) {
      addError('meta.generatedAt must be a valid date string');
    }
    if (!isPlainObject(meta.profiles)) {
      addError('meta.profiles must be an object keyed by profile');
    } else {
      for (const profile of PROFILES) {
        const entry = meta.profiles[profile];
        if (!isPlainObject(entry)) {
          addError(`meta.profiles.${profile} must be an object`);
          continue;
        }
        if (
          typeof entry.maxSpeedKmh !== 'number' ||
          !Number.isFinite(entry.maxSpeedKmh) ||
          entry.maxSpeedKmh <= 0
        ) {
          addError(
            `meta.profiles.${profile}.maxSpeedKmh must be a positive finite number`,
          );
        }
      }
    }
    if (meta.statsRef !== undefined && typeof meta.statsRef !== 'string') {
      addError('meta.statsRef must be a string when present');
    }
    if (
      meta.componentFilter !== undefined &&
      !isPlainObject(meta.componentFilter)
    ) {
      addError('meta.componentFilter must be an object when present');
    }
  }

  // --- nodes --------------------------------------------------------------
  const nodes = graph.nodes;
  if (!isPlainObject(nodes)) {
    addError('nodes must be an object map of nodeId -> { id, lat, lon }');
  } else {
    const entries = Object.entries(nodes);
    nodeCount = entries.length;
    for (const [key, node] of entries) {
      const numericKey = Number(key);
      if (!Number.isSafeInteger(numericKey) || String(numericKey) !== key) {
        addError(`nodes key "${key}" is not a canonical numeric node id`);
      }
      if (!isPlainObject(node)) {
        addError(`Node ${key} must be an object with id, lat, lon`);
        continue;
      }
      if (!Number.isSafeInteger(node.id)) {
        addError(`Node ${key}: id must be a safe integer`);
      } else {
        nodeLookup.add(node.id);
        if (String(node.id) !== key) {
          addError(`Node key ${key} does not match node.id ${node.id}`);
        }
      }
      if (
        typeof node.lat !== 'number' ||
        !Number.isFinite(node.lat) ||
        node.lat < -90 ||
        node.lat > 90
      ) {
        addError(`Node ${key}: lat must be a finite number within [-90, 90]`);
      }
      if (
        typeof node.lon !== 'number' ||
        !Number.isFinite(node.lon) ||
        node.lon < -180 ||
        node.lon > 180
      ) {
        addError(
          `Node ${key}: lon must be a finite number within [-180, 180]`,
        );
      }
    }
  }

  // --- edges --------------------------------------------------------------
  const edges = graph.edges;
  if (!Array.isArray(edges)) {
    addError('edges must be an array');
  } else {
    edgeCount = edges.length;
    const edgeIds = new Set();
    const directedPairs = new Set();
    const referencedNodes = new Set();

    for (let index = 0; index < edges.length; index++) {
      const edge = edges[index];
      if (!isPlainObject(edge)) {
        addError(`Edge at index ${index} must be an object`);
        continue;
      }
      const label =
        typeof edge.id === 'string' && edge.id.length > 0
          ? edge.id
          : `index ${index}`;

      if (typeof edge.id !== 'string' || edge.id.length === 0) {
        addError(`Edge ${label}: id must be a non-empty string`);
      } else if (edgeIds.has(edge.id)) {
        addError(`Edge ${label}: duplicate edge id`);
      } else {
        edgeIds.add(edge.id);
      }

      if (!Number.isSafeInteger(edge.way_id)) {
        addError(`Edge ${label}: way_id must be a safe integer`);
      }

      const fromValid = Number.isSafeInteger(edge.from) && nodeLookup.has(edge.from);
      const toValid = Number.isSafeInteger(edge.to) && nodeLookup.has(edge.to);
      if (!Number.isSafeInteger(edge.from)) {
        addError(`Edge ${label}: from must be a safe integer node id`);
      } else if (!nodeLookup.has(edge.from)) {
        addError(`Edge ${label}: references missing node ${edge.from} (from)`);
      }
      if (!Number.isSafeInteger(edge.to)) {
        addError(`Edge ${label}: to must be a safe integer node id`);
      } else if (!nodeLookup.has(edge.to)) {
        addError(`Edge ${label}: references missing node ${edge.to} (to)`);
      }
      if (edge.from === edge.to && Number.isSafeInteger(edge.from)) {
        addError(`Edge ${label}: self-loop at node ${edge.from}`);
      }
      if (fromValid && toValid) {
        referencedNodes.add(edge.from);
        referencedNodes.add(edge.to);
      }
      if (Number.isSafeInteger(edge.from) && Number.isSafeInteger(edge.to)) {
        const pairKey = `${edge.from}->${edge.to}`;
        if (directedPairs.has(pairKey)) {
          addError(`Edge ${label}: duplicate directed edge ${pairKey}`);
        } else {
          directedPairs.add(pairKey);
        }
      }

      const lengthValid =
        typeof edge.length_m === 'number' &&
        Number.isFinite(edge.length_m) &&
        edge.length_m > 0;
      if (!lengthValid) {
        addError(`Edge ${label}: length_m must be a finite number > 0`);
      }

      if (typeof edge.highway !== 'string' || !HIGHWAY_SET.has(edge.highway)) {
        addError(`Edge ${label}: highway must be in the whitelist`);
      }
      if (typeof edge.is_construction !== 'boolean') {
        addError(`Edge ${label}: is_construction must be a boolean`);
      } else {
        if (edge.is_construction) constructionEdges++;
        if (edge.highway === 'construction' && edge.is_construction !== true) {
          addError(
            `Edge ${label}: highway=construction must have is_construction=true`,
          );
        }
      }
      if (typeof edge.oneway !== 'boolean') {
        addError(`Edge ${label}: oneway must be a boolean`);
      } else if (edge.oneway) {
        onewayEdges++;
      } else {
        bidirectionalEdges++;
      }
      if (edge.name !== null && typeof edge.name !== 'string') {
        addError(`Edge ${label}: name must be a string or null`);
      }

      const speed = edge.base_speed_kmh;
      const time = edge.base_time_s;
      if (!isPlainObject(speed)) {
        addError(`Edge ${label}: base_speed_kmh must be an object`);
      }
      if (!isPlainObject(time)) {
        addError(`Edge ${label}: base_time_s must be an object`);
      }
      if (isPlainObject(speed) && isPlainObject(time)) {
        for (const profile of PROFILES) {
          const s = speed[profile];
          const t = time[profile];
          if (typeof s !== 'number' || !Number.isFinite(s) || s < 0) {
            addError(
              `Edge ${label}: base_speed_kmh.${profile} must be a finite number >= 0`,
            );
            continue;
          }
          if (s === 0) {
            if (t !== null) {
              addError(
                `Edge ${label}: base_time_s.${profile} must be null when base_speed_kmh.${profile} is 0`,
              );
            }
            continue;
          }
          if (typeof t !== 'number' || !Number.isFinite(t) || t < 0) {
            addError(
              `Edge ${label}: base_time_s.${profile} must be a finite number >= 0 when speed > 0`,
            );
            continue;
          }
          if (lengthValid) {
            const expected = roundTo(edge.length_m / (s / 3.6), 3);
            if (Math.abs(t - expected) > TIME_TOLERANCE_S) {
              addError(
                `Edge ${label}: base_time_s.${profile}=${t} inconsistent with length/speed (expected ${expected})`,
              );
            }
          }
        }
      }
    }

    if (isPlainObject(nodes)) {
      let unreferenced = 0;
      for (const node of nodeLookup) {
        if (!referencedNodes.has(node)) unreferenced++;
      }
      if (unreferenced > 0) {
        addWarning(
          `${unreferenced} node(s) are not referenced by any edge in the graph.`,
        );
      }
    }
  }

  return {
    ok: errorCount === 0,
    errors,
    errorCount,
    warnings,
    summary: {
      nodes: nodeCount,
      edges: edgeCount,
      onewayEdges,
      bidirectionalEdges,
      constructionEdges,
    },
  };
}

/**
 * Full validation report combining schema/invariant checks and connectivity.
 *
 * @param {any} graph
 * @param {{graphPath?: string|null}} [options]
 */
export function buildValidationReport(graph, options = {}) {
  const validation = validateGraph(graph);
  const connectivity = analyzeConnectivity(graph);
  const warnings = [...validation.warnings, ...connectivity.warnings];
  const componentFilter =
    graph &&
    graph.meta &&
    isPlainObject(graph.meta.componentFilter)
      ? graph.meta.componentFilter
      : {
          applied: false,
          removedNodes: 0,
          removedEdges: 0,
        };

  return {
    schemaVersion: SCHEMA_VERSION,
    graphFile: options.graphPath ? displayPath(options.graphPath) : null,
    graphGeneratedAt:
      graph && graph.meta && typeof graph.meta.generatedAt === 'string'
        ? graph.meta.generatedAt
        : null,
    ok: validation.ok,
    errorCount: validation.errorCount,
    errors: validation.errors,
    warnings,
    summary: {
      ...validation.summary,
      wccCount: connectivity.wccCount,
      sccCount: connectivity.sccCount,
      largestWccSize: connectivity.largestWccSize,
      largestSccSize: connectivity.largestSccSize,
      largestWccPercent: connectivity.largestWccPercent,
      largestSccPercent: connectivity.largestSccPercent,
      islandCount: connectivity.islandCount,
      islandNodeCount: connectivity.islandNodeCount,
    },
    connectivity,
    componentFilter,
  };
}

/**
 * CLI options for validate.js.
 *
 * @param {string[]} argv
 */
export function parseValidateArgs(argv) {
  const options = {
    graph: path.join(DEFAULT_OSM_DIR, DEFAULT_GRAPH_FILENAME),
    out: path.join(DEFAULT_OSM_DIR, DEFAULT_VALIDATION_FILENAME),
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
    'Usage: node src/validate.js [options]',
    '',
    'Validate cantho_graph.json and write graph_validation.json (schema, invariants, WCC/SCC).',
    '',
    'Options:',
    '  --graph <path>   Graph JSON. Default: data/osm/cantho_graph.json',
    '  --out <path>     Validation report. Default: data/osm/graph_validation.json',
    '  --help, -h       Show this help',
  ].join('\n');
}

/**
 * CLI entry point.
 *
 * @param {string[]} [argv]
 */
export async function main(argv = process.argv.slice(2)) {
  const options = parseValidateArgs(argv);
  if (options.help) {
    console.log(usage());
    return;
  }

  assertSafeOutputPath(options.out);
  const graph = await readJson(options.graph);
  const report = buildValidationReport(graph, { graphPath: options.graph });
  await writeJsonAtomic(options.out, report, { space: 2 });

  logInfo(`wrote ${displayPath(options.out)}`);
  const s = report.summary;
  logInfo(
    `summary: ok=${report.ok} errors=${report.errorCount} warnings=${report.warnings.length} ` +
      `nodes=${s.nodes} edges=${s.edges} onewayEdges=${s.onewayEdges} constructionEdges=${s.constructionEdges}`,
  );
  logInfo(
    `connectivity: wcc=${s.wccCount} scc=${s.sccCount} largestWcc=${s.largestWccSize} ` +
      `largestScc=${s.largestSccSize} islands=${s.islandCount} islandNodes=${s.islandNodeCount}`,
  );
  if (!report.ok) {
    for (const error of report.errors.slice(0, 20)) {
      console.error(`[graph-builder] ERROR: ${error}`);
    }
    if (report.errorCount > 20) {
      console.error(
        `[graph-builder] ... and ${report.errorCount - 20} more error(s) in report`,
      );
    }
    process.exitCode = 1;
  }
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
