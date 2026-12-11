import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { captureLocalizationFrame } from '../utils/cvFrame';
import type { NavigationGraph } from '../navigation/graph';
import { useCvLocalization } from './useCvLocalization';

vi.mock('../utils/cvFrame', () => ({ captureLocalizationFrame: vi.fn(() => 'jpeg') }));

const graph: NavigationGraph = new Map([
  ['a', { point: { id: 'a', x: 0, y: 0 }, edges: [{ from: 'a', to: 'b', distanceMeters: 2 }] }],
  ['b', { point: { id: 'b', x: 2, y: 0 }, edges: [{ from: 'b', to: 'a', distanceMeters: 2 }] }],
  ['isolated', { point: { id: 'isolated', x: 0, y: 1 }, edges: [] }],
]);
const catalog = {
  revision: 'v1', searchRadiusMeters: 3, updateThresholdMeters: 1,
  references: [
    { id: 'one', image: 'one.jpg', pointId: 'b', facingTarget: 'a' },
    { id: 'two', image: 'two.jpg', pointId: 'isolated', facingTarget: null },
  ],
};

describe('useCvLocalization', () => {
  const videoRef = { current: document.createElement('video') };
  let observations: Array<'matched' | 'no_match'>;
  let requests: string[][];
  let onConfirmed: ReturnType<typeof vi.fn<(reference: typeof catalog.references[number]) => void>>;

  beforeEach(() => {
    vi.useFakeTimers();
    observations = [];
    requests = [];
    onConfirmed = vi.fn();
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/references')) return { ok: true, json: async () => catalog };
      requests.push((JSON.parse(String(init?.body)) as { reference_ids: string[] }).reference_ids);
      const status = observations.shift() ?? 'matched';
      return { ok: true, json: async () => ({
        status, reference_id: status === 'matched' ? 'one' : null,
        point_id: status === 'matched' ? 'b' : null, confidence: 0.9,
      }) };
    }));
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('culls disconnected references and confirms once until absence and cooldown', async () => {
    renderHook(() => useCvLocalization(videoRef, true, graph, 'a', onConfirmed));
    await act(() => vi.advanceTimersByTimeAsync(0));
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(requests.length).toBeGreaterThanOrEqual(3);
    expect(requests.every((ids) => ids.join(',') === 'one')).toBe(true);
    expect(onConfirmed).toHaveBeenCalledTimes(1);
    observations.push('no_match', 'no_match', 'no_match');
    await act(() => vi.advanceTimersByTimeAsync(9000));
    expect(onConfirmed).toHaveBeenCalledTimes(2);
  });

  it.each([
    [0.1499, false],
    [0.15, true],
  ])('only confirms matches at or above 15%% confidence (%s)', async (confidence, accepted) => {
    vi.mocked(fetch).mockImplementation(async (url) => {
      if (String(url).endsWith('/references')) return { ok: true, json: async () => catalog } as Response;
      return { ok: true, json: async () => ({
        status: 'matched', reference_id: 'one', point_id: 'b', confidence,
      }) } as Response;
    });
    renderHook(() => useCvLocalization(videoRef, true, graph, 'a', onConfirmed));
    await act(() => vi.advanceTimersByTimeAsync(0));
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(onConfirmed).toHaveBeenCalledTimes(accepted ? 1 : 0);
  });

  it('does not overlap pending requests and discards results after disabling', async () => {
    let resolve: ((response: object) => void) | undefined;
    vi.mocked(fetch).mockImplementation(async (url) => {
      if (String(url).endsWith('/references')) return { ok: true, json: async () => catalog } as Response;
      return await new Promise<Response>((done) => { resolve = (response) => done(response as Response); });
    });
    const { rerender } = renderHook(({ enabled }) => useCvLocalization(videoRef, enabled, graph, 'a', onConfirmed),
      { initialProps: { enabled: true } });
    await act(() => vi.advanceTimersByTimeAsync(0));
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(2);
    rerender({ enabled: false });
    await act(async () => resolve?.({ ok: true, json: async () => ({ status: 'matched', reference_id: 'one', point_id: 'b', confidence: 1 }) }));
    expect(onConfirmed).not.toHaveBeenCalled();
    expect(captureLocalizationFrame).toHaveBeenCalledTimes(1);
  });

  it('switches the active references when the estimated graph position changes', async () => {
    const { rerender } = renderHook(({ pointId }) => useCvLocalization(videoRef, true, graph, pointId, onConfirmed),
      { initialProps: { pointId: 'a' } });
    await act(() => vi.advanceTimersByTimeAsync(0));
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(requests[0]).toEqual(['one']);
    rerender({ pointId: 'isolated' });
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(requests[1]).toEqual(['two']);
    expect(onConfirmed).not.toHaveBeenCalled();
  });

  it('uses all references for recovery without a location and returns to graph-local search', async () => {
    const allCatalog = { ...catalog, searchRadiusMeters: 150, searchAllReferences: true };
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (String(url).endsWith('/references')) return { ok: true, json: async () => allCatalog } as Response;
      requests.push((JSON.parse(String(init?.body)) as { reference_ids: string[] }).reference_ids);
      return { ok: true, json: async () => ({
        status: 'matched', reference_id: 'two', point_id: 'isolated', confidence: 0.9,
      }) } as Response;
    });
    const initialProps: { pointId: string | null } = { pointId: null };
    const { rerender } = renderHook(({ pointId }: { pointId: string | null }) =>
      useCvLocalization(videoRef, true, graph, pointId, onConfirmed),
    { initialProps });
    await act(() => vi.advanceTimersByTimeAsync(0));
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(requests.length).toBeGreaterThanOrEqual(3);
    expect(requests.every((ids) => ids.join(',') === 'one,two')).toBe(true);
    expect(onConfirmed).toHaveBeenCalledWith(catalog.references[1]);
    rerender({ pointId: 'a' });
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(requests[requests.length - 1]).toEqual(['one']);
  });

  it('broadens to disconnected references only after nearby searches fail', async () => {
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (String(url).endsWith('/references')) return { ok: true, json: async () => catalog } as Response;
      const ids = (JSON.parse(String(init?.body)) as { reference_ids: string[] }).reference_ids;
      requests.push(ids);
      const found = ids.includes('two');
      return { ok: true, json: async () => ({
        status: found ? 'matched' : 'no_match', reference_id: found ? 'two' : null,
        point_id: found ? 'isolated' : null, confidence: found ? 0.9 : 0,
      }) } as Response;
    });
    renderHook(() => useCvLocalization(videoRef, true, graph, 'a', onConfirmed));
    await act(() => vi.advanceTimersByTimeAsync(0));
    await act(() => vi.advanceTimersByTimeAsync(8000));
    expect(requests.slice(0, 3)).toEqual([['one'], ['one'], ['one']]);
    expect(requests.slice(3, 6)).toEqual([['one', 'two'], ['one', 'two'], ['one', 'two']]);
    expect(onConfirmed).toHaveBeenCalledTimes(1);
    expect(onConfirmed).toHaveBeenCalledWith(catalog.references[1]);
  });

  it('confirms valid matches when each request takes over three seconds', async () => {
    vi.mocked(fetch).mockImplementation(async (url) => {
      if (String(url).endsWith('/references')) return { ok: true, json: async () => catalog } as Response;
      await new Promise((resolve) => setTimeout(resolve, 3100));
      return { ok: true, json: async () => ({
        status: 'matched', reference_id: 'one', point_id: 'b', confidence: 0.9,
      }) } as Response;
    });
    renderHook(() => useCvLocalization(videoRef, true, graph, 'a', onConfirmed));
    await act(() => vi.advanceTimersByTimeAsync(14000));
    expect(onConfirmed).toHaveBeenCalledTimes(1);
  });

  it('does not apply frames that take too long to return', async () => {
    vi.mocked(fetch).mockImplementation(async (url) => {
      if (String(url).endsWith('/references')) return { ok: true, json: async () => catalog } as Response;
      await new Promise((resolve) => setTimeout(resolve, 6100));
      return { ok: true, json: async () => ({
        status: 'matched', reference_id: 'one', point_id: 'b', confidence: 0.9,
      }) } as Response;
    });
    const { result } = renderHook(() => useCvLocalization(videoRef, true, graph, 'a', onConfirmed));
    await act(() => vi.advanceTimersByTimeAsync(22000));
    expect(onConfirmed).not.toHaveBeenCalled();
    expect(result.current.status).toContain('stale camera frame');
  });

  it('rejects a response whose graph point does not match the requested reference', async () => {
    vi.mocked(fetch).mockImplementation(async (url) => {
      if (String(url).endsWith('/references')) return { ok: true, json: async () => catalog } as Response;
      return { ok: true, json: async () => ({
        status: 'matched', reference_id: 'one', point_id: 'isolated', confidence: 0.9,
      }) } as Response;
    });
    renderHook(() => useCvLocalization(videoRef, true, graph, 'a', onConfirmed));
    await act(() => vi.advanceTimersByTimeAsync(8000));
    expect(onConfirmed).not.toHaveBeenCalled();
  });

  it('confirms different reference images for the same point and direction as one pose', async () => {
    const another = { ...catalog.references[0], id: 'another', image: 'another.jpg' };
    const multiple = { ...catalog, references: [...catalog.references, another] };
    let count = 0;
    vi.mocked(fetch).mockImplementation(async (url) => {
      if (String(url).endsWith('/references')) return { ok: true, json: async () => multiple } as Response;
      count += 1;
      return { ok: true, json: async () => ({
        status: 'matched', reference_id: count % 2 ? 'one' : 'another', point_id: 'b', confidence: 0.9,
      }) } as Response;
    });
    renderHook(() => useCvLocalization(videoRef, true, graph, 'a', onConfirmed));
    await act(() => vi.advanceTimersByTimeAsync(6000));
    expect(onConfirmed).toHaveBeenCalledTimes(1);
    expect(onConfirmed.mock.calls[0][0]).toMatchObject({ pointId: 'b', facingTarget: 'a' });
  });

  it('accepts distinct viewing directions at the same graph point', async () => {
    const reverse = { id: 'reverse', image: 'reverse.jpg', pointId: 'b', facingTarget: 'isolated' };
    const multiple = { ...catalog, references: [...catalog.references, reverse] };
    let responseId = 'one';
    vi.mocked(fetch).mockImplementation(async (url) => {
      if (String(url).endsWith('/references')) return { ok: true, json: async () => multiple } as Response;
      return { ok: true, json: async () => ({
        status: 'matched', reference_id: responseId, point_id: 'b', confidence: 0.9,
      }) } as Response;
    });
    renderHook(() => useCvLocalization(videoRef, true, graph, 'a', onConfirmed));
    await act(() => vi.advanceTimersByTimeAsync(0));
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(onConfirmed).toHaveBeenLastCalledWith(catalog.references[0]);
    responseId = 'reverse';
    await act(() => vi.advanceTimersByTimeAsync(10000));
    expect(onConfirmed).toHaveBeenCalledTimes(2);
    expect(onConfirmed).toHaveBeenLastCalledWith(reverse);
  });
});
