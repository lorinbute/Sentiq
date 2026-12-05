import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter } from 'react-router';
import { App } from './App.tsx';
import { installStaleRecovery } from './stale.ts';
import { tabLayouts } from './chart/tab-layout.ts';
import './styles.css';

// FD-STALE: a page whose code is gone after an update reloads onto the new version.
installStaleRecovery();
// FD-LAYOUTPROFILES §1: whether this tab's stored layouts are its own (a duplicated tab's are not) is asked at the
// start, while the settings load: the Charts screen waits for it before its first layout.
tabLayouts();

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: true,
      refetchIntervalInBackground: false,
      staleTime: 15_000,
    },
  },
});

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
