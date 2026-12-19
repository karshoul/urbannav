import test from 'node:test';
import assert from 'node:assert/strict';

import { MinHeap } from '../src/heap.js';
import {
  DEFAULT_CONSTRUCTION_PENALTY,
  EdgeCostFn,
  constructionPenalty,
  defaultEdgeCost,
  floodDepthCm,
  shadeFactor,
  shadeScore,
} from '../src/cost.js';
import {
  astar,
  buildRouter,
  dijkstra,
  nearestNode,
  nearestNodeWithDistance,
} from '../src/routing.js';
import {
  DEFAULT_PAIRS,
  DEFAULT_SEED,
  computeLogicHash,
  median,
  mulberry32,
  parseBenchmarkArgs,
  runBenchmark,
  selectPairs,
} from '../src/benchmark.js';
import { haversineM } from '../src/build-graph.js';
import { assertValidGraph, buildTestGraph, makeExtract } from './helpers.js';

function makeSyntheticGraph({ constructionOnE2 = false, floodOnE2 = null } = {}) {
  const nodeCoords = {
    1: [10.0, 105.75],
    2: [10.0, 105.751],
    3: [10.0, 105.753],
    4: [10.002, 105.751],
    5: [10.0, 105.76],
    7: [10.011, 105.75],
    8: [10.009, 105.75],
  };
  const nodes = {};
  for (const [id, [lat, lon]] of Object.entries(nodeCoords)) {
    nodes[id] = { id: Number(id), lat, lon };
  }
  const makeEdge = (num, from, to, length, time, extra = {}) => ({
    id: `e:${num}:0:f`,
    way_id: num,
    from,
    to,
    length_m: length,
    base_speed_kmh: { motorbike: 30, car: 30, foot: 4 },
    base_time_s: { motorbike: time, car: time, foot: time },
    highway: 'residential',
    name: null,
    oneway: true,
    is_construction: false,
    ...extra,
  });
  const edges = [
    makeEdge(1, 1, 2, 110, 10),
    makeEdge(2, 2, 3, 220, 10, {
      is_construction: constructionOnE2,
      ...(floodOnE2 !== null ? { flood_depth_cm: floodOnE2 } : {}),
    }),
    makeEdge(3, 1, 4, 250, 10),
    makeEdge(4, 4, 3, 313, 10),
    makeEdge(5, 3, 5, 770, 50),
  ];
  return {
    meta: {
      schemaVersion: 1,
      generatedAt: '2026-01-01T00:00:00.000Z',
    },
    nodes,
    edges,
  };
}

// ---------------------------------------------------------------------------
// heap.js
// ---------------------------------------------------------------------------

test('MinHeap orders by priority, then tie, then insertion sequence', () => {
  const heap = new MinHeap();
  const a = heap.push(5, 'a', 2);
  const b = heap.push(3, 'b', 10);
  const c = heap.push(3, 'c', 1);
  const d = heap.push(3, 'd', 1);
  heap.push(1, 'e', 99);
  assert.equal(a.item, 'a');
  assert.equal(b.item, 'b');
  assert.equal(c.item, 'c');
  assert.equal(d.item, 'd');

  const order = [];
  while (!heap.isEmpty()) {
    order.push(heap.pop().item);
  }
  assert.deepEqual(order, ['e', 'c', 'd', 'b', 'a']);
  assert.equal(heap.pop(), undefined);
});

test('MinHeap supports lazy deletion via invalidate and isValid predicate', () => {
  const heap = new MinHeap();
  const stale = heap.push(1, 'stale');
  const keep = heap.push(2, 'keep');
  heap.invalidate(stale);
  assert.equal(heap.size, 2);
  assert.equal(heap.peek().item, 'keep');
  assert.equal(heap.pop().item, 'keep');
  assert.equal(heap.pop(), undefined);
  assert.equal(keep.valid, true);

  const versions = { x: 1, y: 1 };
  const filtered = new MinHeap({
    isValid: (entry) => entry.item.version === versions[entry.item.node],
  });
  filtered.push(1, { node: 'x', version: 1 });
  filtered.push(2, { node: 'y', version: 1 });
  versions.x = 2; // invalidate old x entry lazily
  const first = filtered.pop();
  assert.equal(first.item.node, 'y');
  assert.equal(filtered.pop(), undefined);

  assert.throws(() => heap.push(Number.NaN, 'bad'), TypeError);
});

// ---------------------------------------------------------------------------
// cost.js
// ---------------------------------------------------------------------------

test('floodDepthCm applies thresholds and slowdown factor', () => {
  assert.equal(floodDepthCm(0, 'motorbike'), 1);
  assert.equal(floodDepthCm(15, 'motorbike'), 1 + 15 / 20);
  assert.equal(floodDepthCm(30, 'motorbike'), 2.5); // equal to threshold is passable
  assert.equal(floodDepthCm(30.001, 'motorbike'), Infinity);
  assert.equal(floodDepthCm(50, 'car'), 3.5);
  assert.equal(floodDepthCm(50.1, 'car'), Infinity);
  assert.equal(floodDepthCm(10, 'foot'), 1.5);
  assert.equal(floodDepthCm(10.1, 'foot'), Infinity);
  assert.equal(floodDepthCm(-5, 'foot'), 1);
  assert.throws(() => floodDepthCm(10, 'bike'), /Unknown profile/);
});

test('constructionPenalty and shadeScore/shadeFactor follow plan', () => {
  assert.equal(DEFAULT_CONSTRUCTION_PENALTY, 1.5);
  assert.equal(constructionPenalty({ is_construction: false }), 1);
  assert.equal(constructionPenalty({ is_construction: true }), 1.5);
  assert.equal(constructionPenalty({ is_construction: true }, 2), 2);
  assert.equal(constructionPenalty(null), 1);

  assert.equal(shadeScore(-1), 0);
  assert.equal(shadeScore(0), 0);
  assert.equal(shadeScore(0.5), 0.5);
  assert.equal(shadeScore(1), 1);
  assert.equal(shadeScore(1.5), 1);
  assert.equal(shadeScore(Number.NaN), 0);
  assert.equal(shadeScore({ shade: 0.25 }), 0.25);
  assert.equal(shadeScore({ shadeScore: 2 }), 1);

  assert.equal(shadeFactor(0), 1);
  assert.equal(shadeFactor(1), 0.8); // max 20% discount
  assert.equal(shadeFactor(2), 0.8);
  assert.equal(shadeFactor(-2), 1);
});

test('defaultEdgeCost combines base time, flood, construction and shade', () => {
  const edge = {
    base_time_s: { motorbike: 10, car: 5, foot: null },
    is_construction: true,
    length_m: 100,
  };
  assert.equal(defaultEdgeCost(edge, 'motorbike'), 15); // 10 * 1.5
  assert.equal(defaultEdgeCost(edge, 'motorbike', { shade: 1 }), 12); // * 0.8
  assert.ok(
    Math.abs(
      defaultEdgeCost(edge, 'car', { floodDepthCm: 30, shade: 0.5 }) -
        5 * 2.5 * 1.5 * 0.9,
    ) < 1e-9,
  );
  assert.equal(defaultEdgeCost(edge, 'foot'), Infinity); // null base time
  assert.equal(
    defaultEdgeCost(edge, 'motorbike', { floodDepthCm: 31 }),
    Infinity,
  );
  assert.equal(
    defaultEdgeCost(edge, { profile: 'motorbike', constructionPenalty: 2 }),
    20,
  );
  assert.equal(defaultEdgeCost(edge, 'motorbike', { shade: 5 }), 12);
  assert.throws(() => defaultEdgeCost(edge, 'plane'), /Unknown profile/);

  const costFn = EdgeCostFn({ profile: 'motorbike', floodDepthCm: 10 });
  assert.equal(costFn.profile, 'motorbike');
  assert.equal(costFn(edge), 10 * 1.5 * 1.5);
  assert.equal(costFn.cost(edge), 10 * 1.5 * 1.5);
  assert.equal(costFn(edge, { floodDepthCm: 40 }), Infinity);
  assert.equal(EdgeCostFn('car')({ base_time_s: { car: 5 } }), 5);
});

// ---------------------------------------------------------------------------
// routing.js
// ---------------------------------------------------------------------------

test('buildRouter builds deterministic CSR and nearestNode finds closest node', () => {
  const graph = makeSyntheticGraph();
  const router = buildRouter(graph, { profile: 'motorbike' });
  assert.deepEqual(router.nodeIds, [1, 2, 3, 4, 5, 7, 8]);
  assert.equal(router.arcCount, graph.edges.length);

  // Arcs grouped by sorted node index and sorted by target id.
  const arcsOf1 = [];
  for (let i = router.offsets[0]; i < router.offsets[1]; i++) {
    arcsOf1.push(router.targets[i]);
  }
  assert.deepEqual(arcsOf1, [1, 3]); // node ids 2 and 4 -> indices 1 and 3
  const idx2 = router.nodeIds.indexOf(2);
  const idx3 = router.nodeIds.indexOf(3);
  assert.equal(router.targets[router.offsets[idx2]], idx3);
  // Node 5 has no outgoing arcs.
  const idx5 = router.nodeIds.indexOf(5);
  assert.equal(router.offsets[idx5], router.offsets[idx5 + 1]);

  // Reversing input edges gives the same CSR ordering.
  const reversed = { ...graph, edges: [...graph.edges].reverse() };
  const router2 = buildRouter(reversed, { profile: 'motorbike' });
  assert.deepEqual([...router.targets], [...router2.targets]);
  assert.deepEqual(
    router.edgeRefs.map((edge) => edge.id),
    router2.edgeRefs.map((edge) => edge.id),
  );

  assert.equal(router.nearestNode(10.0, 105.7531), 3);
  assert.equal(nearestNode(router, 10.0, 105.76), 5);
  // Equidistant tie between node 7 (lat 10.011) and node 8 (lat 10.009):
  // smaller node id (7) wins.
  const info = nearestNodeWithDistance(router, 10.01, 105.75);
  assert.equal(info.nodeId, 7);
  assert.ok(Math.abs(info.distanceM - haversineM(10.01, 105.75, 10.011, 105.75)) < 1e-6);
  assert.equal(router.nearestNodeWithDistance(10.01, 105.75).nodeId, 7);
});

test('dijkstra routes deterministically, respects direction and picks cheapest path', () => {
  const graph = makeSyntheticGraph();
  const router = buildRouter(graph, { profile: 'motorbike' });

  const result = router.dijkstra(1, 3);
  assert.equal(result.found, true);
  assert.equal(result.cost, 20);
  assert.deepEqual(result.path, [1, 2, 3]); // deterministic tie-break
  assert.equal(result.edges.length, 2);
  assert.ok(result.distanceM > 0);

  // Same result on repeated runs and standalone function.
  for (let i = 0; i < 5; i++) {
    assert.deepEqual(router.dijkstra(1, 3), result);
  }
  assert.deepEqual(dijkstra(router, 1, 3), result);

  // Route to the far node follows the only directed edge 3 -> 5.
  const toFar = router.dijkstra(1, 5);
  assert.equal(toFar.found, true);
  assert.equal(toFar.cost, 70);
  assert.deepEqual(toFar.path, [1, 2, 3, 5]);

  // Reverse direction 5 -> 1 does not exist (one-way edge 3 -> 5).
  const impossible = router.dijkstra(5, 1);
  assert.equal(impossible.found, false);
  assert.equal(impossible.cost, null);
  assert.deepEqual(impossible.path, []);
  assert.deepEqual(impossible.edges, []);

  // Start == goal.
  const trivial = router.dijkstra(3, 3);
  assert.equal(trivial.found, true);
  assert.equal(trivial.cost, 0);
  assert.deepEqual(trivial.path, [3]);
  assert.deepEqual(trivial.edges, []);

  assert.throws(() => router.dijkstra(999, 1), /Unknown start node id/);
  assert.throws(() => router.dijkstra(1, 999), /Unknown goal node id/);
});

test('construction and flood costs change route choice; flood above threshold blocks', () => {
  const constructionGraph = makeSyntheticGraph({ constructionOnE2: true });
  const constructionRouter = buildRouter(constructionGraph, {
    profile: 'motorbike',
  });
  const via4 = constructionRouter.dijkstra(1, 3);
  assert.equal(via4.found, true);
  assert.deepEqual(via4.path, [1, 4, 3]);
  assert.equal(via4.cost, 20); // via 2 costs 10 + 15 = 25

  const floodGraph = makeSyntheticGraph({ floodOnE2: 40 });
  const floodRouter = buildRouter(floodGraph, { profile: 'motorbike' });
  const bypass = floodRouter.dijkstra(1, 3);
  assert.equal(bypass.found, true);
  assert.deepEqual(bypass.path, [1, 4, 3]);

  const floodedBoth = makeSyntheticGraph({ floodOnE2: 40 });
  // Also flood edge 4 via a global depth: both branches impassable.
  const blockedRouter = buildRouter(floodedBoth, {
    profile: 'motorbike',
    floodDepthCm: 40,
  });
  const blocked = blockedRouter.dijkstra(1, 3);
  assert.equal(blocked.found, false);
  assert.equal(blocked.cost, null);
});

test('astar heuristic uses minCostFactor and matches dijkstra on all pairs', () => {
  const graph = makeSyntheticGraph();
  const router = buildRouter(graph, { profile: 'motorbike' });

  let expectedFactor = 0;
  for (let i = 0; i < router.arcCount; i++) {
    const cost = router.arcCosts[i];
    if (Number.isFinite(cost) && cost > 0) {
      expectedFactor = Math.max(expectedFactor, router.arcLengths[i] / cost);
    }
  }
  assert.ok(Math.abs(router.minCostFactor - expectedFactor) < 1e-12);

  for (const from of router.nodeIds) {
    for (const to of router.nodeIds) {
      const d = router.dijkstra(from, to);
      const a = router.astar(from, to);
      assert.equal(a.found, d.found, `reachability mismatch ${from}->${to}`);
      if (d.found) {
        assert.ok(
          Math.abs(d.cost - a.cost) <= 1e-9,
          `cost mismatch ${from}->${to}: ${d.cost} vs ${a.cost}`,
        );
      }
    }
  }

  const d = router.dijkstra(1, 5);
  const a = router.astar(1, 5);
  assert.equal(a.found, true);
  assert.ok(Math.abs(a.cost - d.cost) <= 1e-9);
  assert.ok(a.expandedNodes <= d.expandedNodes);
  assert.equal(a.algorithm, 'astar');

  // Standalone astar with a custom cost function.
  const customA = astar(router, 1, 3, {
    costFn: (edge) => (edge.way_id === 2 ? 100 : 10),
  });
  assert.equal(customA.found, true);
  assert.deepEqual(customA.path, [1, 4, 3]);
  assert.equal(customA.cost, 20);
});

test('router works with M1-M3 buildTestGraph output', () => {
  const extract = makeExtract({
    nodes: {
      10: [10.0, 105.75],
      11: [10.001, 105.75],
      12: [10.002, 105.75],
    },
    ways: [
      { id: 500, refs: [10, 11], tags: { highway: 'residential' } },
      {
        id: 501,
        refs: [11, 12],
        tags: { highway: 'residential', oneway: 'yes' },
      },
    ],
  });
  const { graph } = buildTestGraph(extract);
  assertValidGraph(graph);
  const router = buildRouter(graph, { profile: 'motorbike' });
  const route = router.dijkstra(10, 12);
  assert.equal(route.found, true);
  assert.deepEqual(route.path, [10, 11, 12]);
  assert.equal(router.dijkstra(12, 10).found, false);
  const a = router.astar(10, 12);
  assert.equal(a.found, true);
  assert.ok(Math.abs(a.cost - route.cost) <= 1e-9);
});

// ---------------------------------------------------------------------------
// benchmark.js
// ---------------------------------------------------------------------------

test('mulberry32 is deterministic, seeded and in [0, 1)', () => {
  const a = mulberry32(42);
  const b = mulberry32(42);
  const c = mulberry32(43);
  const seqA = Array.from({ length: 8 }, () => a());
  const seqB = Array.from({ length: 8 }, () => b());
  const seqC = Array.from({ length: 8 }, () => c());
  assert.deepEqual(seqA, seqB);
  assert.notDeepEqual(seqA, seqC);
  for (const value of seqA) {
    assert.ok(value >= 0 && value < 1);
  }
});

test('selectPairs is deterministic, seeded, unique and >= minDistanceM', () => {
  const nodes = {};
  for (let i = 1; i <= 8; i++) {
    nodes[i] = { id: i, lat: 10 + i * 0.02, lon: 105.75 };
  }
  const graph = { nodes, edges: [] };

  const first = selectPairs(graph, { pairs: 10, seed: 7, minDistanceM: 500 });
  const second = selectPairs(graph, { pairs: 10, seed: 7, minDistanceM: 500 });
  assert.deepEqual(first, second);
  assert.equal(first.length, 10);
  const keys = new Set(first.map((pair) => `${pair.from}>${pair.to}`));
  assert.equal(keys.size, 10);
  for (const pair of first) {
    assert.notEqual(pair.from, pair.to);
    assert.ok(pair.straightLineDistanceM >= 500);
  }
  assert.throws(
    () => selectPairs(graph, { pairs: 1, seed: 7, minDistanceM: 1e9 }),
    /Unable to sample/,
  );
});

test('median returns middle/average for odd/even counts', () => {
  assert.equal(median([]), null);
  assert.equal(median([5]), 5);
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([1, 2, 3, 4]), 2.5);
});

test('parseBenchmarkArgs defaults to 60 pairs and parses options', () => {
  const defaults = parseBenchmarkArgs([]);
  assert.equal(defaults.pairs, DEFAULT_PAIRS);
  assert.equal(defaults.pairs, 60);
  assert.equal(defaults.seed, DEFAULT_SEED);
  assert.equal(defaults.minDistanceM, 500);
  assert.equal(defaults.profile, 'motorbike');

  const parsed = parseBenchmarkArgs([
    '--pairs',
    '42',
    '--seed',
    '99',
    '--profile',
    'car',
    '--min-distance-m',
    '600',
    '--warmup',
    '2',
  ]);
  assert.equal(parsed.pairs, 42);
  assert.equal(parsed.seed, 99);
  assert.equal(parsed.profile, 'car');
  assert.equal(parsed.minDistanceM, 600);
  assert.equal(parsed.warmup, 2);
  assert.equal(parseBenchmarkArgs(['60']).pairs, 60);
  assert.throws(() => parseBenchmarkArgs(['--pairs', '0']), /Invalid value/);
  assert.throws(() => parseBenchmarkArgs(['--unknown']), /Unknown argument/);
});

test('runBenchmark checks Dijkstra/A* equality and stable logic hash', () => {
  const graph = makeSyntheticGraph();
  const options = {
    graphPath: 'data/osm/cantho_graph.json',
    profile: 'motorbike',
    seed: 123,
    pairs: 6,
    minDistanceM: 200,
    warmup: 1,
    candidateNodeIds: [1, 3, 5],
  };
  const report1 = runBenchmark(graph, {
    ...options,
    generatedAt: '2026-01-01T00:00:00.000Z',
  });
  const report2 = runBenchmark(graph, {
    ...options,
    generatedAt: '2026-06-01T00:00:00.000Z',
  });

  assert.equal(report1.ok, true);
  assert.equal(report1.mismatchCount, 0);
  assert.deepEqual(report1.failures, []);
  assert.equal(report1.pairsRequested, 6);
  assert.equal(report1.pairs.length, 6);
  assert.deepEqual(report1.summary.pairs, 6);
  assert.ok(report1.summary.foundPairs >= 1);
  assert.ok(report1.summary.unreachablePairs >= 1);
  assert.equal(report1.summary.mismatchCount, 0);
  assert.ok(report1.summary.maxAbsCostDiff <= 1e-6);
  // Deterministic logical hash ignores generatedAt and timing fields.
  assert.equal(report1.logicHash, report2.logicHash);
  assert.equal(computeLogicHash(report1), report1.logicHash);

  // Mutating timestamps/timings must not change the logic hash.
  const tampered = JSON.parse(JSON.stringify(report1));
  tampered.generatedAt = '2099-12-31T23:59:59.000Z';
  tampered.pairs[0].dijkstraMs = 9999;
  tampered.pairs[0].astarMs = 8888;
  tampered.summary.dijkstraMedianMs = 123456;
  tampered.summary.timeRatio = 0.1;
  assert.equal(computeLogicHash(tampered), report1.logicHash);

  // Changing a logical result does change the hash.
  const changed = JSON.parse(JSON.stringify(report1));
  changed.pairs[0].costDijkstra = 1.234567;
  assert.notEqual(computeLogicHash(changed), report1.logicHash);
});
