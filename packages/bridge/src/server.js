'use strict';

const http = require('http');
const os = require('os');
const { WebSocketServer } = require('ws');

const VERSION = require('../package.json').version;
const MAX_QUEUE = 128;
const DECISION_TIMEOUT_MS = 5 * 60 * 1000; // 5 minutes

/**
 * HTTP + WebSocket server.
 *
 * - HTTP POST /hook: receives hook events from the hook script
 * - WebSocket: persistent connection from local Ping Island app
 */
function createServer(port) {
  /** @type {import('ws').WebSocket | null} */
  let wsClient = null;
  /** @type {string[]} */
  const messageQueue = [];
  /** @type {Map<string, { resolve: Function, timer: NodeJS.Timeout, eventType: string, source: string }>} */
  const pendingRequests = new Map();

  const httpServer = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', version: VERSION }));
      return;
    }

    if (req.method === 'POST' && req.url?.startsWith('/hook')) {
      handleHookRequest(req, res);
      return;
    }

    res.writeHead(404);
    res.end('Not Found');
  });

  const wss = new WebSocketServer({ server: httpServer });

  wss.on('connection', (ws) => {
    // Single client mode — replace previous connection
    if (wsClient && wsClient.readyState === ws.OPEN) {
      wsClient.close(1000, 'replaced');
    }
    wsClient = ws;
    console.log('[ws] Ping Island connected');

    // Send hello
    const hello = JSON.stringify({
      type: 'hello',
      version: VERSION,
      hostname: os.hostname(),
    });
    ws.send(hello);

    // Flush queued messages
    while (messageQueue.length > 0) {
      const msg = messageQueue.shift();
      ws.send(msg);
    }

    ws.on('message', (data) => {
      try {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'decision' && msg.requestID) {
          handleDecision(msg);
        }
      } catch (e) {
        console.error('[ws] Failed to parse message:', e.message);
      }
    });

    ws.on('close', () => {
      if (wsClient === ws) {
        wsClient = null;
        console.log('[ws] Ping Island disconnected');
      }
    });

    ws.on('error', (err) => {
      console.error('[ws] Error:', err.message);
    });
  });

  function handleHookRequest(req, res) {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      let payload;
      try {
        payload = JSON.parse(body);
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid JSON' }));
        return;
      }

      const hookEventMessage = JSON.stringify({
        type: 'hook_event',
        payload,
      });

      // Enqueue for WebSocket delivery
      enqueue(hookEventMessage);

      if (payload.expectsResponse && payload.requestID) {
        // Hold HTTP response open until decision arrives
        // Normalize requestID to lowercase — Swift's JSONEncoder uppercases UUIDs
        const normalizedID = payload.requestID.toLowerCase();
        const timer = setTimeout(() => {
          pendingRequests.delete(normalizedID);
          res.writeHead(408, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Decision timeout' }));
        }, DECISION_TIMEOUT_MS);

        pendingRequests.set(normalizedID, {
          resolve: (decision) => {
            clearTimeout(timer);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(decision));
          },
          timer,
          eventType: payload.event || '',
          source: payload.provider || 'claude',
        });
      } else {
        res.writeHead(204);
        res.end();
      }
    });
  }

  function handleDecision(msg) {
    const key = (msg.requestID || '').toLowerCase();
    const pending = pendingRequests.get(key);
    if (!pending) {
      console.warn(`[ws] Decision for unknown requestID: ${msg.requestID}`);
      return;
    }
    pendingRequests.delete(key);
    pending.resolve({
      decision: msg.decision,
      reason: msg.reason || null,
      updatedInput: msg.updatedInput || null,
    });
  }

  function enqueue(message) {
    if (wsClient && wsClient.readyState === wsClient.OPEN) {
      console.log('[ws] Sending message to Ping Island:', message.substring(0, 120));
      wsClient.send(message);
    } else {
      messageQueue.push(message);
      if (messageQueue.length > MAX_QUEUE) {
        messageQueue.splice(0, messageQueue.length - MAX_QUEUE);
      }
    }
  }

  return {
    listen: (callback) => {
      httpServer.listen(port, '0.0.0.0', () => {
        const addr = httpServer.address();
        console.log(`[bridge] Server listening on port ${addr.port}`);
        console.log(`[bridge] WebSocket: ws://localhost:${addr.port}`);
        console.log(`[bridge] Hook endpoint: http://127.0.0.1:${addr.port}/hook`);
        if (callback) callback(addr);
      });
    },
    close: () => {
      wss.close();
      httpServer.close();
      for (const [id, pending] of pendingRequests) {
        clearTimeout(pending.timer);
        pendingRequests.delete(id);
      }
    },
  };
}

module.exports = { createServer };
