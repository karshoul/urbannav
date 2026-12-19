/**
 * Route validation and A* execution using the graph-builder cost/overlay layer.
 */

import {
  PROFILES,
  PROFILE_SET,
  roundTo,
} from '../../../scripts/graph-builder/src/constants.js';
import { createOverlayCostFn } from '../../../scripts/graph-builder/src/overlays.js';

export class ValidationError extends Error {
  constructor(message, details = []) {
    super(message);
    this.name = 'ValidationError';
    this.statusCode = 400;
    this.details = details;
  }
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parsePoint(value, field, errors) {
  if (!Array.isArray(value) || value.length !== 2) {
    errors.push(`${field} must be an array [lat, lon]`);
    return null;
  }
  const [lat, lon] = value;
  if (
    typeof lat !== 'number' ||
    !Number.isFinite(lat) ||
    typeof lon !== 'number' ||
    !Number.isFinite(lon)
  ) {
    errors.push(`${field} must contain two finite numbers [lat, lon]`);
    return null;
  }
  if (lat < -90 || lat > 90) {
    errors.push(`${field}[0] (lat) must be within [-90, 90]`);
  }
  if (lon < -180 || lon > 180) {
    errors.push(`${field}[1] (lon) must be within [-180, 180]`);
  }
  return { lat, lon };
}

/**
 * Validate a /api/route or /api/route/compare request body.
 *
 * @param {any} body
 * @param {any} runtime
 */
export function validateRouteInput(body, runtime) {
  if (!isPlainObject(body)) {
    throw new ValidationError('Request body must be a JSON object', [
      'body must be a JSON object',
    ]);
  }

  const errors = [];
  const from = parsePoint(body.from, 'from', errors);
  const to = parsePoint(body.to, 'to', errors);

  let profile;
  if (typeof body.profile !== 'string' || body.profile.length === 0) {
    errors.push(`profile is required and must be one of: ${PROFILES.join(', ')}`);
  } else if (!PROFILE_SET.has(body.profile)) {
    errors.push(
      `profile "${body.profile}" is invalid; expected one of: ${PROFILES.join(', ')}`,
    );
  } else {
    profile = body.profile;
  }

  const availableScenarios = runtime.scenarioIds;
  let scenario;
  if (typeof body.scenario !== 'string' || body.scenario.length === 0) {
    errors.push(
      `scenario is required and must be one of: ${availableScenarios.join(', ')}`,
    );
  } else if (!runtime.layers.hasScenario(body.scenario)) {
    errors.push(
      `scenario "${body.scenario}" is invalid; expected one of: ${availableScenarios.join(', ')}`,
    );
  } else {
    scenario = body.scenario;
  }

  let avoidConstruction = false;
  if (body.avoidConstruction !== undefined) {
    if (typeof body.avoidConstruction !== 'boolean') {
      errors.push('avoidConstruction must be a boolean');
    } else {
      avoidConstruction = body.avoidConstruction;
    }
  }

  let shadeWeight;
  if (body.shadeWeight !== undefined) {
    if (
      typeof body.shadeWeight !== 'number' ||
      !Number.isFinite(body.shadeWeight) ||
      body.shadeWeight < 0 ||
      body.shadeWeight > 1
    ) {
      errors.push('shadeWeight must be a finite number in [0, 1]');
    } else {
      shadeWeight = body.shadeWeight;
    }
  }

  if (errors.length > 0) {
    throw new ValidationError(errors[0], errors);
  }

  return {
    from,
    to,
    profile,
    scenario,
    avoidConstruction,
    ...(shadeWeight !== undefined ? { shadeWeight } : {}),
  };
}

function snapPoint(router, point) {
  const snap = router.nearestNodeWithDistance(point.lat, point.lon);
  if (!snap) {
    throw new Error('Graph contains no routable nodes');
  }
  return snap;
}

function formatSnap(input, snap) {
  return {
    input: [input.lat, input.lon],
    nodeId: snap.nodeId,
    lat: snap.lat,
    lon: snap.lon,
    distanceM: roundTo(snap.distanceM, 3),
  };
}

function nodeCoordinate(router, nodeId) {
  const index = router.indexOf.get(nodeId);
  if (index === undefined) {
    throw new Error(`Unknown node id in route path: ${nodeId}`);
  }
  return [router.lons[index], router.lats[index]];
}

function computeRoute(runtime, params, scenarioId) {
  const { profile, avoidConstruction, shadeWeight, from, to } = params;
  const layers = avoidConstruction
    ? runtime.layers
    : runtime.floodOnlyLayers;

  const costFn = createOverlayCostFn(layers, {
    scenarioId,
    profile,
    ...(shadeWeight !== undefined ? { shade: shadeWeight } : {}),
  });

  const fromSnap = snapPoint(runtime.router, from);
  const toSnap = snapPoint(runtime.router, to);

  const result = runtime.router.astar(fromSnap.nodeId, toSnap.nodeId, {
    costFn,
  });

  let timeS = 0;
  let floodedEdges = 0;
  let constructionEdges = 0;
  let maxFloodDepthCm = 0;

  for (const edge of result.edges) {
    const edgeTime =
      edge && edge.base_time_s && typeof edge.base_time_s === 'object'
        ? edge.base_time_s[profile]
        : undefined;
    if (typeof edgeTime === 'number' && Number.isFinite(edgeTime)) {
      timeS += edgeTime;
    }

    // Always inspect the full overlay layers so warnings remain informative
    // even when avoidConstruction is false.
    const modifiers = runtime.layers.getEdgeModifiers(edge, { scenarioId });
    if (modifiers.floodDepthCm > 0) {
      floodedEdges++;
      if (modifiers.floodDepthCm > maxFloodDepthCm) {
        maxFloodDepthCm = modifiers.floodDepthCm;
      }
    }
    if (edge.is_construction === true || modifiers.constructionMode !== null) {
      constructionEdges++;
    }
  }

  let geometry = null;
  let geojson = null;
  if (result.found) {
    const coordinates = result.path.map((nodeId) =>
      nodeCoordinate(runtime.router, nodeId),
    );
    if (coordinates.length === 1) {
      coordinates.push([...coordinates[0]]);
    }
    geometry = { type: 'LineString', coordinates };
    geojson = {
      type: 'Feature',
      properties: {
        profile,
        scenario: scenarioId,
        avoidConstruction,
        ...(shadeWeight !== undefined ? { shadeWeight } : {}),
      },
      geometry,
    };
  }

  const warnings = [];
  if (!result.found) {
    warnings.push(
      `Không tìm thấy tuyến đường cho profile "${profile}" theo kịch bản "${scenarioId}" ` +
        '(có thể bị ngập, rào chắn thi công hoặc không liên thông).',
    );
  } else {
    if (floodedEdges > 0) {
      warnings.push(
        `Tuyến đi qua ${floodedEdges} cạnh ngập theo kịch bản "${scenarioId}" ` +
          `(độ sâu ngập lớn nhất ${maxFloodDepthCm} cm).`,
      );
    }
    if (constructionEdges > 0) {
      warnings.push(
        `Tuyến đi qua ${constructionEdges} cạnh/đoạn thi công` +
          (avoidConstruction ? ' dù đã bật tránh thi công.' : ' (avoidConstruction=false).'),
      );
    }
    const maxSnapDistanceM = Math.max(fromSnap.distanceM, toSnap.distanceM);
    if (maxSnapDistanceM > 1000) {
      warnings.push(
        `Điểm đi/đến được snap xa đồ thị (tối đa ${roundTo(maxSnapDistanceM, 1)} m).`,
      );
    }
  }

  const distanceM = result.found ? roundTo(result.distanceM, 3) : 0;
  const roundedTimeS = result.found ? roundTo(timeS, 3) : 0;
  const roundedCost = result.found ? roundTo(result.cost, 3) : null;

  if (geojson) {
    geojson.properties = {
      ...geojson.properties,
      distance_m: distanceM,
      time_s: roundedTimeS,
      cost: roundedCost,
    };
  }

  return {
    found: result.found,
    profile,
    scenario: scenarioId,
    avoidConstruction,
    shadeWeight: shadeWeight ?? null,
    algorithm: result.algorithm,
    geometry,
    geojson,
    distance_m: distanceM,
    time_s: roundedTimeS,
    cost: roundedCost,
    expandedNodes: result.expandedNodes,
    floodedEdges,
    constructionEdges,
    maxFloodDepthCm,
    warnings,
    ...(result.found ? {} : { reason: 'no_path' }),
    snap: {
      from: formatSnap(from, fromSnap),
      to: formatSnap(to, toSnap),
    },
    startNodeId: fromSnap.nodeId,
    goalNodeId: toSnap.nodeId,
    edgeCount: result.edges.length,
  };
}

/**
 * Compute one route for the validated request.
 */
export function route(runtime, body) {
  const params = validateRouteInput(body, runtime);
  return computeRoute(runtime, params, params.scenario);
}

/**
 * Compute baseline (dry_baseline) and selected-scenario routes side by side.
 */
export function compareRoutes(runtime, body) {
  const params = validateRouteInput(body, runtime);
  const baseline = computeRoute(runtime, params, 'dry_baseline');
  const selected = computeRoute(runtime, params, params.scenario);
  const bothFound = baseline.found && selected.found;

  return {
    baseline,
    scenario: selected,
    comparison: {
      baselineScenario: 'dry_baseline',
      selectedScenario: params.scenario,
      bothFound,
      distanceDeltaM: bothFound
        ? roundTo(selected.distance_m - baseline.distance_m, 3)
        : null,
      timeDeltaS: bothFound
        ? roundTo(selected.time_s - baseline.time_s, 3)
        : null,
      costDelta: bothFound
        ? roundTo(selected.cost - baseline.cost, 3)
        : null,
    },
  };
}
