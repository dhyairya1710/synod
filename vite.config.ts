import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import electron from 'vite-plugin-electron'
import tailwindcss from '@tailwindcss/vite'

const rootDir = __dirname

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
  const isWebOrDemo = mode === 'browser' || mode === 'demo'
  const entry = mode === 'demo'
    ? 'apps/web/src/demo.tsx'
    : isWebOrDemo
      ? 'apps/web/src/main.tsx'
      : 'apps/electron/renderer/main.tsx'
  const htmlFile = isWebOrDemo ? 'apps/web/index.html' : 'apps/electron/renderer/index.html'
  const outDir = isWebOrDemo ? 'dist' : 'dist-electron/renderer'

  return {
    base: './',
    publicDir: 'packages/ui/assets',
    resolve: {
      alias: {
        '@synod/shared': resolve(rootDir, 'packages/shared'),
        '@synod/ui': resolve(rootDir, 'packages/ui'),
        '@synod/demo': resolve(rootDir, 'packages/demo'),
        '@synod/web': resolve(rootDir, 'apps/web/src'),
        '@synod/electron': resolve(rootDir, 'apps/electron'),
      },
    },
    optimizeDeps: {
      // Point dependency discovery directly at the selected entry so Vite skips engine/target HTML.
      entries: [entry],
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
      outDir,
      emptyOutDir: isWebOrDemo,
      lib: {
        entry,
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
          const normalized = id.split('?')[0].replace(/\\/g, '/')
          if (normalized.endsWith('/packages/ui/styles/index.css') && code.includes('@import "tailwindcss";')) {
            return {
              code: code.replace(
                '@import "tailwindcss";',
                [
                  '@import "tailwindcss" source("../../../packages/ui");',
                  '@source "../../../apps/web";',
                  '@source "../../../apps/electron/renderer";',
                  '@source "../../../packages/demo";',
                ].join('\n'),
              ),
              map: null,
            }
          }
        },
      },
      {
        name: 'local-workspace',
        apply: 'build',
        config: () => ({ define: { 'process.env.NODE_ENV': JSON.stringify('production') } }),
        generateBundle() {
          const html = readFileSync(resolve(rootDir, htmlFile), 'utf8')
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
        configureServer(server) {
          server.middlewares.use(async (req, res, next) => {
            const url = req.url?.split('?')[0]
            if (url !== '/' && url !== '/index.html') return next()
            try {
              const raw = readFileSync(resolve(rootDir, htmlFile), 'utf8')
              const transformed = await server.transformIndexHtml(req.url ?? '/', raw)
              res.statusCode = 200
              res.setHeader('Content-Type', 'text/html')
              res.end(transformed)
            } catch (error) {
              next(error)
            }
          })
        },
        transformIndexHtml: {
          order: 'pre',
          handler(html) {
            return html
              .replace('./public/favicon.svg', '/favicon.svg')
              .replace('./favicon.svg', '/favicon.svg')
              .replace('<link rel="stylesheet" href="./dist/synod.css" />', '')
              .replace('<link rel="stylesheet" href="./synod.css" />', '')
              .replace('<script defer src="./dist/synod.js">', `<script type="module" src="/${entry}">`)
              .replace('<script defer src="./synod.js">', `<script type="module" src="/${entry}">`)
              .replace("script-src 'self'", "script-src 'self' 'unsafe-inline'")
              .replace("connect-src 'none'", "connect-src 'self' ws://localhost:* ws://127.0.0.1:*")
          },
        },
      },
      tailwindcss(),
      react(),
      ...(isWebOrDemo ? [] : [electron([
        {
          entry: 'apps/electron/main/main.ts',
          vite: {
            resolve: {
              alias: {
                '@synod/shared': resolve(rootDir, 'packages/shared'),
                '@synod/demo': resolve(rootDir, 'packages/demo'),
                '@synod/electron': resolve(rootDir, 'apps/electron'),
              },
            },
            build: {
              outDir: 'dist-electron',
              emptyOutDir: false,
              rollupOptions: {
                external: ['electron', 'node-pty'],
              },
            },
          },
        },
        {
          entry: 'apps/electron/preload/preload.ts',
          onstart(options) {
            options.reload()
          },
          vite: {
            resolve: {
              alias: {
                '@synod/shared': resolve(rootDir, 'packages/shared'),
                '@synod/electron': resolve(rootDir, 'apps/electron'),
              },
            },
            build: {
              outDir: 'dist-electron',
              emptyOutDir: false,
              lib: {
                entry: 'apps/electron/preload/preload.ts',
                formats: ['cjs'],
                fileName: () => 'preload.cjs',
              },
              rollupOptions: {
                external: ['electron'],
              },
            },
          },
        },
      ])]),
    ],
  }
})
