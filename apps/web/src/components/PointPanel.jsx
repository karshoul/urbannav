import { useEffect, useState } from 'react';

import { isInsideInnerCanTho, PRESETS } from '../constants.js';

function parseCoordinate(text) {
  const normalized = String(text ?? '')
    .trim()
    .replace(',', '.');
  if (!normalized) return Number.NaN;
  return Number(normalized);
}

export default function PointPanel({
  label,
  tone,
  value,
  onChange,
  pickMode,
  onStartPick,
}) {
  const [latText, setLatText] = useState(String(value.lat));
  const [lonText, setLonText] = useState(String(value.lon));

  useEffect(() => {
    setLatText(String(value.lat));
    setLonText(String(value.lon));
  }, [value.lat, value.lon]);

  const parsedLat = parseCoordinate(latText);
  const parsedLon = parseCoordinate(lonText);
  const numbersValid = Number.isFinite(parsedLat) && Number.isFinite(parsedLon);
  const inside = numbersValid && isInsideInnerCanTho(parsedLat, parsedLon);

  let errorText = '';
  if (!numbersValid) {
    errorText = 'Vĩ độ/kinh độ phải là số hợp lệ (ví dụ 10.0341 và 105.7885).';
  } else if (!inside) {
    errorText =
      'Toạ độ nằm ngoài nội ô Cần Thơ (lat 9.95–10.14, lon 105.68–105.84).';
  }

  const isPicking = pickMode === tone;
  const badge = tone === 'from' ? 'A' : 'B';

  const updateLat = (raw) => {
    setLatText(raw);
    const lat = parseCoordinate(raw);
    const lon = parseCoordinate(lonText);
    if (
      raw.trim() !== '' &&
      Number.isFinite(lat) &&
      Number.isFinite(lon) &&
      isInsideInnerCanTho(lat, lon)
    ) {
      onChange({ lat, lon });
    }
  };

  const updateLon = (raw) => {
    setLonText(raw);
    const lat = parseCoordinate(latText);
    const lon = parseCoordinate(raw);
    if (
      raw.trim() !== '' &&
      Number.isFinite(lat) &&
      Number.isFinite(lon) &&
      isInsideInnerCanTho(lat, lon)
    ) {
      onChange({ lat, lon });
    }
  };

  const handleBlur = () => {
    const lat = parseCoordinate(latText);
    const lon = parseCoordinate(lonText);
    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lon) ||
      !isInsideInnerCanTho(lat, lon)
    ) {
      setLatText(String(value.lat));
      setLonText(String(value.lon));
      return;
    }
    setLatText(String(value.lat));
    setLonText(String(value.lon));
  };

  const handlePresetChange = (event) => {
    const preset = PRESETS.find((item) => item.id === event.target.value);
    if (!preset) return;
    onChange({ lat: preset.lat, lon: preset.lon });
  };

  return (
    <div className={`point-card point-${tone}`}>
      <div className="point-heading">
        <span className={`point-badge point-badge-${tone}`}>{badge}</span>
        <h3>{label}</h3>
      </div>

      <div className="coord-grid">
        <label className="field">
          <span>Vĩ độ (lat)</span>
          <input
            type="text"
            inputMode="decimal"
            value={latText}
            onChange={(event) => updateLat(event.target.value)}
            onBlur={handleBlur}
            aria-invalid={Boolean(errorText)}
            aria-label={`Vĩ độ ${label}`}
          />
        </label>
        <label className="field">
          <span>Kinh độ (lon)</span>
          <input
            type="text"
            inputMode="decimal"
            value={lonText}
            onChange={(event) => updateLon(event.target.value)}
            onBlur={handleBlur}
            aria-invalid={Boolean(errorText)}
            aria-label={`Kinh độ ${label}`}
          />
        </label>
      </div>

      {errorText && <p className="field-error">{errorText}</p>}

      <div className="point-actions">
        <select
          className="preset-select"
          value=""
          onChange={handlePresetChange}
          aria-label={`Địa điểm mẫu cho ${label}`}
        >
          <option value="">— Chọn địa điểm mẫu —</option>
          {PRESETS.map((preset) => (
            <option key={preset.id} value={preset.id}>
              {preset.name} ({preset.lat.toFixed(4)}, {preset.lon.toFixed(4)})
            </option>
          ))}
        </select>
        <button
          type="button"
          className={`btn btn-pick ${isPicking ? 'is-active' : ''}`}
          onClick={() => onStartPick(tone)}
          aria-pressed={isPicking}
        >
          {isPicking ? 'Đang chọn trên bản đồ…' : 'Chọn trên bản đồ'}
        </button>
      </div>

      <p className="coord-readout">
        Đang dùng: {value.lat.toFixed(5)}, {value.lon.toFixed(5)}
      </p>
    </div>
  );
}
