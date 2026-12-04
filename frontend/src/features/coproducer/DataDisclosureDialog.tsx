// First-use data disclosure (Req 17.3, 17.4). Plain text only.
import { Modal } from '../../ui/Modal';

interface Props {
  onConfirm: () => void;
  onDismiss: () => void;
}

export function DataDisclosureDialog({ onConfirm, onDismiss }: Props) {
  return (
    <Modal labelledBy="coproducer-disclosure-title" onEscape={onDismiss}>
      <h2 id="coproducer-disclosure-title">Before the co-producer helps</h2>
      <p>
        To get ideas, the app sends data to its server, and the server sends it on to Google Gemini (an AI service).
      </p>
      <p>What is sent:</p>
      <ul>
        <li>A summary of your song (tempo, key, scale and the notes in each track)</li>
        <li>A summary of your past choices (which ideas you accepted or rejected)</li>
        <li>Any refinement text you type</li>
      </ul>
      <p>What is never sent:</p>
      <ul>
        <li>Project names</li>
        <li>File paths</li>
        <li>Your user id or email address</li>
      </ul>
      <p>
        Free-tier Gemini terms may allow Google to use submitted data. If you do not agree, close this window and the AI
        helper stays off. Your song still works as normal.
      </p>
      <div className="modal-actions">
        <button type="button" className="btn-primary" onClick={onConfirm} autoFocus>
          I understand, turn on the AI helper
        </button>
        <button type="button" className="btn-ghost" onClick={onDismiss}>
          Not now
        </button>
      </div>
    </Modal>
  );
}
