// Suggestions state (skeleton). Not persisted. Fetching and accept flow are added by later tasks.
import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';
import type { Suggestion } from '../domain/types';

export interface SuggestionsState {
  suggestions: Suggestion[];
  selectedId: string | null;
  loading: boolean;
  error: string | null;
  setSuggestions(list: Suggestion[]): void;
  select(id: string): void;
  clearSelection(): void;
  setLoading(loading: boolean): void;
  setError(message: string | null): void;
  reset(): void;
}

const initialData = (): Pick<SuggestionsState, 'suggestions' | 'selectedId' | 'loading' | 'error'> => ({
  suggestions: [],
  selectedId: null,
  loading: false,
  error: null,
});

export const suggestionsStore = createStore<SuggestionsState>()((set) => ({
  ...initialData(),
  // Replacing the list drops a selection that no longer exists.
  setSuggestions: (list) =>
    set((s) => ({
      suggestions: list,
      selectedId: list.some((x) => x.id === s.selectedId) ? s.selectedId : null,
    })),
  select: (id) => set((s) => (s.suggestions.some((x) => x.id === id) ? { selectedId: id } : s)),
  clearSelection: () => set({ selectedId: null }),
  setLoading: (loading) => set({ loading }),
  setError: (message) => set({ error: message }),
  reset: () => set(initialData()),
}));

export function useSuggestionsStore<T>(selector: (s: SuggestionsState) => T): T {
  return useStore(suggestionsStore, selector);
}
