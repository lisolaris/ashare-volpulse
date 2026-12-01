import { resolve } from 'node:path';
import { defineConfig } from 'vite';

/**
 * Web 服务端 bundle 构建（零 Electron）：
 * - vite SSR 模式自动外置 Node 内建模块与 npm 依赖，显式补 node:sqlite external
 * - 产物为 CJS（.cjs 强制解析，不受 package.json type 字段影响），便于 `node out/server/index.cjs` 直接运行
 * - minify 关闭便于排障
 */
export default defineConfig({
  build: {
    ssr: resolve('src/server/index.ts'),
    outDir: 'out/server',
    emptyOutDir: true,
    minify: false,
    rollupOptions: {
      external: ['node:sqlite'],
      output: {
        format: 'cjs',
        entryFileNames: '[name].cjs',
      },
    },
  },
});
