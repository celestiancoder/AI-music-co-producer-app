// Pattern_Thumbnail: inline SVG mini picture of a suggested pattern (Req 8.17, 8.18, 8.20, 8.21).
// Pure presentational: no store, no audio. Layout comes from thumbnailGeometry.
import { memo, useMemo } from 'react';
import type { CandidatePattern, Layer } from '../../domain/types';
import {
  LAYER_COLOURS,
  describePattern,
  thumbnailGeometry,
  type ThumbSize,
} from './thumbnailGeometry';

export interface PatternThumbnailProps {
  pattern: CandidatePattern;
  layer: Layer;
  loopBars: number;
  size?: ThumbSize;
}

const DEFAULT_SIZE: ThumbSize = { width: 240, height: 64 };

function PatternThumbnailImpl({ pattern, layer, loopBars, size = DEFAULT_SIZE }: PatternThumbnailProps) {
  const { width, height } = size;
  const geometry = useMemo(
    () => thumbnailGeometry(pattern, loopBars, { width, height }),
    [pattern, loopBars, width, height],
  );
  const label = useMemo(() => describePattern(layer, pattern, loopBars), [layer, pattern, loopBars]);
  const colour = LAYER_COLOURS[layer];

  return (
    <svg
      className="pattern-thumbnail"
      role="img"
      aria-label={label}
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
    >
      <title>{label}</title>
      {geometry.background.map((r, i) => (
        <rect
          key={`b${i}`}
          className="pattern-thumbnail-bg"
          x={r.x}
          y={r.y}
          width={r.w}
          height={r.h}
        />
      ))}
      {geometry.marks.map((r, i) => (
        <rect
          key={`m${i}`}
          data-mark=""
          x={r.x}
          y={r.y}
          width={r.w}
          height={r.h}
          fill={colour}
        />
      ))}
    </svg>
  );
}

export const PatternThumbnail = memo(PatternThumbnailImpl);
