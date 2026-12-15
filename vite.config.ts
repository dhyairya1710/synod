import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import electron from 'vite-plugin-electron'
import tailwindcss from '@tailwindcss/vite'

const rootDir = __dirname

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => ({
  base: './',
  publicDir: 'packages/ui/assets',
  resolve: {
    alias: {
      '@synod/shared': resolve(rootDir, 'packages/shared'),
      '@synod/ui': resolve(rootDir, 'packages/ui'),
      '@synod/demo': resolve(rootDir, 'packages/demo'),
    },
  },
  optimizeDeps: {
    // index.html points at ./dist/synod.js until local-hmr-policy transforms it on serve;
    // point dependency discovery directly at the app entry so Vite skips engine/target HTML.
    entries: ['src/main.tsx'],
  },
  server: {
    watch: {
      // Generated Rust build artifacts and scratch dirs on OneDrive stall chokidar and the event loop.
      ignored: [
        '**/engine/target/**',
        '**/engine/**/target/**',
        '**/.synod/**',
        '**/dist/**',
        '**/dist-electron/**',
        '**/obsidian/**',
        '**/scratch/**',
        '**/*.log',
      ],
    },
  },
  // Browsers block ES module requests from file://. Package the local
  // renderer as one classic script and keep the dev server on native modules.
  build: {
    lib: {
      entry: 'src/main.tsx',
      name: 'Synod',
      formats: ['iife'],
      fileName: () => 'synod.js',
      cssFileName: 'synod',
    },
  },
  plugins: [
    {
      name: 'scope-tailwind-sources',
      enforce: 'pre',
      transform(code, id) {
        const normalized = id.split('?')[0].replace(/\\/g, '/');
        if (normalized.endsWith('/packages/ui/styles/index.css') && code.includes('@import "tailwindcss";')) {
          return {
            code: code.replace(
              '@import "tailwindcss";',
              '@import "tailwindcss" source("../../../packages/ui");\n@source "../../../src";\n@source "../../../packages/demo";\n@source "../../../index.html";',
            ),
            map: null,
          };
        }
      },
    },
    {
      name: 'local-workspace',
      apply: 'build',
      config: () => ({ define: { 'process.env.NODE_ENV': JSON.stringify('production') } }),
      generateBundle() {
        const html = readFileSync('index.html', 'utf8')
        this.emitFile({
          type: 'asset',
          fileName: 'index.html',
          source: html.replace('./public/favicon.svg', './favicon.svg').replaceAll('./dist/', './'),
        })
      },
    },
    {
      name: 'local-hmr-policy',
      apply: 'serve',
      transformIndexHtml: {
        order: 'pre',
        handler(html) {
          return html.replace('./public/favicon.svg', '/favicon.svg')
            .replace('<link rel="stylesheet" href="./dist/synod.css" />', '')
            .replace('<script defer src="./dist/synod.js">', '<script type="module" src="/src/main.tsx">')
            .replace("script-src 'self'", "script-src 'self' 'unsafe-inline'")
            .replace("connect-src 'none'", "connect-src 'self' ws://localhost:* ws://127.0.0.1:*")
        },
      },
    },
    tailwindcss(),
    react(),
    ...(mode === 'browser' || mode === 'demo' ? [] : [electron([
      {
        entry: 'electron/main.ts',
        vite: {
          resolve: {
            alias: {
              '@synod/shared': resolve(rootDir, 'packages/shared'),
              '@synod/demo': resolve(rootDir, 'packages/demo'),
            },
          },
          build: {
            rollupOptions: {
              external: ['electron', 'node-pty'],
            },
          },
        },
      },
      {
        entry: 'electron/preload.ts',
        onstart(options) {
          options.reload()
        },
        vite: {
          resolve: {
            alias: {
              '@synod/shared': resolve(rootDir, 'packages/shared'),
            },
          },
          build: {
            lib: {
              entry: 'electron/preload.ts',
              formats: ['cjs'],
              fileName: () => 'preload.cjs'
            },
            rollupOptions: {
              external: ['electron'],
            },
          },
        },
      },
    ])]),
  ],
}))
