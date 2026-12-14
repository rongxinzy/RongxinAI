import './index.css';

import React from 'react';
import ReactDOM from 'react-dom/client';
import { Provider } from 'react-redux';

import { EnterpriseSessionGate } from './components/enterprise/EnterpriseSessionGate';
import { ContextMenu } from './components/ContextMenu';
import { startRuntimeNoticeListener } from './services/runtimeNotice';

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Failed to find the root element');
}

const root = ReactDOM.createRoot(rootElement);
let activityUnsubscribe: (() => void) | null = null;
let runtimeNoticeUnsubscribe: (() => void) | null = null;

async function renderRoot(): Promise<void> {
  // Browser preview (`bun run web:preview`): no preload bridge, so install the IPC mock.
  // Gated on DEV so the mock is tree-shaken out of production bundles.
  if (import.meta.env.DEV && typeof window.electron?.platform !== 'string') {
    const { installBrowserMock } = await import('./browserMock/installMock');
    installBrowserMock();
  }

  const [{ default: App }, { store }] = await Promise.all([import('./App'), import('./store')]);

  runtimeNoticeUnsubscribe?.();
  runtimeNoticeUnsubscribe = startRuntimeNoticeListener();

  const { hydrateRuns, upsertRun } = await import('./store/slices/activitySlice');
  activityUnsubscribe?.();
  activityUnsubscribe = window.electron.activity.onUpdated(run => store.dispatch(upsertRun(run)));
  const activityResult = await window.electron.activity.list();
  if (activityResult.success) store.dispatch(hydrateRuns(activityResult.runs));

  root.render(
    <React.StrictMode>
      <EnterpriseSessionGate>
        <Provider store={store}>
          <App />
          <ContextMenu />
        </Provider>
      </EnterpriseSessionGate>
    </React.StrictMode>,
  );
}

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    activityUnsubscribe?.();
    activityUnsubscribe = null;
    runtimeNoticeUnsubscribe?.();
    runtimeNoticeUnsubscribe = null;
  });
}

void renderRoot().catch(error => {
  console.error('Failed to render the app:', error);
  try {
    window.electron?.log?.fromRenderer?.(
      'error',
      'Renderer',
      `Failed to render the app: ${error instanceof Error ? error.message : String(error)}`,
    );
  } catch {
    // Ignore logging failures while the renderer is already failing to start.
  }
});
