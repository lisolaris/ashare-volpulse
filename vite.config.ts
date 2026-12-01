import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * 渲染端构建（自 electron.vite.config.ts renderer 段平移，零 Electron）：
 * - dev 态静态/HMR 由本 dev server 承担，/api 代理至本地 Web 服务（npm run dev:server）
 * - build 产物 out/renderer 由 Web 服务生产态托管
 */
export default defineConfig({
  root: resolve('src/renderer'),
  resolve: {
    alias: {
      '@shared': resolve('src/shared'),
      '@core': resolve('src/core'),
      '@renderer': resolve('src/renderer/src'),
    },
  },
  plugins: [react()],
  server: {
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8642',
        changeOrigin: false,
      },
    },
  },
  build: {
    outDir: resolve('out/renderer'),
    emptyOutDir: true,
    minify: true,
    rollupOptions: {
      input: resolve('src/renderer/index.html'),
    },
  },
});
