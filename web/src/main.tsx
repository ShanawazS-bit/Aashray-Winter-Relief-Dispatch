import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App';
import { getLang } from './lib/i18n';
import { installQueueRetry } from './lib/reports';
import './styles.css';

registerSW({ immediate: true });
installQueueRetry();
document.documentElement.lang = getLang();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
