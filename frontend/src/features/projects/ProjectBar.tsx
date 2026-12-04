import { useState } from 'react';
import type { StorageAdapter } from '../../api/storageAdapter';
import { Modal } from '../../ui/Modal';
import { ProjectList } from './ProjectList';
import { saveStatusText, type SaveController } from './saveController';
import { getDefaultStorage, useBeforeUnloadWarning, useDirty, useSaveUi } from './useSaveController';

interface Props {
  /** Injected in tests. The app uses the shared API-backed pair. */
  storage?: { adapter: StorageAdapter; controller: SaveController };
}

/** Compact bar: Save button, save status, and the Projects list (Req 12.1 to 12.7, 12.9, 12.18). */
export function ProjectBar({ storage }: Props) {
  const { adapter, controller } = storage ?? getDefaultStorage();
  const ui = useSaveUi(controller);
  const dirty = useDirty();
  const [listOpen, setListOpen] = useState(false);
  const [demoConfirm, setDemoConfirm] = useState(false);
  useBeforeUnloadWarning(dirty);

  const requestDemo = () => {
    if (dirty) setDemoConfirm(true);
    else void controller.openDemo();
  };

  const saving = ui.phase === 'saving';
  const retry = ui.phase === 'failed' || ui.phase === 'unavailable';

  return (
    <div className="project-bar">
      <button type="button" onClick={() => void controller.save()} disabled={saving}>
        {retry ? 'Try saving again' : 'Save'}
      </button>
      <span role="status" aria-live="polite" data-testid="save-status">
        {saveStatusText(ui, dirty)}
      </span>
      <button type="button" onClick={() => setListOpen(true)}>
        Projects
      </button>
      <button type="button" onClick={requestDemo} disabled={saving}>
        Open demo
      </button>
      {demoConfirm && (
        <Modal role="alertdialog" label="Please confirm" onEscape={() => setDemoConfirm(false)}>
          <p>You have unsaved changes. Open the demo and lose them?</p>
          <div className="modal-actions">
            <button type="button" onClick={() => setDemoConfirm(false)} autoFocus>
              Keep it
            </button>
            <button
              type="button"
              onClick={() => {
                setDemoConfirm(false);
                void controller.openDemo();
              }}
            >
              Open anyway
            </button>
          </div>
        </Modal>
      )}
      {ui.message && ui.phase !== 'conflict' && (
        <p role="alert" className="project-notice">
          {ui.message}{' '}
          <button type="button" onClick={controller.dismiss}>
            Dismiss
          </button>
        </p>
      )}
      {ui.phase === 'conflict' && (
        <Modal role="alertdialog" label="Project changed elsewhere" onEscape={controller.dismiss}>
          <p>This project was changed somewhere else. Nothing has been overwritten. What would you like to do?</p>
          {ui.message && <p role="alert">{ui.message}</p>}
          <div className="modal-actions">
            <button type="button" onClick={() => void controller.saveAsCopy()}>
              Save as copy
            </button>
            <button type="button" onClick={() => void controller.reloadServerVersion()}>
              Reload server version
            </button>
            <button type="button" onClick={controller.dismiss}>
              Decide later
            </button>
          </div>
        </Modal>
      )}
      {listOpen && <ProjectList adapter={adapter} controller={controller} onClose={() => setListOpen(false)} />}
    </div>
  );
}
