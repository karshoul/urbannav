import test from 'node:test';
import assert from 'node:assert/strict';

import { classifyOneway, normalizeOneway } from '../src/build-graph.js';
import {
  assertValidGraph,
  buildTestGraph,
  edgesBetween,
  findDirectedPath,
  makeExtract,
} from './helpers.js';

test('oneway normalization truth table', () => {
  for (const value of ['yes', 'true', '1', 'YES', ' True ']) {
    assert.equal(normalizeOneway({ oneway: value }), 'forward', value);
  }
  for (const value of ['-1', 'reverse', 'REVERSE']) {
    assert.equal(normalizeOneway({ oneway: value }), 'reverse', value);
  }
  for (const value of ['no', 'false', '0']) {
    assert.equal(normalizeOneway({ oneway: value }), 'both', value);
  }

  assert.equal(normalizeOneway({}), 'both');
  assert.equal(normalizeOneway({ highway: 'trunk' }), 'both');
  assert.equal(normalizeOneway({ highway: 'motorway' }), 'forward');
  assert.equal(normalizeOneway({ junction: 'roundabout' }), 'forward');

  // Explicit values override roundabout/motorway defaults.
  assert.equal(
    normalizeOneway({ junction: 'roundabout', oneway: 'no' }),
    'both',
  );
  assert.equal(
    normalizeOneway({ junction: 'roundabout', oneway: '-1' }),
    'reverse',
  );
  assert.equal(
    normalizeOneway({ highway: 'motorway', oneway: 'no' }),
    'both',
  );

  const unknown = classifyOneway({ oneway: 'reversible' });
  assert.equal(unknown.direction, 'both');
  assert.equal(unknown.unknown, 'reversible');
});

test('buildGraph emits correct directed edges for each oneway variant', () => {
  const extract = makeExtract({
    nodes: {
      1: [10.0, 105.75],
      2: [10.001, 105.75],
      3: [10.002, 105.75],
      4: [10.003, 105.75],
      5: [10.004, 105.75],
      6: [10.005, 105.75],
      7: [10.006, 105.75],
      8: [10.007, 105.75],
    },
    ways: [
      {
        id: 100,
        refs: [1, 2],
        tags: { highway: 'residential', oneway: 'yes' },
      },
      {
        id: 101,
        refs: [2, 3],
        tags: { highway: 'residential', oneway: '-1' },
      },
      {
        id: 102,
        refs: [3, 4],
        tags: { highway: 'residential', oneway: 'no' },
      },
      {
        id: 103,
        refs: [4, 5],
        tags: { highway: 'residential', junction: 'roundabout' },
      },
      {
        id: 104,
        refs: [5, 6],
        tags: { highway: 'motorway' },
      },
      {
        id: 105,
        refs: [6, 7],
        tags: { highway: 'trunk' },
      },
      {
        id: 106,
        refs: [7, 8],
        tags: { highway: 'residential', oneway: 'reversible' },
      },
    ],
  });

  const { graph, stats } = buildTestGraph(extract);
  assertValidGraph(graph);
  assert.equal(stats.ways.unknownOnewayTags, 1);

  // Unknown/reversible oneway falls back conservatively to both directions.
  assert.equal(edgesBetween(graph, 7, 8).length, 1);
  assert.equal(edgesBetween(graph, 8, 7).length, 1);
  assert.equal(edgesBetween(graph, 7, 8)[0].oneway, false);

  // oneway=yes: only way direction.
  assert.equal(edgesBetween(graph, 1, 2).length, 1);
  assert.equal(edgesBetween(graph, 2, 1).length, 0);
  assert.equal(edgesBetween(graph, 1, 2)[0].way_id, 100);
  assert.equal(edgesBetween(graph, 1, 2)[0].oneway, true);

  // oneway=-1: only reverse of way direction (way is 2 -> 3, edge is 3 -> 2).
  assert.equal(edgesBetween(graph, 2, 3).length, 0);
  assert.equal(edgesBetween(graph, 3, 2).length, 1);
  assert.equal(edgesBetween(graph, 3, 2)[0].id, 'e:101:0:r');
  assert.equal(edgesBetween(graph, 3, 2)[0].oneway, true);

  // oneway=no: both directions, marked as bidirectional.
  assert.equal(edgesBetween(graph, 3, 4).length, 1);
  assert.equal(edgesBetween(graph, 4, 3).length, 1);
  assert.equal(edgesBetween(graph, 3, 4)[0].oneway, false);
  assert.equal(edgesBetween(graph, 4, 3)[0].oneway, false);

  // roundabout with no oneway tag: forward only.
  assert.equal(edgesBetween(graph, 4, 5).length, 1);
  assert.equal(edgesBetween(graph, 5, 4).length, 0);
  assert.equal(edgesBetween(graph, 4, 5)[0].oneway, true);

  // motorway implied oneway.
  assert.equal(edgesBetween(graph, 5, 6).length, 1);
  assert.equal(edgesBetween(graph, 6, 5).length, 0);

  // trunk with no tag stays bidirectional.
  assert.equal(edgesBetween(graph, 6, 7).length, 1);
  assert.equal(edgesBetween(graph, 7, 6).length, 1);
  assert.equal(edgesBetween(graph, 6, 7)[0].oneway, false);
});

test('one-way chain allows A -> C but not C -> A', () => {
  const extract = makeExtract({
    nodes: {
      1: [10.0, 105.75],
      2: [10.001, 105.75],
      3: [10.002, 105.75],
    },
    ways: [
      { id: 200, refs: [1, 2], tags: { highway: 'residential', oneway: 'yes' } },
      { id: 201, refs: [2, 3], tags: { highway: 'residential', oneway: 'yes' } },
    ],
  });
  const { graph } = buildTestGraph(extract);
  assertValidGraph(graph);

  const forward = findDirectedPath(graph, 1, 3);
  assert.ok(forward);
  assert.deepEqual(forward.nodes, [1, 2, 3]);
  assert.deepEqual(
    forward.edges.map((edge) => edge.way_id),
    [200, 201],
  );

  assert.equal(findDirectedPath(graph, 3, 1), null);
  assert.equal(findDirectedPath(graph, 2, 1), null);
  assert.equal(findDirectedPath(graph, 1, 2).nodes.length, 2);
});

test('A -> B and B -> A use different one-way segments', () => {
  const extract = makeExtract({
    nodes: {
      1: [10.0, 105.75], // A
      2: [10.001, 105.75], // B
      3: [10.0005, 105.749], // mid of A -> B route
      4: [10.0005, 105.751], // mid of B -> A route
    },
    ways: [
      {
        id: 210,
        refs: [1, 3, 2],
        tags: { highway: 'residential', oneway: 'yes' },
      },
      {
        id: 211,
        refs: [2, 4, 1],
        tags: { highway: 'residential', oneway: 'yes' },
      },
    ],
  });
  const { graph } = buildTestGraph(extract);
  assertValidGraph(graph);

  const aToB = findDirectedPath(graph, 1, 2);
  const bToA = findDirectedPath(graph, 2, 1);
  assert.ok(aToB, 'A -> B should be reachable');
  assert.ok(bToA, 'B -> A should be reachable');

  assert.deepEqual(aToB.nodes, [1, 3, 2]);
  assert.deepEqual(bToA.nodes, [2, 4, 1]);
  assert.deepEqual(
    aToB.edges.map((edge) => edge.way_id),
    [210, 210],
  );
  assert.deepEqual(
    bToA.edges.map((edge) => edge.way_id),
    [211, 211],
  );
  assert.ok(
    aToB.edges.every((edge) => edge.oneway === true) &&
      bToA.edges.every((edge) => edge.oneway === true),
  );

  const outboundIds = new Set(aToB.edges.map((edge) => edge.id));
  const inboundIds = new Set(bToA.edges.map((edge) => edge.id));
  for (const id of outboundIds) {
    assert.equal(inboundIds.has(id), false, `edge ${id} should not be shared`);
  }
});
