import test from 'node:test';
import assert from 'node:assert/strict';

import {
  HIGHWAY_SPEED_KMH,
  PROFILE_MAX_SPEED_KMH,
  roundTo,
} from '../src/constants.js';
import {
  buildGraph,
  haversineM,
  normalizeOneway,
} from '../src/build-graph.js';
import { validateGraph } from '../src/validate.js';
import {
  FIXED_GENERATED_AT,
  assertValidGraph,
  buildTestGraph,
  edgesBetween,
  makeExtract,
} from './helpers.js';

test('haversineM computes deterministic great-circle distances', () => {
  assert.equal(haversineM(10, 105.75, 10, 105.75), 0);
  // One degree of latitude ~ 111.195 km on the mean-radius sphere.
  const oneDegree = haversineM(0, 0, 1, 0);
  assert.ok(Math.abs(oneDegree - 111195.08) < 1, `unexpected distance ${oneDegree}`);
  // Symmetry.
  const a = haversineM(10.0, 105.75, 10.01, 105.76);
  const b = haversineM(10.01, 105.76, 10.0, 105.75);
  assert.ok(Math.abs(a - b) < 1e-9);
});

test('buildGraph creates a valid deterministic graph with speeds and times', () => {
  const extract = makeExtract({
    nodes: {
      1: [10.0, 105.75],
      2: [10.001, 105.75],
      3: [10.001, 105.751],
      4: [10.5, 105.9], // unreferenced, should be dropped
    },
    ways: [
      {
        id: 10,
        refs: [1, 2],
        tags: { highway: 'residential', name: 'Đường A' },
      },
      {
        id: 11,
        refs: [2, 3],
        tags: { highway: 'primary', name: 'Đường B' },
      },
    ],
  });

  const first = buildTestGraph(extract);
  const second = buildTestGraph(extract);
  assert.deepEqual(first.graph, second.graph);
  assert.deepEqual(first.stats, second.stats);

  const { graph, stats } = first;
  assertValidGraph(graph);

  assert.equal(graph.meta.schemaVersion, 1);
  assert.equal(graph.meta.sourceFile, 'test/fixture.osm.pbf');
  assert.equal(graph.meta.generatedAt, FIXED_GENERATED_AT);
  assert.equal(graph.meta.statsRef, 'data/osm/graph_stats.json');
  assert.deepEqual(graph.meta.profiles, {
    motorbike: { maxSpeedKmh: PROFILE_MAX_SPEED_KMH.motorbike },
    car: { maxSpeedKmh: PROFILE_MAX_SPEED_KMH.car },
    foot: { maxSpeedKmh: PROFILE_MAX_SPEED_KMH.foot },
  });

  assert.deepEqual(Object.keys(graph.nodes), ['1', '2', '3']);
  assert.deepEqual(graph.nodes[1], { id: 1, lat: 10.0, lon: 105.75 });
  assert.equal(graph.nodes[4], undefined);

  assert.equal(stats.nodes, 3);
  assert.equal(stats.edges, 4);
  assert.equal(stats.onewayEdges, 0);
  assert.equal(stats.bidirectionalEdges, 4);
  assert.equal(stats.drops.unreferencedNodes, 1);
  assert.equal(stats.ways.accepted, 2);
  assert.equal(stats.ways.withEdges, 2);

  // Way 10 is bidirectional: two directed edges.
  const residentialForward = edgesBetween(graph, 1, 2);
  const residentialReverse = edgesBetween(graph, 2, 1);
  assert.equal(residentialForward.length, 1);
  assert.equal(residentialReverse.length, 1);

  const edge = residentialForward[0];
  assert.equal(edge.id, 'e:10:0:f');
  assert.equal(edge.way_id, 10);
  assert.equal(edge.highway, 'residential');
  assert.equal(edge.name, 'Đường A');
  assert.equal(edge.oneway, false);
  assert.equal(edge.is_construction, false);
  assert.ok(Math.abs(edge.length_m - 111.195) < 0.01);

  assert.deepEqual(edge.base_speed_kmh, HIGHWAY_SPEED_KMH.residential);
  for (const profile of ['motorbike', 'car', 'foot']) {
    const speed = HIGHWAY_SPEED_KMH.residential[profile];
    const expected = roundTo(edge.length_m / (speed / 3.6), 3);
    assert.equal(edge.base_time_s[profile], expected);
  }
  assert.equal(residentialReverse[0].id, 'e:10:0:r');
  assert.deepEqual(residentialReverse[0].base_time_s, edge.base_time_s);

  const primaryEdges = edgesBetween(graph, 2, 3);
  assert.equal(primaryEdges.length, 1);
  assert.equal(primaryEdges[0].id, 'e:11:0:f');
  assert.equal(primaryEdges[0].highway, 'primary');
  assert.equal(edgesBetween(graph, 3, 2).length, 1);
});

test('buildGraph drops self-loops, zero-length, missing refs and duplicates', () => {
  const extract = makeExtract({
    nodes: {
      1: [10.0, 105.75],
      2: [10.001, 105.75],
      3: [10.002, 105.75], // unreferenced
      4: [10.0, 105.75], // same coordinates as node 1
    },
    ways: [
      // Consecutive duplicate ref => self-loop dropped; 1->2 kept.
      { id: 20, refs: [1, 1, 2], tags: { highway: 'residential' } },
      // Same endpoints as way 20: duplicate directed edges dropped (larger id).
      { id: 21, refs: [1, 2], tags: { highway: 'residential' } },
      // Missing node ref: segment dropped.
      { id: 22, refs: [2, 999], tags: { highway: 'residential' } },
      // Distinct ids but identical coordinates: zero-length segment dropped.
      { id: 23, refs: [1, 4], tags: { highway: 'residential' } },
    ],
  });

  const { graph, stats } = buildTestGraph(extract);
  assertValidGraph(graph);

  assert.equal(stats.edges, 2);
  assert.equal(edgesBetween(graph, 1, 2).length, 1);
  assert.equal(edgesBetween(graph, 2, 1).length, 1);
  assert.equal(edgesBetween(graph, 1, 4).length, 0);
  assert.equal(edgesBetween(graph, 2, 999).length, 0);

  assert.equal(stats.drops.selfLoops, 1);
  assert.equal(stats.drops.zeroLength, 1);
  assert.equal(stats.drops.missingNodeSegments, 1);
  assert.equal(stats.drops.duplicateEdges, 2);
  assert.equal(stats.drops.unreferencedNodes, 2);

  // Dedup tie-break keeps the smaller way id when lengths are equal.
  assert.equal(edgesBetween(graph, 1, 2)[0].way_id, 20);
});

test('buildGraph dedup keeps the deterministic smallest way id on ties', () => {
  const extract = makeExtract({
    nodes: {
      1: [10.0, 105.75],
      2: [10.001, 105.75],
      3: [10.002, 105.75],
    },
    ways: [
      { id: 30, refs: [1, 2], tags: { highway: 'residential' } },
      { id: 31, refs: [1, 2], tags: { highway: 'primary' } },
      { id: 32, refs: [2, 3], tags: { highway: 'service' } },
    ],
  });

  const { graph, stats } = buildTestGraph(extract);
  assertValidGraph(graph);
  assert.equal(stats.edges, 4);
  assert.equal(stats.drops.duplicateEdges, 2);

  // Parallel ways 30/31 have the same endpoints and length; way 30 wins.
  const forward = edgesBetween(graph, 1, 2)[0];
  const reverse = edgesBetween(graph, 2, 1)[0];
  assert.equal(forward.way_id, 30);
  assert.equal(forward.highway, 'residential');
  assert.equal(reverse.way_id, 30);
  assert.equal(reverse.highway, 'residential');
  // Way 32 is unaffected and still contributes both directions.
  assert.equal(edgesBetween(graph, 2, 3)[0].way_id, 32);
  assert.equal(edgesBetween(graph, 3, 2)[0].way_id, 32);
});

test('construction ways are flagged and use effective construction class for speed', () => {
  const extract = makeExtract({
    nodes: {
      1: [10.0, 105.75],
      2: [10.001, 105.75],
      3: [10.002, 105.75],
    },
    ways: [
      {
        id: 40,
        refs: [1, 2],
        tags: { highway: 'construction', construction: 'primary' },
      },
      {
        id: 41,
        refs: [2, 3],
        tags: { highway: 'construction' },
      },
    ],
  });

  const { graph, stats } = buildTestGraph(extract);
  assertValidGraph(graph);
  assert.equal(stats.constructionEdges, 4);

  const primaryConstruction = edgesBetween(graph, 1, 2)[0];
  assert.equal(primaryConstruction.highway, 'construction');
  assert.equal(primaryConstruction.is_construction, true);
  assert.deepEqual(primaryConstruction.base_speed_kmh, HIGHWAY_SPEED_KMH.primary);

  const genericConstruction = edgesBetween(graph, 2, 3)[0];
  assert.equal(genericConstruction.is_construction, true);
  assert.deepEqual(
    genericConstruction.base_speed_kmh,
    HIGHWAY_SPEED_KMH.construction,
  );
});

test('validateGraph rejects dangling edges, duplicates, self-loops and bad times', () => {
  const extract = makeExtract({
    nodes: {
      1: [10.0, 105.75],
      2: [10.001, 105.75],
    },
    ways: [{ id: 50, refs: [1, 2], tags: { highway: 'residential' } }],
  });
  const valid = buildTestGraph(extract).graph;
  assert.equal(validateGraph(valid).ok, true);

  const dangling = structuredClone(valid);
  dangling.edges[0].to = 999999;
  const danglingResult = validateGraph(dangling);
  assert.equal(danglingResult.ok, false);
  assert.ok(
    danglingResult.errors.some((message) =>
      message.includes('references missing node 999999'),
    ),
  );

  const duplicate = structuredClone(valid);
  const copy = structuredClone(duplicate.edges[0]);
  copy.id = 'e:50:0:duplicate';
  duplicate.edges.push(copy);
  const duplicateResult = validateGraph(duplicate);
  assert.equal(duplicateResult.ok, false);
  assert.ok(duplicateResult.errors.some((m) => m.includes('duplicate directed edge')));

  const selfLoop = structuredClone(valid);
  selfLoop.edges[0].to = selfLoop.edges[0].from;
  const selfLoopResult = validateGraph(selfLoop);
  assert.equal(selfLoopResult.ok, false);
  assert.ok(selfLoopResult.errors.some((m) => m.includes('self-loop')));

  const badTime = structuredClone(valid);
  badTime.edges[0].base_time_s.car += 10;
  const badTimeResult = validateGraph(badTime);
  assert.equal(badTimeResult.ok, false);
  assert.ok(badTimeResult.errors.some((m) => m.includes('inconsistent with length/speed')));
});

test('normalizeOneway is exported and matches the documented defaults', () => {
  assert.equal(normalizeOneway({ oneway: 'yes' }), 'forward');
  assert.equal(normalizeOneway({ oneway: '-1' }), 'reverse');
  assert.equal(normalizeOneway({ oneway: 'no' }), 'both');
  assert.equal(normalizeOneway({ junction: 'roundabout' }), 'forward');
  assert.equal(normalizeOneway({ highway: 'motorway' }), 'forward');
  assert.equal(normalizeOneway({ highway: 'trunk' }), 'both');
});
