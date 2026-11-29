import http from 'node:http';
import { parseEnv } from '@scraper/shared';

const env = parseEnv(process.env);

const server = http.createServer((req, res) => {
  if (req.url === '/health' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        status: 'ok',
        service: 'api',
        queueLength: 0,
        activeWorkers: 0,
      }),
    );
    return;
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Not Found' }));
});

server.listen(env.API_PORT, () => {
  console.log(`[api] listening on port ${env.API_PORT}`);
});

const shutdown = (signal: string) => {
  console.log(`[api] received ${signal}, shutting down...`);
  server.close(() => process.exit(0));
};

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
