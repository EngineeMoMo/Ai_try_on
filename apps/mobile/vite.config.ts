import { defineConfig, type Plugin } from 'vite'
import { fileURLToPath } from 'node:url'
import uni from '@dcloudio/vite-plugin-uni'
import { resolve } from 'node:path'
import { isFieldCode, withoutFieldDelay } from './fieldDelay'
import { writeOfflineFiles } from './offlineFiles'

/**
 * uni-app's browser runtime ships a "shadow-preload" animation that fetches an image from DCloud's CDN three seconds
 * after every page load. That is an unrequested third-party connection from a private wardrobe app, so the build
 * removes it. `npm run test:e2e` fails if the running app contacts any other origin.
 */
function stripThirdPartyCdn(): Plugin {
  return {
    name: 'strip-third-party-cdn',
    enforce: 'post',
    generateBundle(_options, bundle) {
      for (const file of Object.values(bundle)) {
        if (file.type === 'asset' && file.fileName.endsWith('.css') && typeof file.source === 'string') {
          file.source = file.source.replace(/url\((['"]?)https?:\/\/cdn\.dcloud\.net\.cn\/[^)'"]*\1\)/g, 'none')
        }
      }
    },
  }
}

/**
 * Takes out the wait with which uni-app hands the text of a field to the page (fieldDelay.ts), for the dev server and the build alike.
 * A build for the browser that the framework's file did not come through stops: the app would be built with the wait in it.
 */
function noFieldDelay(): Plugin {
  let building = false, done = false
  return {
    name: 'no-field-delay',
    enforce: 'pre',
    apply: () => process.env.UNI_PLATFORM === 'h5',
    configResolved(config) { building = config.command === 'build' },
    transform(code, id) {
      if (!isFieldCode(id)) return null
      done = true
      return { code: withoutFieldDelay(code), map: null }
    },
    buildEnd(error) { if (building && !error && !done) this.error('The file with uni-app\'s fields did not come through the build, so the wait of the fields is still in it: see fieldDelay.ts.') },
  }
}

/** Runs after every other plugin has written its files, including the ones uni-app copies from src/static. */
function offlineFiles(): Plugin {
  let folder = ''
  return {
    name: 'offline-files',
    apply: () => process.env.UNI_PLATFORM === 'h5',
    configResolved(config) { folder = resolve(config.root, config.build.outDir) },
    writeBundle: { order: 'post', sequential: true, handler() { writeOfflineFiles(folder) } },
  }
}

export default defineConfig({
  plugins: [noFieldDelay(), uni(), stripThirdPartyCdn(), offlineFiles()],
  // Root-level files for the browser build only (PWA manifest, service worker, icons); native app resources stay lean.
  publicDir: process.env.UNI_PLATFORM === 'h5' ? fileURLToPath(new URL('./public', import.meta.url)) : false,
  server: { host: '127.0.0.1', port: 5173, strictPort: true },
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
})
