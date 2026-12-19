/**
 * Stage (a): extract Can Tho road data from the Vietnam OSM PBF.
 *
 * Invariants:
 *  - data/raw is read-only; every generated artifact goes to data/osm (or
 *    another explicitly chosen output directory outside data/raw).
 *  - Output is deterministic and fixed-name, so repeat runs do not create junk.
 *  - Uses osmium extract when available; otherwise streams the PBF in two
 *    passes (three passes only when block ordering is non-standard).
 */

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import createPbfParser from 'osm-pbf-parser';

import {
  DEFAULT_BBOX,
  DEFAULT_BUFFER_DEG,
  DEFAULT_EXTRACT_FILENAME,
  DEFAULT_EXTRACT_PBF_FILENAME,
  DEFAULT_EXTRACT_STATS_FILENAME,
  DEFAULT_OSM_DIR,
  DEFAULT_SOURCE_PATH,
  EXTRACTOR_VERSION,
  EXTRACT_TAG_KEYS,
  HIGHWAY_SET,
  OSMIUM_STRATEGIES,
  SCHEMA_VERSION,
  expandBbox,
  formatBboxString,
  isInBbox,
  parseBboxString,
  validateBbox,
} from './constants.js';
import {
  assertSafeOutputPath,
  displayPath,
  ensureDir,
  formatDurationMs,
  logInfo,
  logWarn,
  moveFileAtomic,
  pathExists,
  readJson,
  writeJsonAtomic,
} from './io.js';

class OrderFallbackError extends Error {
  constructor(message) {
    super(message);
    this.name = 'OrderFallbackError';
    this.code = 'PBF_ORDER_FALLBACK';
  }
}

/**
 * Parse CLI arguments for the extract stage.
 *
 * @param {string[]} argv
 */
export function parseExtractArgs(argv) {
  const options = {
    source: DEFAULT_SOURCE_PATH,
    outDir: DEFAULT_OSM_DIR,
    bbox: DEFAULT_BBOX,
    bufferDeg: DEFAULT_BUFFER_DEG,
    strategy: 'complete_ways',
    osmium: 'auto',
    keepPbf: false,
    force: false,
    help: false,
  };

  const nextValue = (index, flag) => {
    if (index + 1 >= argv.length) {
      throw new Error(`Missing value for ${flag}`);
    }
    return argv[index + 1];
  };

  const resolvePath = (value) =>
    path.isAbsolute(value) ? path.normalize(value) : path.resolve(process.cwd(), value);

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    switch (arg) {
      case '--source': {
        const value = nextValue(i, arg);
        options.source = resolvePath(value);
        i++;
        break;
      }
      case '--out-dir': {
        const value = nextValue(i, arg);
        options.outDir = resolvePath(value);
        i++;
        break;
      }
      case '--bbox': {
        const value = nextValue(i, arg);
        options.bbox = parseBboxString(value);
        i++;
        break;
      }
      case '--buffer': {
        const value = Number(nextValue(i, arg));
        if (!Number.isFinite(value) || value < 0) {
          throw new Error('--buffer must be a finite number >= 0 (degrees)');
        }
        if (value > 1) {
          throw new Error('--buffer is unreasonably large (> 1 degree)');
        }
        options.bufferDeg = value;
        i++;
        break;
      }
      case '--strategy': {
        const value = nextValue(i, arg);
        if (!OSMIUM_STRATEGIES.includes(value)) {
          throw new Error(
            `Invalid --strategy "${value}". Allowed: ${OSMIUM_STRATEGIES.join(', ')}`,
          );
        }
        options.strategy = value;
        i++;
        break;
      }
      case '--osmium':
        options.osmium = 'always';
        break;
      case '--no-osmium':
        options.osmium = 'never';
        break;
      case '--keep-pbf':
        options.keepPbf = true;
        break;
      case '--force':
        options.force = true;
        break;
      case '--help':
      case '-h':
        options.help = true;
        break;
      default:
        throw new Error(`Unknown argument: ${arg}`);
    }
  }

  options.bbox = validateBbox(options.bbox);
  return options;
}

export function usage() {
  return [
    'Usage: node src/extract.js [options]',
    '',
    'Extract Can Tho road data from an OSM PBF into deterministic JSON.',
    '',
    'Options:',
    '  --source <path>      Source PBF (read-only). Default: data/raw/vietnam-latest.osm.pbf',
    '  --out-dir <path>     Output directory. Default: data/osm',
    '  --bbox <a,b,c,d>     minLon,minLat,maxLon,maxLat. Default: 105.68,9.95,105.84,10.14',
    '  --buffer <deg>       Bbox buffer in degrees. Default: 0.005',
    '  --strategy <name>    osmium extract strategy: complete_ways|smart|simple',
    '  --osmium             Require osmium (fail if unavailable)',
    '  --no-osmium          Disable osmium; always use streaming PBF fallback',
    '  --keep-pbf           Keep osmium output as data/osm/cantho.osm.pbf',
    '  --force              Re-extract even if cache is valid',
    '  --help, -h           Show this help',
  ].join('\n');
}

/**
 * Check whether the osmium CLI is available.
 *
 * @returns {{available: boolean, bin?: string, version?: string, reason?: string}}
 */
export function detectOsmium() {
  const bin = process.env.OSMIUM_BIN || 'osmium';
  try {
    const result = spawnSync(bin, ['--version'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 15000,
    });
    if (result.error) {
      return {
        available: false,
        bin,
        reason: result.error.code || result.error.message,
      };
    }
    if (result.status !== 0) {
      const detail = `${result.stderr || ''}`.trim().split(/\r?\n/)[0] || '';
      return {
        available: false,
        bin,
        reason: `exit ${result.status}${detail ? `: ${detail}` : ''}`,
      };
    }
    const output = `${result.stdout || ''}\n${result.stderr || ''}`.trim();
    const version = output.split(/\r?\n/).find((line) => line.trim()) || '';
    return { available: true, bin, version: version.trim() };
  } catch (error) {
    return {
      available: false,
      bin,
      reason: error instanceof Error ? error.message : String(error),
    };
  }
}

function pickTags(tags) {
  const out = {};
  if (!tags || typeof tags !== 'object') {
    return out;
  }
  for (const key of EXTRACT_TAG_KEYS) {
    if (Object.prototype.hasOwnProperty.call(tags, key)) {
      const value = tags[key];
      if (typeof value === 'string') {
        out[key] = value;
      }
    }
  }
  return out;
}

function createCounters() {
  return {
    nodeItems: 0,
    nodesInScanBbox: 0,
    highwayWays: 0,
    shortHighwayWays: 0,
    acceptedWays: 0,
    relationsIgnored: 0,
    invalidNodes: 0,
    invalidWays: 0,
    invalidRefs: 0,
  };
}

function normalizeRefs(rawRefs, counters) {
  if (!Array.isArray(rawRefs)) {
    return null;
  }
  const refs = [];
  for (const ref of rawRefs) {
    if (Number.isSafeInteger(ref)) {
      refs.push(ref);
    } else {
      counters.invalidRefs++;
    }
  }
  return refs;
}

function readNodeCoordinates(item) {
  const { id, lat, lon } = item;
  if (
    !Number.isSafeInteger(id) ||
    typeof lat !== 'number' ||
    !Number.isFinite(lat) ||
    typeof lon !== 'number' ||
    !Number.isFinite(lon)
  ) {
    return null;
  }
  return { id, lat, lon };
}

/**
 * Filter one way item and, if accepted, append it to `ways`.
 *
 * @param {any} item
 * @param {Map<number, [number, number]>} nodeLookup
 * @param {Array<{id:number, refs:number[], tags:Record<string,string>}>} ways
 * @param {Set<number>} neededNodeIds
 * @param {ReturnType<typeof createCounters>} counters
 */
function processWayItem(item, nodeLookup, ways, neededNodeIds, counters) {
  const tags = item.tags;
  if (!tags || typeof tags !== 'object') {
    return;
  }
  const highway = tags.highway;
  if (typeof highway !== 'string' || !HIGHWAY_SET.has(highway)) {
    return;
  }
  counters.highwayWays++;

  if (!Number.isSafeInteger(item.id)) {
    counters.invalidWays++;
    return;
  }

  const refs = normalizeRefs(item.refs, counters);
  if (refs === null) {
    counters.invalidWays++;
    return;
  }
  if (refs.length < 2) {
    counters.shortHighwayWays++;
    return;
  }

  let touchesScanArea = false;
  for (let i = 0; i < refs.length; i++) {
    if (nodeLookup.has(refs[i])) {
      touchesScanArea = true;
      break;
    }
  }
  if (!touchesScanArea) {
    return;
  }

  counters.acceptedWays++;
  ways.push({ id: item.id, refs, tags: pickTags(tags) });
  for (let i = 0; i < refs.length; i++) {
    neededNodeIds.add(refs[i]);
  }
}

/**
 * Stream a PBF through osm-pbf-parser, invoking `onItems` per decoded blob.
 * The stream and source file are always destroyed/closed on exit or error.
 *
 * @param {string} filePath
 * @param {(items: any[]) => void} onItems
 * @returns {Promise<void>}
 */
async function streamPbf(filePath, onItems) {
  return new Promise((resolve, reject) => {
    const source = fs.createReadStream(filePath);
    const parser = createPbfParser();
    const stream = source.pipe(parser);
    let settled = false;

    const cleanup = () => {
      source.removeListener('error', onError);
      stream.removeListener('data', onData);
      stream.removeListener('end', onEnd);
      stream.removeListener('error', onError);
    };

    const finish = (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) {
        source.destroy();
        if (typeof stream.destroy === 'function') {
          stream.destroy();
        }
        reject(error);
      } else {
        resolve();
      }
    };

    const onData = (items) => {
      if (settled) return;
      try {
        onItems(Array.isArray(items) ? items : [items]);
      } catch (error) {
        finish(error);
      }
    };
    const onEnd = () => finish();
    const onError = (error) => finish(error);

    source.on('error', onError);
    stream.on('error', onError);
    stream.on('data', onData);
    stream.on('end', onEnd);
  });
}

/**
 * Standard single scan: nodes (build scan-bbox lookup) then ways.
 *
 * @param {string} filePath
 * @param {{minLon:number,minLat:number,maxLon:number,maxLat:number}} scanBbox
 */
async function scanCombined(filePath, scanBbox) {
  const bboxNodes = new Map();
  const ways = [];
  const neededNodeIds = new Set();
  const counters = createCounters();
  let sawNodeItem = false;
  let sawWayItem = false;

  try {
    await streamPbf(filePath, (items) => {
      for (const item of items) {
        if (!item || typeof item !== 'object') {
          continue;
        }
        if (item.type === 'node') {
          if (sawWayItem) {
            throw new OrderFallbackError('node item encountered after way items');
          }
          sawNodeItem = true;
          counters.nodeItems++;
          const node = readNodeCoordinates(item);
          if (!node) {
            counters.invalidNodes++;
            continue;
          }
          if (isInBbox(node.lat, node.lon, scanBbox)) {
            bboxNodes.set(node.id, [node.lat, node.lon]);
          }
        } else if (item.type === 'way') {
          if (!sawNodeItem) {
            throw new OrderFallbackError('way item encountered before any node item');
          }
          sawWayItem = true;
          processWayItem(item, bboxNodes, ways, neededNodeIds, counters);
        } else if (item.type === 'relation') {
          counters.relationsIgnored++;
        }
      }
    });
  } finally {
    counters.nodesInScanBbox = bboxNodes.size;
    bboxNodes.clear();
  }

  return { ways, neededNodeIds, counters };
}

/**
 * Fallback pass A: collect all nodes inside the scan bbox.
 *
 * @param {string} filePath
 * @param {{minLon:number,minLat:number,maxLon:number,maxLat:number}} scanBbox
 */
async function scanNodesInScanBbox(filePath, scanBbox) {
  const map = new Map();
  const counters = createCounters();
  await streamPbf(filePath, (items) => {
    for (const item of items) {
      if (!item || item.type !== 'node') {
        continue;
      }
      counters.nodeItems++;
      const node = readNodeCoordinates(item);
      if (!node) {
        counters.invalidNodes++;
        continue;
      }
      if (isInBbox(node.lat, node.lon, scanBbox)) {
        map.set(node.id, [node.lat, node.lon]);
      }
    }
  });
  counters.nodesInScanBbox = map.size;
  return { map, counters };
}

/**
 * Fallback pass B: select ways using the pre-collected node lookup.
 *
 * @param {string} filePath
 * @param {Map<number, [number, number]>} nodeLookup
 */
async function scanWaysUsingNodeMap(filePath, nodeLookup) {
  const ways = [];
  const neededNodeIds = new Set();
  const counters = createCounters();
  await streamPbf(filePath, (items) => {
    for (const item of items) {
      if (!item || typeof item !== 'object') {
        continue;
      }
      if (item.type === 'way') {
        processWayItem(item, nodeLookup, ways, neededNodeIds, counters);
      } else if (item.type === 'relation') {
        counters.relationsIgnored++;
      }
    }
  });
  return { ways, neededNodeIds, counters };
}

/**
 * Final pass: capture coordinates only for needed node IDs.
 *
 * @param {string} filePath
 * @param {Set<number>} neededNodeIds
 */
async function scanNeededNodeCoords(filePath, neededNodeIds) {
  const coords = new Map();
  let matchedNodeItems = 0;
  await streamPbf(filePath, (items) => {
    for (const item of items) {
      if (!item || item.type !== 'node') {
        continue;
      }
      const id = item.id;
      if (!neededNodeIds.has(id)) {
        continue;
      }
      const node = readNodeCoordinates(item);
      if (!node) {
        continue;
      }
      matchedNodeItems++;
      coords.set(node.id, [node.lat, node.lon]);
    }
  });
  return { coords, matchedNodeItems };
}

function buildByHighway(ways) {
  const counts = new Map();
  for (const way of ways) {
    const highway = way.tags.highway;
    counts.set(highway, (counts.get(highway) || 0) + 1);
  }
  const out = {};
  for (const key of [...counts.keys()].sort()) {
    out[key] = counts.get(key);
  }
  return out;
}

/**
 * Run the two-pass (or fallback three-pass) extraction on a PBF file.
 *
 * @param {string} parsedFile Path to the PBF to parse (source or osmium extract)
 * @param {{
 *   scanBbox: {minLon:number,minLat:number,maxLon:number,maxLat:number},
 *   bbox: {minLon:number,minLat:number,maxLon:number,maxLat:number},
 *   bufferDeg: number,
 *   sourcePath: string,
 *   sourceStat: import('node:fs').Stats,
 *   extractMode: 'osmium' | 'pbf-stream',
 * }} params
 */
async function extractFromPbf(parsedFile, params) {
  const { scanBbox, bbox, bufferDeg, sourcePath, sourceStat, extractMode } = params;
  const t0 = Date.now();

  logInfo(
    `extracting with streaming PBF parser (${displayPath(parsedFile)}, mode=${extractMode})`,
  );

  let ways;
  let neededNodeIds;
  let counters;
  let orderStrategy;
  let pass1Ms;
  let pass1Detail;

  try {
    const combined = await scanCombined(parsedFile, scanBbox);
    ways = combined.ways;
    neededNodeIds = combined.neededNodeIds;
    counters = combined.counters;
    orderStrategy = 'single-scan';
    pass1Ms = Date.now() - t0;
    pass1Detail = `pass 1 (single-scan): ${pass1Ms} ms, nodes in scan bbox=${counters.nodesInScanBbox}, ways accepted=${ways.length}`;
  } catch (error) {
    if (!(error instanceof OrderFallbackError)) {
      throw error;
    }
    logWarn(
      `PBF block ordering is non-standard (${error.message}); falling back to three-pass scan`,
    );
    orderStrategy = 'three-pass';
    const tFallback = Date.now();
    const nodeScan = await scanNodesInScanBbox(parsedFile, scanBbox);
    let wayScan;
    try {
      wayScan = await scanWaysUsingNodeMap(parsedFile, nodeScan.map);
    } finally {
      nodeScan.map.clear();
    }
    ways = wayScan.ways;
    neededNodeIds = wayScan.neededNodeIds;
    counters = {
      ...wayScan.counters,
      nodeItems: nodeScan.counters.nodeItems,
      nodesInScanBbox: nodeScan.counters.nodesInScanBbox,
      invalidNodes: nodeScan.counters.invalidNodes,
    };
    pass1Ms = Date.now() - t0;
    pass1Detail = `pass 1 (three-pass): ${pass1Ms} ms, nodes in scan bbox=${counters.nodesInScanBbox}, ways accepted=${ways.length} (fallback took ${Date.now() - tFallback} ms starting at +${tFallback - t0} ms)`;
  }
  logInfo(pass1Detail);

  const tPass2 = Date.now();
  const pass2 = await scanNeededNodeCoords(parsedFile, neededNodeIds);
  const coords = pass2.coords;
  const pass2Ms = Date.now() - tPass2;

  ways.sort((a, b) => a.id - b.id);

  let segmentsTotal = 0;
  let segmentsResolved = 0;
  let missingRefs = 0;
  let waysWithMissingRefs = 0;
  const missingRefIds = new Set();

  for (const way of ways) {
    segmentsTotal += Math.max(0, way.refs.length - 1);
    let wayHasMissing = false;
    for (let i = 0; i < way.refs.length; i++) {
      if (!coords.has(way.refs[i])) {
        missingRefs++;
        missingRefIds.add(way.refs[i]);
        wayHasMissing = true;
      }
    }
    for (let i = 0; i < way.refs.length - 1; i++) {
      if (coords.has(way.refs[i]) && coords.has(way.refs[i + 1])) {
        segmentsResolved++;
      }
    }
    if (wayHasMissing) {
      waysWithMissingRefs++;
    }
  }

  const sortedNodeIds = [...coords.keys()].sort((a, b) => a - b);
  const nodes = {};
  for (const id of sortedNodeIds) {
    const coord = coords.get(id);
    nodes[id] = [coord[0], coord[1]];
  }

  const meta = {
    schemaVersion: SCHEMA_VERSION,
    extractorVersion: EXTRACTOR_VERSION,
    sourceFile: displayPath(sourcePath),
    sourceSizeBytes: sourceStat.size,
    sourceMtimeMs: Math.trunc(sourceStat.mtimeMs),
    bbox: { ...bbox },
    scanBbox: { ...scanBbox },
    bufferDeg,
    extractMode,
    orderStrategy,
  };

  const stats = {
    ...meta,
    counters: {
      ...counters,
      acceptedWays: ways.length,
      neededNodeIds: neededNodeIds.size,
      nodesMatchedPass2: pass2.matchedNodeItems,
      nodesInExtract: coords.size,
      segmentsTotal,
      segmentsResolved,
      missingRefs,
      missingRefUnique: missingRefIds.size,
      waysWithMissingRefs,
    },
    byHighway: buildByHighway(ways),
  };

  const extract = {
    meta,
    nodes,
    ways,
  };

  return {
    extract,
    stats,
    runtime: {
      pass1Ms,
      pass2Ms,
      totalMs: Date.now() - t0,
      rssMb: process.memoryUsage().rss / (1024 * 1024),
    },
  };
}

function bboxEqual(a, b) {
  return Boolean(
    a &&
      b &&
      a.minLon === b.minLon &&
      a.minLat === b.minLat &&
      a.maxLon === b.maxLon &&
      a.maxLat === b.maxLat,
  );
}

async function tryUseCache({ statsPath, extractPath, options, sourceStat, scanBbox }) {
  if (!(await pathExists(statsPath)) || !(await pathExists(extractPath))) {
    return null;
  }
  try {
    const stats = await readJson(statsPath);
    if (stats.schemaVersion !== SCHEMA_VERSION) return null;
    if (stats.extractorVersion !== EXTRACTOR_VERSION) return null;
    if (stats.sourceFile !== displayPath(options.source)) return null;
    if (stats.sourceSizeBytes !== sourceStat.size) return null;
    if (stats.sourceMtimeMs !== Math.trunc(sourceStat.mtimeMs)) return null;
    if (!bboxEqual(stats.bbox, options.bbox)) return null;
    if (!bboxEqual(stats.scanBbox, scanBbox)) return null;
    if (Math.abs(stats.bufferDeg - options.bufferDeg) > 1e-12) return null;
    if (options.osmium === 'always' && stats.extractMode !== 'osmium') {
      return null;
    }
    return stats;
  } catch {
    return null;
  }
}

function runOsmiumExtract(osmium, options, scanBbox, tempPbfPath) {
  const args = [
    'extract',
    '--bbox',
    formatBboxString(scanBbox),
    '--strategy',
    options.strategy,
    '--overwrite',
    '-o',
    tempPbfPath,
    options.source,
  ];
  logInfo(`running: ${osmium.bin} ${args.join(' ')}`);
  const result = spawnSync(osmium.bin, args, {
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.error) {
    throw new Error(
      `Failed to run osmium extract: ${result.error.code || result.error.message}`,
    );
  }
  if (result.status !== 0) {
    const stderr = `${result.stderr || ''}`.trim();
    const stdout = `${result.stdout || ''}`.trim();
    throw new Error(
      `osmium extract failed (exit ${result.status}): ${stderr || stdout || 'no output'}`,
    );
  }
  const detail = `${result.stderr || ''}`.trim();
  if (detail) {
    logInfo(`osmium: ${detail}`);
  }
}

async function runExtraction(options, sourceStat, scanBbox, outDir) {
  const osmium =
    options.osmium === 'never'
      ? { available: false, bin: 'osmium', reason: 'disabled by --no-osmium' }
      : detectOsmium();

  if (options.osmium === 'always' && !osmium.available) {
    throw new Error(
      `--osmium requested but osmium is not available (${osmium.reason || 'not found'})`,
    );
  }

  if (osmium.available) {
    logInfo(`osmium detected: ${osmium.version || '(unknown version)'}`);
    const tempPbfPath = path.join(
      outDir,
      `.cantho.osmium.tmp-${process.pid}.osm.pbf`,
    );
    const keepPbfPath = path.join(outDir, DEFAULT_EXTRACT_PBF_FILENAME);
    assertSafeOutputPath(tempPbfPath);
    assertSafeOutputPath(keepPbfPath);

    try {
      runOsmiumExtract(osmium, options, scanBbox, tempPbfPath);
      const result = await extractFromPbf(tempPbfPath, {
        scanBbox,
        bbox: options.bbox,
        bufferDeg: options.bufferDeg,
        sourcePath: options.source,
        sourceStat,
        extractMode: 'osmium',
      });
      if (options.keepPbf) {
        await moveFileAtomic(tempPbfPath, keepPbfPath);
        logInfo(`kept osmium extract at ${displayPath(keepPbfPath)}`);
      }
      return result;
    } finally {
      try {
        await fsp.unlink(tempPbfPath);
      } catch {
        // Temporary PBF may have been moved or never created.
      }
    }
  }

  logInfo(
    `osmium not used (${osmium.reason || 'not found'}); using two-pass PBF streaming`,
  );
  return extractFromPbf(options.source, {
    scanBbox,
    bbox: options.bbox,
    bufferDeg: options.bufferDeg,
    sourcePath: options.source,
    sourceStat,
    extractMode: 'pbf-stream',
  });
}

function printSummary(stats, runtime) {
  const c = stats.counters;
  logInfo(
    `summary: mode=${stats.extractMode} order=${stats.orderStrategy} nodes=${c.nodesInExtract} ways=${c.acceptedWays} segments=${c.segmentsResolved}/${c.segmentsTotal} missingRefs=${c.missingRefs} (unique ${c.missingRefUnique})`,
  );
  if (runtime) {
    logInfo(
      `timing: pass1=${formatDurationMs(runtime.pass1Ms)} pass2=${formatDurationMs(runtime.pass2Ms)} total=${formatDurationMs(runtime.totalMs)} rss=${runtime.rssMb.toFixed(1)} MB`,
    );
  }
}

/**
 * CLI entry point.
 *
 * @param {string[]} [argv]
 */
export async function main(argv = process.argv.slice(2)) {
  const options = parseExtractArgs(argv);
  if (options.help) {
    console.log(usage());
    return;
  }

  const extractPath = path.join(options.outDir, DEFAULT_EXTRACT_FILENAME);
  const statsPath = path.join(options.outDir, DEFAULT_EXTRACT_STATS_FILENAME);
  assertSafeOutputPath(extractPath);
  assertSafeOutputPath(statsPath);

  let sourceStat;
  try {
    sourceStat = await fsp.stat(options.source);
  } catch (error) {
    throw new Error(
      `Cannot read source PBF ${options.source}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!sourceStat.isFile()) {
    throw new Error(`Source path is not a file: ${options.source}`);
  }

  const scanBbox = expandBbox(options.bbox, options.bufferDeg);

  if (!options.force) {
    const cachedStats = await tryUseCache({
      statsPath,
      extractPath,
      options,
      sourceStat,
      scanBbox,
    });
    if (cachedStats) {
      logInfo(`cache hit: ${displayPath(extractPath)} (use --force to re-extract)`);
      printSummary(cachedStats, null);
      return;
    }
  }

  await ensureDir(options.outDir);
  const result = await runExtraction(options, sourceStat, scanBbox, options.outDir);

  await writeJsonAtomic(extractPath, result.extract, { space: 0 });
  await writeJsonAtomic(statsPath, result.stats, { space: 2 });

  logInfo(`wrote ${displayPath(extractPath)}`);
  logInfo(`wrote ${displayPath(statsPath)}`);
  printSummary(result.stats, result.runtime);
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
