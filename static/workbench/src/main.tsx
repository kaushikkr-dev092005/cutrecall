import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { ErrorBoundary } from './ErrorBoundary.tsx';
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import './styles.css';

try {
  const theme = localStorage.getItem('cutrecall.theme');
  if (theme) document.documentElement.dataset.studio = theme;
} catch { /* Private browsing can disable storage. */ }

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary label="CutRecall">
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
