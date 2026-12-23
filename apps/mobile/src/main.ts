import { createSSRApp } from 'vue'
import App from './App.vue'
import { initPwa } from './platform/pwa'
import { initAccessibility } from './platform/a11y'

export function createApp() {
  const app = createSSRApp(App)
  initPwa()
  initAccessibility()
  return { app }
}
