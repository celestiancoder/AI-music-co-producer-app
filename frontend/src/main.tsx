import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
// Design tokens and base styles first, so feature stylesheets can override them.
import './ui/theme.css';
import { App } from './app/App';

const root = document.getElementById('root');
if (!root) throw new Error('Root element #root not found');

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
