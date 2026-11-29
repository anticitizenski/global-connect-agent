import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/tokens.css';
import './styles/base.css';
import './styles/narrow.css';
import './lib/mock';
import { App } from './App';

// Palette: monochrome by default (reads best on a projector); ?palette=tahtasi shows Tahtasi's warm paper and banana.
const palette = new URLSearchParams(location.search).get('palette');
if (palette === 'tahtasi') document.documentElement.dataset.palette = 'tahtasi';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
