// Suggestion_Card (Req 8.15 to 8.17, 8.22, 8.23, 15.6, 15.11).
import { fireEvent, render, screen, within } from '@testing-library/react';
import type { DecisionRecord, ProjectDocument, Suggestion } from '../../domain/types';
import { loadProject } from '../../store/actions';
import { createDefaultDocument } from '../../store/projectStore';
import { SuggestionCard } from './SuggestionCard';
import { SuggestionList } from './SuggestionList';

const suggestion: Suggestion = {
  id: 's1',
  layer: 'bass',
  title: 'Steady root bass',
  plainDescription: 'A calm low line that follows your chords.',
  rationale: 'It leaves room for the kick drum.',
  citedDecisionIds: ['c1'],
  pattern: {
    kind: 'notes',
    notes: [
      { pitch: 36, startTick: 0, durationTick: 240, velocity: 90 },
      { pitch: 43, startTick: 480, durationTick: 240, velocity: 90 },
    ],
  },
  provider: 'rule_based',
};

function load(doc: ProjectDocument) {
  loadProject({ id: 'p1', name: 'Song', revision: 1, createdAt: '', updatedAt: '', document: doc });
}

function setup(over: Partial<React.ComponentProps<typeof SuggestionCard>> = {}) {
  const props = {
    suggestion,
    selected: false,
    onAudition: vi.fn(),
    onStopPreview: vi.fn(),
    onAccept: vi.fn(),
    onReject: vi.fn(),
    ...over,
  };
  render(<SuggestionCard {...props} />);
  return props;
}

beforeEach(() => load(createDefaultDocument() as ProjectDocument));

describe('SuggestionCard', () => {
  it('shows title, description, thumbnail, rationale, target and all buttons at once', () => {
    setup();
    const card = screen.getByRole('article', { name: 'Steady root bass' });
    expect(within(card).getByRole('heading', { name: 'Steady root bass' })).toBeInTheDocument();
    expect(within(card).getByText(suggestion.plainDescription)).toBeInTheDocument();
    expect(within(card).getByRole('img')).toBeInTheDocument();
    expect(within(card).getByText(suggestion.rationale)).toBeInTheDocument();
    for (const name of ['Play Steady root bass', 'Accept', 'Reject']) {
      expect(within(card).getByRole('button', { name })).toBeInTheDocument();
    }
    expect(within(card).getByRole('button', { name: /Refine/ })).toBeInTheDocument();
  });

  it('names the target track (Req 8.23)', () => {
    setup();
    const name = createDefaultDocument().tracks.find((t) => t.type === 'bass')?.name;
    expect(screen.getByText(`Will be added to: ${name}`)).toBeInTheDocument();
  });

  it('says so when there is no target track', () => {
    const doc = createDefaultDocument() as ProjectDocument;
    doc.tracks = doc.tracks.filter((t) => t.type !== 'bass');
    load(doc);
    setup();
    expect(screen.getByText('No bass track yet')).toBeInTheDocument();
  });

  it('Play starts the audition; when selected it shows Stop', () => {
    const p = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Play Steady root bass' }));
    expect(p.onAudition).toHaveBeenCalledWith(suggestion);
  });

  it('shows Stop when selected, highlights the card, and Stop stops the preview', () => {
    const p = setup({ selected: true });
    expect(screen.queryByRole('button', { name: /^Play/ })).toBeNull();
    expect(screen.getByRole('article')).toHaveAttribute('data-selected', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Stop Steady root bass' }));
    expect(p.onStopPreview).toHaveBeenCalledTimes(1);
  });

  it('calls accept and reject', () => {
    const p = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
    expect(p.onAccept).toHaveBeenCalledWith(suggestion);
    expect(p.onReject).toHaveBeenCalledWith(suggestion);
  });

  it('disables Refine with Coming soon until a handler is passed', () => {
    setup();
    const refine = screen.getByRole('button', { name: /Refine/ });
    expect(refine).toBeDisabled();
    expect(refine).toHaveAttribute('title', 'Coming soon');
    expect(refine).toHaveTextContent('Coming soon');
  });

  it('opens the inline refine field when a handler is passed', () => {
    setup({ onRefine: vi.fn() });
    fireEvent.click(screen.getByRole('button', { name: 'Refine' }));
    expect(screen.getByLabelText('How should this idea change?')).toBeInTheDocument();
  });

  it('shows no raw pitch or tick numbers in its visible text', () => {
    setup();
    const text = screen.getByRole('article').textContent ?? '';
    for (const raw of ['36', '43', '480', '240', '90']) expect(text).not.toContain(raw);
  });

  it('renders AI text as text, never HTML (Req 17.5)', () => {
    const { container } = render(
      <SuggestionCard
        suggestion={{ ...suggestion, id: 'x', title: '<b>hi</b>', rationale: '<img src=x>' }}
        selected={false}
        onAudition={vi.fn()}
        onStopPreview={vi.fn()}
        onAccept={vi.fn()}
        onReject={vi.fn()}
      />,
    );
    expect(container.querySelector('b')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
  });
});

// Req 11.7: citations come from stored records only.
const decision: DecisionRecord = {
  id: 'c1',
  projectId: 'p1',
  suggestionId: 'old',
  layer: 'bass',
  outcome: 'rejected',
  provider: 'rule_based',
  features: { density: 'high', span: 'narrow', register: 'low', rhythm: 'straight' },
  editSummary: null,
  createdAt: '2024-03-03T14:05:00',
};

describe('SuggestionCard citations (Req 11.7)', () => {
  it('shows outcome, layer, features and time from the stored record', () => {
    setup({ citations: [decision] });
    const line = within(screen.getByRole('list', { name: 'Based on your past choices' })).getByRole('listitem');
    expect(line).toHaveTextContent('Based on your choice on 3 Mar, 14:05: you rejected a bass idea (busy, narrow range, low notes)');
  });

  it('shows no citation line when none are passed', () => {
    setup();
    expect(screen.queryByRole('list', { name: 'Based on your past choices' })).toBeNull();
  });

  it('renders the line as text, not HTML', () => {
    const { container } = render(
      <SuggestionCard
        suggestion={suggestion}
        selected={false}
        onAudition={vi.fn()}
        onStopPreview={vi.fn()}
        onAccept={vi.fn()}
        onReject={vi.fn()}
        citations={[{ ...decision, id: 'c2', createdAt: '<b>x</b>' }]}
      />,
    );
    expect(container.querySelector('b')).toBeNull();
  });
});

describe('SuggestionList citations', () => {
  const handlers = { onAudition: vi.fn(), onStopPreview: vi.fn(), onAccept: vi.fn(), onReject: vi.fn() };

  it('resolves cited ids from the loaded records and ignores unknown ids', () => {
    render(
      <SuggestionList
        suggestions={[{ ...suggestion, citedDecisionIds: ['c1', 'missing'] }]}
        selectedId={null}
        decisions={[decision]}
        {...handlers}
      />,
    );
    expect(screen.getAllByRole('listitem', { name: '' }).filter((li) => li.textContent?.startsWith('Based on'))).toHaveLength(1);
  });

  it('shows nothing when the only cited id is unknown', () => {
    render(<SuggestionList suggestions={[suggestion]} selectedId={null} decisions={[]} {...handlers} />);
    expect(screen.queryByRole('list', { name: 'Based on your past choices' })).toBeNull();
  });
});