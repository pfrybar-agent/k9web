import express from 'express';
import { WebSocketServer } from 'ws';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { wsRoutes } from './app.js';
import { routes } from './routes/index.js';

const app = express();
app.disable('x-powered-by');
app.get('/healthz', (_req, res) => res.send('ok'));
for (const r of routes) r(app);
app.use('/api', (_req, res) => res.status(404).json({ error: 'not found' }));

const webDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../dist/web');
if (fs.existsSync(webDir)) {
  app.use(express.static(webDir, { index: false }));
  app.get(/.*/, (_req, res) => res.sendFile(path.join(webDir, 'index.html')));
}

const port = Number(process.env.PORT ?? 8080);
const server = app.listen(port, () => console.log(`k9web listening on :${port}`));

const wss = new WebSocketServer({ noServer: true });
server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url ?? '/', 'http://x');
  const handler = wsRoutes[url.pathname];
  if (!handler) return socket.destroy();
  wss.handleUpgrade(req, socket, head, (ws) => {
    Promise.resolve(handler(ws, req, url)).catch((e) => {
      try {
        ws.send(JSON.stringify({ type: 'error', message: e?.message ?? String(e) }));
        ws.close();
      } catch {}
    });
  });
});
