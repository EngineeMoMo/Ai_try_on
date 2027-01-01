import { createSSRApp } from 'vue'
import App from './App.vue'
import { initPwa } from './platform/pwa'
import { initAccessibility } from './platform/a11y'
import { watchTextSize } from './platform/textSize'

export function createApp() {
  const app = createSSRApp(App)
  watchTextSize()
  initPwa()
  initAccessibility()
  return { app }
}
