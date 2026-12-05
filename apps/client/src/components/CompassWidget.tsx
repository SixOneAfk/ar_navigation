import { useEffect, useState } from 'react';
import type { HeadingData, Orientation } from '../hooks/useGyroscope';
import type { CompassHeadingData } from '../hooks/useCompass';
import type { NavigationPath } from '../navigation/graph';

type CompassWidgetProps = {
  headingRef: React.RefObject<HeadingData>;
  compassHeadingRef?: React.RefObject<CompassHeadingData>;
  orientationRef: React.RefObject<Orientation>;
  enabled: boolean;
  horizonOffsetDeg: number;
  onCalibrateHorizon: (currentRollDeg: number) => void;
  onResetHorizon: () => void;
  activeRoute?: NavigationPath | null;
  currentPointId?: string | null;
  isOpen?: boolean;
  onToggle?: () => void;
  /** When set, the widget shows a Close button instead of collapsing (menu panel mode). */
  onClose?: () => void;
};

const EMPTY_HEADING: HeadingData = {
  rawGyroHeadingDeg: 0,
  rawCompassHeadingDeg: null,
  fusedHeadingDeg: 0,
  hasCompass: false,
  confidence: 0,
  timestamp: 0,
  rawAlphaDeg: null,
  rawBetaDeg: null,
  rawGammaDeg: null,
  webkitCompassHeadingDeg: null,
  webkitCompassAccuracyDeg: null,
  orientationAbsolute: false,
  screenOrientationAngleDeg: null,
  screenOrientationType: null,
  deviceHeadingSource: null,
};

/**
 * Lightweight overlay that polls the latest heading ref and renders
 * independent gyro and compass signals for real-time diagnostics.
 */
export function CompassWidget({
  headingRef,
  compassHeadingRef,
  orientationRef,
  enabled,
  horizonOffsetDeg,
  onCalibrateHorizon,
  onResetHorizon,
  activeRoute = null,
  currentPointId = null,
  isOpen = true,
  onToggle,
  onClose,
}: CompassWidgetProps) {
  const [heading, setHeading] = useState<HeadingData>(EMPTY_HEADING);
  const [rollDeg, setRollDeg] = useState(0);
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setHeading(headingRef.current ?? EMPTY_HEADING);
    }, 120);

    return () => window.clearInterval(timer);
  }, [headingRef]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      // Gamma is right/left tilt in degrees: + means tilt to the right, - to the left.
      const nextRoll = orientationRef.current?.gamma ?? 0;
      setRollDeg(nextRoll);
    }, 120);

    return () => window.clearInterval(timer);
  }, [orientationRef]);

  const normalizedGyroControlHeading = ((heading.fusedHeadingDeg % 360) + 360) % 360;
  const normalizedGyro = ((heading.rawGyroHeadingDeg % 360) + 360) % 360;
  const compassHeadingData = compassHeadingRef?.current;
  const normalizedCompass =
    (compassHeadingData?.headingDeg ?? heading.rawCompassHeadingDeg) === null
      ? null
      : (((compassHeadingData?.headingDeg ?? heading.rawCompassHeadingDeg ?? 0) % 360) + 360) % 360;
  const needleHeadingDeg = normalizedCompass ?? normalizedGyroControlHeading;
  const needleRotation = -needleHeadingDeg;
  const compassSource = compassHeadingData?.source ?? heading.deviceHeadingSource;
  const needleSourceLabel = normalizedCompass === null
    ? 'gyro alpha / fusedHeadingDeg fallback'
    : `real compass (${compassSource ?? 'unknown source'})`;
  const northRelativeDeg = ((-needleHeadingDeg % 360) + 360) % 360;
  const northRelativeText =
    northRelativeDeg < 45 || northRelativeDeg >= 315
      ? 'ahead'
      : northRelativeDeg < 135
        ? 'to your right'
        : northRelativeDeg < 225
          ? 'behind you'
          : 'to your left';
  const routeIndex = currentPointId && activeRoute
    ? Math.max(0, activeRoute.points.indexOf(currentPointId))
    : 0;
  const nextMapDirection = activeRoute?.directions[routeIndex]?.direction;
  const mapBearingDeg = nextMapDirection === 'FORWARD'
    ? 0
    : nextMapDirection === 'RIGHT'
      ? 90
      : nextMapDirection === 'BACKWARD'
        ? 180
        : nextMapDirection === 'LEFT'
          ? 270
          : null;
  const diagnosticNumber = (value: number | null) => value === null ? 'unavailable' : `${value.toFixed(1)} deg`;
  const confidencePct = Math.round(Math.max(0, Math.min(1, heading.confidence)) * 100);
  const confidenceTone =
    confidencePct >= 70
      ? 'high'
      : confidencePct >= 35
        ? 'medium'
        : 'low';
  const calibratedRollDeg = rollDeg - horizonOffsetDeg;
  const clampedRoll = Math.max(-45, Math.min(45, calibratedRollDeg));
  const signedRollText = `${calibratedRollDeg >= 0 ? '+' : ''}${calibratedRollDeg.toFixed(1)} deg`;

  useEffect(() => {
    if (import.meta.env?.DEV !== true && import.meta.env?.VITE_DEBUG_SENSORS !== 'true') {
      return;
    }

    const timer = window.setInterval(() => {
      const current = headingRef.current ?? EMPTY_HEADING;
      const currentCompass = compassHeadingRef?.current;
      const compassHeadingRaw = currentCompass?.headingDeg ?? current.rawCompassHeadingDeg;
      const compass =
        compassHeadingRaw === null
          ? null
          : ((compassHeadingRaw % 360) + 360) % 360;
      const gyro = ((current.fusedHeadingDeg % 360) + 360) % 360;
      const selected = compass ?? gyro;
      const sourceLabel = currentCompass?.source ?? current.deviceHeadingSource;
      const source = compass === null
        ? 'gyro-fallback'
        : `real-compass:${sourceLabel ?? 'unknown'}`;
      const northRelative = ((-selected % 360) + 360) % 360;
      console.info(
        `[CompassTrace][Widget] source=${source}`
        + ` selectedHeading=${selected.toFixed(2)}`
        + ` northRelativeToScreen=${northRelative.toFixed(2)}`
        + ` compass=${compass === null ? 'n/a' : compass.toFixed(2)}`
        + ` gyro=${gyro.toFixed(2)}`
        + ` webkitCompass=${currentCompass?.webkitCompassHeadingDeg == null ? 'n/a' : currentCompass.webkitCompassHeadingDeg.toFixed(2)}`,
      );
    }, 1000);

    return () => window.clearInterval(timer);
  }, [headingRef, compassHeadingRef]);

  if (!isOpen) {
    return (
      <section className="compass-widget compass-widget--collapsed" aria-label="Compass">
        <button type="button" className="compass-widget__collapse-toggle" onClick={onToggle} aria-expanded={false}>
          <span aria-hidden="true">▸</span> Compass
        </button>
      </section>
    );
  }

  return (
    <section className="compass-widget" aria-live="polite" data-confidence={confidenceTone}>
      {onClose ? (
        <>
          <h2 className="compass-widget__title">Compass</h2>
          <button type="button" className="panel-close-btn" onClick={onClose} aria-label="Close compass panel">
            Close
          </button>
        </>
      ) : (
        <button type="button" className="compass-widget__collapse-toggle compass-widget__title" onClick={onToggle} aria-expanded>
          <span aria-hidden="true">▾</span> Compass
        </button>
      )}
      <div className="compass-widget__dial" aria-label="Compass dial">
        <span className="compass-widget__north">N</span>
        <span className="compass-widget__east">E</span>
        <span className="compass-widget__south">S</span>
        <span className="compass-widget__west">W</span>
        <span
          className="compass-widget__needle"
          style={{ transform: `translateX(-50%) rotate(${needleRotation.toFixed(2)}deg)` }}
        />
        <span className="compass-widget__center" />
      </div>

      {!enabled && <p className="compass-widget__status">Enable compass sensor to start north updates.</p>}

      <div className="compass-widget__readout">
        <span>Control heading (gyro)</span>
        <strong>{normalizedGyroControlHeading.toFixed(1)} deg</strong>
      </div>
      <div className="compass-widget__readout">
        <span>Gyro</span>
        <strong>{normalizedGyro.toFixed(1)} deg</strong>
      </div>
      <div className="compass-widget__readout">
        <span>Compass</span>
        <strong>{normalizedCompass === null ? 'N/A' : `${normalizedCompass.toFixed(1)} deg`}</strong>
      </div>
      <div className="compass-widget__readout">
        <span>Heading used for north</span>
        <strong>{needleHeadingDeg.toFixed(1)} deg</strong>
      </div>
      <div className="compass-widget__readout">
        <span>North is</span>
        <strong>{northRelativeDeg.toFixed(1)} deg ({northRelativeText})</strong>
      </div>

      <button
        type="button"
        className="horizon-widget__btn horizon-widget__btn--secondary"
        onClick={() => setDiagnosticsOpen((open) => !open)}
        aria-expanded={diagnosticsOpen}
      >
        {diagnosticsOpen ? 'Hide sensor diagnostics' : 'Show sensor diagnostics'}
      </button>
      {diagnosticsOpen && (
        <div className="compass-widget__diagnostics" aria-label="Device and map heading diagnostics">
          <strong>DEVICE SENSOR DATA</strong>
          <div>Sensor event: deviceorientation</div>
          <div>Event absolute: {(compassHeadingData?.orientationAbsolute ?? heading.orientationAbsolute) ? 'true' : 'false'}</div>
          <div>Raw alpha: {diagnosticNumber(heading.rawAlphaDeg)}</div>
          <div>Raw beta: {diagnosticNumber(heading.rawBetaDeg)}</div>
          <div>Raw gamma: {diagnosticNumber(heading.rawGammaDeg)}</div>
          <div>webkitCompassHeading: {diagnosticNumber(compassHeadingData?.webkitCompassHeadingDeg ?? heading.webkitCompassHeadingDeg)}</div>
          <div>webkitCompassAccuracy: {diagnosticNumber(compassHeadingData?.webkitCompassAccuracyDeg ?? heading.webkitCompassAccuracyDeg)}</div>
          <div>
            Screen orientation: {(compassHeadingData?.screenOrientationType ?? heading.screenOrientationType) ?? 'unknown'} ({(compassHeadingData?.screenOrientationAngleDeg ?? heading.screenOrientationAngleDeg) === null ? 'angle unavailable' : `${compassHeadingData?.screenOrientationAngleDeg ?? heading.screenOrientationAngleDeg} deg`})
          </div>
          <div>
            Calculated device heading: {diagnosticNumber(compassHeadingData?.headingDeg ?? heading.rawCompassHeadingDeg)} ({compassSource ?? 'no absolute compass source'})
          </div>
          <div>Calculated map bearing: {mapBearingDeg === null ? 'unavailable (no active route segment)' : `${mapBearingDeg} deg`}</div>
          <div>Compass correction/offset: none applied</div>
          <div>Reference: WebKit compass is magnetic; absolute alpha is browser/OS reference. No true-north declination is applied.</div>
          <div>Compass needle source: {needleSourceLabel} ({needleHeadingDeg.toFixed(1)} deg)</div>
          <div>North = 0 deg; East = 90 deg; South = 180 deg; West = 270 deg</div>
        </div>
      )}

      <div className="horizon-widget" aria-label="Gyroscope horizon">
        <div className="horizon-widget__window">
          <span
            className="horizon-widget__line"
            style={{ transform: `translate(-50%, -50%) rotate(${clampedRoll.toFixed(1)}deg)` }}
          />
          <span className="horizon-widget__center" />
        </div>
        <div className="horizon-widget__readout">
          <span>Horizon tilt</span>
          <strong>{signedRollText}</strong>
        </div>
        <div className="horizon-widget__actions">
          <button
            type="button"
            className="horizon-widget__btn"
            onClick={() => onCalibrateHorizon(rollDeg)}
            disabled={!enabled}
          >
            Calibrate 0 deg
          </button>
          <button
            type="button"
            className="horizon-widget__btn horizon-widget__btn--secondary"
            onClick={onResetHorizon}
          >
            Reset
          </button>
        </div>
        <p className="horizon-widget__hint">0 deg means aligned with horizon.</p>
      </div>

      <div className="compass-widget__confidence" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={confidencePct}>
        <span style={{ width: `${confidencePct}%` }} />
      </div>
      <p className="compass-widget__confidence-label">Confidence: {confidencePct}%</p>
    </section>
  );
}
