/**
 * M4 benchmark: seeded pair sampling, Dijkstra vs A* timing, cost equality
 * checks and deterministic logical hash.
 *
 * Deterministic parts (seed, pairs, costs, expanded node counts, checks) are
 * captured by `logicHash`; timestamps (`generatedAt`) and timing measurements
 * are excluded so re-running yields the same logical hash.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_BENCHMARK_FILENAME,
  DEFAULT_GRAPH_FILENAME,
  DEFAULT_OSM_DIR,
  PROFILES,
  PROFILE_SET,
  SCHEMA_VERSION,
  roundTo,
} from './constants.js';
import { haversineM } from './build-graph.js';
import { buildRouter } from './routing.js';
import {
  assertSafeOutputPath,
  displayPath,
  getGeneratedAt,
  hashJson,
  logInfo,
  readJson,
  writeJsonAtomic,
} from './io.js';

export const DEFAULT_PAIRS = 60;
export const DEFAULT_SEED = 20260419;
export const DEFAULT_MIN_DISTANCE_M = 500;
export const DEFAULT_WARMUP = 5;
export const COST_TOLERANCE = 1e-6;

/**
 * Deterministic 32-bit PRNG (mulberry32).
 *
 * @param {number} seed
 * @returns {() => number} values in [0, 1)
 */
export function mulberry32(seed) {
  let a = (Number(seed) >>> 0) || 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Deterministically sample ordered node pairs at least `minDistanceM` apart
 * (Haversine) using mulberry32.
 *
 * @param {any} graph
 * @param {{
 *   pairs?: number,
 *   seed?: number,
 *   minDistanceM?: number,
 *   candidateNodeIds?: number[] | null,
 * }} [options]
 * @returns {Array<{index:number, from:number, to:number, straightLineDistanceM:number}>}
 */
export function selectPairs(graph, options = {}) {
  const pairs = options.pairs ?? DEFAULT_PAIRS;
  const seed = options.seed ?? DEFAULT_SEED;
  const minDistanceM = options.minDistanceM ?? DEFAULT_MIN_DISTANCE_M;
  if (!Number.isInteger(pairs) || pairs <= 0) {
    throw new Error('pairs must be a positive integer');
  }
  if (typeof minDistanceM !== 'number' || !Number.isFinite(minDistanceM) || minDistanceM < 0) {
    throw new Error('minDistanceM must be a finite number >= 0');
  }

  const rawNodes =
    graph && typeof graph === 'object' && graph.nodes && typeof graph.nodes === 'object'
      ? graph.nodes
      : {};

  let candidates;
  if (Array.isArray(options.candidateNodeIds)) {
    candidates = [...options.candidateNodeIds]
      .map(Number)
      .filter((id) => Number.isSafeInteger(id) && rawNodes[String(id)])
      .sort((a, b) => a - b);
  } else {
    candidates = [];
    for (const key of Object.keys(rawNodes)) {
      const id = Number(key);
      if (Number.isSafeInteger(id)) {
        const node = rawNodes[key];
        if (
          node &&
          typeof node.lat === 'number' &&
          Number.isFinite(node.lat) &&
          typeof node.lon === 'number' &&
          Number.isFinite(node.lon)
        ) {
          candidates.push(id);
        }
      }
    }
    candidates.sort((a, b) => a - b);
  }

  if (candidates.length < 2) {
    throw new Error('Need at least 2 nodes with coordinates to sample pairs');
  }

  const rng = mulberry32(seed);
  const seen = new Set();
  const selected = [];
  const maxAttempts = Math.max(10000, pairs * 10000);
  let attempts = 0;

  while (selected.length < pairs && attempts < maxAttempts) {
    attempts++;
    const a = candidates[Math.floor(rng() * candidates.length)];
    const b = candidates[Math.floor(rng() * candidates.length)];
    if (a === b) continue;
    const nodeA = rawNodes[String(a)];
    const nodeB = rawNodes[String(b)];
    const distance = haversineM(nodeA.lat, nodeA.lon, nodeB.lat, nodeB.lon);
    if (distance < minDistanceM) continue;
    const key = `${a}>${b}`;
    if (seen.has(key)) continue;
    seen.add(key);
    selected.push({
      index: selected.length,
      from: a,
      to: b,
      straightLineDistanceM: roundTo(distance, 3),
    });
  }

  if (selected.length < pairs) {
    throw new Error(
      `Unable to sample ${pairs} unique pairs >= ${minDistanceM} m ` +
        `(found ${selected.length} after ${attempts} attempts)`,
    );
  }

  return selected;
}

/**
 * @param {number[]} values
 * @returns {number|null}
 */
export function median(values) {
  if (!values || values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  if (sorted.length % 2 === 1) {
    return sorted[mid];
  }
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Canonical deterministic view of a benchmark report: excludes generatedAt,
 * timing measurements and timing-derived summaries. Used for logicHash.
 *
 * @param {any} report
 */
function buildLogicPayload(report) {
  return {
    schemaVersion: report.schemaVersion,
    graphFile: report.graphFile,
    graphGeneratedAt: report.graphGeneratedAt,
    profile: report.profile,
    seed: report.seed,
    pairsRequested: report.pairsRequested,
    minDistanceM: report.minDistanceM,
    warmupRuns: report.warmupRuns,
    tolerance: report.tolerance,
    minCostFactor: report.minCostFactor,
    ok: report.ok,
    mismatchCount: report.mismatchCount,
    failures: report.failures,
    summary: {
      pairs: report.summary.pairs,
      foundPairs: report.summary.foundPairs,
      unreachablePairs: report.summary.unreachablePairs,
      mismatchCount: report.summary.mismatchCount,
      maxAbsCostDiff: report.summary.maxAbsCostDiff,
      dijkstraExpandedTotal: report.summary.dijkstraExpandedTotal,
      astarExpandedTotal: report.summary.astarExpandedTotal,
      dijkstraExpandedMedian: report.summary.dijkstraExpandedMedian,
      astarExpandedMedian: report.summary.astarExpandedMedian,
      expandedRatio: report.summary.expandedRatio,
    },
    pairs: report.pairs.map((pair) => ({
      index: pair.index,
      from: pair.from,
      to: pair.to,
      straightLineDistanceM: pair.straightLineDistanceM,
      found: pair.found,
      costDijkstra: pair.costDijkstra,
      costAStar: pair.costAStar,
      absCostDiff: pair.absCostDiff,
      ok: pair.ok,
      expandedNodesDijkstra: pair.expandedNodesDijkstra,
      expandedNodesAStar: pair.expandedNodesAStar,
      pathNodesDijkstra: pair.pathNodesDijkstra,
      pathNodesAStar: pair.pathNodesAStar,
    })),
  };
}

/**
 * SHA-256 of the deterministic logical benchmark content.
 *
 * @param {any} report
 * @returns {string}
 */
export function computeLogicHash(report) {
  return hashJson(buildLogicPayload(report));
}

/**
 * Run Dijkstra vs A* benchmark over seeded node pairs and return the report
 * object (does not write files).
 *
 * @param {any} graph
 * @param {{
 *   graphPath?: string|null,
 *   generatedAt?: string,
 *   profile?: string,
 *   seed?: number,
 *   pairs?: number,
 *   minDistanceM?: number,
 *   warmup?: number,
 *   tolerance?: number,
 *   floodDepthCm?: number,
 *   shade?: number,
 *   constructionPenalty?: number,
 *   candidateNodeIds?: number[] | null,
 * }} [options]
 */
export function runBenchmark(graph, options = {}) {
  const profile = options.profile ?? 'motorbike';
  if (typeof profile !== 'string' || !PROFILE_SET.has(profile)) {
    throw new Error(
      `Unknown profile "${String(profile)}". Expected one of: ${PROFILES.join(', ')}`,
    );
  }
  const seed = options.seed ?? DEFAULT_SEED;
  if (!Number.isSafeInteger(seed)) {
    throw new Error('seed must be a safe integer');
  }
  const pairs = options.pairs ?? DEFAULT_PAIRS;
  const minDistanceM = options.minDistanceM ?? DEFAULT_MIN_DISTANCE_M;
  const warmupRuns = options.warmup ?? DEFAULT_WARMUP;
  if (!Number.isInteger(warmupRuns) || warmupRuns < 0) {
    throw new Error('warmup must be a non-negative integer');
  }
  const tolerance = options.tolerance ?? COST_TOLERANCE;
  if (typeof tolerance !== 'number' || !Number.isFinite(tolerance) || tolerance < 0) {
    throw new Error('tolerance must be a finite number >= 0');
  }

  const graphPath =
    options.graphPath ?? path.join(DEFAULT_OSM_DIR, DEFAULT_GRAPH_FILENAME);
  const graphFile = displayPath(graphPath);
  const graphGeneratedAt =
    graph && graph.meta && typeof graph.meta.generatedAt === 'string'
      ? graph.meta.generatedAt
      : null;

  const router = buildRouter(graph, {
    profile,
    ...(options.floodDepthCm !== undefined
      ? { floodDepthCm: options.floodDepthCm }
      : {}),
    ...(options.shade !== undefined ? { shade: options.shade } : {}),
    ...(options.constructionPenalty !== undefined
      ? { constructionPenalty: options.constructionPenalty }
      : {}),
  });

  const selectedPairs = selectPairs(graph, {
    pairs,
    seed,
    minDistanceM,
    candidateNodeIds: options.candidateNodeIds ?? null,
  });

  // Warmup (not recorded/timed in results).
  for (let i = 0; i < warmupRuns; i++) {
    const pair = selectedPairs[i % selectedPairs.length];
    router.dijkstra(pair.from, pair.to);
    router.astar(pair.from, pair.to);
  }

  const dijkstraTimes = [];
  const astarTimes = [];
  const dijkstraExpanded = [];
  const astarExpanded = [];
  const failures = [];
  const pairResults = [];
  let foundPairs = 0;
  let unreachablePairs = 0;
  let mismatchCount = 0;
  let maxAbsCostDiff = 0;
  let dijkstraExpandedTotal = 0;
  let astarExpandedTotal = 0;

  for (const pair of selectedPairs) {
    let start = performance.now();
    const d = router.dijkstra(pair.from, pair.to);
    const dijkstraMs = performance.now() - start;

    start = performance.now();
    const a = router.astar(pair.from, pair.to);
    const astarMs = performance.now() - start;

    dijkstraTimes.push(dijkstraMs);
    astarTimes.push(astarMs);
    dijkstraExpanded.push(d.expandedNodes);
    astarExpanded.push(a.expandedNodes);
    dijkstraExpandedTotal += d.expandedNodes;
    astarExpandedTotal += a.expandedNodes;

    const bothFound = d.found && a.found;
    const bothUnreachable = !d.found && !a.found;
    let absCostDiff = null;
    let ok;

    if (bothFound) {
      foundPairs++;
      const rawDiff = Math.abs(d.cost - a.cost);
      absCostDiff = rawDiff;
      ok = rawDiff <= tolerance;
      if (rawDiff > maxAbsCostDiff) maxAbsCostDiff = rawDiff;
      if (!ok) {
        failures.push({
          index: pair.index,
          from: pair.from,
          to: pair.to,
          message:
            `cost mismatch: dijkstra=${d.cost} astar=${a.cost} ` +
            `diff=${rawDiff} > tolerance=${tolerance}`,
        });
      }
    } else if (bothUnreachable) {
      unreachablePairs++;
      absCostDiff = 0;
      ok = true;
    } else {
      ok = false;
      failures.push({
        index: pair.index,
        from: pair.from,
        to: pair.to,
        message:
          `reachability mismatch: dijkstra.found=${d.found} astar.found=${a.found}`,
      });
    }

    if (!ok) mismatchCount++;

    pairResults.push({
      index: pair.index,
      from: pair.from,
      to: pair.to,
      straightLineDistanceM: pair.straightLineDistanceM,
      found: bothFound,
      costDijkstra: d.found ? roundTo(d.cost, 6) : null,
      costAStar: a.found ? roundTo(a.cost, 6) : null,
      absCostDiff: absCostDiff === null ? null : roundTo(absCostDiff, 9),
      ok,
      expandedNodesDijkstra: d.expandedNodes,
      expandedNodesAStar: a.expandedNodes,
      pathNodesDijkstra: d.path.length,
      pathNodesAStar: a.path.length,
      dijkstraMs: roundTo(dijkstraMs, 4),
      astarMs: roundTo(astarMs, 4),
    });
  }

  const dijkstraMedianMs = median(dijkstraTimes);
  const astarMedianMs = median(astarTimes);
  const dijkstraExpandedMedian = median(dijkstraExpanded);
  const astarExpandedMedian = median(astarExpanded);
  const timeRatio =
    dijkstraMedianMs !== null && dijkstraMedianMs > 0
      ? astarMedianMs / dijkstraMedianMs
      : null;
  const expandedRatio =
    dijkstraExpandedTotal > 0 ? astarExpandedTotal / dijkstraExpandedTotal : null;

  const report = {
    schemaVersion: SCHEMA_VERSION,
    generatedAt: options.generatedAt ?? getGeneratedAt(),
    graphFile,
    graphGeneratedAt,
    profile,
    seed,
    pairsRequested: pairs,
    minDistanceM,
    warmupRuns,
    tolerance,
    minCostFactor:
      Number.isFinite(router.minCostFactor) && router.minCostFactor > 0
        ? roundTo(router.minCostFactor, 6)
        : router.minCostFactor,
    ok: mismatchCount === 0,
    mismatchCount,
    logicHash: '',
    failures,
    summary: {
      pairs: selectedPairs.length,
      foundPairs,
      unreachablePairs,
      mismatchCount,
      maxAbsCostDiff: roundTo(maxAbsCostDiff, 9),
      dijkstraExpandedTotal,
      astarExpandedTotal,
      dijkstraExpandedMedian:
        dijkstraExpandedMedian === null ? null : roundTo(dijkstraExpandedMedian, 3),
      astarExpandedMedian:
        astarExpandedMedian === null ? null : roundTo(astarExpandedMedian, 3),
      expandedRatio: expandedRatio === null ? null : roundTo(expandedRatio, 6),
      dijkstraMedianMs:
        dijkstraMedianMs === null ? null : roundTo(dijkstraMedianMs, 4),
      astarMedianMs:
        astarMedianMs === null ? null : roundTo(astarMedianMs, 4),
      timeRatio: timeRatio === null ? null : roundTo(timeRatio, 4),
    },
    pairs: pairResults,
  };

  report.logicHash = computeLogicHash(report);
  return report;
}

/**
 * CLI options for benchmark.js.
 *
 * @param {string[]} argv
 */
export function parseBenchmarkArgs(argv) {
  const options = {
    graph: path.join(DEFAULT_OSM_DIR, DEFAULT_GRAPH_FILENAME),
    out: path.join(DEFAULT_OSM_DIR, DEFAULT_BENCHMARK_FILENAME),
    pairs: DEFAULT_PAIRS,
    seed: DEFAULT_SEED,
    minDistanceM: DEFAULT_MIN_DISTANCE_M,
    warmup: DEFAULT_WARMUP,
    profile: 'motorbike',
    help: false,
  };
  const resolvePath = (value) =>
    path.isAbsolute(value)
      ? path.normalize(value)
      : path.resolve(process.cwd(), value);

  const readValue = (index, flag) => {
    if (index + 1 >= argv.length) throw new Error(`Missing value for ${flag}`);
    return argv[index + 1];
  };
  const parseInteger = (value, flag, { min = 0 } = {}) => {
    if (!/^-?\d+$/.test(String(value).trim())) {
      throw new Error(`Invalid value for ${flag}: "${value}" (expected integer)`);
    }
    const num = Number(value);
    if (!Number.isSafeInteger(num) || num < min) {
      throw new Error(`Invalid value for ${flag}: "${value}" (expected integer >= ${min})`);
    }
    return num;
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--graph') {
      options.graph = resolvePath(readValue(i, arg));
      i++;
    } else if (arg === '--out') {
      options.out = resolvePath(readValue(i, arg));
      i++;
    } else if (arg === '--pairs') {
      options.pairs = parseInteger(readValue(i, arg), arg, { min: 1 });
      i++;
    } else if (arg === '--seed') {
      const raw = readValue(i, arg);
      options.seed = parseInteger(raw, arg, { min: 0 });
      i++;
    } else if (arg === '--min-distance-m') {
      const raw = readValue(i, arg);
      const num = Number(raw);
      if (!Number.isFinite(num) || num < 0) {
        throw new Error(`Invalid value for ${arg}: "${raw}" (expected number >= 0)`);
      }
      options.minDistanceM = num;
      i++;
    } else if (arg === '--warmup') {
      options.warmup = parseInteger(readValue(i, arg), arg, { min: 0 });
      i++;
    } else if (arg === '--profile') {
      options.profile = readValue(i, arg);
      if (!PROFILE_SET.has(options.profile)) {
        throw new Error(
          `Invalid profile "${options.profile}". Expected one of: ${PROFILES.join(', ')}`,
        );
      }
      i++;
    } else if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else if (/^\d+$/.test(arg)) {
      // Tolerate `npm run benchmark -- --pairs 60` on npm/Windows variants that
      // forward only the value "60" after consuming the flag.
      options.pairs = parseInteger(arg, 'pairs', { min: 1 });
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return options;
}

export function usage() {
  return [
    'Usage: node src/benchmark.js [options]',
    '',
    'Benchmark Dijkstra vs A* on seeded node pairs and write benchmark_results.json.',
    '',
    'Options:',
    '  --graph <path>           Graph JSON. Default: data/osm/cantho_graph.json',
    `  --out <path>             Report JSON. Default: data/osm/${DEFAULT_BENCHMARK_FILENAME}`,
    `  --pairs <n>              Number of pairs. Default: ${DEFAULT_PAIRS}`,
    `  --seed <n>               PRNG seed (mulberry32). Default: ${DEFAULT_SEED}`,
    `  --min-distance-m <m>     Min straight-line distance. Default: ${DEFAULT_MIN_DISTANCE_M}`,
    `  --warmup <n>             Warmup runs per algorithm. Default: ${DEFAULT_WARMUP}`,
    `  --profile <name>         motorbike | car | foot. Default: motorbike`,
    '  --help, -h               Show this help',
  ].join('\n');
}

/**
 * CLI entry point.
 *
 * @param {string[]} [argv]
 */
export async function main(argv = process.argv.slice(2)) {
  const options = parseBenchmarkArgs(argv);
  if (options.help) {
    console.log(usage());
    return;
  }

  assertSafeOutputPath(options.out);
  const graph = await readJson(options.graph);
  const report = runBenchmark(graph, {
    graphPath: options.graph,
    profile: options.profile,
    seed: options.seed,
    pairs: options.pairs,
    minDistanceM: options.minDistanceM,
    warmup: options.warmup,
  });
  await writeJsonAtomic(options.out, report, { space: 2 });

  logInfo(`wrote ${displayPath(options.out)}`);
  const s = report.summary;
  logInfo(
    `result: ${report.ok ? 'PASS' : 'FAIL'} pairs=${s.pairs} found=${s.foundPairs} ` +
      `unreachable=${s.unreachablePairs} mismatches=${s.mismatchCount} ` +
      `maxAbsCostDiff=${s.maxAbsCostDiff}`,
  );
  logInfo(
    `expandedNodes: dijkstraTotal=${s.dijkstraExpandedTotal} astarTotal=${s.astarExpandedTotal} ` +
      `dijkstraMedian=${s.dijkstraExpandedMedian} astarMedian=${s.astarExpandedMedian} ` +
      `astar/dijkstra=${s.expandedRatio}`,
  );
  logInfo(
    `timing(ms): dijkstraMedian=${s.dijkstraMedianMs} astarMedian=${s.astarMedianMs} ` +
      `astar/dijkstra=${s.timeRatio}`,
  );
  logInfo(`logicHash=${report.logicHash}`);

  if (!report.ok) {
    for (const failure of report.failures.slice(0, 20)) {
      console.error(
        `[graph-builder] ERROR: pair #${failure.index} (${failure.from} -> ${failure.to}): ${failure.message}`,
      );
    }
    if (report.failures.length > 20) {
      console.error(
        `[graph-builder] ... and ${report.failures.length - 20} more failure(s) in report`,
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
