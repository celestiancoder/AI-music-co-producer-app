// Footer for the home page only (the studio has no page scroll, so it has no footer).
import { PrivacyNotice } from '../../auth/PrivacyNotice';
import { SUPPORTED_BROWSERS_NOTE } from '../../ui/BrowserNotes';
import { BRAND_NAME, BRAND_TAGLINE, LoopmateLogo } from '../../ui/LoopmateLogo';

interface Props {
  onOpenStudio: () => void;
  onOpenDemo: () => void;
}

/** Scroll to the "How it works" heading. A link would change the hash route, so this is a button. */
function scrollToHowItWorks(): void {
  const target = document.getElementById('how-heading');
  if (!target) return;
  const calm = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  target.scrollIntoView({ behavior: calm ? 'auto' : 'smooth', block: 'start' });
}

export function HomeFooter({ onOpenStudio, onOpenDemo }: Props) {
  return (
    <footer className="home-footer">
      <div className="footer-grid">
        <div className="footer-brand">
          <LoopmateLogo size={28} />
          <p>{BRAND_TAGLINE}. Build a loop, ask for ideas, keep the ones you like.</p>
        </div>

        <section aria-labelledby="footer-product">
          <h2 id="footer-product" className="footer-heading">
            Product
          </h2>
          <ul>
            <li>
              <button type="button" className="footer-link glow-btn" onClick={onOpenStudio}>
                Open studio
              </button>
            </li>
            <li>
              <button type="button" className="footer-link glow-btn" onClick={onOpenDemo}>
                Try the demo
              </button>
            </li>
            <li>
              <button type="button" className="footer-link glow-btn" onClick={scrollToHowItWorks}>
                How it works
              </button>
            </li>
          </ul>
        </section>

        <section aria-labelledby="footer-help">
          <h2 id="footer-help" className="footer-heading">
            Help
          </h2>
          <ul>
            <li>
              <kbd>Space</kbd> plays and pauses
            </li>
            <li>
              <kbd>Ctrl</kbd> + <kbd>B</kbd> shows or hides the sidebar
            </li>
            <li>{SUPPORTED_BROWSERS_NOTE}</li>
          </ul>
        </section>

        <section aria-labelledby="footer-privacy">
          <h2 id="footer-privacy" className="footer-heading">
            Privacy
          </h2>
          <PrivacyNotice />
          <p className="footer-note">Your Gemini key never reaches the browser. It stays on the server.</p>
        </section>
      </div>

      <div className="footer-bottom">
        <p>
          © 2026 {BRAND_NAME} · Built for Kiroween
        </p>
        <p>Made with Kiro</p>
      </div>
    </footer>
  );
}
