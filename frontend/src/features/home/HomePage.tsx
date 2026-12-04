// Home page: hero, recent projects, how it works, feature row. One scrollable page.
import { useRef } from 'react';
import type { StorageAdapter } from '../../api/storageAdapter';
import { BeatBars, type BeatBarsHandle } from '../../ui/BeatBars';
import { BRAND_TAGLINE } from '../../ui/LoopmateLogo';
import { FeatureRow } from './FeatureRow';
import { HomeFooter } from './HomeFooter';
import { useScrollPulse } from './useScrollPulse';
import { HowItWorks } from './HowItWorks';
import { RecentProjects } from './RecentProjects';
import './home.css';

export const HERO_HEADLINE = 'Make your first loop in minutes';
/** The quiet shimmer the background settles to when nobody is scrolling. */
const IDLE_LEVEL = 0.1;

interface Props {
  adapter: StorageAdapter;
  userId: string;
  onOpenStudio: () => void;
  onOpenDemo: () => void;
  onOpenProject: (id: string) => void;
  openingId: string | null;
  notice: string | null;
}

export function HomePage({ adapter, userId, onOpenStudio, onOpenDemo, onOpenProject, openingId, notice }: Props) {
  const pageRef = useRef<HTMLDivElement>(null);
  const barsRef = useRef<BeatBarsHandle>(null);
  useScrollPulse(pageRef, barsRef);

  return (
    <div className="home-page" ref={pageRef}>
      <div className="home-backdrop" aria-hidden="true">
        <BeatBars ref={barsRef} floor={IDLE_LEVEL} heightScale={0.25} centreCalm={0.8} />
      </div>
      <main className="home">
      <section className="hero" aria-labelledby="hero-title">
        <div className="hero-copy">
          <p className="eyebrow">{BRAND_TAGLINE}</p>
          <h1 id="hero-title">{HERO_HEADLINE}</h1>
          <p className="hero-sub">
            Loopmate is a small music studio with an AI co-producer. Write a short beat, ask for ideas, listen to
            them, and keep the ones you like. No music theory needed.
          </p>
          <div className="hero-actions">
            <button type="button" className="btn-primary btn-lg glow-btn" onClick={onOpenStudio}>
              Open studio
            </button>
            <button type="button" className="btn-lg glow-btn" onClick={onOpenDemo}>
              Try the demo
            </button>
          </div>
        </div>
      </section>
      <RecentProjects adapter={adapter} userId={userId} onOpenProject={onOpenProject} openingId={openingId} notice={notice} />
      <HowItWorks />
      <FeatureRow />
      </main>
      <HomeFooter onOpenStudio={onOpenStudio} onOpenDemo={onOpenDemo} />
    </div>
  );
}
