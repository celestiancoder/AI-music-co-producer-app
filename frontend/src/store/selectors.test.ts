import { beforeEach, describe, expect, it } from 'vitest';
import { createDefaultDocument, createTrack } from './projectStore';
import { resolveTargetTrack, selectAudibleTrackIds, selectBpm } from './selectors';
import { suggestionsStore } from './suggestionsStore';
import { uiStore } from './uiStore';
import type { ProjectDocument, Suggestion, Track } from '../domain/types';

const tr = (doc: ProjectDocument, i: number): Track => {
  const t = doc.tracks[i];
  if (!t) throw new Error('no track');
  return t;
};

describe('selectAudibleTrackIds (Req 5.9, 5.10)', () => {
  it('returns every Track when none is muted or soloed', () => {
    const doc = createDefaultDocument();
    expect(selectAudibleTrackIds({ doc })).toEqual(doc.tracks.map((t) => t.id));
  });

  it('excludes muted Tracks', () => {
    const doc = createDefaultDocument();
    tr(doc, 1).mixer.mute = true;
    expect(selectAudibleTrackIds({ doc })).not.toContain(tr(doc, 1).id);
    expect(selectAudibleTrackIds({ doc })).toHaveLength(3);
  });

  it('plays only soloed Tracks when any Track is soloed', () => {
    const doc = createDefaultDocument();
    tr(doc, 2).mixer.solo = true;
    expect(selectAudibleTrackIds({ doc })).toEqual([tr(doc, 2).id]);
  });

  it('keeps a muted Track silent even when soloed', () => {
    const doc = createDefaultDocument();
    tr(doc, 0).mixer.solo = true;
    tr(doc, 0).mixer.mute = true;
    tr(doc, 1).mixer.solo = true;
    expect(selectAudibleTrackIds({ doc })).toEqual([tr(doc, 1).id]);
  });

  it('does not change the stored volume', () => {
    const doc = createDefaultDocument();
    tr(doc, 0).mixer.mute = true;
    selectAudibleTrackIds({ doc });
    expect(tr(doc, 0).mixer.volume).toBe(0.8);
  });
});

describe('selectBpm', () => {
  it('reads the project BPM', () => {
    expect(selectBpm({ doc: createDefaultDocument() })).toBe(120);
  });
});

describe('resolveTargetTrack (Req 8.23)', () => {
  it('returns the first Track of the matching type in list order', () => {
    const doc = createDefaultDocument();
    const second = createTrack('bass', 'Bass 2');
    doc.tracks.push(second);
    expect(resolveTargetTrack(doc, 'bass')?.id).toBe(tr(doc, 1).id);
  });

  it('returns null when no Track has the layer type', () => {
    const doc = createDefaultDocument();
    doc.tracks = doc.tracks.filter((t) => t.type !== 'melody');
    expect(resolveTargetTrack(doc, 'melody')).toBeNull();
  });

  it('does not treat a lead Track as a melody Track', () => {
    const doc = createDefaultDocument();
    doc.tracks = [createTrack('lead')];
    expect(resolveTargetTrack(doc, 'melody')).toBeNull();
  });
});

describe('uiStore (Req 14.8)', () => {
  beforeEach(() => uiStore.getState().reset());

  it('has the expected defaults', () => {
    const s = uiStore.getState();
    expect(s.gridDivision).toBe('1/16');
    expect(s.selectedTrackId).toBeNull();
    expect(s.playbackTick).toBe(0);
    expect(s.selectedNoteIds).toEqual([]);
  });

  it('clears note selection when the selected Track changes', () => {
    const s = uiStore.getState();
    s.selectTrack('a');
    s.setSelectedNoteIds(['n1']);
    uiStore.getState().selectTrack('b');
    expect(uiStore.getState().selectedNoteIds).toEqual([]);
    expect(uiStore.getState().selectedTrackId).toBe('b');
  });
});

describe('suggestionsStore skeleton', () => {
  const sug = (id: string): Suggestion => ({
    id,
    layer: 'bass',
    title: 't',
    plainDescription: 'd',
    rationale: 'r',
    citedDecisionIds: [],
    pattern: { kind: 'notes', notes: [] },
    provider: 'rule_based',
  });
  beforeEach(() => suggestionsStore.getState().reset());

  it('selects only known ids and clears selection', () => {
    const s = suggestionsStore.getState();
    s.setSuggestions([sug('a'), sug('b')]);
    suggestionsStore.getState().select('zzz');
    expect(suggestionsStore.getState().selectedId).toBeNull();
    suggestionsStore.getState().select('b');
    expect(suggestionsStore.getState().selectedId).toBe('b');
    suggestionsStore.getState().clearSelection();
    expect(suggestionsStore.getState().selectedId).toBeNull();
  });

  it('drops a selection missing from a new list', () => {
    const s = suggestionsStore.getState();
    s.setSuggestions([sug('a')]);
    suggestionsStore.getState().select('a');
    suggestionsStore.getState().setSuggestions([sug('c')]);
    expect(suggestionsStore.getState().selectedId).toBeNull();
  });
});

