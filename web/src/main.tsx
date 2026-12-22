import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { desktop } from './app/desktop';
import { store } from './app/store';
import { App } from './ui/App';
import './ui/styles.css';

store.start();
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Offline shell. Market and trading requests always go to the network.
if (!desktop && 'serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}
