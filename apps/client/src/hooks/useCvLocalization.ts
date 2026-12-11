import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { graphPointsWithinDistance, type NavigationGraph } from '../navigation/graph';
import { captureLocalizationFrame } from '../utils/cvFrame';

type Reference = { id: string; image: string; pointId: string; facingTarget: string | null };
type Catalog = {
  revision: string;
  searchRadiusMeters: number;
  updateThresholdMeters: number;
  searchAllReferences?: boolean;
  references: Reference[];
};
type Match = {
  status: 'matched' | 'no_match' | 'busy' | 'references_changed';
  reference_id: string | null;
  point_id: string | null;
  confidence: number;
  reason?: string | null;
};
const poseKey = (reference: Reference) => JSON.stringify([reference.pointId, reference.facingTarget]);

const INTERVAL_MS = 1000;
const COOLDOWN_MS = 8000;
const CONFIRMATIONS = 3;
const ABSENCE_FRAMES = 3;
const MAX_FRAME_AGE_MS = 6000;
const MAX_CONFIRMATION_GAP_MS = 15000;
const RECOVERY_MISSES = 3;

export function useCvLocalization(
  videoRef: RefObject<HTMLVideoElement | null>,
  enabled: boolean,
  graph: NavigationGraph | null,
  pointId: string | null,
  onConfirmed: (reference: Reference) => void,
) {
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const activeRef = useRef<Reference[]>([]);
  const confirmedRef = useRef(onConfirmed);
  confirmedRef.current = onConfirmed;
  const anchorRef = useRef<string | null>(null);
  const catalogRef = useRef<Catalog | null>(null);
  const streakRef = useRef<{ id: string | null; hits: number; lastAt: number }>({ id: null, hits: 0, lastAt: 0 });
  const latchRef = useRef<{ id: string | null; absent: number; appliedAt: number }>({ id: null, absent: 0, appliedAt: 0 });
  const missesRef = useRef(0);
  const index = useMemo(() => {
    const byPoint = new Map<string, Reference[]>();
    let invalid: Reference | undefined;
    if (catalog && graph) {
      for (const reference of catalog.references) {
        if (!graph.has(reference.pointId) || (reference.facingTarget && !graph.has(reference.facingTarget))) {
          invalid ??= reference;
        }
        const entries = byPoint.get(reference.pointId) ?? [];
        entries.push(reference);
        byPoint.set(reference.pointId, entries);
      }
    }
    return { byPoint, invalid };
  }, [catalog, graph]);

  useEffect(() => {
    if (!catalog || !graph || !pointId || !graph.has(pointId)) {
      activeRef.current = [];
      anchorRef.current = null;
      return;
    }
    const invalid = index.invalid;
    if (invalid) {
      activeRef.current = [];
      setError(`Localization reference ${invalid.id} has a missing graph point: ${
        !graph.has(invalid.pointId) ? invalid.pointId : invalid.facingTarget
      }.`);
      return;
    }
    setError('');
    if (anchorRef.current && catalogRef.current === catalog
      && graphPointsWithinDistance(graph, anchorRef.current, catalog.updateThresholdMeters).has(pointId)) return;
    const points = graphPointsWithinDistance(graph, pointId, catalog.searchRadiusMeters);
    activeRef.current = Array.from(points).flatMap((point) => index.byPoint.get(point) ?? []);
    anchorRef.current = pointId;
    catalogRef.current = catalog;
  }, [catalog, graph, pointId, index]);

  useEffect(() => {
    if (!enabled) return;
    let disposed = false;
    let timer: number | undefined;
    let controller: AbortController | null = null;
    let currentCatalog: Catalog | null = null;
    let lastCatalogAt = 0;
    let lastStatus = '';
    const canvas = document.createElement('canvas');
    const report = (message: string) => {
      if (message === lastStatus) return;
      lastStatus = message;
      setStatus(message);
      console.debug(`[CV localization] ${message}`);
    };

    const scan = async () => {
      controller = new AbortController();
      const timeout = window.setTimeout(() => controller?.abort(), 18_000);
      try {
        if (!currentCatalog || Date.now() - lastCatalogAt > 30_000) {
          const response = await fetch('/api/v1/cv/localization/references', { signal: controller.signal });
          if (!response.ok) {
            throw new Error(`Localization catalog returned HTTP ${response.status}: ${(await response.text()).slice(0, 240)}`);
          }
          const next = await response.json() as Catalog;
          if (disposed) return;
          if (!currentCatalog || currentCatalog.revision !== next.revision) {
            currentCatalog = next;
            setCatalog(next);
            activeRef.current = [];
            anchorRef.current = null;
            streakRef.current = { id: null, hits: 0, lastAt: 0 };
            missesRef.current = 0;
            lastCatalogAt = Date.now();
            report('Reference catalog loaded; preparing graph candidates.');
            return;
          }
          lastCatalogAt = Date.now();
        }
        if (!graph) {
          report('Waiting for the navigation graph.');
          return;
        }
        if (currentCatalog.references.some((reference) => !graph.has(reference.pointId)
          || (reference.facingTarget && !graph.has(reference.facingTarget)))) {
          report('Reference catalog contains an invalid graph point.');
          return;
        }
        const recovery = missesRef.current >= RECOVERY_MISSES || activeRef.current.length === 0;
        const refs = recovery ? currentCatalog.references : activeRef.current;
        if (refs.length > 256) throw new Error('More than 256 localization references are active; reduce the search radius.');
        const video = videoRef.current;
        if (!refs.length) {
          report('No localization references are configured.');
          return;
        }
        if (!video) {
          report('Waiting for the camera.');
          return;
        }
        const capturedAt = performance.now();
        const image = captureLocalizationFrame(video, canvas);
        if (!image) {
          report('Waiting for a camera frame.');
          return;
        }
        const response = await fetch('/api/v1/cv/localization/match', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: controller.signal,
          body: JSON.stringify({ image_payload: image, reference_ids: refs.map((ref) => ref.id), revision: currentCatalog.revision }),
        });
        if (!response.ok) throw new Error(`Localization match returned HTTP ${response.status}: ${(await response.text()).slice(0, 240)}`);
        const result = await response.json() as Match;
        if (disposed) return;
        if (performance.now() - capturedAt > MAX_FRAME_AGE_MS) {
          streakRef.current = { id: null, hits: 0, lastAt: 0 };
          report('Discarded a stale camera frame (response exceeded 6 seconds).');
          return;
        }
        if (result.status === 'references_changed') {
          currentCatalog = null;
          activeRef.current = [];
          report('Reference catalog changed; reloading.');
          return;
        }
        if (result.status === 'busy') {
          report('CV service is busy; retrying.');
          return;
        }
        const reference = result.status === 'matched' && result.confidence >= 0.15
          ? refs.find((item) => item.id === result.reference_id && item.pointId === result.point_id)
          : undefined;
        if (reference && !recovery && !activeRef.current.some((item) => item.id === reference.id)) {
          streakRef.current = { id: null, hits: 0, lastAt: 0 };
          report('Estimated position changed during matching; retrying.');
          return;
        }
        if (!reference) {
          streakRef.current = { id: null, hits: 0, lastAt: 0 };
          if (++latchRef.current.absent >= ABSENCE_FRAMES) latchRef.current.id = null;
          missesRef.current += 1;
          report(`${recovery ? 'Recovery' : 'Nearby'} search (${refs.length} references): ${
            result.status === 'matched' ? 'invalid or low-confidence match' : result.reason ?? 'no reliable match'
          }.`);
          setError('');
          return;
        }
        if (latchRef.current.id === poseKey(reference)) {
          latchRef.current.absent = 0;
          streakRef.current = { id: null, hits: 0, lastAt: 0 };
          report('Current pose already localized; waiting for a different view.');
          setError('');
          return;
        }
        const now = performance.now();
        const previous = streakRef.current;
        const key = poseKey(reference);
        const hits = previous.id === key && now - previous.lastAt <= MAX_CONFIRMATION_GAP_MS ? previous.hits + 1 : 1;
        streakRef.current = { id: key, hits, lastAt: now };
        if (hits >= CONFIRMATIONS && (latchRef.current.appliedAt === 0 || now - latchRef.current.appliedAt >= COOLDOWN_MS)) {
          confirmedRef.current(reference);
          latchRef.current = { id: key, absent: 0, appliedAt: now };
          streakRef.current = { id: null, hits: 0, lastAt: 0 };
          missesRef.current = 0;
          report(`Localized at ${reference.pointId}.`);
        } else {
          report(`${recovery ? 'Recovery' : 'Nearby'} search (${refs.length} references): ${
            hits >= CONFIRMATIONS ? 'waiting for cooldown' : `confirming match ${hits}/${CONFIRMATIONS}`
          }.`);
        }
        setError('');
      } catch (caught) {
        if (!disposed) {
          streakRef.current = { id: null, hits: 0, lastAt: 0 };
          setError(caught instanceof Error ? caught.message : 'Localization request failed.');
          report('Localization request failed; retrying.');
        }
      } finally {
        window.clearTimeout(timeout);
        if (!disposed) timer = window.setTimeout(() => void scan(), INTERVAL_MS);
      }
    };
    void scan();
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      controller?.abort();
      streakRef.current = { id: null, hits: 0, lastAt: 0 };
    };
  }, [enabled, videoRef, graph]);

  return { error, catalog, status };
}
