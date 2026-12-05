import type { Connect, Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import { appendFile, existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';

// The LAN certificates are machine-specific and not committed. Without them the
// dev server falls back to plain HTTP (phone sensors and camera need HTTPS, so
// generate the .pem files for device testing; see QUICK_START.md).
const keyUrl = new URL('./localhost-key.pem', import.meta.url);
const certUrl = new URL('./lan-cert.pem', import.meta.url);
const localHttps = existsSync(keyUrl) && existsSync(certUrl)
  ? { key: readFileSync(keyUrl), cert: readFileSync(certUrl) }
  : undefined;
if (!localHttps && !process.env.VITEST) {
  process.stderr.write(
    '[vite] localhost-key.pem / lan-cert.pem not found: serving over HTTP. Phone sensors and camera require HTTPS.\n',
  );
}

type NavigationTerminalLog = {
  component: string;
  level: 'DEBUG' | 'INFO' | 'WARN' | 'ERROR';
  message: string;
  timestamp: string;
};

const navigationLogPath = fileURLToPath(new URL('./navigation-events.log', import.meta.url));
const persistedNavigationEvents = new Set([
  'NavigationData',
  'NavigationEntrance',
  'NavigationTracker',
  'NavigationPointChange',
  'NavigationPointEnter',
  'NavigationPointExit',
  'NavigationLocation',
  'NavigationLoadError',
  'NavigationAlignment',
]);

function installNavigationTerminalLogBridge(middlewares: Connect.Server) {
  middlewares.use('/__navigation-terminal-log', (request, response) => {
    if (request.method !== 'POST') {
      response.statusCode = 405;
      response.end();
      return;
    }

    let body = '';
    let tooLarge = false;
    request.on('data', (chunk) => {
      body += chunk.toString();
      if (body.length > 8192) {
        tooLarge = true;
        response.statusCode = 413;
        response.end();
        request.destroy();
      }
    });
    request.on('end', () => {
      if (tooLarge) return;
      try {
        const entry = JSON.parse(body) as NavigationTerminalLog;
        if (
          typeof entry.message !== 'string' ||
          typeof entry.component !== 'string' ||
          !entry.component.startsWith('Navigation') ||
          !['DEBUG', 'INFO', 'WARN', 'ERROR'].includes(entry.level)
        ) {
          response.statusCode = 400;
          response.end();
          return;
        }

        process.stdout.write(`${entry.message}\n`);
        if (persistedNavigationEvents.has(entry.component)) {
          appendFile(
            navigationLogPath,
            `${JSON.stringify({ ...entry, recordedAt: new Date().toISOString() })}\n`,
            'utf8',
            (error) => {
              if (error) {
                process.stderr.write(`[NAVIGATION] Failed to save event: ${String(error)}\n`);
                response.statusCode = 500;
              } else {
                response.statusCode = 204;
              }
              response.end();
            },
          );
          return;
        }

        response.statusCode = 204;
        response.end();
      } catch (error) {
        void error;
        response.statusCode = 400;
        response.end();
      }
    });
  });
}

const navigationTerminalLogPlugin: Plugin = {
  name: 'navigation-terminal-log-bridge',
  configureServer(server) {
    installNavigationTerminalLogBridge(server.middlewares);
  },
  configurePreviewServer(server) {
    installNavigationTerminalLogBridge(server.middlewares);
  },
};

export default defineConfig({
  plugins: [react(), navigationTerminalLogPlugin],
  build: {
    chunkSizeWarningLimit: 700,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('/node_modules/three/')) return 'three-core';
          if (id.includes('/node_modules/@react-three/fiber/')) return 'three-fiber';
          if (id.includes('/node_modules/@react-three/drei/')) return 'three-drei';
          if (id.includes('/node_modules/react/')) return 'react-vendor';
        },
      },
    },
  },
  server: {
    https: localHttps,
    host: true,
    port: 5173,
    allowedHosts: true,
    proxy: {
      '/api': {
        target: 'http://localhost:3000',
        changeOrigin: true,
        secure: false,
      },
    },
    hmr: {
      protocol: 'wss',
      clientPort: 443,
    },
  },
  test: {
    environment: 'jsdom',
  },
  preview: {
    https: localHttps,
    host: true,
    port: 4175,
    strictPort: true,
  },
});