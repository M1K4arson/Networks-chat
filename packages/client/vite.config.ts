import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Inside docker-compose the API lives at http://server:3000; on a bare machine it is localhost.
const apiTarget = process.env.API_TARGET ?? 'http://localhost:3000';

export default defineConfig({
  plugins: [react()],
  server: {
    host: true, // listen on 0.0.0.0 so the dev server is reachable from outside the container
    port: 5173,
    strictPort: true,
    watch: {
      // File events do not cross the Windows -> Docker bind mount; poll instead.
      usePolling: process.env.CHOKIDAR_USEPOLLING === 'true',
    },
    proxy: {
      '/api': { target: apiTarget, changeOrigin: true },
      '/socket.io': { target: apiTarget, ws: true, changeOrigin: true },
      '/xmpp': { target: apiTarget, ws: true }, //xmpp
    },
  },
  build: {
    sourcemap: true,
  },
});
