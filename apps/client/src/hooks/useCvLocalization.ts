import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { graphPointsWithinDistance, type NavigationGraph } from '../navigation/graph';
import { captureLocalizationFrame } from '../utils/cvFrame';

type Reference = { id: string; image: string; pointId: string; facingTarget: string | null };
type Catalog = {
  revision: string;
  searchRadiusMeters: number;
  updateThresholdMeters: number;
  references: Reference[];
};
type ReferenceComparison = { reference_id: string; point_id: string; image: string; inliers: number; matches: number };
type Match = {
  status: 'matched' | 'no_match' | 'busy' | 'references_changed';
  reference_id: string | null;
  point_id: string | null;
  confidence: number;
  candidates?: Array<ReferenceComparison & {
    score: number;
    coverage: number;
    outline?: Array<[number, number]>;
  }>;
  attempts?: Array<ReferenceComparison & { reason: 'insufficient_matches' | 'unstable_geometry' | 'insufficient_inliers' | 'low_coverage' }>;
  query_features?: number | null;
  margin?: number | null;
  processing_time_ms?: number | null;
  reason?: 'no_references' | 'low_detail' | 'no_geometry' | 'low_score' | 'ambiguous' | null;
};
type Frame = {
  result: Match;
  image: string;
  width: number;
  height: number;
  roundTripMs: number;
  candidateCount: number;
  confirmations: number;
  decision: 'rejected' | 'confirming' | 'cooldown' | 'already_applied' | 'applied' | 'stale' | 'busy';
};
const poseKey = (reference: Reference) => JSON.stringify([reference.pointId, reference.facingTarget]);

const INTERVAL_MS = 1000;
const COOLDOWN_MS = 8000;
const CONFIRMATIONS = 3;
const ABSENCE_FRAMES = 3;
const MAX_FRAME_AGE_MS = 3000;

export function useCvLocalization(
  videoRef: RefObject<HTMLVideoElement | null>,
  enabled: boolean,
  graph: NavigationGraph | null,
  pointId: string | null,
  onConfirmed: (reference: Reference) => void,
) {
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [error, setError] = useState('');
  const [frame, setFrame] = useState<Frame | null>(null);
  const [activeReferences, setActiveReferences] = useState<Reference[]>([]);
  const [processing, setProcessing] = useState(false);
  const [lastSnap, setLastSnap] = useState<Reference | null>(null);
  const activeRef = useRef<Reference[]>([]);
  const confirmedRef = useRef(onConfirmed);
  confirmedRef.current = onConfirmed;
  const anchorRef = useRef<string | null>(null);
  const catalogRef = useRef<Catalog | null>(null);
  const streakRef = useRef<{ id: string | null; hits: number; lastAt: number }>({ id: null, hits: 0, lastAt: 0 });
  const latchRef = useRef<{ id: string | null; absent: number; appliedAt: number }>({ id: null, absent: 0, appliedAt: 0 });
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
      setActiveReferences(activeRef.current);
      anchorRef.current = null;
      return;
    }
    const invalid = index.invalid;
    if (invalid) {
      activeRef.current = [];
      setActiveReferences(activeRef.current);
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
    setActiveReferences(activeRef.current);
    if (!activeRef.current.some((reference) => poseKey(reference) === latchRef.current.id)) {
      latchRef.current.id = null;
      latchRef.current.absent = 0;
    }
    anchorRef.current = pointId;
    catalogRef.current = catalog;
  }, [catalog, graph, pointId, index]);

  useEffect(() => {
    setFrame(null);
    setError('');
    setProcessing(false);
    setLastSnap(null);
    latchRef.current = { id: null, absent: 0, appliedAt: 0 };
    if (!enabled) return;
    let disposed = false;
    let timer: number | undefined;
    let controller: AbortController | null = null;
    let currentCatalog: Catalog | null = null;
    let lastCatalogAt = 0;
    const canvas = document.createElement('canvas');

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
            setActiveReferences(activeRef.current);
            setFrame(null);
            anchorRef.current = null;
            streakRef.current = { id: null, hits: 0, lastAt: 0 };
          }
          lastCatalogAt = Date.now();
        }
        const refs = activeRef.current;
        if (refs.length > 256) throw new Error('More than 256 localization references are active; reduce the search radius.');
        const video = videoRef.current;
        if (!video || !refs.length) return;
        const capturedAt = performance.now();
        const image = captureLocalizationFrame(video, canvas);
        if (!image) return;
        setProcessing(true);
        const response = await fetch('/api/v1/cv/localization/match', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: controller.signal,
          body: JSON.stringify({ image_payload: image, reference_ids: refs.map((ref) => ref.id), revision: currentCatalog.revision }),
        });
        if (!response.ok) throw new Error(`Localization match returned HTTP ${response.status}: ${(await response.text()).slice(0, 240)}`);
        const result = await response.json() as Match;
        if (disposed) return;
        const roundTripMs = Math.round(performance.now() - capturedAt);
        const report = (decision: Frame['decision'], confirmations = 0) => {
          setFrame({ result, image, width: canvas.width, height: canvas.height, roundTripMs, candidateCount: refs.length, confirmations, decision });
        };
        if (roundTripMs > MAX_FRAME_AGE_MS) {
          report('stale');
          return;
        }
        if (result.status === 'references_changed') {
          currentCatalog = null;
          activeRef.current = [];
          setActiveReferences(activeRef.current);
          setFrame(null);
          return;
        }
        if (result.status === 'busy') {
          report('busy');
          return;
        }
        const reference = result.status === 'matched' && result.confidence >= 0.6
          ? activeRef.current.find((item) => item.id === result.reference_id && item.pointId === result.point_id)
          : undefined;
        if (!reference) {
          streakRef.current = { id: null, hits: 0, lastAt: 0 };
          if (++latchRef.current.absent >= ABSENCE_FRAMES) latchRef.current.id = null;
          report('rejected');
          setError('');
          return;
        }
        if (latchRef.current.id === poseKey(reference)) {
          latchRef.current.absent = 0;
          streakRef.current = { id: null, hits: 0, lastAt: 0 };
          report('already_applied', CONFIRMATIONS);
          setError('');
          return;
        }
        const now = performance.now();
        const previous = streakRef.current;
        const key = poseKey(reference);
        const hits = previous.id === key && now - previous.lastAt <= 4000 ? previous.hits + 1 : 1;
        streakRef.current = { id: key, hits, lastAt: now };
        if (hits >= CONFIRMATIONS && (latchRef.current.appliedAt === 0 || now - latchRef.current.appliedAt >= COOLDOWN_MS)) {
          confirmedRef.current(reference);
          setLastSnap(reference);
          latchRef.current = { id: key, absent: 0, appliedAt: now };
          streakRef.current = { id: null, hits: 0, lastAt: 0 };
          report('applied', CONFIRMATIONS);
        } else {
          report(hits >= CONFIRMATIONS ? 'cooldown' : 'confirming', Math.min(hits, CONFIRMATIONS));
        }
        setError('');
      } catch (caught) {
        if (!disposed) {
          streakRef.current = { id: null, hits: 0, lastAt: 0 };
          setFrame(null);
          setError(caught instanceof Error ? caught.message : 'Localization request failed.');
        }
      } finally {
        window.clearTimeout(timeout);
        if (!disposed) {
          setProcessing(false);
          timer = window.setTimeout(() => void scan(), INTERVAL_MS);
        }
      }
    };
    void scan();
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      controller?.abort();
      streakRef.current = { id: null, hits: 0, lastAt: 0 };
    };
  }, [enabled, videoRef]);

  return { error, catalog, frame, activeReferences, processing, lastSnap, requiredConfirmations: CONFIRMATIONS };
}
