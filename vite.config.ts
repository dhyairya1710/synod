import { readFileSync } from 'node:fs'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import electron from 'vite-plugin-electron'
import tailwindcss from '@tailwindcss/vite'

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => ({
  base: './',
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
