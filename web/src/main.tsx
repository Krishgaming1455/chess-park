import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles/index.css';

// Recover seamlessly if a new deploy replaced lazy-loaded JS chunks
window.addEventListener('vite:preloadError', () => {
  try {
    const now = Date.now();
    const last = Number(sessionStorage.getItem('cp_preload_reload') ?? '0');
    if (now - last > 15_000) {
      sessionStorage.setItem('cp_preload_reload', String(now));
      window.location.reload();
    }
  } catch {
    window.location.reload();
  }
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
