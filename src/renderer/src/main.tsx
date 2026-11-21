import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { QuickAsk } from './screens/QuickAsk';
import { Banner } from './screens/Banner';
import './styles.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {window.location.hash === '#quick' ? <QuickAsk /> : window.location.hash === '#banner' ? <Banner /> : <App />}
  </StrictMode>,
);
