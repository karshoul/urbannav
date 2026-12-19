import test from 'node:test';
import assert from 'node:assert/strict';

import {
  EdgeCostFn,
  constructionPenalty,
  defaultEdgeCost,
} from '../src/cost.js';
import {
  ModifierLayers,
  createOverlayCostFn,
  loadOverlayDatasets,
  matchOverlays,
  overlayEdgeCost,
  validateConstructionEvents,
  validateFloodScenarios,
} from '../src/overlays.js';
import { buildRouter, dijkstra } from '../src/routing.js';

function makeSyntheticOverlayGraph() {
  const coords = {
    1: [10.0, 105.75],
    2: [10.0, 105.751],
    3: [10.0, 105.752],
    4: [10.002, 105.75],
    5: [10.002, 105.751],
  };
  const nodes = {};
  for (const [id, [lat, lon]] of Object.entries(coords)) {
    nodes[id] = { id: Number(id), lat, lon };
  }
  const makeEdge = ({
    id,
    way_id,
    from,
    to,
    length_m,
    times,
    name,
    highway = 'residential',
  }) => ({
    id,
    way_id,
    from,
    to,
    length_m,
    base_speed_kmh: { motorbike: 25, car: 25, foot: 5 },
    base_time_s: {
      motorbike: times[0],
      car: times[1],
      foot: times[2],
    },
    highway,
    name,
    oneway: true,
    is_construction: false,
  });

  const edges = [
    makeEdge({
      id: 'e:100:0:f',
      way_id: 100,
      from: 1,
      to: 2,
      length_m: 110,
      times: [10, 8, 20],
      name: 'Đường A',
    }),
    makeEdge({
      id: 'e:100:1:f',
      way_id: 100,
      from: 2,
      to: 3,
      length_m: 110,
      times: [10, 8, 20],
      name: 'Đường A',
    }),
    makeEdge({
      id: 'e:101:0:f',
      way_id: 101,
      from: 1,
      to: 4,
      length_m: 222,
      times: [20, 15, 40],
      name: 'Đường B',
    }),
    makeEdge({
      id: 'e:101:1:f',
      way_id: 101,
      from: 4,
      to: 5,
      length_m: 110,
      times: [10, 8, 20],
      name: 'Đường B',
    }),
    makeEdge({
      id: 'e:101:2:f',
      way_id: 101,
      from: 5,
      to: 3,
      length_m: 250,
      times: [20, 15, 40],
      name: 'Đường B',
    }),
    makeEdge({
      id: 'e:102:0:f',
      way_id: 102,
      from: 2,
      to: 5,
      length_m: 225,
      times: [15, 12, 30],
      name: 'Đường C',
    }),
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

function makeSyntheticFloodDataset() {
  return {
    schemaVersion: 1,
    is_experimental: true,
    scenarios: [
      {
        id: 'dry_baseline',
        name: 'Dry baseline',
        zones: [
          {
            id: 'dry-all',
            name: 'All dry',
            bbox: [105.749, 9.999, 105.753, 10.003],
            depth_cm: 0,
            source_type: 'test',
            confidence: 0.9,
          },
        ],
      },
      {
        id: 'tide_moderate',
        name: 'Tide moderate',
        zones: [
          {
            id: 'mod-way100',
            name: 'Way 100',
            bbox: [105.749, 9.999, 105.753, 10.003],
            way_ids: [100],
            depth_cm: 15,
            source_type: 'test',
            confidence: 0.6,
          },
          {
            id: 'mod-overlap',
            name: 'Overlapping bbox on edge 1->2',
            bbox: [105.7501, 9.9999, 105.7509, 10.0001],
            depth_cm: 20,
            source_type: 'test',
            confidence: 0.6,
          },
          {
            id: 'mod-way102',
            name: 'Way 102',
            bbox: [105.7505, 10.001, 105.752, 10.003],
            way_ids: [102],
            depth_cm: 12,
            source_type: 'test',
            confidence: 0.6,
          },
        ],
      },
      {
        id: 'tide_peak_2025',
        name: 'Tide peak 2025',
        zones: [
          {
            id: 'peak-way100',
            name: 'Way 100 peak',
            bbox: [105.749, 9.999, 105.753, 10.003],
            way_ids: [100],
            depth_cm: 35,
            source_type: 'test',
            confidence: 0.5,
          },
          {
            id: 'peak-edge102',
            name: 'Edge 102 peak (explicit id wins over whole-area bbox)',
            bbox: [105.749, 9.999, 105.753, 10.003],
            edge_ids: ['e:102:0:f'],
            depth_cm: 60,
            source_type: 'test',
            confidence: 0.5,
          },
        ],
      },
    ],
  };
}

function makeSyntheticConstructionDataset() {
  return {
    schemaVersion: 1,
    is_experimental: true,
    events: [
      {
        id: 'evt-way100-slowdown',
        way_ids: [100],
        name: 'Đường B',
        bbox: [105.749, 9.999, 105.753, 10.003],
        mode: 'slowdown',
        penalty_multiplier: 3,
        valid_from: '2025-01-01T00:00:00Z',
        valid_to: '2025-12-31T23:59:59Z',
        source_type: 'test',
        note: 'Explicit way_id must beat bbox/name fallback',
      },
      {
        id: 'evt-edge102-closed',
        edge_ids: ['e:102:0:f'],
        mode: 'closed',
        penalty_multiplier: 1,
        valid_from: '2025-06-01T00:00:00Z',
        valid_to: '2025-06-30T23:59:59Z',
        source_type: 'test',
        note: 'Short full closure',
      },
      {
        id: 'evt-bbox-1-4',
        bbox: [105.7495, 10.0005, 105.7505, 10.0015],
        mode: 'slowdown',
        penalty_multiplier: 1.5,
        valid_from: '2025-01-01T00:00:00Z',
        valid_to: '2025-12-31T23:59:59Z',
        source_type: 'test',
        note: 'BBox event on edge 1->4',
      },
      {
        id: 'evt-name-fallback',
        way_ids: [999999],
        name: 'Đường B',
        mode: 'slowdown',
        penalty_multiplier: 1.25,
        valid_from: '2025-01-01T00:00:00Z',
        valid_to: '2025-12-31T23:59:59Z',
        source_type: 'test',
        note: 'Missing way_id falls back to road name',
      },
    ],
  };
}

function makeSyntheticDatasets() {
  return {
    flood: makeSyntheticFloodDataset(),
    construction: makeSyntheticConstructionDataset(),
    floodFile: 'test/flood.json',
    constructionFile: 'test/construction.json',
  };
}

function edgeById(graph, id) {
  return graph.edges.find((edge) => edge.id === id);
}

// ---------------------------------------------------------------------------
// Validation / schema
// ---------------------------------------------------------------------------

test('overlay dataset validators reject missing required fields with clear errors', () => {
  assert.throws(() => validateFloodScenarios(null), /root must be a JSON object/);
  assert.throws(
    () => validateFloodScenarios({}),
    /"scenarios" must be an array/,
  );
  assert.throws(
    () =>
      validateFloodScenarios({
        scenarios: [{ id: 's1', name: 'S1', zones: [{ id: 'z1', name: 'Z1', bbox: [105.7, 10, 105.8, 10.1], source_type: 't', confidence: 0.5 }] }],
      }),
    /depth_cm/,
  );
  assert.throws(
    () =>
      validateFloodScenarios({
        scenarios: [{ id: 's1', name: 'S1', zones: [{ id: 'z1', name: 'Z1', depth_cm: 10, source_type: 't', confidence: 0.5 }] }],
      }),
    /bbox is required/,
  );
  assert.throws(
    () =>
      validateFloodScenarios({
        scenarios: [{ id: 's1', name: 'S1', zones: [{ id: 'z1', name: 'Z1', bbox: [105.7, 10, 105.8, 10.1], depth_cm: 10, source_type: '', confidence: 0.5 }] }],
      }),
    /source_type/,
  );
  assert.throws(
    () =>
      validateFloodScenarios({
        scenarios: [{ id: 's1', name: 'S1', zones: [{ id: 'z1', name: 'Z1', bbox: [105.7, 10, 105.8, 10.1], depth_cm: 10, source_type: 't', confidence: 1.5 }] }],
      }),
    /confidence/,
  );

  assert.throws(
    () => validateConstructionEvents({}),
    /"events" must be an array/,
  );
  const baseEvent = {
    id: 'e1',
    way_ids: [10],
    mode: 'slowdown',
    penalty_multiplier: 1.5,
    valid_from: '2025-01-01T00:00:00Z',
    valid_to: '2025-01-02T00:00:00Z',
    source_type: 'test',
    note: 'note',
  };
  assert.throws(
    () =>
      validateConstructionEvents({
        events: [{ ...baseEvent, mode: 'unknown' }],
      }),
    /mode must be one of/,
  );
  assert.throws(
    () =>
      validateConstructionEvents({
        events: [{ ...baseEvent, penalty_multiplier: 0.5 }],
      }),
    /penalty_multiplier/,
  );
  assert.throws(
    () =>
      validateConstructionEvents({
        events: [{ ...baseEvent, valid_from: 'not-a-date' }],
      }),
    /valid_from/,
  );
  assert.throws(
    () =>
      validateConstructionEvents({
        events: [{ ...baseEvent, way_ids: undefined }],
      }),
    /at least one target/,
  );
  assert.throws(
    () =>
      validateConstructionEvents({
        events: [{ ...baseEvent, source_type: '' }],
      }),
    /source_type/,
  );
});

test('shipped experimental datasets load with required scenarios and fields', async () => {
  const datasets = await loadOverlayDatasets();
  assert.equal(datasets.flood.is_experimental, true);
  assert.equal(datasets.construction.is_experimental, true);
  assert.deepEqual(
    datasets.flood.scenarios.map((scenario) => scenario.id),
    ['dry_baseline', 'tide_moderate', 'tide_peak_2025'],
  );
  for (const scenario of datasets.flood.scenarios) {
    assert.ok(scenario.zones.length > 0);
    for (const zone of scenario.zones) {
      assert.equal(typeof zone.id, 'string');
      assert.equal(typeof zone.name, 'string');
      assert.equal(zone.bbox.length, 4);
      assert.equal(typeof zone.depth_cm, 'number');
      assert.equal(typeof zone.source_type, 'string');
      assert.equal(typeof zone.confidence, 'number');
    }
  }
  assert.ok(datasets.construction.events.length > 0);
  for (const event of datasets.construction.events) {
    assert.equal(typeof event.id, 'string');
    assert.ok(event.mode === 'slowdown' || event.mode === 'closed');
    assert.equal(typeof event.penalty_multiplier, 'number');
    assert.equal(typeof event.valid_from, 'string');
    assert.equal(typeof event.valid_to, 'string');
    assert.equal(typeof event.source_type, 'string');
    assert.equal(typeof event.note, 'string');
    assert.ok(
      Array.isArray(event.way_ids) ||
        Array.isArray(event.edge_ids) ||
        Array.isArray(event.bbox),
    );
  }
});

// ---------------------------------------------------------------------------
// Deterministic matching & coverage
// ---------------------------------------------------------------------------

test('matchOverlays matches deterministically and reports rule/edge coverage', () => {
  const graph = makeSyntheticOverlayGraph();
  const datasets = makeSyntheticDatasets();

  const first = matchOverlays(graph, datasets);
  const second = matchOverlays(graph, datasets);
  assert.ok(first.layers instanceof ModifierLayers);
  assert.deepEqual(first.coverage, second.coverage);
  assert.equal(first.coverage.total_rules, 10);
  assert.equal(first.coverage.matched_rules, 10);
  assert.equal(first.coverage.unmatched_rules, 0);
  assert.deepEqual(first.coverage.unmatched, []);

  const floodByScenario = Object.fromEntries(
    first.coverage.flood.scenarios.map((scenario) => [
      scenario.scenario_id,
      scenario,
    ]),
  );
  assert.equal(floodByScenario.dry_baseline.matched_edges, 6);
  assert.equal(floodByScenario.tide_moderate.matched_edges, 3); // edges 100x2 + 102
  assert.equal(floodByScenario.tide_peak_2025.matched_edges, 3);
  assert.equal(floodByScenario.tide_peak_2025.max_depth_cm, 60);

  const floodRules = Object.fromEntries(
    first.coverage.flood.scenarios.flatMap((scenario) =>
      scenario.rules.map((rule) => [rule.rule_id, rule]),
    ),
  );
  // Explicit edge_id / way_id takes priority over broad bbox.
  assert.equal(floodRules['peak-edge102'].match_type, 'edge_id');
  assert.equal(floodRules['peak-edge102'].matched_edge_count, 1);
  assert.deepEqual(floodRules['peak-edge102'].sample_edge_ids, [
    'e:102:0:f',
  ]);
  assert.equal(floodRules['mod-way100'].match_type, 'way_id');
  assert.equal(floodRules['mod-way100'].matched_edge_count, 2);
  assert.equal(floodRules['mod-overlap'].match_type, 'bbox');
  assert.equal(floodRules['mod-overlap'].matched_edge_count, 1);

  const constructionRules = Object.fromEntries(
    first.coverage.construction.rules.map((rule) => [rule.rule_id, rule]),
  );
  assert.equal(constructionRules['evt-way100-slowdown'].match_type, 'way_id');
  assert.equal(
    constructionRules['evt-way100-slowdown'].matched_edge_count,
    2,
  );
  assert.equal(constructionRules['evt-edge102-closed'].match_type, 'edge_id');
  assert.equal(constructionRules['evt-bbox-1-4'].match_type, 'bbox');
  assert.equal(constructionRules['evt-bbox-1-4'].matched_edge_count, 1);
  assert.equal(constructionRules['evt-name-fallback'].match_type, 'name');
  assert.equal(
    constructionRules['evt-name-fallback'].matched_edge_count,
    3,
  );

  // Reversing input edge order must not change coverage or modifiers.
  const reversedGraph = {
    ...graph,
    edges: [...graph.edges].reverse(),
  };
  const reversed = matchOverlays(reversedGraph, datasets);
  assert.deepEqual(reversed.coverage, first.coverage);
  for (const edge of graph.edges) {
    assert.deepEqual(
      reversed.layers.getEdgeModifiers(edge, {
        scenarioId: 'tide_moderate',
      }),
      first.layers.getEdgeModifiers(edge, { scenarioId: 'tide_moderate' }),
    );
    assert.deepEqual(
      reversed.layers.getEdgeModifiers(edge, {
        scenarioId: 'tide_peak_2025',
      }),
      first.layers.getEdgeModifiers(edge, { scenarioId: 'tide_peak_2025' }),
    );
  }

  // Overlapping zones take the maximum depth deterministically.
  const edge100 = edgeById(graph, 'e:100:0:f');
  const edge100b = edgeById(graph, 'e:100:1:f');
  assert.equal(
    first.layers.getEdgeModifiers(edge100, { scenarioId: 'tide_moderate' })
      .floodDepthCm,
    20,
  );
  assert.equal(
    first.layers.getEdgeModifiers(edge100b, { scenarioId: 'tide_moderate' })
      .floodDepthCm,
    15,
  );
});

test('unmatched rules are counted with deterministic sample output', () => {
  const graph = makeSyntheticOverlayGraph();
  const datasets = {
    flood: {
      scenarios: [
        {
          id: 'dry_baseline',
          name: 'Dry',
          zones: [
            {
              id: 'zone-miss',
              name: 'No matching way or area',
              bbox: [106.0, 11.0, 106.1, 11.1],
              way_ids: [123456789],
              depth_cm: 10,
              source_type: 'test',
              confidence: 0.5,
            },
          ],
        },
      ],
    },
    construction: {
      events: [
        {
          id: 'evt-miss',
          way_ids: [987654321],
          mode: 'slowdown',
          penalty_multiplier: 2,
          valid_from: '2025-01-01T00:00:00Z',
          valid_to: '2025-12-31T23:59:59Z',
          source_type: 'test',
          note: 'Missing way',
        },
      ],
    },
  };
  const { coverage } = matchOverlays(graph, datasets);
  assert.equal(coverage.total_rules, 2);
  assert.equal(coverage.matched_rules, 0);
  assert.equal(coverage.unmatched_rules, 2);
  assert.equal(coverage.unmatched.length, 2);
  assert.deepEqual(
    coverage.unmatched.map((entry) => entry.reason),
    ['no_matching_edges', 'no_matching_edges'],
  );
  assert.equal(coverage.flood.scenarios[0].matched_edges, 0);
  assert.equal(coverage.construction.matched_edges, 0);
});

// ---------------------------------------------------------------------------
// Cost semantics: flood thresholds, construction penalty, closed/validity
// ---------------------------------------------------------------------------

test('flood depth above profile threshold returns Infinity via overlay cost', () => {
  const graph = makeSyntheticOverlayGraph();
  const { layers } = matchOverlays(graph, makeSyntheticDatasets());
  const edge1 = edgeById(graph, 'e:100:0:f');
  const edge3 = edgeById(graph, 'e:101:0:f');
  const edge6 = edgeById(graph, 'e:102:0:f');

  // Outside event dates: flood only.
  const moderateMb = createOverlayCostFn(layers, {
    scenarioId: 'tide_moderate',
    profile: 'motorbike',
    at: '2024-01-01T00:00:00Z',
  });
  const moderateCar = createOverlayCostFn(layers, {
    scenarioId: 'tide_moderate',
    profile: 'car',
    at: '2024-01-01T00:00:00Z',
  });
  const moderateFoot = createOverlayCostFn(layers, {
    scenarioId: 'tide_moderate',
    profile: 'foot',
    at: '2024-01-01T00:00:00Z',
  });
  // edge1 depth 20 -> motorbike 10 * (1 + 20/20) = 20.
  assert.equal(moderateMb(edge1), 20);
  // depth 20 <= car threshold 50 -> 8 * 2 = 16.
  assert.equal(moderateCar(edge1), 16);
  // depth 20 > foot threshold 10 -> Infinity.
  assert.equal(moderateFoot(edge1), Infinity);

  const peakMb = createOverlayCostFn(layers, {
    scenarioId: 'tide_peak_2025',
    profile: 'motorbike',
    at: '2024-01-01T00:00:00Z',
  });
  const peakCar = createOverlayCostFn(layers, {
    scenarioId: 'tide_peak_2025',
    profile: 'car',
    at: '2024-01-01T00:00:00Z',
  });
  // edge1 depth 35 > motorbike threshold 30 -> Infinity.
  assert.equal(peakMb(edge1), Infinity);
  // depth 35 <= car threshold 50 -> 8 * (1 + 35/20) = 22.
  assert.ok(Math.abs(peakCar(edge1) - 22) < 1e-9);
  // edge6 depth 60 > car threshold 50 -> Infinity.
  assert.equal(peakCar(edge6), Infinity);
  // edge3 remains passable without flood.
  assert.ok(Math.abs(peakMb(edge3) - 20) < 1e-9);

  // Compatibility with existing defaultEdgeCost / EdgeCostFn on decorated edge.
  const decoratedPeak = layers.applyToEdge(edge1, {
    scenarioId: 'tide_peak_2025',
    at: '2024-01-01T00:00:00Z',
  });
  assert.equal(defaultEdgeCost(decoratedPeak, 'motorbike'), Infinity);
  assert.equal(
    EdgeCostFn({ profile: 'motorbike' })(decoratedPeak),
    Infinity,
  );
  const decoratedModerate = layers.applyToEdge(edge1, {
    scenarioId: 'tide_moderate',
    at: '2024-01-01T00:00:00Z',
  });
  assert.equal(defaultEdgeCost(decoratedModerate, 'motorbike'), 20);
  assert.equal(
    overlayEdgeCost(layers, edge1, {
      scenarioId: 'tide_moderate',
      profile: 'motorbike',
      at: '2024-01-01T00:00:00Z',
    }),
    20,
  );
});

test('constructionPenalty, slowdown combination, closed and validity apply correctly', () => {
  const graph = makeSyntheticOverlayGraph();
  const { layers } = matchOverlays(graph, makeSyntheticDatasets());
  const edge1 = edgeById(graph, 'e:100:0:f'); // way 100
  const edge3 = edgeById(graph, 'e:101:0:f'); // way 101: bbox 1.5 + name 1.25
  const edge4 = edgeById(graph, 'e:101:1:f'); // way 101: name 1.25 only
  const edge6 = edgeById(graph, 'e:102:0:f'); // closed in June 2025

  // Dry baseline outside all events applies no penalty/flood.
  const dryFn = createOverlayCostFn(layers, {
    scenarioId: 'dry_baseline',
    profile: 'motorbike',
    at: '2024-01-01T00:00:00Z',
  });
  assert.equal(dryFn(edge1), 10);
  assert.equal(dryFn(edge6), 15);

  // Active slowdown events at 2025-12-20.
  const activeMb = createOverlayCostFn(layers, {
    scenarioId: 'tide_moderate',
    profile: 'motorbike',
    at: '2025-12-20T00:00:00Z',
  });
  // edge1: base 10 * flood (1+20/20) * construction 3 = 60.
  assert.ok(Math.abs(activeMb(edge1) - 60) < 1e-9);
  // edge3: base 20 * max(1.5, 1.25) = 30 (closed event not active).
  assert.ok(Math.abs(activeMb(edge3) - 30) < 1e-9);
  // edge4: base 10 * 1.25 = 12.5.
  assert.ok(Math.abs(activeMb(edge4) - 12.5) < 1e-9);

  // Compatibility with current cost functions using decorated edge.
  const decoratedEdge1 = layers.applyToEdge(edge1, {
    scenarioId: 'tide_moderate',
    at: '2025-12-20T00:00:00Z',
  });
  assert.equal(decoratedEdge1.is_construction, true);
  assert.equal(decoratedEdge1.construction_penalty_multiplier, 3);
  assert.equal(defaultEdgeCost(decoratedEdge1, 'motorbike'), 60);
  assert.equal(
    EdgeCostFn({
      profile: 'motorbike',
      shade: 0,
    })(decoratedEdge1),
    60,
  );
  assert.equal(constructionPenalty(decoratedEdge1), 3);
  const conditions = layers.conditionsForEdge(edge1, {
    scenarioId: 'tide_moderate',
    at: '2025-12-20T00:00:00Z',
  });
  assert.equal(conditions.floodDepthCm, 20);
  assert.equal(conditions.constructionPenalty, 3);
  assert.equal(conditions.closed, false);

  // Closed event active only within June 2025.
  const closedFn = createOverlayCostFn(layers, {
    scenarioId: 'dry_baseline',
    profile: 'motorbike',
    at: '2025-06-15T00:00:00Z',
  });
  assert.equal(closedFn(edge6), Infinity);
  const decoratedClosed = layers.applyToEdge(edge6, {
    scenarioId: 'dry_baseline',
    at: '2025-06-15T00:00:00Z',
  });
  assert.equal(decoratedClosed.construction_closed, true);
  assert.equal(defaultEdgeCost(decoratedClosed, 'motorbike'), Infinity);

  const afterClosureFn = createOverlayCostFn(layers, {
    scenarioId: 'dry_baseline',
    profile: 'motorbike',
    at: '2025-07-01T00:00:00Z',
  });
  assert.equal(afterClosureFn(edge6), 15);

  // Default without `at` applies all events deterministically.
  const allEventsFn = createOverlayCostFn(layers, {
    scenarioId: 'dry_baseline',
    profile: 'motorbike',
  });
  assert.equal(allEventsFn(edge6), Infinity);
  assert.equal(allEventsFn(edge1), 30); // base 10 * penalty 3
});

// ---------------------------------------------------------------------------
// Routing compatibility: Dijkstra and A* agree under overlay costs
// ---------------------------------------------------------------------------

test('Dijkstra and A* agree within 1e-6 on overlay-weighted test graph', () => {
  const graph = makeSyntheticOverlayGraph();
  const { layers } = matchOverlays(graph, makeSyntheticDatasets());

  // Baseline route chooses shortest path 1 -> 2 -> 3.
  const baselineFn = createOverlayCostFn(layers, {
    scenarioId: 'dry_baseline',
    profile: 'motorbike',
    at: '2024-01-01T00:00:00Z',
  });
  const baselineRouter = buildRouter(graph, {
    profile: 'motorbike',
    costFn: baselineFn,
  });
  const baselineRoute = dijkstra(baselineRouter, 1, 3);
  assert.equal(baselineRoute.found, true);
  assert.deepEqual(baselineRoute.path, [1, 2, 3]);
  assert.ok(Math.abs(baselineRoute.cost - 20) < 1e-9);

  // Moderate flood + active construction: way 100 gets flood 20/15 * 3,
  // so route shifts to 1 -> 4 -> 5 -> 3.
  const overlayFn = createOverlayCostFn(layers, {
    scenarioId: 'tide_moderate',
    profile: 'motorbike',
    at: '2025-12-20T00:00:00Z',
  });
  const overlayRouter = buildRouter(graph, {
    profile: 'motorbike',
    costFn: overlayFn,
  });

  const d13 = overlayRouter.dijkstra(1, 3);
  const a13 = overlayRouter.astar(1, 3);
  assert.equal(d13.found, true);
  assert.deepEqual(d13.path, [1, 4, 5, 3]);
  assert.ok(Math.abs(d13.cost - 67.5) < 1e-6);
  assert.equal(a13.found, true);
  assert.ok(Math.abs(d13.cost - a13.cost) <= 1e-6);

  let compared = 0;
  for (const from of overlayRouter.nodeIds) {
    for (const to of overlayRouter.nodeIds) {
      const d = overlayRouter.dijkstra(from, to);
      const a = overlayRouter.astar(from, to);
      assert.equal(a.found, d.found, `reachability mismatch ${from}->${to}`);
      if (d.found) {
        assert.ok(
          Math.abs(d.cost - a.cost) <= 1e-6,
          `cost mismatch ${from}->${to}: dijkstra=${d.cost} astar=${a.cost}`,
        );
        compared++;
      }
    }
  }
  assert.ok(compared > 0);

  // Peak scenario blocks way 100 for motorbike, still reachable via 1-4-5-3.
  const peakRouter = buildRouter(graph, {
    profile: 'motorbike',
    costFn: createOverlayCostFn(layers, {
      scenarioId: 'tide_peak_2025',
      profile: 'motorbike',
      at: '2024-01-01T00:00:00Z',
    }),
  });
  const peakRoute = peakRouter.dijkstra(1, 3);
  assert.equal(peakRoute.found, true);
  assert.deepEqual(peakRoute.path, [1, 4, 5, 3]);
  const peakAstar = peakRouter.astar(1, 3);
  assert.ok(Math.abs(peakRoute.cost - peakAstar.cost) <= 1e-6);
});
