// History stub. Undo and redo are P1; for now every accepted action is recorded here
// so the wrapper in actions.ts already has the shape the P1 work will read.
import type { Patch } from 'immer';

export interface HistoryEntry {
  name: string;
  patches: Patch[];
  inverse: Patch[];
}

const MAX_ENTRIES = 200;
let entries: HistoryEntry[] = [];

export function pushHistory(entry: HistoryEntry): void {
  entries.push(entry);
  if (entries.length > MAX_ENTRIES) entries = entries.slice(entries.length - MAX_ENTRIES);
}

export function clearHistory(): void {
  entries = [];
}

export function getHistory(): readonly HistoryEntry[] {
  return entries;
}
