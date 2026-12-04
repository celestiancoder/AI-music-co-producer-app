import { useCallback, useEffect, useState } from 'react';
import type { Page, ProjectSummary, StorageAdapter } from '../../api/storageAdapter';
import { validateProjectName } from '../../domain/validation';
import { loadProject } from '../../store/actions';
import { getState, isDirty } from '../../store/projectStore';
import { LoadingStatus, SkeletonRows } from '../../ui/Feedback';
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

export const LOADING_PROJECTS_MESSAGE = 'Loading your projects...';
export const EMPTY_PROJECTS_TITLE = 'No projects yet';

export function ProjectList({ adapter, controller, onClose }: Props) {
  const [page, setPage] = useState(1);
  const [data, setData] = useState<Page<ProjectSummary> | null>(null);
  /** True while the list request is in flight. The first load starts on mount. */
  const [loading, setLoading] = useState(true);
  /** Message from the last failed list request, shown with a Retry button. */
  const [listError, setListError] = useState<string | null>(null);
  /** Message from the last failed action (open, rename, duplicate, delete). */
  const [error, setError] = useState<string | null>(null);
  /** What is in flight right now, for example 'Opening "Song A"...'. Null when idle. */
  const [busy, setBusy] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null);
  const [confirm, setConfirm] = useState<Confirm>(null);

  const refresh = useCallback(
    async (p: number) => {
      setLoading(true);
      try {
        setData(await adapter.list(p, PAGE_SIZE));
        setError(null);
        setListError(null);
      } catch (e) {
        setListError(describeError(e));
      } finally {
        setLoading(false);
      }
    },
    [adapter],
  );

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh(page);
  }, [refresh, page]);

  /** Runs one network action, shows what is happening meanwhile, and reports a failure in plain words. */
  const run = async (busyText: string, fn: () => Promise<void>) => {
    setBusy(busyText);
    try {
      await fn();
      setError(null);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(null);
    }
  };

  const doOpen = async (p: ProjectSummary) => {
    setConfirm(null);
    setBusy(`Opening "${p.name}"...`);
    const opened = await controller.open(p.id);
    setBusy(null);
    if (opened) onClose();
    else setError(controller.getSnapshot().message);
  };

  const requestOpen = (p: ProjectSummary) => {
    if (isDirty()) setConfirm({ kind: 'open', project: p });
    else void doOpen(p);
  };

  const submitRename = (p: ProjectSummary) => {
    // Checks run before anything is sent, so their message is not cleared by the request that follows.
    const name = renaming?.value.trim() ?? '';
    if (validateProjectName(name)) {
      setError('A project name must be 1 to 100 characters.');
      return;
    }
    const current = getState().meta;
    if (current.projectId === p.id && isDirty()) {
      setError('Save your changes before renaming the open project.');
      return;
    }
    void run('Renaming...', async () => {
      const stored = await adapter.rename(p.id, name, p.revision);
      if (current.projectId === p.id) {
        // Reload so the open project carries the new name and revision.
        loadProject(stored);
      }
      setRenaming(null);
      await refresh(page);
    });
  };

  const doDuplicate = (p: ProjectSummary) =>
    run(`Making a copy of "${p.name}"...`, async () => {
      await adapter.duplicate(p.id);
      await refresh(page);
    });

  const doDelete = (p: ProjectSummary) => {
    setConfirm(null);
    return run(`Deleting "${p.name}"...`, async () => {
      await adapter.remove(p.id);
      if (getState().meta.projectId === p.id) controller.startNew();
      await refresh(page);
    });
  };

  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const firstLoad = loading && data === null;
  const working = busy !== null;
  // One live status line: the running action, else the list request.
  const statusText = busy ?? (loading ? (data === null ? LOADING_PROJECTS_MESSAGE : 'Updating the list...') : null);

  return (
    <Modal label="Your projects" onEscape={onClose}>
      <h2>Your projects</h2>
      {statusText && <LoadingStatus>{statusText}</LoadingStatus>}
      {firstLoad && <SkeletonRows count={3} />}
      {listError && !loading && (
        <p role="alert" className="notice notice-error">
          <span>{listError}</span>
          <button type="button" onClick={() => void refresh(page)}>
            Retry
          </button>
        </p>
      )}
      {error && (
        <p role="alert" className="notice notice-error">
          {error}
        </p>
      )}
      {!loading && data && data.items.length === 0 && (
        <div className="empty-state">
          <p className="empty-state-title">{EMPTY_PROJECTS_TITLE}</p>
          <p>You have no saved projects yet.</p>
          <p>Press Save to keep the song you are working on, or Open demo to try an example.</p>
        </div>
      )}
      {data && data.items.length > 0 && (
        <ul aria-busy={loading || working}>
          {data.items.map((p) => (
            <li key={p.id} className="project-row">
              {renaming?.id === p.id ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    submitRename(p);
                  }}
                >
                  <input
                    aria-label="New project name"
                    value={renaming.value}
                    onChange={(e) => setRenaming({ id: p.id, value: e.target.value })}
                  />
                  <button type="submit" className="btn-primary" disabled={working}>
                    Save name
                  </button>
                  <button type="button" className="btn-ghost" onClick={() => setRenaming(null)}>
                    Cancel rename
                  </button>
                </form>
              ) : (
                <>
                  <div className="project-row-info">
                    <strong>{p.name}</strong>{' '}
                    <span className="project-row-date">Last changed {formatDate(p.updatedAt)}</span>
                  </div>{' '}
                  <div className="project-row-actions">
                    <button type="button" disabled={working} onClick={() => requestOpen(p)} aria-label={`Open ${p.name}`}>
                      Open
                    </button>
                    <button
                      type="button"
                      className="btn-ghost"
                      disabled={working}
                      onClick={() => setRenaming({ id: p.id, value: p.name })}
                      aria-label={`Rename ${p.name}`}
                    >
                      Rename
                    </button>
                    <button
                      type="button"
                      className="btn-ghost"
                      disabled={working}
                      onClick={() => void doDuplicate(p)}
                      aria-label={`Duplicate ${p.name}`}
                    >
                      Duplicate
                    </button>
                    <button
                      type="button"
                      className="btn-ghost"
                      disabled={working}
                      onClick={() => setConfirm({ kind: 'delete', project: p })}
                      aria-label={`Delete ${p.name}`}
                    >
                      Delete
                    </button>
                  </div>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {totalPages > 1 && (
        <p className="pager">
          <button type="button" disabled={page <= 1 || loading} onClick={() => setPage(page - 1)}>
            Previous page
          </button>{' '}
          Page {page} of {totalPages}{' '}
          <button type="button" disabled={page >= totalPages || loading} onClick={() => setPage(page + 1)}>
            Next page
          </button>
        </p>
      )}
      <div className="modal-actions">
        <button type="button" onClick={onClose}>
          Close
        </button>
      </div>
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
              className="btn-danger"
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
