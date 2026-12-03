#!/usr/bin/env node
import { createHttpServer } from './app.js';
import { BridgeManager } from './bridge.js';
import { getConfig } from './config.js';

async function main() {
  const config = getConfig();
  if (config.help) {
    console.log(`
FreeRouter — Local OpenAI-Compatible API powered by your browser tabs

Usage:
  freerouter [options]

Options:
  -p, --port <port>       HTTP API & Playground port (default: 11480, auto-increments if busy)
      --ws-port <port>    Extension WebSocket bridge port (default: 9450)
      --timeout <ms>      Request timeout in milliseconds (default: 180000)
      --host <host>       Loopback host only: 127.0.0.1 | localhost | ::1 (default: 127.0.0.1)
  -h, --help              Show this help message
`);
    process.exit(0);
  }
  const bridge = new BridgeManager({
    host: config.host,
    port: config.wsPort,
    requestTimeoutMs: config.requestTimeoutMs
  });

  await bridge.start();
  const httpServer = createHttpServer({
    bridge,
    host: config.host,
    port: config.httpPort
  });

  let actualHttpPort = config.httpPort;
  const maxAttempts = config.httpPortExplicit ? 1 : 20;

  for (let i = 0; i < maxAttempts; i++) {
    const candidatePort = config.httpPort + i;
    try {
      await new Promise((resolve, reject) => {
        const onError = (err) => {
          httpServer.removeListener('listening', onListening);
          reject(err);
        };
        const onListening = () => {
          httpServer.removeListener('error', onError);
          resolve();
        };
        httpServer.once('error', onError);
        httpServer.once('listening', onListening);
        httpServer.listen(candidatePort, config.host);
      });
      actualHttpPort = candidatePort;
      break;
    } catch (err) {
      if (err.code === 'EADDRINUSE' && i < maxAttempts - 1) {
        continue;
      }
      throw err;
    }
  }

  console.log('');
  console.log('  FreeRouter is running (local-only mode)');
  console.log(`  • OpenAI API:      http://${config.host}:${actualHttpPort}/v1`);
  console.log(`  • Playground UI:   http://${config.host}:${actualHttpPort}/`);
  console.log(`  • Extension WS:    ws://${config.host}:${bridge.port}`);
  console.log('');
  console.log('  Waiting for browser extension connection...');

  bridge.on('status_change', (status) => {
    const active = status.availableProviders.length > 0
      ? status.availableProviders.join(', ')
      : 'none';
    console.log(
      `[bridge] extensions=${status.extensionClients} | active_tabs=[${active}]`
    );
  });

  const shutdown = async () => {
    console.log('\nShutting down FreeRouter...');
    await bridge.stop();
    await new Promise((resolve) => httpServer.close(resolve));
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});

