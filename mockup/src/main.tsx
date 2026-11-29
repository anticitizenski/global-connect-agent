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

// Palette: monochrome by default (reads best on a projector); ?palette=tahtasi shows Tahtasi's warm paper and banana.
const palette = new URLSearchParams(location.search).get('palette');
if (palette === 'tahtasi') document.documentElement.dataset.palette = 'tahtasi';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
