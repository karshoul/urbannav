/**
 * M4 edge cost layer for UrbanNav+.
 *
 * Cost is a generalized travel time in seconds:
 *
 *   cost = base_time_s[profile]
 *          * flood factor
 *          * construction penalty
 *          * shade discount factor
 *
 * Rules (aligned with constants.js and the M4 plan):
 *   - Flood: depth strictly greater than the profile threshold is impassable
 *     (Infinity). Otherwise multiplier = 1 + depthCm / FLOOD_SLOWDOWN_DIVISOR_CM.
 *   - Construction: multiplier = constructionPenalty when edge.is_construction.
 *   - Shade: score clamped to [0, 1]; discount at most SHADE_MAX_DISCOUNT (20%),
 *     so multiplier = 1 - SHADE_MAX_DISCOUNT * score.
 *   - A profile whose base_time_s is null/<=0 is not allowed on the edge and
 *     yields Infinity.
 */

import {
  FLOOD_SLOWDOWN_DIVISOR_CM,
  FLOOD_THRESHOLDS_CM,
  PROFILE_SET,
  SHADE_MAX_DISCOUNT,
} from './constants.js';

/** Default penalty multiplier applied to `is_construction` edges. */
export const DEFAULT_CONSTRUCTION_PENALTY = 1.5;

/**
 * @param {any} profile
 * @returns {string}
 */
function assertProfile(profile) {
  if (typeof profile !== 'string' || !PROFILE_SET.has(profile)) {
    throw new Error(
      `Unknown profile "${String(profile)}". Expected one of: motorbike, car, foot`,
    );
  }
  return profile;
}

/**
 * Flood cost multiplier for a profile.
 *
 * Depth strictly greater than FLOOD_THRESHOLDS_CM[profile] is impassable and
 * returns Infinity. Negative/non-finite depths are treated as 0 (no flood).
 *
 * @param {number} depthCm
 * @param {string} profile
 * @returns {number} multiplier (>= 1) or Infinity when impassable
 */
export function floodDepthCm(depthCm, profile) {
  const normalizedProfile = assertProfile(profile);
  const threshold = FLOOD_THRESHOLDS_CM[normalizedProfile];
  if (typeof depthCm !== 'number' || !Number.isFinite(depthCm) || depthCm <= 0) {
    return 1;
  }
  if (depthCm > threshold) {
    return Infinity;
  }
  return 1 + depthCm / FLOOD_SLOWDOWN_DIVISOR_CM;
}

/**
 * Construction penalty multiplier for an edge.
 *
 * @param {{is_construction?: boolean}|null|undefined} edge
 * @param {number} [penalty]
 * @returns {number}
 */
export function constructionPenalty(edge, penalty) {
  const isConstruction = Boolean(edge && edge.is_construction === true);
  const edgePenalty =
    edge && typeof edge.construction_penalty_multiplier === 'number'
      ? edge.construction_penalty_multiplier
      : DEFAULT_CONSTRUCTION_PENALTY;
  const resolvedPenalty =
    penalty === undefined ? edgePenalty : penalty;
  if (
    typeof resolvedPenalty !== 'number' ||
    !Number.isFinite(resolvedPenalty) ||
    resolvedPenalty < 0
  ) {
    throw new Error('constructionPenalty must be a finite number >= 0');
  }
  return isConstruction ? resolvedPenalty : 1;
}

/**
 * Normalize a shade score to [0, 1].
 *
 * Accepts a number or an edge-like object with `shade`, `shadeScore` or
 * `shade_score`. Missing/invalid/negative values clamp to 0; values >= 1
 * clamp to 1.
 *
 * @param {any} valueOrEdge
 * @returns {number}
 */
export function shadeScore(valueOrEdge) {
  let raw = valueOrEdge;
  if (valueOrEdge && typeof valueOrEdge === 'object') {
    raw =
      valueOrEdge.shade ??
      valueOrEdge.shadeScore ??
      valueOrEdge.shade_score ??
      0;
  }
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
    return 0;
  }
  if (raw >= 1) {
    return 1;
  }
  return raw;
}

/**
 * Shade cost multiplier with a maximum discount of SHADE_MAX_DISCOUNT (20%).
 * Full shade (score 1) gives 0.8; no shade gives 1.
 *
 * @param {any} valueOrEdge
 * @returns {number}
 */
export function shadeFactor(valueOrEdge) {
  return 1 - SHADE_MAX_DISCOUNT * shadeScore(valueOrEdge);
}

/**
 * Resolve `defaultEdgeCost` arguments into a normalized conditions object.
 *
 * Supported forms:
 *   defaultEdgeCost(edge, 'motorbike')
 *   defaultEdgeCost(edge, 'motorbike', { floodDepthCm, shade, constructionPenalty })
 *   defaultEdgeCost(edge, { profile, floodDepthCm, shade, constructionPenalty })
 *
 * @param {string|object|undefined} profileOrOptions
 * @param {object} [conditions]
 */
function normalizeCostOptions(profileOrOptions, conditions = {}) {
  if (typeof profileOrOptions === 'string') {
    return { ...conditions, profile: profileOrOptions };
  }
  if (profileOrOptions && typeof profileOrOptions === 'object') {
    return { ...profileOrOptions, ...conditions };
  }
  if (profileOrOptions === undefined) {
    return { profile: 'motorbike', ...conditions };
  }
  throw new Error('profile must be a string or an options object');
}

/**
 * Default edge cost function.
 *
 * @param {any} edge Graph edge with `base_time_s[profile]`.
 * @param {string|object} [profileOrOptions] Profile name or options object.
 * @param {{
 *   floodDepthCm?: number,
 *   shade?: number,
 *   constructionPenalty?: number,
 * }} [conditions]
 * @returns {number} cost in seconds, or Infinity when impassable
 */
export function defaultEdgeCost(edge, profileOrOptions, conditions = {}) {
  if (!edge || typeof edge !== 'object') {
    return Infinity;
  }
  const options = normalizeCostOptions(profileOrOptions, conditions);
  const profile = assertProfile(options.profile ?? 'motorbike');

  const baseTime =
    edge.base_time_s && typeof edge.base_time_s === 'object'
      ? edge.base_time_s[profile]
      : undefined;
  if (
    typeof baseTime !== 'number' ||
    !Number.isFinite(baseTime) ||
    baseTime <= 0
  ) {
    return Infinity;
  }

  if (
    options.closed === true ||
    options.constructionClosed === true ||
    edge.construction_closed === true ||
    edge.closed === true
  ) {
    return Infinity;
  }

  const depth =
    options.floodDepthCm !== undefined
      ? options.floodDepthCm
      : edge.flood_depth_cm !== undefined
        ? edge.flood_depth_cm
        : edge.floodDepthCm !== undefined
          ? edge.floodDepthCm
          : 0;
  const flood = floodDepthCm(depth, profile);
  if (!Number.isFinite(flood)) {
    return Infinity;
  }

  const construction = constructionPenalty(edge, options.constructionPenalty);

  const shadeSource =
    options.shade !== undefined ? options.shade : edge;
  const shade = shadeFactor(shadeSource);

  return baseTime * flood * construction * shade;
}

/**
 * Create a reusable edge cost function for a fixed profile/conditions.
 *
 * Callable as `EdgeCostFn({ profile: 'motorbike', ... })` (with or without
 * `new`). Extra per-call conditions may override configured values:
 * `costFn(edge, { floodDepthCm: 10 })`.
 *
 * @param {{
 *   profile?: string,
 *   floodDepthCm?: number,
 *   shade?: number,
 *   constructionPenalty?: number,
 * }} [options]
 * @returns {((edge:any, override?:object)=>number) & {
 *   profile: string,
 *   options: Readonly<object>,
 * }}
 */
export function EdgeCostFn(options = {}) {
  const resolvedOptions =
    typeof options === 'string' ? { profile: options } : options;
  if (!resolvedOptions || typeof resolvedOptions !== 'object') {
    throw new Error('EdgeCostFn options must be an object or profile name');
  }
  const profile = assertProfile(resolvedOptions.profile ?? 'motorbike');
  const baseOptions = Object.freeze({ ...resolvedOptions, profile });
  const fn = (edge, override = {}) =>
    defaultEdgeCost(edge, {
      ...baseOptions,
      ...(override && typeof override === 'object' ? override : {}),
    });
  fn.profile = profile;
  fn.options = baseOptions;
  fn.cost = fn;
  fn.compute = fn;
  return fn;
}

/** Convenience alias matching common naming. */
export const createEdgeCostFn = EdgeCostFn;
