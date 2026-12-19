import { getScenarioMeta } from '../constants.js';
import {
  deltaTone,
  formatCost,
  formatDistance,
  formatDuration,
  formatInteger,
  formatSignedCost,
  formatSignedDistance,
  formatSignedDuration,
} from '../format.js';

function RouteCard({ title, subtitle, route, tone }) {
  const found = Boolean(route?.found);
  const maxSnapM = route?.snap
    ? Math.max(
        route.snap.from?.distanceM ?? 0,
        route.snap.to?.distanceM ?? 0,
      )
    : null;
  const warnings = Array.isArray(route?.warnings) ? route.warnings : [];

  return (
    <article className={`route-card route-${tone}`}>
      <header className="route-card-head">
        <span className={`route-swatch route-swatch-${tone}`} aria-hidden="true" />
        <div>
          <h3>{title}</h3>
          <p>{subtitle}</p>
        </div>
      </header>

      {found ? (
        <dl className="metrics">
          <div>
            <dt>Quãng đường</dt>
            <dd>{formatDistance(route.distance_m)}</dd>
          </div>
          <div>
            <dt>Thời gian</dt>
            <dd>{formatDuration(route.time_s)}</dd>
          </div>
          <div>
            <dt>Chi phí</dt>
            <dd>{formatCost(route.cost)}</dd>
          </div>
          <div>
            <dt>Node mở rộng</dt>
            <dd>{formatInteger(route.expandedNodes)}</dd>
          </div>
          <div>
            <dt>Cạnh ngập</dt>
            <dd>
              {formatInteger(route.floodedEdges)}
              {route.floodedEdges > 0
                ? ` (sâu tối đa ${route.maxFloodDepthCm} cm)`
                : ''}
            </dd>
          </div>
          <div>
            <dt>Cạnh thi công</dt>
            <dd>{formatInteger(route.constructionEdges)}</dd>
          </div>
          <div>
            <dt>Số cạnh tuyến</dt>
            <dd>{formatInteger(route.edgeCount)}</dd>
          </div>
          <div>
            <dt>Snap xa nhất</dt>
            <dd>{maxSnapM == null ? '—' : formatDistance(maxSnapM)}</dd>
          </div>
        </dl>
      ) : (
        <div className="route-not-found">
          <strong>Không tìm thấy tuyến</strong>
          <span>
            {route?.reason === 'no_path'
              ? 'Không còn đường đi thỏa điều kiện (no_path).'
              : 'API không trả về geometry cho tuyến này.'}
          </span>
        </div>
      )}

      {warnings.length > 0 && (
        <ul className="warning-list">
          {warnings.map((warning, index) => (
            <li key={`${tone}-warning-${index}`}>{warning}</li>
          ))}
        </ul>
      )}
    </article>
  );
}

export default function RouteResults({ result, loading, error }) {
  if (loading) {
    return (
      <section className="panel route-results">
        <h2>Kết quả so sánh tuyến</h2>
        <div className="loading-row">
          <span className="spinner" aria-hidden="true" />
          <span>Đang tính tuyến A* cho hai kịch bản…</span>
        </div>
      </section>
    );
  }

  if (error) {
    const details = Array.isArray(error.details)
      ? [...new Set(error.details.filter((item) => item && item !== error.message))]
      : [];
    return (
      <section className="panel route-results">
        <h2>Kết quả so sánh tuyến</h2>
        <div className="alert alert-error" role="alert">
          <strong>Không tính được tuyến</strong>
          <p>{error.message}</p>
          {details.length > 0 && (
            <ul className="error-detail-list">
              {details.map((detail, index) => (
                <li key={`error-detail-${index}`}>{detail}</li>
              ))}
            </ul>
          )}
        </div>
      </section>
    );
  }

  if (!result) {
    return (
      <section className="panel route-results route-hint">
        <h2>Kết quả so sánh tuyến</h2>
        <p>
          Chọn điểm đi/đến trên bản đồ hoặc nhập toạ độ, sau đó bấm{' '}
          <strong>Tính tuyến &amp; so sánh</strong>.
        </p>
        <p className="hint-sub">
          Hệ thống gọi <code>POST /api/route/compare</code> và vẽ tuyến nền
          (dry_baseline) song song với tuyến theo kịch bản đang chọn.
        </p>
      </section>
    );
  }

  const comparison = result.comparison ?? {};
  const bothFound = Boolean(comparison.bothFound);
  const selectedScenarioId =
    result.scenario?.scenario ??
    comparison.selectedScenario ??
    'dry_baseline';
  const scenarioMeta = getScenarioMeta(selectedScenarioId);
  const isDryBaseline = selectedScenarioId === 'dry_baseline';

  return (
    <section className="panel route-results">
      <header className="results-head">
        <h2>Kết quả so sánh tuyến</h2>
        <span className="scenario-tag">{scenarioMeta.shortLabel}</span>
      </header>

      <div className="comparison-summary">
        <h3>Độ lệch so với tuyến nền khô</h3>
        {bothFound ? (
          <>
            <div className="delta-grid">
              <div>
                <span>Quãng đường</span>
                <strong className={deltaTone(comparison.distanceDeltaM)}>
                  {formatSignedDistance(comparison.distanceDeltaM)}
                </strong>
              </div>
              <div>
                <span>Thời gian</span>
                <strong className={deltaTone(comparison.timeDeltaS)}>
                  {formatSignedDuration(comparison.timeDeltaS)}
                </strong>
              </div>
              <div>
                <span>Chi phí</span>
                <strong className={deltaTone(comparison.costDelta)}>
                  {formatSignedCost(comparison.costDelta)}
                </strong>
              </div>
            </div>
            <p className="summary-note">
              Dấu <strong>+</strong> nghĩa là tuyến theo kịch bản tốn hơn tuyến
              nền khô; dấu <strong>−</strong> là rẻ hơn.
            </p>
          </>
        ) : (
          <p className="compare-unavailable">
            Không tính được độ lệch vì ít nhất một trong hai tuyến không tìm
            thấy đường đi.
          </p>
        )}
        {isDryBaseline && (
          <p className="summary-note">
            Kịch bản đang chọn là <code>dry_baseline</code> nên tuyến nền và
            tuyến kịch bản trùng nhau.
          </p>
        )}
      </div>

      <div className="route-cards">
        <RouteCard
          title="Tuyến nền (baseline)"
          subtitle="Kịch bản dry_baseline · cùng profile và tham số"
          route={result.baseline}
          tone="baseline"
        />
        <RouteCard
          title="Tuyến theo kịch bản"
          subtitle={scenarioMeta.label}
          route={result.scenario}
          tone="scenario"
        />
      </div>
    </section>
  );
}
