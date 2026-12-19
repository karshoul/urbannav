/**
 * Shared constants and small pure helpers for the UrbanNav+ graph builder.
 *
 * Keep values here deterministic and side-effect free. No file I/O happens in
 * this module.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/** Repository root, resolved from scripts/graph-builder/src. */
export const REPO_ROOT = path.resolve(__dirname, '../../..');

export const SCHEMA_VERSION = 1;
export const EXTRACTOR_VERSION = 'extract-v1';

/** Core Can Tho bounding box specified by the project. */
export const DEFAULT_BBOX = Object.freeze({
  minLon: 105.68,
  minLat: 9.95,
  maxLon: 105.84,
  maxLat: 10.14,
});

/**
 * Extra margin (degrees) applied to the scan bbox so roads/bridges crossing
 * the boundary are not cut at the edge.
 */
export const DEFAULT_BUFFER_DEG = 0.005;

/** `highway` classes kept by the graph builder. */
export const HIGHWAY_WHITELIST = Object.freeze([
  'motorway',
  'trunk',
  'primary',
  'secondary',
  'tertiary',
  'unclassified',
  'residential',
  'living_street',
  'service',
  'footway',
  'cycleway',
  'path',
  'construction',
]);

export const HIGHWAY_SET = new Set(HIGHWAY_WHITELIST);

/**
 * OSM tags retained in `cantho_extract.json`. Everything else is discarded to
 * keep the intermediate artifact small and deterministic.
 */
export const EXTRACT_TAG_KEYS = Object.freeze([
  'highway',
  'name',
  'oneway',
  'junction',
  'construction',
  'access',
  'motor_vehicle',
  'foot',
  'hgv',
  'surface',
  'service',
]);

export const EXTRACT_TAG_KEY_SET = new Set(EXTRACT_TAG_KEYS);

export const DEFAULT_SOURCE_PATH = path.join(
  REPO_ROOT,
  'data',
  'raw',
  'vietnam-latest.osm.pbf',
);

export const DEFAULT_OSM_DIR = path.join(REPO_ROOT, 'data', 'osm');

/** Directory that must never be written to. */
export const RAW_DATA_DIR = path.join(REPO_ROOT, 'data', 'raw');

export const DEFAULT_EXTRACT_FILENAME = 'cantho_extract.json';
export const DEFAULT_EXTRACT_STATS_FILENAME = 'extract_stats.json';
export const DEFAULT_EXTRACT_PBF_FILENAME = 'cantho.osm.pbf';
export const DEFAULT_GRAPH_FILENAME = 'cantho_graph.json';
export const DEFAULT_GRAPH_STATS_FILENAME = 'graph_stats.json';
export const DEFAULT_VALIDATION_FILENAME = 'graph_validation.json';
export const DEFAULT_BENCHMARK_FILENAME = 'benchmark_results.json';

export const OSMIUM_STRATEGIES = Object.freeze([
  'complete_ways',
  'smart',
  'simple',
]);

/** Supported travel profiles (in fixed output order). */
export const PROFILES = Object.freeze(['motorbike', 'car', 'foot']);
export const PROFILE_SET = new Set(PROFILES);

/**
 * Base speed estimates in km/h, keyed by highway class and profile.
 * 0 means the profile is not allowed on that class; its base_time_s is null.
 * These are initial estimates for the pilot and can be tuned here.
 */
const RAW_HIGHWAY_SPEED_KMH = {
  motorway: { motorbike: 60, car: 80, foot: 0 },
  trunk: { motorbike: 55, car: 70, foot: 0 },
  primary: { motorbike: 45, car: 55, foot: 4 },
  secondary: { motorbike: 40, car: 45, foot: 4 },
  tertiary: { motorbike: 35, car: 40, foot: 4 },
  unclassified: { motorbike: 30, car: 35, foot: 5 },
  residential: { motorbike: 25, car: 25, foot: 5 },
  living_street: { motorbike: 15, car: 15, foot: 5 },
  service: { motorbike: 15, car: 15, foot: 4 },
  footway: { motorbike: 0, car: 0, foot: 5 },
  cycleway: { motorbike: 0, car: 0, foot: 5 },
  path: { motorbike: 0, car: 0, foot: 4 },
  construction: { motorbike: 10, car: 10, foot: 3 },
};

export const HIGHWAY_SPEED_KMH = Object.freeze(
  Object.fromEntries(
    Object.entries(RAW_HIGHWAY_SPEED_KMH).map(([highway, speeds]) => [
      highway,
      Object.freeze({ ...speeds }),
    ]),
  ),
);

for (const highway of HIGHWAY_WHITELIST) {
  if (!HIGHWAY_SPEED_KMH[highway]) {
    throw new Error(`Missing speed table entry for highway "${highway}"`);
  }
}

/** Max base speed per profile across all highway classes (km/h). */
export const PROFILE_MAX_SPEED_KMH = Object.freeze(
  Object.fromEntries(
    PROFILES.map((profile) => [
      profile,
      Math.max(...HIGHWAY_WHITELIST.map((hw) => HIGHWAY_SPEED_KMH[hw][profile])),
    ]),
  ),
);

/**
 * Basic flood thresholds (cm) used by the routing cost layer.
 * Depth strictly greater than the threshold makes the edge impassable for
 * that profile.
 */
export const FLOOD_THRESHOLDS_CM = Object.freeze({
  motorbike: 30,
  car: 50,
  foot: 10,
});

/** Slowdown divisor: cost multiplier is 1 + depthCm / divisor. */
export const FLOOD_SLOWDOWN_DIVISOR_CM = 20;

/** Maximum cost discount from full shade (0..1). */
export const SHADE_MAX_DISCOUNT = 0.2;

/** Haversine mean Earth radius in metres. */
export const EARTH_RADIUS_M = 6371008.8;

/**
 * Round a number to fixed decimal places for deterministic JSON output.
 *
 * @param {number} value
 * @param {number} [digits]
 * @returns {number}
 */
export function roundTo(value, digits = 3) {
  const factor = 10 ** digits;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

/**
 * Expand a bbox by `bufferDeg` on every side.
 *
 * @param {{minLon:number,minLat:number,maxLon:number,maxLat:number}} bbox
 * @param {number} bufferDeg
 * @returns {{minLon:number,minLat:number,maxLon:number,maxLat:number}}
 */
export function expandBbox(bbox, bufferDeg) {
  return {
    minLon: roundCoord(bbox.minLon - bufferDeg),
    minLat: roundCoord(bbox.minLat - bufferDeg),
    maxLon: roundCoord(bbox.maxLon + bufferDeg),
    maxLat: roundCoord(bbox.maxLat + bufferDeg),
  };
}

/**
 * Avoid float noise such as 105.68 - 0.005 = 105.67499999999998 in metadata.
 *
 * @param {number} value
 * @returns {number}
 */
function roundCoord(value) {
  return Math.round(value * 1e9) / 1e9;
}

/**
 * Validate a bbox object.
 *
 * @param {any} bbox
 * @returns {{minLon:number,minLat:number,maxLon:number,maxLat:number}}
 */
export function validateBbox(bbox) {
  const keys = ['minLon', 'minLat', 'maxLon', 'maxLat'];
  if (!bbox || typeof bbox !== 'object') {
    throw new Error('bbox must be an object with minLon, minLat, maxLon, maxLat');
  }
  for (const key of keys) {
    if (typeof bbox[key] !== 'number' || !Number.isFinite(bbox[key])) {
      throw new Error(`bbox.${key} must be a finite number`);
    }
  }
  const normalized = {
    minLon: bbox.minLon,
    minLat: bbox.minLat,
    maxLon: bbox.maxLon,
    maxLat: bbox.maxLat,
  };
  if (normalized.minLon >= normalized.maxLon) {
    throw new Error('bbox.minLon must be smaller than bbox.maxLon');
  }
  if (normalized.minLat >= normalized.maxLat) {
    throw new Error('bbox.minLat must be smaller than bbox.maxLat');
  }
  if (normalized.minLon < -180 || normalized.maxLon > 180) {
    throw new Error('bbox longitudes must be within [-180, 180]');
  }
  if (normalized.minLat < -90 || normalized.maxLat > 90) {
    throw new Error('bbox latitudes must be within [-90, 90]');
  }
  return normalized;
}

/**
 * Inclusive point-in-bbox test.
 *
 * @param {number} lat
 * @param {number} lon
 * @param {{minLon:number,minLat:number,maxLon:number,maxLat:number}} bbox
 * @returns {boolean}
 */
export function isInBbox(lat, lon, bbox) {
  return (
    lat >= bbox.minLat &&
    lat <= bbox.maxLat &&
    lon >= bbox.minLon &&
    lon <= bbox.maxLon
  );
}

/**
 * Parse a `minLon,minLat,maxLon,maxLat` bbox string.
 *
 * @param {string} value
 * @returns {{minLon:number,minLat:number,maxLon:number,maxLat:number}}
 */
export function parseBboxString(value) {
  const parts = String(value)
    .split(',')
    .map((part) => Number(part.trim()));
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) {
    throw new Error(
      `Invalid --bbox "${value}". Expected "minLon,minLat,maxLon,maxLat".`,
    );
  }
  return validateBbox({
    minLon: parts[0],
    minLat: parts[1],
    maxLon: parts[2],
    maxLat: parts[3],
  });
}

/**
 * Format a bbox in the `minLon,minLat,maxLon,maxLat` form used by osmium.
 *
 * @param {{minLon:number,minLat:number,maxLon:number,maxLat:number}} bbox
 * @returns {string}
 */
export function formatBboxString(bbox) {
  return [bbox.minLon, bbox.minLat, bbox.maxLon, bbox.maxLat].join(',');
}
