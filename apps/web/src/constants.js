export const API_DEFAULT_BASE_URL = 'http://localhost:3000';

export const CAN_THO_BBOX = Object.freeze({
  minLon: 105.68,
  minLat: 9.95,
  maxLon: 105.84,
  maxLat: 10.14,
});

export const CAN_THO_CENTER = Object.freeze({
  lat: 10.033,
  lon: 105.783,
});

export const PROFILES = Object.freeze([
  { id: 'motorbike', label: 'Xe máy' },
  { id: 'car', label: 'Ô tô' },
  { id: 'foot', label: 'Đi bộ' },
]);

export const SCENARIOS = Object.freeze([
  { id: 'dry_baseline', label: 'Nền khô (dry baseline)', shortLabel: 'Nền khô' },
  { id: 'tide_moderate', label: 'Triều cường mức vừa', shortLabel: 'Triều vừa' },
  {
    id: 'tide_peak_2025',
    label: 'Triều cường đỉnh 2025 (mô phỏng)',
    shortLabel: 'Triều đỉnh 2025',
  },
]);

/**
 * Các điểm mẫu nội ô Cần Thơ (WGS84, trong DEFAULT_BBOX của graph-builder)
 * dùng để thử tuyến nhanh. Toạ độ mang tính thí điểm, không phải geocoding.
 */
export const PRESETS = Object.freeze([
  { id: 'ben-ninh-kieu', name: 'Bến Ninh Kiều', lat: 10.0341, lon: 105.7885 },
  { id: 'trung-tam-ninh-kieu', name: 'Trung tâm Ninh Kiều', lat: 10.035, lon: 105.775 },
  { id: 'binh-thuy', name: 'Bình Thủy', lat: 10.05, lon: 105.745 },
  { id: 'cai-rang', name: 'Cái Răng', lat: 10.01, lon: 105.79 },
  { id: 'o-mon', name: 'Ô Môn', lat: 10.1, lon: 105.71 },
  { id: 'ben-xe-trung-tam', name: 'Bến xe / trung tâm TP', lat: 10.026, lon: 105.788 },
]);

export const DEFAULT_FROM = Object.freeze({ lat: 10.0341, lon: 105.7885 });
export const DEFAULT_TO = Object.freeze({ lat: 10.01, lon: 105.79 });

export const DEFAULT_CONFIG = Object.freeze({
  profile: 'motorbike',
  scenario: 'tide_moderate',
  avoidConstruction: true,
  shadeWeight: 0,
});

export function isInsideInnerCanTho(lat, lon) {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= CAN_THO_BBOX.minLat &&
    lat <= CAN_THO_BBOX.maxLat &&
    lon >= CAN_THO_BBOX.minLon &&
    lon <= CAN_THO_BBOX.maxLon
  );
}

export function roundCoordinate(value, digits = 6) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function getScenarioMeta(id) {
  return (
    SCENARIOS.find((scenario) => scenario.id === id) ?? {
      id,
      label: id ?? 'Không rõ',
      shortLabel: id ?? 'Không rõ',
    }
  );
}

export function getProfileLabel(id) {
  return PROFILES.find((profile) => profile.id === id)?.label ?? id;
}
