import { useCallback, useEffect, useRef, useState } from 'react';

import MapView from './components/MapView.jsx';
import PointPanel from './components/PointPanel.jsx';
import RouteResults from './components/RouteResults.jsx';
import { API_BASE_URL, compareRoutes, fetchHealth, fetchOverlays } from './api.js';
import {
  DEFAULT_CONFIG,
  DEFAULT_FROM,
  DEFAULT_TO,
  getScenarioMeta,
  isInsideInnerCanTho,
  PROFILES,
  roundCoordinate,
  SCENARIOS,
} from './constants.js';
import { formatInteger } from './format.js';

export default function App() {
  const [from, setFrom] = useState(DEFAULT_FROM);
  const [to, setTo] = useState(DEFAULT_TO);
  const [config, setConfig] = useState(DEFAULT_CONFIG);

  const [pickMode, setPickMode] = useState(null);
  const [mapNotice, setMapNotice] = useState('');

  const [floodVisible, setFloodVisible] = useState(true);
  const [constructionVisible, setConstructionVisible] = useState(true);

  const [overlays, setOverlays] = useState(null);
  const [health, setHealth] = useState(null);
  const [apiLoading, setApiLoading] = useState(true);
  const [apiError, setApiError] = useState(null);

  const [routeResult, setRouteResult] = useState(null);
  const [routeError, setRouteError] = useState(null);
  const [routeLoading, setRouteLoading] = useState(false);

  const resultsRef = useRef(null);

  const loadApiData = useCallback(async () => {
    setApiLoading(true);
    try {
      const [overlaysRes, healthRes] = await Promise.allSettled([
        fetchOverlays(),
        fetchHealth(),
      ]);
      let firstError = null;
      if (overlaysRes.status === 'fulfilled') {
        setOverlays(overlaysRes.value);
      } else {
        firstError = overlaysRes.reason;
      }
      if (healthRes.status === 'fulfilled') {
        setHealth(healthRes.value);
      } else {
        firstError = firstError ?? healthRes.reason;
      }
      setApiError(firstError);
    } finally {
      setApiLoading(false);
    }
  }, []);

  useEffect(() => {
    loadApiData();
  }, [loadApiData]);

  const clearRouteFeedback = useCallback(() => {
    setRouteResult(null);
    setRouteError(null);
  }, []);

  const handleFromChange = useCallback(
    (next) => {
      setFrom(next);
      setPickMode(null);
      setMapNotice('');
      clearRouteFeedback();
    },
    [clearRouteFeedback],
  );

  const handleToChange = useCallback(
    (next) => {
      setTo(next);
      setPickMode(null);
      setMapNotice('');
      clearRouteFeedback();
    },
    [clearRouteFeedback],
  );

  const handleConfigChange = useCallback(
    (patch) => {
      setConfig((previous) => ({ ...previous, ...patch }));
      clearRouteFeedback();
    },
    [clearRouteFeedback],
  );

  const handleStartPick = useCallback((mode) => {
    setMapNotice('');
    setPickMode((previous) => (previous === mode ? null : mode));
  }, []);

  const handleMapClick = useCallback(
    (lat, lon, mode) => {
      if (!isInsideInnerCanTho(lat, lon)) {
        setMapNotice(
          'Điểm vừa chọn nằm ngoài nội ô Cần Thơ. Vui lòng chọn lại trong khung bản đồ.',
        );
        return;
      }
      const point = {
        lat: roundCoordinate(lat),
        lon: roundCoordinate(lon),
      };
      if (mode === 'from') {
        setFrom(point);
      } else {
        setTo(point);
      }
      setPickMode(null);
      setMapNotice('');
      clearRouteFeedback();
    },
    [clearRouteFeedback],
  );

  const handleSwap = useCallback(() => {
    setFrom(to);
    setTo(from);
    setPickMode(null);
    setMapNotice('');
    clearRouteFeedback();
  }, [from, to, clearRouteFeedback]);

  const handleCompare = useCallback(async () => {
    if (routeLoading) return;
    setRouteLoading(true);
    setRouteError(null);
    setPickMode(null);
    setMapNotice('');

    try {
      const payload = {
        from: [from.lat, from.lon],
        to: [to.lat, to.lon],
        profile: config.profile,
        scenario: config.scenario,
        avoidConstruction: config.avoidConstruction,
        shadeWeight: config.shadeWeight,
      };
      const result = await compareRoutes(payload);
      setRouteResult(result);
    } catch (error) {
      setRouteResult(null);
      setRouteError(
        error instanceof Error
          ? error
          : Object.assign(new Error(String(error)), { details: [] }),
      );
    } finally {
      setRouteLoading(false);
    }
  }, [from, to, config, routeLoading]);

  useEffect(() => {
    if ((routeResult || routeError) && resultsRef.current) {
      resultsRef.current.scrollIntoView({
        behavior: 'smooth',
        block: 'nearest',
      });
    }
  }, [routeResult, routeError]);

  const floodScenarios = overlays?.flood?.scenarios ?? [];
  const selectedScenarioOverlay = floodScenarios.find(
    (scenario) => scenario.id === config.scenario,
  );
  const floodZoneCount = selectedScenarioOverlay?.zones?.length ?? 0;
  const floodMaxDepth = selectedScenarioOverlay?.max_depth_cm;
  const constructionEventCount =
    overlays?.construction?.events?.length ?? 0;

  const scenarioMeta = getScenarioMeta(config.scenario);
  const apiStatusClass = apiLoading
    ? 'loading'
    : apiError
      ? 'error'
      : 'ok';
  const apiStatusText = apiLoading
    ? 'Đang kết nối API…'
    : apiError
      ? 'API chưa kết nối'
      : 'API sẵn sàng';

  return (
    <div className="app">
      <header className="app-header">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            UN
          </span>
          <div>
            <h1>
              UrbanNav+ <span>Cần Thơ</span>
            </h1>
            <p>
              Điều hướng đô thị đa tiêu chí: ngập/triều · thi công · bóng râm
            </p>
          </div>
        </div>
        <div
          className={`api-badge api-${apiStatusClass}`}
          title={`API URL: ${API_BASE_URL}`}
        >
          <span className="status-dot" aria-hidden="true" />
          <span>{apiStatusText}</span>
          {health?.nodeCount ? (
            <span className="api-meta">
              · {formatInteger(health.nodeCount)} node
            </span>
          ) : null}
        </div>
      </header>

      <div className="app-body">
        <aside className="sidebar">
          {apiError && (
            <div className="alert alert-error" role="alert">
              <strong>Không tải được dữ liệu từ API</strong>
              <p>{apiError.message}</p>
              <p className="alert-hint">
                API URL: <code>{API_BASE_URL}</code>
              </p>
              <button
                type="button"
                className="btn btn-secondary btn-small"
                onClick={loadApiData}
                disabled={apiLoading}
              >
                {apiLoading ? 'Đang thử lại…' : 'Thử lại'}
              </button>
            </div>
          )}

          <section className="panel">
            <h2>1. Điểm đi &amp; điểm đến</h2>
            <div className="points-grid">
              <PointPanel
                label="Điểm đi"
                tone="from"
                value={from}
                onChange={handleFromChange}
                pickMode={pickMode}
                onStartPick={handleStartPick}
              />
              <PointPanel
                label="Điểm đến"
                tone="to"
                value={to}
                onChange={handleToChange}
                pickMode={pickMode}
                onStartPick={handleStartPick}
              />
            </div>
            <button
              type="button"
              className="btn btn-secondary btn-small swap-button"
              onClick={handleSwap}
            >
              ⇄ Đổi chiều hành trình
            </button>
          </section>

          <section className="panel">
            <h2>2. Tham số tuyến</h2>
            <div className="form-grid">
              <label className="field">
                <span>Hồ sơ phương tiện (profile)</span>
                <select
                  value={config.profile}
                  onChange={(event) =>
                    handleConfigChange({ profile: event.target.value })
                  }
                >
                  {PROFILES.map((profile) => (
                    <option key={profile.id} value={profile.id}>
                      {profile.label} ({profile.id})
                    </option>
                  ))}
                </select>
              </label>

              <label className="field">
                <span>Kịch bản ngập (scenario)</span>
                <select
                  value={config.scenario}
                  onChange={(event) =>
                    handleConfigChange({ scenario: event.target.value })
                  }
                >
                  {SCENARIOS.map((scenario) => (
                    <option key={scenario.id} value={scenario.id}>
                      {scenario.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <label className="checkbox-field">
              <input
                type="checkbox"
                checked={config.avoidConstruction}
                onChange={(event) =>
                  handleConfigChange({
                    avoidConstruction: event.target.checked,
                  })
                }
              />
              <span>
                <strong>Tránh khu vực thi công</strong>
                <small>
                  avoidConstruction = {String(config.avoidConstruction)}: rào
                  chắn (closed) bị cấm, đoạn slowdown bị nhân phạt
                </small>
              </span>
            </label>

            <label className="slider-field">
              <div className="slider-head">
                <span>Trọng số bóng râm (shadeWeight)</span>
                <output>{config.shadeWeight.toFixed(2)}</output>
              </div>
              <input
                type="range"
                min="0"
                max="1"
                step="0.05"
                value={config.shadeWeight}
                onChange={(event) =>
                  handleConfigChange({
                    shadeWeight: Number(event.target.value),
                  })
                }
              />
              <div className="slider-scale">
                <span>0 — không ưu tiên</span>
                <span>1 — ưu tiên tối đa</span>
              </div>
            </label>
          </section>

          <section className="panel">
            <h2>3. Lớp phủ bản đồ</h2>
            <label className="checkbox-field">
              <input
                type="checkbox"
                checked={floodVisible}
                onChange={(event) => setFloodVisible(event.target.checked)}
              />
              <span>
                <strong>Lớp phủ ngập theo kịch bản</strong>
                <small>
                  {overlays
                    ? `${scenarioMeta.shortLabel}: ${floodZoneCount} vùng` +
                      (floodMaxDepth != null
                        ? ` · sâu tối đa ${floodMaxDepth} cm`
                        : '')
                    : 'Chưa tải được /api/overlays'}
                </small>
              </span>
            </label>
            <label className="checkbox-field">
              <input
                type="checkbox"
                checked={constructionVisible}
                onChange={(event) =>
                  setConstructionVisible(event.target.checked)
                }
              />
              <span>
                <strong>Lớp phủ thi công / rào chắn</strong>
                <small>
                  {overlays
                    ? `${constructionEventCount} sự kiện từ /api/overlays`
                    : 'Chưa tải được /api/overlays'}
                </small>
              </span>
            </label>
            <p className="panel-note">
              Lớp phủ lấy từ <code>GET /api/overlays</code>, gồm vùng ngập dạng
              bbox và sự kiện thi công (slowdown/closed). Dữ liệu là kịch bản
              thực nghiệm, không phải cảnh báo chính thức.
            </p>
          </section>

          <div className="actions">
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleCompare}
              disabled={routeLoading}
            >
              {routeLoading ? 'Đang tính tuyến…' : 'Tính tuyến & so sánh'}
            </button>
            {routeResult && (
              <button
                type="button"
                className="btn btn-secondary"
                onClick={clearRouteFeedback}
                disabled={routeLoading}
              >
                Xoá kết quả
              </button>
            )}
          </div>

          <div ref={resultsRef}>
            <RouteResults
              result={routeResult}
              loading={routeLoading}
              error={routeError}
            />
          </div>

          <footer className="sidebar-footer">
            <p>
              Dữ liệu OSM nội ô Cần Thơ được xử lý sẵn trong đồ thị nội bộ. Các
              lớp ngập/triều và thi công là kịch bản thực nghiệm phục vụ thí
              điểm UrbanNav+.
            </p>
          </footer>
        </aside>

        <main className="map-panel">
          <MapView
            from={from}
            to={to}
            pickMode={pickMode}
            onMapClick={handleMapClick}
            floodVisible={floodVisible}
            constructionVisible={constructionVisible}
            overlays={overlays}
            scenarioId={config.scenario}
            routeResult={routeResult}
          />

          <div className="map-top-banners">
            {pickMode && (
              <div className="map-pick-banner" role="status">
                <span>
                  Đang chọn{' '}
                  {pickMode === 'from' ? 'điểm đi (A)' : 'điểm đến (B)'} — click
                  trên bản đồ trong nội ô Cần Thơ
                </span>
                <button
                  type="button"
                  onClick={() => setPickMode(null)}
                  aria-label="Huỷ chọn điểm trên bản đồ"
                >
                  Huỷ
                </button>
              </div>
            )}
            {mapNotice && (
              <div className="map-notice" role="alert">
                <span>{mapNotice}</span>
                <button
                  type="button"
                  onClick={() => setMapNotice('')}
                  aria-label="Đóng thông báo"
                >
                  ×
                </button>
              </div>
            )}
          </div>

          <div className="map-legend" aria-label="Chú giải bản đồ">
            <h3>Chú giải</h3>
            <div className="legend-item">
              <span className="legend-line legend-baseline" aria-hidden="true" />
              <span>Tuyến nền (dry_baseline)</span>
            </div>
            <div className="legend-item">
              <span className="legend-line legend-scenario" aria-hidden="true" />
              <span>Tuyến theo kịch bản</span>
            </div>
            {floodVisible && (
              <div className="legend-item">
                <span className="legend-box legend-flood" aria-hidden="true" />
                <span>Vùng ngập ({scenarioMeta.shortLabel})</span>
              </div>
            )}
            {constructionVisible && (
              <>
                <div className="legend-item">
                  <span
                    className="legend-box legend-slowdown"
                    aria-hidden="true"
                  />
                  <span>Thi công giảm tốc</span>
                </div>
                <div className="legend-item">
                  <span className="legend-box legend-closed" aria-hidden="true" />
                  <span>Rào chắn (closed)</span>
                </div>
              </>
            )}
          </div>
        </main>
      </div>
    </div>
  );
}
