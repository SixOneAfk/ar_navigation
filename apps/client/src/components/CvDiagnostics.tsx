import type { useCvLocalization } from '../hooks/useCvLocalization';
import type { NavigationPath } from '../navigation/graph';
import type { CameraControls } from './CameraPermissionPanel';

type Props = {
  localization: ReturnType<typeof useCvLocalization>;
  pointId: string | null;
  route: NavigationPath | null;
  enabled: boolean;
  cameraState: CameraControls['state'];
  cameraMessage: string;
  onStartCamera: () => void;
  onToggle: () => void;
  onClose: () => void;
};

const REASONS = {
  no_references: 'No references in the search area.',
  low_detail: 'Too few visual features in the frame.',
  no_geometry: 'No reference passed geometric verification.',
  low_score: 'The best score was below the matching threshold.',
  ambiguous: 'The leading candidates were too close to each other.',
};

const ATTEMPT_REASONS = {
  insufficient_matches: 'Too few feature matches',
  unstable_geometry: 'Unstable perspective transformation',
  insufficient_inliers: 'Too few geometrically consistent matches',
  low_coverage: 'Matching details cover too little of the frame',
};

const DECISIONS = {
  rejected: 'No match accepted',
  confirming: 'Confirming match',
  cooldown: 'Waiting for snap cooldown',
  already_applied: 'Already snapped to this viewpoint',
  applied: 'Snap applied',
  stale: 'Frame expired',
  busy: 'Analyzer busy',
};

function fileName(path: string) {
  return path.split('/').pop() || path;
}

function percent(score: number) {
  return `${Math.round(score * 100)}%`;
}

export function CvDiagnostics({ localization, pointId, route, enabled, cameraState, cameraMessage, onStartCamera, onToggle, onClose }: Props) {
  const { catalog, activeReferences, error, frame, lastSnap, processing, requiredConfirmations } = localization;
  const activeIds = new Set(activeReferences.map((ref) => ref.id));
  const candidates = frame?.result.candidates ?? [];
  const attempts = frame?.result.attempts ?? [];
  const best = candidates[0];
  const bestAttempt = attempts[0];
  const reason = frame?.result.reason;
  const acceptedId = frame?.decision !== 'stale' ? frame?.result.reference_id : null;
  const routeIndex = route && pointId ? route.points.indexOf(pointId) : -1;
  const status = !enabled ? 'Snapping is off.'
    : cameraState !== 'granted' ? cameraMessage
    : error ? 'Photo matching unavailable.'
    : !catalog ? 'Loading reference catalog…'
    : !pointId ? 'Waiting for a position on the graph…'
    : !activeReferences.length ? 'No reference photos near the current graph position.'
    : processing ? 'Comparing a fresh frame…'
    : !frame ? 'Waiting for an analyzed frame…'
    : DECISIONS[frame.decision];

  return (
    <section className="camera-panel cv-diagnostics" aria-label="CV diagnostics">
      <h2 className="camera-panel__title">CV diagnostics</h2>
      <button type="button" className="panel-close-btn" onClick={onClose}>Close</button>
      <div className="cv-diagnostics__status">
        <p role="status">{status}</p>
        <button type="button" role="switch" aria-checked={enabled} onClick={onToggle}>
          Auto snap {enabled ? 'on' : 'off'}
        </button>
        {enabled && cameraState !== 'requesting' && cameraState !== 'granted' && (
          <button type="button" onClick={onStartCamera}>Start camera</button>
        )}
      </div>
      {error && <p className="cv-diagnostics__error" role="alert">{error}</p>}
      <div className="cv-diagnostics__progress">
        <div>
          <div className="cv-diagnostics__progress-label"><span>Snap confirmations</span><strong>{frame?.confirmations ?? 0} / {requiredConfirmations} frames</strong></div>
          <progress aria-label="Snap confirmations" value={frame?.confirmations ?? 0} max={requiredConfirmations} />
        </div>
        {route && (
          <div>
            <div className="cv-diagnostics__progress-label"><span>Route progress</span><strong>{routeIndex < 0 ? 'Off route' : `${routeIndex + 1} / ${route.points.length} nodes`}</strong></div>
            {routeIndex >= 0 && <progress aria-label="Route progress" value={routeIndex + 1} max={route.points.length} />}
          </div>
        )}
      </div>
      <dl className="cv-diagnostics__facts">
        <div><dt>Current graph node</dt><dd>{pointId ?? '—'}</dd></div>
        <div><dt>Active photos</dt><dd>{activeReferences.length} / {catalog?.references.length ?? '—'}</dd></div>
        {lastSnap && <div><dt>Last snap</dt><dd>{lastSnap.pointId}<small>{fileName(lastSnap.image)}</small></dd></div>}
      </dl>
      {frame && (
        <>
          <div className="cv-diagnostics__frame">
            <div className="cv-diagnostics__preview" style={{ maxWidth: `${9 * frame.width / frame.height}rem` }}>
              <img src={frame.image} width={frame.width} height={frame.height} alt="Last frame submitted for CV matching" />
              {best?.outline && best.outline.length >= 3 && (
                <svg viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">
                  <polygon points={best.outline.map(([x, y]) => `${x},${y}`).join(' ')}
                    stroke={acceptedId ? '#9af4ce' : '#ffd581'} strokeWidth={2} vectorEffect="non-scaling-stroke" fill="none" />
                </svg>
              )}
            </div>
            <div>
              <p className="cv-diagnostics__label">Best candidate</p>
              <strong>{best ? percent(best.score) : '—'}</strong>
              <p>{best ? fileName(best.image) : bestAttempt ? `${fileName(bestAttempt.image)} (unverified)` : 'No scored candidate'}</p>
              {best && <p>{best.point_id} · {best.inliers}/{best.matches} inliers · {percent(best.coverage)} frame coverage</p>}
              {reason && <p>{REASONS[reason]}</p>}
            </div>
          </div>
          {candidates.length > 0 && (
            <>
              <h3>Ranked reference photos</h3>
              <ol className="cv-diagnostics__candidates" aria-label="Ranked reference matches">
                {candidates.map((candidate) => (
                  <li key={candidate.reference_id}>
                    <div>
                      <div className="cv-diagnostics__candidate-label">
                        <strong>{fileName(candidate.image)}</strong><span>{percent(candidate.score)}</span>
                      </div>
                      <meter aria-label={`Match score for ${fileName(candidate.image)}`} min={0} max={1} value={candidate.score} />
                      <small>{candidate.point_id} · {candidate.inliers}/{candidate.matches} inliers · {percent(candidate.coverage)} frame coverage</small>
                      {candidate.reference_id === acceptedId && <small className="cv-diagnostics__accepted">Passed frame check</small>}
                    </div>
                  </li>
                ))}
              </ol>
            </>
          )}
          {attempts.length > 0 && (
            <details className="cv-diagnostics__details" open={!best}>
              <summary>Unverified photos ({attempts.length})</summary>
              <ul className="cv-diagnostics__candidates">
                {attempts.map((attempt) => (
                  <li key={attempt.reference_id}>
                    <div>
                      <strong>{fileName(attempt.image)}</strong>
                      <small>{attempt.point_id} · {attempt.inliers}/{attempt.matches} inliers · {ATTEMPT_REASONS[attempt.reason]}</small>
                    </div>
                  </li>
                ))}
              </ul>
            </details>
          )}
          <details className="cv-diagnostics__details">
            <summary>Frame diagnostics</summary>
            <dl className="cv-diagnostics__facts">
              <div><dt>Decision</dt><dd>{DECISIONS[frame.decision]}</dd></div>
              <div><dt>Frame size</dt><dd>{frame.width} × {frame.height}</dd></div>
              <div><dt>Photos submitted</dt><dd>{frame.candidateCount}</dd></div>
              <div><dt>Frame features</dt><dd>{frame.result.query_features ?? '—'}</dd></div>
              <div><dt>Lead over next viewpoint</dt><dd>{frame.result.margin == null ? '—' : `${(frame.result.margin * 100).toFixed(1)} pp`}</dd></div>
              <div><dt>CV processing</dt><dd>{frame.result.processing_time_ms == null ? '—' : `${frame.result.processing_time_ms} ms`}</dd></div>
              <div><dt>Round trip</dt><dd>{frame.roundTripMs} ms</dd></div>
            </dl>
            <p className="cv-diagnostics__note">Scores describe geometric match quality. The outline shows matching features in the submitted frame.</p>
          </details>
        </>
      )}
      {catalog && (
        <details className="cv-diagnostics__details">
          <summary>Reference catalog ({catalog.references.length})</summary>
          <p className="cv-diagnostics__note">Search radius {catalog.searchRadiusMeters} m along the graph.</p>
          <ul className="cv-diagnostics__candidates">
            {catalog.references.map((reference) => (
              <li key={reference.id}>
                <div>
                  <div className="cv-diagnostics__candidate-label">
                    <strong>{fileName(reference.image)}</strong><small>{activeIds.has(reference.id) ? 'Active' : 'Outside search'}</small>
                  </div>
                  <small>{reference.pointId}{reference.facingTarget && ` → ${reference.facingTarget}`}</small>
                </div>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
