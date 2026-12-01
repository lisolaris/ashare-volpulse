import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import type { PreloadApi } from '@shared/ipc';
import { App } from './App';
import { createHttpApi } from './api/httpApi';

const rootEl = document.getElementById('root');
if (!rootEl) {
  throw new Error('Root container #root not found.');
}

// Web 版注入：以 fetch + SSE 实现同一 PreloadApi 契约（Electron 版由 preload 提供 window.api）
(window as unknown as { api: PreloadApi }).api = createHttpApi();

createRoot(rootEl).render(
  <StrictMode>
    <App />
  </StrictMode>
);
