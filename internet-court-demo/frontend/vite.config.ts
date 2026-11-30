import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  // GitHub Pages serves this app at https://inescz-cyber.github.io/genlayer-project/internet-court/
  // so asset URLs must be prefixed with the repo name + subfolder.
  base: '/genlayer-project/internet-court/',
})
