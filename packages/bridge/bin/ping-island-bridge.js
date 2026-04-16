#!/usr/bin/env node
'use strict';

const { createServer } = require('../src/server');
const { setup } = require('../src/setup');

const args = process.argv.slice(2);

// Parse --port flag
let port = 19526;
const portIdx = args.indexOf('--port');
if (portIdx >= 0 && args[portIdx + 1]) {
  port = parseInt(args[portIdx + 1], 10);
}
if (process.env.PING_ISLAND_BRIDGE_PORT) {
  port = parseInt(process.env.PING_ISLAND_BRIDGE_PORT, 10) || port;
}

// Parse --no-setup flag
const noSetup = args.includes('--no-setup');

// Parse --setup-only flag
const setupOnly = args.includes('--setup-only');

console.log('');
console.log('  Ping Island Bridge');
console.log('  ==================');
console.log('');

// Run setup (detect CLIs, install hooks)
if (!noSetup) {
  setup(port);
  console.log('');
}

if (setupOnly) {
  console.log('  Setup complete. Exiting.');
  process.exit(0);
}

// Start server
const server = createServer(port);
server.listen(() => {
  console.log('');
  console.log('  Next steps:');
  console.log(`  1. Set up port forwarding in your IDE: remote ${port} -> local ${port}`);
  console.log(`  2. In Ping Island: Settings > Remote > Add Port Forward`);
  console.log(`  3. Enter: ws://localhost:${port}`);
  console.log('');
  console.log('  Press Ctrl+C to stop.');
  console.log('');
});

// Graceful shutdown
process.on('SIGINT', () => {
  console.log('\n[bridge] Shutting down...');
  server.close();
  process.exit(0);
});

process.on('SIGTERM', () => {
  server.close();
  process.exit(0);
});
