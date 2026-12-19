/**
 * M4 routing core: CSR adjacency, nearest-node lookup, Dijkstra and A*.
 *
 * Determinism:
 *   - Nodes are indexed in ascending numeric node id order.
 *   - Arcs are sorted by (from index, to index, way_id, edge id) before CSR
 *     construction, so adjacency order does not depend on input edge order.
 *   - Heap entries break priority ties by ascending node id, then insertion
 *     order; equal-cost relaxations keep the first deterministic predecessor.
 *
 * A* heuristic:
 *   h(u, goal) = haversine(u, goal) / minCostFactor
 * where minCostFactor = max(length_m / cost) over passable arcs (metres per
 * cost unit, e.g. m/s when cost is seconds). This makes the Haversine
 * heuristic admissible. A tiny safety factor guards against the 3-decimal
 * rounding of length_m/base_time_s in the graph artifact.
 */

import { haversineM } from './build-graph.js';
import { EdgeCostFn, defaultEdgeCost } from './cost.js';
import { MinHeap } from './heap.js';

/** Minor shrink applied to the Haversine heuristic to stay admissible despite
 * 3-decimal rounding of stored edge lengths/times (still an admissible lower
 * bound in practice and only 0.1% weaker than the raw bound). */
export const HEURISTIC_SAFETY_FACTOR = 0.999;

function sanitizeCost(value) {
  if (
    typeof value !== 'number' ||
    Number.isNaN(value) ||
    value < 0
  ) {
    return Infinity;
  }
  return value;
}

function compareArcs(a, b) {
  if (a.fromIndex !== b.fromIndex) return a.fromIndex - b.fromIndex;
  if (a.toIndex !== b.toIndex) return a.toIndex - b.toIndex;
  const aw = typeof a.edge.way_id === 'number' ? a.edge.way_id : -1;
  const bw = typeof b.edge.way_id === 'number' ? b.edge.way_id : -1;
  if (aw !== bw) return aw - bw;
  const aid = a.edge.id === undefined ? '' : String(a.edge.id);
  const bid = b.edge.id === undefined ? '' : String(b.edge.id);
  if (aid < bid) return -1;
  if (aid > bid) return 1;
  return 0;
}

/**
 * Build an indexed router with CSR adjacency from a cantho_graph.json object.
 *
 * @param {any} graph
 * @param {{
 *   profile?: string,
 *   costFn?: ((edge:any, override?:object)=>number) | null,
 *   floodDepthCm?: number,
 *   shade?: number,
 *   constructionPenalty?: number,
 *   minCostFactor?: number,
 * }} [options]
 */
export function buildRouter(graph, options = {}) {
  if (!graph || typeof graph !== 'object') {
    throw new Error('graph must be an object');
  }
  const rawNodes =
    graph.nodes && typeof graph.nodes === 'object' ? graph.nodes : {};
  const rawEdges = Array.isArray(graph.edges) ? graph.edges : [];

  const nodeIds = [];
  for (const key of Object.keys(rawNodes)) {
    const id = Number(key);
    if (Number.isSafeInteger(id)) {
      nodeIds.push(id);
    }
  }
  nodeIds.sort((a, b) => a - b);

  const n = nodeIds.length;
  const indexOf = new Map();
  const lats = new Float64Array(n);
  const lons = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const id = nodeIds[i];
    indexOf.set(id, i);
    const node = rawNodes[String(id)];
    if (
      !node ||
      typeof node !== 'object' ||
      typeof node.lat !== 'number' ||
      !Number.isFinite(node.lat) ||
      typeof node.lon !== 'number' ||
      !Number.isFinite(node.lon)
    ) {
      throw new Error(`Node ${id} has invalid lat/lon coordinates`);
    }
    lats[i] = node.lat;
    lons[i] = node.lon;
  }

  const arcs = [];
  for (const edge of rawEdges) {
    if (!edge || typeof edge !== 'object') continue;
    const fromIndex = indexOf.get(edge.from);
    const toIndex = indexOf.get(edge.to);
    if (fromIndex === undefined || toIndex === undefined) continue;
    arcs.push({ fromIndex, toIndex, edge });
  }
  arcs.sort(compareArcs);

  const offsets = new Int32Array(n + 1);
  for (const arc of arcs) {
    offsets[arc.fromIndex + 1]++;
  }
  for (let i = 0; i < n; i++) {
    offsets[i + 1] += offsets[i];
  }

  const arcCount = arcs.length;
  const targets = new Int32Array(arcCount);
  const arcLengths = new Float64Array(arcCount);
  const edgeRefs = new Array(arcCount);
  const costFn =
    typeof options.costFn === 'function'
      ? options.costFn
      : EdgeCostFn({
          profile: options.profile ?? 'motorbike',
          ...(options.floodDepthCm !== undefined
            ? { floodDepthCm: options.floodDepthCm }
            : {}),
          ...(options.shade !== undefined ? { shade: options.shade } : {}),
          ...(options.constructionPenalty !== undefined
            ? { constructionPenalty: options.constructionPenalty }
            : {}),
        });

  const arcCosts = new Float64Array(arcCount);
  let maxSpeedFactor = 0;
  let hasZeroCost = false;
  for (let i = 0; i < arcCount; i++) {
    const arc = arcs[i];
    const edge = arc.edge;
    targets[i] = arc.toIndex;
    const length = typeof edge.length_m === 'number' ? edge.length_m : 0;
    arcLengths[i] = Number.isFinite(length) && length > 0 ? length : 0;
    edgeRefs[i] = edge;
    const cost = sanitizeCost(costFn(edge));
    arcCosts[i] = cost;
    if (Number.isFinite(cost)) {
      if (cost === 0) {
        hasZeroCost = true;
      } else if (arcLengths[i] > 0) {
        const ratio = arcLengths[i] / cost;
        if (ratio > maxSpeedFactor) maxSpeedFactor = ratio;
      }
    }
  }

  let minCostFactor;
  if (options.minCostFactor !== undefined) {
    if (
      typeof options.minCostFactor !== 'number' ||
      !Number.isFinite(options.minCostFactor) ||
      options.minCostFactor <= 0
    ) {
      throw new Error('minCostFactor must be a positive finite number');
    }
    minCostFactor = options.minCostFactor;
  } else if (hasZeroCost) {
    minCostFactor = Infinity;
  } else {
    minCostFactor = maxSpeedFactor;
  }

  const router = {
    nodeIds,
    nodeCount: n,
    arcCount,
    indexOf,
    lats,
    lons,
    offsets,
    targets,
    arcLengths,
    arcCosts,
    edgeRefs,
    profile: costFn.profile ?? options.profile ?? 'motorbike',
    costFn,
    minCostFactor,

    hasNode(nodeId) {
      const num = typeof nodeId === 'string' ? Number(nodeId) : nodeId;
      return typeof num === 'number' && Number.isSafeInteger(num) && indexOf.has(num);
    },

    nearestNode(lat, lon) {
      return nearestNode(router, lat, lon);
    },

    nearestNodeWithDistance(lat, lon) {
      return nearestNodeWithDistance(router, lat, lon);
    },

    dijkstra(startNodeId, goalNodeId, searchOptions = {}) {
      return dijkstra(router, startNodeId, goalNodeId, searchOptions);
    },

    astar(startNodeId, goalNodeId, searchOptions = {}) {
      return astar(router, startNodeId, goalNodeId, searchOptions);
    },
  };

  return router;
}

/**
 * Find the nearest node id to (lat, lon). Ties are broken by smallest node id
 * (nodes are scanned in ascending id order and only strictly closer nodes
 * replace the current best).
 *
 * @param {any} router
 * @param {number} lat
 * @param {number} lon
 * @returns {number|null}
 */
export function nearestNode(router, lat, lon) {
  const info = nearestNodeWithDistance(router, lat, lon);
  return info ? info.nodeId : null;
}

/**
 * Same as nearestNode but returns `{ nodeId, index, distanceM, lat, lon }`.
 *
 * @param {any} router
 * @param {number} lat
 * @param {number} lon
 */
export function nearestNodeWithDistance(router, lat, lon) {
  if (typeof lat !== 'number' || !Number.isFinite(lat)) {
    throw new Error('lat must be a finite number');
  }
  if (typeof lon !== 'number' || !Number.isFinite(lon)) {
    throw new Error('lon must be a finite number');
  }
  const n = router.nodeIds.length;
  if (n === 0) return null;
  let bestIndex = -1;
  let bestDistance = Infinity;
  for (let i = 0; i < n; i++) {
    const d = haversineM(lat, lon, router.lats[i], router.lons[i]);
    if (d < bestDistance) {
      bestDistance = d;
      bestIndex = i;
    }
  }
  return {
    nodeId: router.nodeIds[bestIndex],
    index: bestIndex,
    distanceM: bestDistance,
    lat: router.lats[bestIndex],
    lon: router.lons[bestIndex],
  };
}

function resolveNodeIndex(router, nodeId, label) {
  const num = typeof nodeId === 'string' ? Number(nodeId) : nodeId;
  if (typeof num !== 'number' || !Number.isSafeInteger(num)) {
    throw new Error(`Invalid ${label} node id: ${String(nodeId)}`);
  }
  const index = router.indexOf.get(num);
  if (index === undefined) {
    throw new Error(`Unknown ${label} node id: ${num}`);
  }
  return index;
}

function resolveSearchCosts(router, options) {
  let costs = router.arcCosts;
  let minCostFactor =
    options.minCostFactor !== undefined
      ? options.minCostFactor
      : router.minCostFactor;

  if (typeof options.costFn === 'function' && options.costFn !== router.costFn) {
    const arcCount = router.targets.length;
    const computed = new Float64Array(arcCount);
    let maxSpeedFactor = 0;
    let hasZeroCost = false;
    for (let i = 0; i < arcCount; i++) {
      const cost = sanitizeCost(options.costFn(router.edgeRefs[i]));
      computed[i] = cost;
      if (Number.isFinite(cost)) {
        if (cost === 0) {
          hasZeroCost = true;
        } else if (router.arcLengths[i] > 0) {
          const ratio = router.arcLengths[i] / cost;
          if (ratio > maxSpeedFactor) maxSpeedFactor = ratio;
        }
      }
    }
    costs = computed;
    if (options.minCostFactor === undefined) {
      minCostFactor = hasZeroCost ? Infinity : maxSpeedFactor;
    }
  }

  if (
    options.minCostFactor !== undefined &&
    (typeof options.minCostFactor !== 'number' ||
      !Number.isFinite(options.minCostFactor) ||
      options.minCostFactor <= 0)
  ) {
    throw new Error('minCostFactor must be a positive finite number');
  }

  return { costs, minCostFactor };
}

function heuristicCost(router, nodeIndex, goalIndex, minCostFactor) {
  if (
    typeof minCostFactor !== 'number' ||
    !Number.isFinite(minCostFactor) ||
    minCostFactor <= 0
  ) {
    return 0;
  }
  const distance = haversineM(
    router.lats[nodeIndex],
    router.lons[nodeIndex],
    router.lats[goalIndex],
    router.lons[goalIndex],
  );
  return (distance / minCostFactor) * HEURISTIC_SAFETY_FACTOR;
}

function runSearch(router, startNodeId, goalNodeId, options, useHeuristic) {
  if (!router || !router.nodeIds || !router.offsets) {
    throw new Error('router must be created by buildRouter()');
  }
  const searchOptions = options && typeof options === 'object' ? options : {};
  const algorithm = useHeuristic ? 'astar' : 'dijkstra';
  const startIndex = resolveNodeIndex(router, startNodeId, 'start');
  const goalIndex = resolveNodeIndex(router, goalNodeId, 'goal');
  const n = router.nodeIds.length;

  if (startIndex === goalIndex) {
    return {
      algorithm,
      found: true,
      cost: 0,
      path: [router.nodeIds[startIndex]],
      edges: [],
      distanceM: 0,
      expandedNodes: 1,
      pushedNodes: 1,
      minCostFactor: router.minCostFactor,
    };
  }

  const { costs, minCostFactor } = resolveSearchCosts(router, searchOptions);
  const dist = new Float64Array(n);
  dist.fill(Infinity);
  const parentNode = new Int32Array(n);
  parentNode.fill(-1);
  const parentArc = new Int32Array(n);
  parentArc.fill(-1);
  const bestEntries = new Array(n);

  const heap = new MinHeap();
  dist[startIndex] = 0;
  const startPriority = useHeuristic
    ? heuristicCost(router, startIndex, goalIndex, minCostFactor)
    : 0;
  bestEntries[startIndex] = heap.push(
    startPriority,
    { node: startIndex, g: 0 },
    router.nodeIds[startIndex],
  );

  let expandedNodes = 0;
  let pushedNodes = 1;

  for (;;) {
    const entry = heap.pop();
    if (!entry) break;
    const u = entry.item.node;
    const g = entry.item.g;
    if (g !== dist[u]) continue; // defensive stale check

    expandedNodes++;
    if (u === goalIndex) break;

    const begin = router.offsets[u];
    const end = router.offsets[u + 1];
    for (let arc = begin; arc < end; arc++) {
      const edgeCost = costs[arc];
      if (!Number.isFinite(edgeCost)) continue;
      const v = router.targets[arc];
      const nextG = g + edgeCost;
      if (nextG < dist[v]) {
        dist[v] = nextG;
        parentNode[v] = u;
        parentArc[v] = arc;
        const previousEntry = bestEntries[v];
        if (previousEntry) heap.invalidate(previousEntry);
        const priority = useHeuristic
          ? nextG + heuristicCost(router, v, goalIndex, minCostFactor)
          : nextG;
        bestEntries[v] = heap.push(
          priority,
          { node: v, g: nextG },
          router.nodeIds[v],
        );
        pushedNodes++;
      }
    }
  }

  if (!Number.isFinite(dist[goalIndex])) {
    return {
      algorithm,
      found: false,
      cost: null,
      path: [],
      edges: [],
      distanceM: 0,
      expandedNodes,
      pushedNodes,
      minCostFactor,
    };
  }

  const path = [];
  const edges = [];
  let distanceM = 0;
  let cursor = goalIndex;
  while (cursor !== -1) {
    path.push(router.nodeIds[cursor]);
    if (cursor === startIndex) break;
    const arc = parentArc[cursor];
    if (arc < 0) break;
    edges.push(router.edgeRefs[arc]);
    distanceM += router.arcLengths[arc];
    cursor = parentNode[cursor];
  }
  path.reverse();
  edges.reverse();

  return {
    algorithm,
    found: true,
    cost: dist[goalIndex],
    path,
    edges,
    distanceM,
    expandedNodes,
    pushedNodes,
    minCostFactor,
  };
}

/**
 * Dijkstra shortest path using the router's costs (or a per-call `costFn`).
 *
 * @param {any} router
 * @param {number} startNodeId
 * @param {number} goalNodeId
 * @param {{costFn?: Function, minCostFactor?: number}} [options]
 */
export function dijkstra(router, startNodeId, goalNodeId, options = {}) {
  return runSearch(router, startNodeId, goalNodeId, options, false);
}

/**
 * A* shortest path with admissible Haversine heuristic divided by
 * `minCostFactor`.
 *
 * @param {any} router
 * @param {number} startNodeId
 * @param {number} goalNodeId
 * @param {{costFn?: Function, minCostFactor?: number}} [options]
 */
export function astar(router, startNodeId, goalNodeId, options = {}) {
  return runSearch(router, startNodeId, goalNodeId, options, true);
}

/** Re-export for callers that build custom costs alongside routing. */
export { defaultEdgeCost };
