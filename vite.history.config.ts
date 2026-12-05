import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vite';

/**
 * Builds the engine for the history job (src/history/recommendationSnapshot.ts)
 * into server/generated/history-engine.mjs, one self-contained ES module the
 * cron function (api/cron/[job].mjs) imports. Part of `npm run build`.
 */
export default defineConfig({
  publicDir: false,
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  build: {
    ssr: 'src/history/recommendationSnapshot.ts',
    outDir: 'server/generated',
    emptyOutDir: true,
    target: 'node20',
    minify: false,
    rollupOptions: { output: { entryFileNames: 'history-engine.mjs', format: 'es' } },
  },
  ssr: { noExternal: true },
});
