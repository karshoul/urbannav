export function emptyFeatureCollection() {
  return { type: 'FeatureCollection', features: [] };
}

/**
 * Chuyển bbox dạng [minLon, minLat, maxLon, maxLat] thành một vòng polygon
 * GeoJSON đã khép kín. Trả về null nếu bbox không hợp lệ.
 */
export function bboxToPolygon(bbox) {
  if (!Array.isArray(bbox) || bbox.length !== 4) return null;
  const [west, south, east, north] = bbox;
  if (
    ![west, south, east, north].every(
      (value) => typeof value === 'number' && Number.isFinite(value),
    )
  ) {
    return null;
  }
  if (west >= east || south >= north) return null;
  return [
    [west, south],
    [east, south],
    [east, north],
    [west, north],
    [west, south],
  ];
}

/**
 * Dựng GeoJSON các vùng ngập của kịch bản đang chọn từ payload /api/overlays.
 */
export function buildFloodGeoJSON(overlays, scenarioId) {
  const scenarios = overlays?.flood?.scenarios ?? overlays?.scenarios ?? [];
  const scenario = scenarios.find((item) => item.id === scenarioId);
  if (!scenario) return emptyFeatureCollection();

  const features = [];
  for (const zone of scenario.zones ?? []) {
    const ring = bboxToPolygon(zone.bbox);
    if (!ring) continue;
    features.push({
      type: 'Feature',
      id: zone.id,
      properties: {
        id: zone.id,
        name: zone.name ?? zone.id,
        scenarioId: scenario.id,
        scenarioName: scenario.name ?? scenario.id,
        depth_cm: Number.isFinite(zone.depth_cm) ? zone.depth_cm : 0,
        matched: Boolean(zone.matched),
        matched_edge_count: Number.isFinite(zone.matched_edge_count)
          ? zone.matched_edge_count
          : 0,
      },
      geometry: {
        type: 'Polygon',
        coordinates: [ring],
      },
    });
  }
  return { type: 'FeatureCollection', features };
}

/**
 * Dựng GeoJSON các sự kiện thi công từ payload /api/overlays.
 * Ưu tiên matched_bbox (bbox thực tế của cạnh khớp), nếu thiếu thì dùng bbox.
 */
export function buildConstructionGeoJSON(overlays) {
  const events = overlays?.construction?.events ?? overlays?.events ?? [];
  const features = [];
  for (const event of events) {
    const bbox = event.matched_bbox ?? event.bbox;
    const ring = bboxToPolygon(bbox);
    if (!ring) continue;
    features.push({
      type: 'Feature',
      id: event.id,
      properties: {
        id: event.id,
        mode: event.mode ?? 'slowdown',
        penalty_multiplier: Number.isFinite(event.penalty_multiplier)
          ? event.penalty_multiplier
          : null,
        note: event.note ?? '',
        matched: Boolean(event.matched),
        matched_edge_count: Number.isFinite(event.matched_edge_count)
          ? event.matched_edge_count
          : 0,
        valid_from: event.valid_from ?? '',
        valid_to: event.valid_to ?? '',
      },
      geometry: {
        type: 'Polygon',
        coordinates: [ring],
      },
    });
  }
  return { type: 'FeatureCollection', features };
}

/**
 * Dựng GeoJSON tuyến từ kết quả /api/route hoặc /api/route/compare.
 * Geometry của API đã ở thứ tự [lon, lat] nên dùng trực tiếp cho MapLibre.
 */
export function buildRouteGeoJSON(route) {
  if (!route?.found) return emptyFeatureCollection();
  const geometry = route.geometry;
  if (
    !geometry ||
    geometry.type !== 'LineString' ||
    !Array.isArray(geometry.coordinates) ||
    geometry.coordinates.length === 0
  ) {
    return emptyFeatureCollection();
  }
  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: {
          profile: route.profile ?? '',
          scenario: route.scenario ?? '',
          distance_m: route.distance_m ?? null,
          time_s: route.time_s ?? null,
        },
        geometry: {
          type: 'LineString',
          coordinates: geometry.coordinates,
        },
      },
    ],
  };
}
