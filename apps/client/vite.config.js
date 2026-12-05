var __assign = (this && this.__assign) || function () {
    __assign = Object.assign || function(t) {
        for (var s, i = 1, n = arguments.length; i < n; i++) {
            s = arguments[i];
            for (var p in s) if (Object.prototype.hasOwnProperty.call(s, p))
                t[p] = s[p];
        }
        return t;
    };
    return __assign.apply(this, arguments);
};
import { defineConfig } from 'vite';
import { appendFile, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
var localHttps = {
    key: readFileSync(new URL('./localhost-key.pem', import.meta.url)),
    cert: readFileSync(new URL('./lan-cert.pem', import.meta.url)),
};
var navigationLogPath = fileURLToPath(new URL('./navigation-events.log', import.meta.url));
var persistedNavigationEvents = new Set([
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
function installNavigationTerminalLogBridge(middlewares) {
    middlewares.use('/__navigation-terminal-log', function (request, response) {
        if (request.method !== 'POST') {
            response.statusCode = 405;
            response.end();
            return;
        }
        var body = '';
        var tooLarge = false;
        request.on('data', function (chunk) {
            body += chunk.toString();
            if (body.length > 8192) {
                tooLarge = true;
                response.statusCode = 413;
                response.end();
                request.destroy();
            }
        });
        request.on('end', function () {
            if (tooLarge)
                return;
            try {
                var entry = JSON.parse(body);
                if (typeof entry.message !== 'string' ||
                    typeof entry.component !== 'string' ||
                    !entry.component.startsWith('Navigation') ||
                    !['DEBUG', 'INFO', 'WARN', 'ERROR'].includes(entry.level)) {
                    response.statusCode = 400;
                    response.end();
                    return;
                }
                process.stdout.write("".concat(entry.message, "\n"));
                if (persistedNavigationEvents.has(entry.component)) {
                    appendFile(navigationLogPath, "".concat(JSON.stringify(__assign(__assign({}, entry), { recordedAt: new Date().toISOString() })), "\n"), 'utf8', function (error) {
                        if (error) {
                            process.stderr.write("[NAVIGATION] Failed to save event: ".concat(String(error), "\n"));
                            response.statusCode = 500;
                        }
                        else {
                            response.statusCode = 204;
                        }
                        response.end();
                    });
                    return;
                }
                response.statusCode = 204;
                response.end();
            }
            catch (error) {
                void error;
                response.statusCode = 400;
                response.end();
            }
        });
    });
}
var navigationTerminalLogPlugin = {
    name: 'navigation-terminal-log-bridge',
    configureServer: function (server) {
        installNavigationTerminalLogBridge(server.middlewares);
    },
    configurePreviewServer: function (server) {
        installNavigationTerminalLogBridge(server.middlewares);
    },
};
export default defineConfig({
    plugins: [react(), navigationTerminalLogPlugin],
    build: {
        chunkSizeWarningLimit: 700,
        rollupOptions: {
            output: {
                manualChunks: function (id) {
                    if (id.includes('/node_modules/three/'))
                        return 'three-core';
                    if (id.includes('/node_modules/@react-three/fiber/'))
                        return 'three-fiber';
                    if (id.includes('/node_modules/@react-three/drei/'))
                        return 'three-drei';
                    if (id.includes('/node_modules/react/'))
                        return 'react-vendor';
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
    preview: {
        https: localHttps,
        host: true,
        port: 4175,
        strictPort: true,
    },
});
