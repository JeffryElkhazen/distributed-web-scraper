import { createTestServer } from './server.js';

const port = Number(process.env['TEST_SERVER_PORT'] ?? 4000);
const server = createTestServer({ totalBooks: 550, defaultDelayMs: 0 });

server.listen(port, () => {
  console.log(`[test-server] listening on port ${port}`);
});

const shutdown = (signal: string) => {
  console.log(`[test-server] received ${signal}, shutting down...`);
  server.close(() => process.exit(0));
};

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
