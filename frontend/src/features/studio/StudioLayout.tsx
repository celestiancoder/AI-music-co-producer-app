// Studio layout shell. Later tasks mount their components in the named slots below.
import type { ReactNode } from 'react';
import { ProjectControls } from './ProjectControls';
import './studio.css';

export interface StudioSlots {
  /** Task 8.x: play, stop, loop toggle. */
  transport?: ReactNode;
  /** Task 6.2: Track list. */
  trackList?: ReactNode;
  /** Tasks 9.x and 10.x: drum grid and piano roll. */
  editor?: ReactNode;
  /** Later tasks: co-producer suggestions. */
  coproducer?: ReactNode;
}

function Slot({ name, label, children }: { name: string; label: string; children?: ReactNode }) {
  return (
    <section className={`slot slot-${name}`} data-slot={name} aria-label={label}>
      {children ?? <p className="slot-placeholder">{label} (coming soon)</p>}
    </section>
  );
}

export function StudioLayout({ transport, trackList, editor, coproducer }: StudioSlots) {
  return (
    <div className="studio">
      <header className="studio-header">
        <h1>AI Music Co-Producer</h1>
        <Slot name="transport" label="Transport">
          {transport}
        </Slot>
      </header>
      <ProjectControls />
      <main className="studio-body">
        <Slot name="track-list" label="Track list">
          {trackList}
        </Slot>
        <Slot name="editor" label="Editor">
          {editor}
        </Slot>
        <Slot name="coproducer" label="Co-producer">
          {coproducer}
        </Slot>
      </main>
    </div>
  );
}
