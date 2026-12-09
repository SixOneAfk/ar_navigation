import { useId, useState } from 'react';
import type { CameraControls } from './CameraPermissionPanel';
import type { useNavigation } from '../navigation/useNavigation';
import type { useVoiceGuidance } from '../hooks/useVoiceGuidance';

type Props = {
  camera: CameraControls;
  navigation: Pick<ReturnType<typeof useNavigation>,
    'activeRoute' | 'availableDestinations' | 'routingPointId' | 'routeMessage' | 'loadError' | 'navigateTo' | 'cancelNavigation'>;
  voice: Pick<ReturnType<typeof useVoiceGuidance>, 'supported' | 'enabled' | 'toggle'>;
  visible: boolean;
  sensorsReady: boolean;
  sensorsPending: boolean;
  sensorMessage: string;
  requestSensors: () => void;
};

const SNAP_LABELS = {
  off: 'Snap off',
  waiting: 'Snap ready',
  searching: 'Scanning',
  localized: 'Location matched',
  error: 'CV unavailable',
};

export function MobileNavigation({
  camera, navigation, voice, visible, sensorsReady, sensorsPending, sensorMessage, requestSensors,
}: Props) {
  const [picked, setPicked] = useState('');
  const destinationInput = useId();
  const { activeRoute, availableDestinations, routingPointId, routeMessage, loadError } = navigation;
  const destination = availableDestinations.find((item) => item.id === activeRoute?.destination);
  const onCamera = camera.state === 'granted';
  const requesting = camera.state === 'requesting' || sensorsPending;
  const currentIndex = routingPointId && activeRoute ? activeRoute.points.indexOf(routingPointId) : -1;
  const distance = activeRoute && (currentIndex < 0
    ? activeRoute.distanceMeters
    : activeRoute.directions.slice(currentIndex).reduce((sum, segment) => sum + segment.distanceMeters, 0));

  function enableNavigation() {
    if (!sensorsReady && !sensorsPending) requestSensors();
    if (!onCamera) camera.start();
  }

  if (!visible) return null;

  return (
    <>
      <div className="mobile-nav-status">
        <span className="mobile-nav-status__app">Indoor Nav</span>
        <span className="mobile-nav-status__snap" data-state={camera.snapState} role="status">{SNAP_LABELS[camera.snapState]}</span>
      </div>
      <section className="mobile-nav-sheet" aria-label="Quick navigation">
        {(!onCamera || !sensorsReady) && (
          <div className="mobile-nav-access">
            <p role="status">{!onCamera ? camera.message : sensorMessage}</p>
            <button type="button" className="mobile-nav-primary" onClick={enableNavigation} disabled={requesting}>
              {requesting ? 'Waiting for access…' : onCamera ? 'Enable motion' : 'Enable navigation'}
            </button>
          </div>
        )}
        {activeRoute ? (
          <div className="mobile-nav-trip">
            <div className="mobile-nav-trip__goal">
              <span>Destination</span>
              <h2>{destination?.name ?? 'Navigation route'}</h2>
            </div>
            {distance !== null && <strong className="mobile-nav-distance">{Math.ceil(distance)} m</strong>}
            <div className="mobile-nav-trip__actions">
              {voice.supported && (
                <button type="button" className="mobile-nav-secondary" aria-pressed={voice.enabled} onClick={voice.toggle}>
                  Voice {voice.enabled ? 'on' : 'off'}
                </button>
              )}
              <button type="button" className="mobile-nav-secondary" onClick={navigation.cancelNavigation}>End route</button>
            </div>
          </div>
        ) : (
          <form onSubmit={(event) => {
            event.preventDefault();
            if (!picked || !routingPointId || requesting) return;
            enableNavigation();
            navigation.navigateTo(picked);
          }}>
            <label htmlFor={destinationInput}>Where to?</label>
            <div className="mobile-nav-picker">
              <select id={destinationInput} value={picked} disabled={!availableDestinations.length} onChange={(event) => setPicked(event.target.value)}>
                <option value="">{availableDestinations.length ? 'Choose a destination' : loadError ? 'Map unavailable' : 'Loading destinations…'}</option>
                {availableDestinations.map((item) => <option key={item.name} value={item.id}>{item.name}</option>)}
              </select>
              <button type="submit" className="mobile-nav-primary" disabled={!picked || !routingPointId || requesting}>Go</button>
            </div>
          </form>
        )}
        {(loadError || routeMessage || (picked && !routingPointId && 'Finding your position on the map…')) && (
          <p className="mobile-nav-message" role="status">{loadError || routeMessage || 'Finding your position on the map…'}</p>
        )}
      </section>
    </>
  );
}
