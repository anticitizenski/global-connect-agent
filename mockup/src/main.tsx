import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/tokens.css';
import './styles/base.css';
import './styles/narrow.css';
import './lib/mock';
import { App } from './App';
// the shared page frame (.fs head, title, body grid) used by Run, Conversation, Rules, Edge of authority and Receipt;
// it lives in foresight.css, which is no longer pulled in by the Futures screen
import './screens/foresight.css';

// A new version was published while this tab was open: the old screen file is gone. Load the new version once
// (Vite fires vite:preloadError when a lazy screen cannot be fetched) instead of showing "could not load".
window.addEventListener('vite:preloadError', (e) => {
  e.preventDefault();
  let last = 0;
  try { last = Number(sessionStorage.getItem('muztahtasi-reloaded') ?? 0); } catch { /* storage blocked */ }
  if (Date.now() - last < 30000) return; // reloaded a moment ago: do not loop
  try { sessionStorage.setItem('muztahtasi-reloaded', String(Date.now())); } catch { /* storage blocked */ }
  location.reload();
});

// Palette: monochrome by default (reads best on a projector); ?palette=tahtasi shows Tahtasi's warm paper and banana.
const palette = new URLSearchParams(location.search).get('palette');
if (palette === 'tahtasi') document.documentElement.dataset.palette = 'tahtasi';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
