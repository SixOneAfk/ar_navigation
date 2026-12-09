import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MobileNavigation } from './MobileNavigation';

afterEach(cleanup);

function setup() {
  const props = {
    camera: { state: 'idle' as const, snapState: 'waiting' as const, message: 'Enable camera', start: vi.fn() },
    navigation: {
      activeRoute: null, availableDestinations: [{ id: 'room-100', name: 'Room 100' }], routingPointId: 'entry',
      routeMessage: null, loadError: null, navigateTo: vi.fn(), cancelNavigation: vi.fn(),
    },
    voice: { supported: true, enabled: false, toggle: vi.fn() },
    visible: true, sensorsReady: false, sensorsPending: false,
    sensorMessage: 'Enable motion', requestSensors: vi.fn(),
  };
  return { props, ...render(<MobileNavigation {...props} />) };
}

describe('MobileNavigation', () => {
  it('starts the chosen route and requests missing permissions from the same Go action', () => {
    const { props } = setup();
    fireEvent.change(screen.getByLabelText('Where to?'), { target: { value: 'room-100' } });
    fireEvent.click(screen.getByRole('button', { name: 'Go' }));
    expect(props.camera.start).toHaveBeenCalledOnce();
    expect(props.requestSensors).toHaveBeenCalledOnce();
    expect(props.navigation.navigateTo).toHaveBeenCalledWith('room-100');
  });

  it('retains the selected destination after the menu temporarily hides the sheet', () => {
    const { props, rerender } = setup();
    fireEvent.change(screen.getByLabelText('Where to?'), { target: { value: 'room-100' } });
    rerender(<MobileNavigation {...props} visible={false} />);
    expect(screen.queryByLabelText('Where to?')).toBeNull();
    rerender(<MobileNavigation {...props} />);
    expect((screen.getByLabelText('Where to?') as HTMLSelectElement).value).toBe('room-100');
  });
});
