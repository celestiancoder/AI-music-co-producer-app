// Refine UI and request-state UX (Req 8.7, 8.8, 8.10, 8.11, 10.7, 17.8, 17.9).
import { act, fireEvent, render, screen } from '@testing-library/react';
import { RateLimitedError, RequestInProgressError } from '../../api/aiClient';
import type { AiRecommendResponse, ProjectDocument, Suggestion } from '../../domain/types';
import { loadProject } from '../../store/actions';
import { createDefaultDocument } from '../../store/projectStore';
import { suggestionsStore } from '../../store/suggestionsStore';
import { CoProducerPanel } from './CoProducerPanel';
import { REFINE_LENGTH_MESSAGE } from './SuggestionCard';

const mocks = vi.hoisted(() => ({ refine: vi.fn(), createDecision: vi.fn() }));

vi.mock('../../api/aiClient', async (orig) => ({
  ...(await orig<typeof import('../../api/aiClient')>()),
  refine: mocks.refine,
}));
vi.mock('../../api/decisionsClient', () => ({
  newDecision: (f: object) => ({ ...f, id: 'd', createdAt: '' }),
  createDecision: mocks.createDecision,
  listDecisions: vi.fn().mockResolvedValue([]),
  clearDecisions: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../../auth/useSession', () => ({
  useSession: () => ({ session: { user: { id: 'user-1' } }, status: 'ready', isAnonymous: false }),
}));
vi.mock('../../audio/audioRuntime', () => ({ getAudioRuntime: () => ({ engine: {} }) }));

const suggestion = (id: string): Suggestion => ({
  id,
  layer: 'bass',
  title: `Idea ${id}`,
  plainDescription: `Plain ${id}`,
  rationale: `Because ${id}`,
  citedDecisionIds: [],
  pattern: { kind: 'notes', notes: [] },
  provider: 'rule_based',
});

const response = (over: Partial<AiRecommendResponse> = {}): AiRecommendResponse => ({
  requestId: 'r2',
  provider: 'gemini',
  model: null,
  promptVersion: null,
  targetLayer: 'bass',
  suggestions: [suggestion('new')],
  notices: [],
  ...over,
});

const flush = () => act(async () => {});
const field = () => screen.getByLabelText('How should this idea change?') as HTMLInputElement;
const send = () => screen.getByRole('button', { name: 'Send' });
const type = (v: string) => fireEvent.change(field(), { target: { value: v } });

function setup() {
  suggestionsStore.getState().setSuggestions([suggestion('base'), suggestion('other')]);
  render(<CoProducerPanel onSave={vi.fn()} />);
  fireEvent.click(screen.getAllByRole('button', { name: 'Refine' })[0] as HTMLElement);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.createDecision.mockResolvedValue({ alreadySaved: false, record: null });
  suggestionsStore.getState().reset();
  loadProject({
    id: 'p1',
    name: 'Song',
    revision: 1,
    createdAt: '',
    updatedAt: '',
    document: createDefaultDocument() as ProjectDocument,
  });
});

describe('Refine field validation (Req 8.7, 8.8)', () => {
  it.each([
    [0, true],
    [1, false],
    [200, false],
    [201, true],
  ])('with %i characters Send disabled is %s', (n, disabled) => {
    setup();
    type('x'); // the user typed something, then changed it
    type('a'.repeat(n));
    if (disabled) expect(send()).toBeDisabled();
    else expect(send()).toBeEnabled();
    if (n === 0 || n === 201) expect(screen.getByText(REFINE_LENGTH_MESSAGE)).toBeInTheDocument();
    else expect(screen.queryByText(REFINE_LENGTH_MESSAGE)).toBeNull();
  });

  it('treats whitespace-only text as empty and sends nothing', () => {
    setup();
    type('   ');
    expect(send()).toBeDisabled();
    expect(screen.getByText(REFINE_LENGTH_MESSAGE)).toBeInTheDocument();
    fireEvent.submit(field().closest('form') as HTMLFormElement);
    expect(mocks.refine).not.toHaveBeenCalled();
  });

  it('sends the trimmed text when it fits after trimming', async () => {
    mocks.refine.mockResolvedValueOnce(response());
    setup();
    type(`  ${'a'.repeat(200)}  `);
    expect(send()).toBeEnabled();
    fireEvent.click(send());
    await flush();
    expect(mocks.refine).toHaveBeenCalledWith('p1', expect.anything(), expect.anything(), 'a'.repeat(200), expect.anything());
  });

  it('keeps the entered text when it is too long, and sends nothing', () => {
    setup();
    type('a'.repeat(201));
    fireEvent.submit(field().closest('form') as HTMLFormElement);
    expect(field().value).toBe('a'.repeat(201));
    expect(mocks.refine).not.toHaveBeenCalled();
  });
});

describe('Refine request (Req 8.7, 8.10, 8.11, 10.7, 17.8, 17.9)', () => {
  it('shows a loading note, then replaces the base card with the result', async () => {
    let resolve: (r: AiRecommendResponse) => void = () => undefined;
    mocks.refine.mockReturnValueOnce(new Promise((r) => (resolve = r)));
    setup();
    type('make it simpler');
    fireEvent.click(send());
    await flush();
    expect(screen.getByText('Adjusting this idea...')).toBeInTheDocument();
    expect(mocks.refine).toHaveBeenCalledWith(
      'p1',
      expect.anything(),
      expect.objectContaining({ id: 'base' }),
      'make it simpler',
      expect.anything(),
    );
    resolve(response());
    await flush();
    expect(screen.queryByText('Idea base')).toBeNull();
    expect(screen.getByText('Idea new')).toBeInTheDocument();
    expect(screen.getByText('Idea other')).toBeInTheDocument();
    expect(suggestionsStore.getState().suggestions.map((s) => s.id)).toEqual(['new', 'other']);
  });

  it('records a refined decision for the base suggestion on success (Req 9.1)', async () => {
    mocks.refine.mockResolvedValueOnce(response());
    setup();
    type('make it simpler');
    fireEvent.click(send());
    await flush();
    expect(mocks.createDecision).toHaveBeenCalledTimes(1);
    expect(mocks.createDecision).toHaveBeenCalledWith(
      'p1',
      expect.objectContaining({ suggestionId: 'base', layer: 'bass', outcome: 'refined', provider: 'rule_based' }),
    );
  });

  it('still shows the refined idea when saving the record fails, with a retry notice', async () => {
    mocks.createDecision.mockRejectedValueOnce(new Error('down'));
    mocks.refine.mockResolvedValueOnce(response());
    setup();
    type('make it simpler');
    fireEvent.click(send());
    await flush();
    expect(screen.getByText('Idea new')).toBeInTheDocument();
    expect(screen.getByText(/could not be saved to memory/)).toBeInTheDocument();
  });

  it('records nothing when the refine request fails', async () => {
    mocks.refine.mockRejectedValueOnce(new RateLimitedError(5));
    setup();
    type('darker');
    fireEvent.click(send());
    await flush();
    expect(mocks.createDecision).not.toHaveBeenCalled();
  });

  it('records nothing when the server returns no suggestions', async () => {
    mocks.refine.mockResolvedValueOnce(response({ suggestions: [] }));
    setup();
    type('darker');
    fireEvent.click(send());
    await flush();
    expect(mocks.createDecision).not.toHaveBeenCalled();
  });

  it('shows a plain fallback notice with the cause', async () => {
    mocks.refine.mockResolvedValueOnce(
      response({ provider: 'rule_based', notices: [{ code: 'fallback', cause: 'timeout', message: 'server text' }] }),
    );
    setup();
    type('more notes');
    fireEvent.click(send());
    await flush();
    expect(screen.getByText(/came from the built-in helper\. Reason: the AI service took too long/)).toBeInTheDocument();
    expect(screen.queryByText('server text')).toBeNull();
  });

  it('shows the seconds to wait on a rate limit and keeps the typed text', async () => {
    mocks.refine.mockRejectedValueOnce(new RateLimitedError(12));
    setup();
    type('make it simpler');
    fireEvent.click(send());
    await flush();
    expect(screen.getByRole('alert')).toHaveTextContent('again in 12 seconds');
    expect(field().value).toBe('make it simpler');
    expect(screen.getByText('Idea base')).toBeInTheDocument();
    expect(send()).toBeEnabled();
  });

  it('shows a still-working message for request_in_progress and keeps the text', async () => {
    mocks.refine.mockRejectedValueOnce(new RequestInProgressError());
    setup();
    type('darker');
    fireEvent.click(send());
    await flush();
    expect(screen.getByRole('alert')).toHaveTextContent(/still working on your last request/);
    expect(field().value).toBe('darker');
    expect(screen.getByText('Idea base')).toBeInTheDocument();
  });
});
