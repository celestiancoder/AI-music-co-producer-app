// What App mounts in the `coproducer` slot: the panel is lazy-loaded (bundle size) and sits inside
// its own error boundary, so a panel failure never reaches playback or editing (Req 17.7).
import { lazy, Suspense } from 'react';
import { LoadingStatus } from '../../ui/Feedback';
import { CoProducerErrorBoundary } from './CoProducerErrorBoundary';

const CoProducerPanel = lazy(() => import('./CoProducerPanel').then((m) => ({ default: m.CoProducerPanel })));

export function CoProducerSlot({ onSave }: { onSave(): void }) {
  return (
    <CoProducerErrorBoundary>
      <Suspense fallback={<LoadingStatus>Loading the co-producer...</LoadingStatus>}>
        <CoProducerPanel onSave={onSave} />
      </Suspense>
    </CoProducerErrorBoundary>
  );
}
