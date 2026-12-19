import { useEffect, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';

import { CAN_THO_BBOX, CAN_THO_CENTER } from '../constants.js';
import {
  buildConstructionGeoJSON,
  buildFloodGeoJSON,
  buildRouteGeoJSON,
  emptyFeatureCollection,
} from '../geo.js';

const OSM_STYLE = {
  version: 8,
  sources: {
    'osm-raster': {
      type: 'raster',
      tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
      tileSize: 256,
      maxzoom: 19,
      attribution:
        '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors',
    },
  },
  layers: [
    {
      id: 'osm-raster-layer',
      type: 'raster',
      source: 'osm-raster',
      paint: { 'raster-opacity': 1 },
    },
  ],
};

function appendPopupRow(root, label, value) {
  if (value === undefined || value === null || value === '') return;
  const row = document.createElement('p');
  row.className = 'popup-row';
  const labelEl = document.createElement('span');
  labelEl.textContent = `${label}: `;
  const valueEl = document.createElement('strong');
  valueEl.textContent = String(value);
  row.append(labelEl, valueEl);
  root.appendChild(row);
}

function createPopupContent(kind, props) {
  const root = document.createElement('div');
  root.className = 'map-popup';
  const title = document.createElement('strong');
  title.className = 'popup-title';

  if (kind === 'flood') {
    title.textContent = props.name || 'Vùng ngập';
    root.appendChild(title);
    const depth = Number(props.depth_cm);
    appendPopupRow(root, 'Độ sâu', `${Number.isFinite(depth) ? depth : 0} cm`);
    appendPopupRow(
      root,
      'Kịch bản',
      props.scenarioName || props.scenarioId || '',
    );
    appendPopupRow(root, 'Cạnh khớp', props.matched_edge_count ?? 0);
  } else {
    const closed = props.mode === 'closed';
    title.textContent = closed
      ? 'Rào chắn thi công (closed)'
      : 'Thi công giảm tốc (slowdown)';
    root.appendChild(title);
    if (props.penalty_multiplier != null) {
      appendPopupRow(root, 'Hệ số phạt', `×${props.penalty_multiplier}`);
    }
    appendPopupRow(root, 'Cạnh khớp', props.matched_edge_count ?? 0);
    if (props.valid_from || props.valid_to) {
      appendPopupRow(
        root,
        'Hiệu lực',
        `${props.valid_from || '?'} → ${props.valid_to || '?'}`,
      );
    }
    if (props.note) {
      const note = document.createElement('p');
      note.className = 'popup-note';
      note.textContent = props.note;
      root.appendChild(note);
    }
  }

  return root;
}

function addBaseSourcesAndLayers(map) {
  map.addSource('flood-zones', {
    type: 'geojson',
    data: emptyFeatureCollection(),
  });
  map.addLayer({
    id: 'flood-zones-fill',
    type: 'fill',
    source: 'flood-zones',
    paint: {
      'fill-color': [
        'step',
        ['coalesce', ['get', 'depth_cm'], 0],
        '#bfdbfe',
        1,
        '#93c5fd',
        15,
        '#3b82f6',
        30,
        '#f59e0b',
        45,
        '#dc2626',
      ],
      'fill-opacity': [
        'case',
        ['<=', ['coalesce', ['get', 'depth_cm'], 0], 0],
        0.08,
        0.28,
      ],
    },
  });
  map.addLayer({
    id: 'flood-zones-outline',
    type: 'line',
    source: 'flood-zones',
    paint: {
      'line-color': '#1d4ed8',
      'line-width': 1.5,
      'line-dasharray': [2, 1],
      'line-opacity': 0.85,
    },
  });

  map.addSource('construction-events', {
    type: 'geojson',
    data: emptyFeatureCollection(),
  });
  map.addLayer({
    id: 'construction-events-fill',
    type: 'fill',
    source: 'construction-events',
    paint: {
      'fill-color': [
        'match',
        ['get', 'mode'],
        'closed',
        '#dc2626',
        'slowdown',
        '#f59e0b',
        '#6b7280',
      ],
      'fill-opacity': [
        'match',
        ['get', 'mode'],
        'closed',
        0.35,
        0.24,
      ],
    },
  });
  map.addLayer({
    id: 'construction-events-outline',
    type: 'line',
    source: 'construction-events',
    paint: {
      'line-color': [
        'match',
        ['get', 'mode'],
        'closed',
        '#b91c1c',
        'slowdown',
        '#d97706',
        '#4b5563',
      ],
      'line-width': 2,
      'line-opacity': 0.95,
    },
  });

  map.addSource('route-baseline', {
    type: 'geojson',
    data: emptyFeatureCollection(),
  });
  map.addSource('route-scenario', {
    type: 'geojson',
    data: emptyFeatureCollection(),
  });

  map.addLayer({
    id: 'route-baseline-casing',
    type: 'line',
    source: 'route-baseline',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color': '#ffffff',
      'line-width': 9,
      'line-opacity': 0.9,
    },
  });
  map.addLayer({
    id: 'route-baseline-line',
    type: 'line',
    source: 'route-baseline',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color': '#2563eb',
      'line-width': 6,
      'line-opacity': 0.95,
    },
  });
  map.addLayer({
    id: 'route-scenario-line',
    type: 'line',
    source: 'route-scenario',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color': '#ea580c',
      'line-width': 4,
      'line-opacity': 0.98,
    },
  });
}

export default function MapView({
  from,
  to,
  pickMode,
  onMapClick,
  floodVisible,
  constructionVisible,
  overlays,
  scenarioId,
  routeResult,
}) {
  const containerRef = useRef(null);
  const mapRef = useRef(null);
  const fromMarkerRef = useRef(null);
  const toMarkerRef = useRef(null);
  const onMapClickRef = useRef(onMapClick);
  const pickModeRef = useRef(pickMode);
  const [ready, setReady] = useState(false);

  onMapClickRef.current = onMapClick;
  pickModeRef.current = pickMode;

  // Khởi tạo MapLibre một lần cho mỗi lần mount.
  useEffect(() => {
    const container = containerRef.current;
    if (!container || mapRef.current) return undefined;

    const map = new maplibregl.Map({
      container,
      style: OSM_STYLE,
      center: [CAN_THO_CENTER.lon, CAN_THO_CENTER.lat],
      zoom: 13,
      minZoom: 10,
      maxZoom: 18,
      maxBounds: [
        [CAN_THO_BBOX.minLon - 0.02, CAN_THO_BBOX.minLat - 0.02],
        [CAN_THO_BBOX.maxLon + 0.02, CAN_THO_BBOX.maxLat + 0.02],
      ],
      attributionControl: { compact: true },
    });

    map.addControl(
      new maplibregl.NavigationControl({ showCompass: false }),
      'top-right',
    );
    map.addControl(
      new maplibregl.ScaleControl({ unit: 'metric', maxWidth: 100 }),
      'bottom-left',
    );

    mapRef.current = map;
    let disposed = false;
    const popup = new maplibregl.Popup({ offset: 12, maxWidth: '300px' });

    map.on('load', () => {
      if (disposed) return;
      addBaseSourcesAndLayers(map);

      map.on('click', 'flood-zones-fill', (event) => {
        if (pickModeRef.current) return;
        const props = event.features?.[0]?.properties;
        if (!props) return;
        popup
          .setLngLat(event.lngLat)
          .setDOMContent(createPopupContent('flood', props))
          .addTo(map);
      });

      map.on('click', 'construction-events-fill', (event) => {
        if (pickModeRef.current) return;
        const props = event.features?.[0]?.properties;
        if (!props) return;
        popup
          .setLngLat(event.lngLat)
          .setDOMContent(createPopupContent('construction', props))
          .addTo(map);
      });

      for (const layerId of ['flood-zones-fill', 'construction-events-fill']) {
        map.on('mouseenter', layerId, () => {
          if (!pickModeRef.current) map.getCanvas().style.cursor = 'pointer';
        });
        map.on('mouseleave', layerId, () => {
          map.getCanvas().style.cursor = pickModeRef.current
            ? 'crosshair'
            : '';
        });
      }

      setReady(true);
    });

    map.on('click', (event) => {
      const mode = pickModeRef.current;
      if (!mode) return;
      onMapClickRef.current?.(event.lngLat.lat, event.lngLat.lng, mode);
    });

    return () => {
      disposed = true;
      popup.remove();
      if (fromMarkerRef.current) {
        fromMarkerRef.current.remove();
        fromMarkerRef.current = null;
      }
      if (toMarkerRef.current) {
        toMarkerRef.current.remove();
        toMarkerRef.current = null;
      }
      map.remove();
      mapRef.current = null;
      setReady(false);
    };
  }, []);

  // Dữ liệu vùng ngập theo kịch bản đang chọn.
  useEffect(() => {
    if (!ready) return;
    const map = mapRef.current;
    if (!map) return;
    const source = map.getSource('flood-zones');
    if (source && typeof source.setData === 'function') {
      source.setData(buildFloodGeoJSON(overlays, scenarioId));
    }
  }, [ready, overlays, scenarioId]);

  // Dữ liệu sự kiện thi công.
  useEffect(() => {
    if (!ready) return;
    const map = mapRef.current;
    if (!map) return;
    const source = map.getSource('construction-events');
    if (source && typeof source.setData === 'function') {
      source.setData(buildConstructionGeoJSON(overlays));
    }
  }, [ready, overlays]);

  // Bật/tắt lớp phủ ngập.
  useEffect(() => {
    if (!ready) return;
    const map = mapRef.current;
    if (!map) return;
    const visibility = floodVisible ? 'visible' : 'none';
    for (const layerId of ['flood-zones-fill', 'flood-zones-outline']) {
      if (map.getLayer(layerId)) {
        map.setLayoutProperty(layerId, 'visibility', visibility);
      }
    }
  }, [ready, floodVisible]);

  // Bật/tắt lớp phủ thi công.
  useEffect(() => {
    if (!ready) return;
    const map = mapRef.current;
    if (!map) return;
    const visibility = constructionVisible ? 'visible' : 'none';
    for (const layerId of [
      'construction-events-fill',
      'construction-events-outline',
    ]) {
      if (map.getLayer(layerId)) {
        map.setLayoutProperty(layerId, 'visibility', visibility);
      }
    }
  }, [ready, constructionVisible]);

  // Vẽ hai tuyến và fit bản đồ theo kết quả so sánh.
  useEffect(() => {
    if (!ready) return;
    const map = mapRef.current;
    if (!map) return;

    const baselineSource = map.getSource('route-baseline');
    if (baselineSource && typeof baselineSource.setData === 'function') {
      baselineSource.setData(buildRouteGeoJSON(routeResult?.baseline));
    }
    const scenarioSource = map.getSource('route-scenario');
    if (scenarioSource && typeof scenarioSource.setData === 'function') {
      scenarioSource.setData(buildRouteGeoJSON(routeResult?.scenario));
    }

    if (!routeResult) return;

    const coords = [];
    for (const route of [routeResult.baseline, routeResult.scenario]) {
      if (route?.found && Array.isArray(route.geometry?.coordinates)) {
        coords.push(...route.geometry.coordinates);
      }
    }
    if (coords.length === 0) {
      if (from) coords.push([from.lon, from.lat]);
      if (to) coords.push([to.lon, to.lat]);
    }

    let minLon = Infinity;
    let minLat = Infinity;
    let maxLon = -Infinity;
    let maxLat = -Infinity;
    for (const coordinate of coords) {
      if (!Array.isArray(coordinate) || coordinate.length < 2) continue;
      const [lon, lat] = coordinate;
      if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
      if (lon < minLon) minLon = lon;
      if (lat < minLat) minLat = lat;
      if (lon > maxLon) maxLon = lon;
      if (lat > maxLat) maxLat = lat;
    }

    if (!Number.isFinite(minLon) || !Number.isFinite(minLat)) return;

    if (minLon === maxLon && minLat === maxLat) {
      map.flyTo({ center: [minLon, minLat], zoom: 14, duration: 400 });
    } else {
      map.fitBounds(
        [
          [minLon, minLat],
          [maxLon, maxLat],
        ],
        {
          padding: { top: 56, bottom: 56, left: 56, right: 56 },
          maxZoom: 15.5,
          duration: 600,
        },
      );
    }
    // from/to chỉ dùng khi cả hai tuyến đều không có geometry.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, routeResult]);

  // Marker điểm đi (A) / điểm đến (B).
  useEffect(() => {
    if (!ready) return;
    const map = mapRef.current;
    if (!map) return;

    const upsertMarker = (markerRef, point, className, label) => {
      if (!point) {
        if (markerRef.current) {
          markerRef.current.remove();
          markerRef.current = null;
        }
        return;
      }
      if (!markerRef.current) {
        const element = document.createElement('div');
        element.className = `map-pin ${className}`;
        element.textContent = label;
        element.title =
          className === 'from' ? 'Điểm đi (A)' : 'Điểm đến (B)';
        markerRef.current = new maplibregl.Marker({
          element,
          anchor: 'center',
        })
          .setLngLat([point.lon, point.lat])
          .addTo(map);
      } else {
        markerRef.current.setLngLat([point.lon, point.lat]);
      }
    };

    upsertMarker(fromMarkerRef, from, 'from', 'A');
    upsertMarker(toMarkerRef, to, 'to', 'B');
  }, [ready, from, to]);

  // Đổi con trỏ khi đang chọn điểm trên bản đồ.
  useEffect(() => {
    if (!ready) return;
    const map = mapRef.current;
    if (!map) return;
    map.getCanvas().style.cursor = pickMode ? 'crosshair' : '';
  }, [ready, pickMode]);

  return (
    <div
      ref={containerRef}
      className="map-canvas"
      role="application"
      aria-label="Bản đồ nội ô Cần Thơ"
    />
  );
}
