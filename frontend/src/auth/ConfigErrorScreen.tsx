// Shown when the public Supabase settings are missing. Names variables only, never values.
import { BRAND_NAME, LoopmateMark } from '../ui/LoopmateLogo';
import './auth.css';

export function ConfigErrorScreen() {
  return (
    <main className="auth-screen" role="alert">
      <h1>
        <LoopmateMark size={26} />
        {BRAND_NAME}
      </h1>
      <h2>Setup needed</h2>
      <p>
        The app cannot reach its sign-in service because it is not configured. Set{' '}
        <code>VITE_SUPABASE_URL</code> and <code>VITE_SUPABASE_PUBLISHABLE_KEY</code> in{' '}
        <code>frontend/.env.local</code>, then restart the dev server.
      </p>
    </main>
  );
}
