// Grid division selector for the piano roll (Req 3.9). Reads and writes uiStore.gridDivision.
import type { GridDivision } from '../../domain/types';
import { uiStore, useUiStore } from '../../store/uiStore';

export const GRID_OPTIONS: readonly GridDivision[] = ['1/4', '1/8', '1/16'];

export function GridSelector() {
  const division = useUiStore((s) => s.gridDivision);
  return (
    <div role="group" aria-label="Grid division">
      {GRID_OPTIONS.map((d) => (
        <button
          key={d}
          type="button"
          aria-pressed={d === division}
          onClick={() => uiStore.getState().setGridDivision(d)}
        >
          {d}
        </button>
      ))}
    </div>
  );
}
