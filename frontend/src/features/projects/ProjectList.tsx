import { useCallback, useEffect, useState } from 'react';
import type { Page, ProjectSummary, StorageAdapter } from '../../api/storageAdapter';
import { validateProjectName } from '../../domain/validation';
import { loadProject } from '../../store/actions';
import { getState, isDirty } from '../../store/projectStore';
import { Modal } from '../../ui/Modal';
import { describeError, type SaveController } from './saveController';

const PAGE_SIZE = 20;

type Confirm = { kind: 'delete' | 'open'; project: ProjectSummary } | null;

interface Props {
  adapter: StorageAdapter;
  controller: SaveController;
  onClose: () => void;
}

export function formatDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

export function ProjectList({ adapter, controller, onClose }: Props) {
  const [page, setPage] = useState(1);
  const [data, setData] = useState<Page<ProjectSummary> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null);
  const [confirm, setConfirm] = useState<Confirm>(null);

  const refresh = useCallback(
    async (p: number) => {
      try {
        setData(await adapter.list(p, PAGE_SIZE));
        setError(null);
      } catch (e) {
        setError(describeError(e));
      }
    },
    [adapter],
  );

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh(page);
  }, [refresh, page]);

  const run = async (fn: () => Promise<void>) => {
    try {
      await fn();
      setError(null);
    } catch (e) {
      setError(describeError(e));
    }
  };

  const doOpen = async (p: ProjectSummary) => {
    setConfirm(null);
    if (await controller.open(p.id)) onClose();
    else setError(controller.getSnapshot().message);
  };

  const requestOpen = (p: ProjectSummary) => {
    if (isDirty()) setConfirm({ kind: 'open', project: p });
    else void doOpen(p);
  };

  const submitRename = (p: ProjectSummary) =>
    run(async () => {
      const name = renaming?.value.trim() ?? '';
      const problem = validateProjectName(name);
      if (problem) {
        setError('A project name must be 1 to 100 characters.');
        return;
      }
      const current = getState().meta;
      if (current.projectId === p.id && isDirty()) {
        setError('Save your changes before renaming the open project.');
        return;
      }
      const stored = await adapter.rename(p.id, name, p.revision);
      if (current.projectId === p.id) {
        // Reload so the open project carries the new name and revision.
        loadProject(stored);
      }
      setRenaming(null);
      await refresh(page);
    });

  const doDelete = (p: ProjectSummary) =>
    run(async () => {
      setConfirm(null);
      await adapter.remove(p.id);
      if (getState().meta.projectId === p.id) controller.startNew();
      await refresh(page);
    });

  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <Modal label="Your projects" onEscape={onClose}>
      <h2>Your projects</h2>
      {error && <p role="alert">{error}</p>}
      {data && data.items.length === 0 && <p>You have no saved projects yet.</p>}
      <ul>
        {data?.items.map((p) => (
          <li key={p.id}>
            {renaming?.id === p.id ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void submitRename(p);
                }}
              >
                <input
                  aria-label="New project name"
                  value={renaming.value}
                  onChange={(e) => setRenaming({ id: p.id, value: e.target.value })}
                />
                <button type="submit">Save name</button>
                <button type="button" onClick={() => setRenaming(null)}>
                  Cancel rename
                </button>
              </form>
            ) : (
              <>
                <strong>{p.name}</strong> <span>Last changed {formatDate(p.updatedAt)}</span>{' '}
                <button type="button" onClick={() => requestOpen(p)} aria-label={`Open ${p.name}`}>
                  Open
                </button>
                <button type="button" onClick={() => setRenaming({ id: p.id, value: p.name })} aria-label={`Rename ${p.name}`}>
                  Rename
                </button>
                <button type="button" onClick={() => void run(async () => { await adapter.duplicate(p.id); await refresh(page); })} aria-label={`Duplicate ${p.name}`}>
                  Duplicate
                </button>
                <button type="button" onClick={() => setConfirm({ kind: 'delete', project: p })} aria-label={`Delete ${p.name}`}>
                  Delete
                </button>
              </>
            )}
          </li>
        ))}
      </ul>
      {totalPages > 1 && (
        <p>
          <button type="button" disabled={page <= 1} onClick={() => setPage(page - 1)}>
            Previous page
          </button>{' '}
          Page {page} of {totalPages}{' '}
          <button type="button" disabled={page >= totalPages} onClick={() => setPage(page + 1)}>
            Next page
          </button>
        </p>
      )}
      <button type="button" onClick={onClose}>
        Close
      </button>
      {confirm && (
        <Modal role="alertdialog" label="Please confirm" onEscape={() => setConfirm(null)}>
          {confirm.kind === 'delete' ? (
            <p>Delete "{confirm.project.name}"? This cannot be undone.</p>
          ) : (
            <p>You have unsaved changes. Open "{confirm.project.name}" and lose them?</p>
          )}
          <div className="modal-actions">
            <button type="button" onClick={() => setConfirm(null)} autoFocus>
              Keep it
            </button>
            <button
              type="button"
              onClick={() => (confirm.kind === 'delete' ? void doDelete(confirm.project) : void doOpen(confirm.project))}
            >
              {confirm.kind === 'delete' ? 'Delete project' : 'Open anyway'}
            </button>
          </div>
        </Modal>
      )}
    </Modal>
  );
}
