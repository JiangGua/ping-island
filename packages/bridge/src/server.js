'use strict';

const http = require('http');
const os = require('os');
const { WebSocketServer } = require('ws');
const { PROFILES } = require('./profiles');

const VERSION = require('../package.json').version;
const MAX_QUEUE = 128;
const DECISION_TIMEOUT_MS = 5 * 60 * 1000; // 5 minutes

/**
 * HTTP + WebSocket server.
 *
 * - HTTP GET /: status page (HTML)
 * - HTTP GET /status: status info (JSON)
 * - HTTP GET /health: health check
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
  const startedAt = Date.now();

  function getStatus() {
    const uptimeMs = Date.now() - startedAt;
    const uptimeSec = Math.floor(uptimeMs / 1000);
    const hours = Math.floor(uptimeSec / 3600);
    const minutes = Math.floor((uptimeSec % 3600) / 60);
    const seconds = uptimeSec % 60;
    const uptimeStr = hours > 0
      ? `${hours}h ${minutes}m ${seconds}s`
      : minutes > 0
        ? `${minutes}m ${seconds}s`
        : `${seconds}s`;

    return {
      version: VERSION,
      hostname: os.hostname(),
      port,
      uptime: uptimeStr,
      uptimeMs,
      wsConnected: !!(wsClient && wsClient.readyState === wsClient.OPEN),
      queuedMessages: messageQueue.length,
      pendingDecisions: pendingRequests.size,
    };
  }

  const httpServer = http.createServer((req, res) => {
    if (req.method === 'GET' && (req.url === '/' || req.url === '/index.html')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(buildStatusPage(getStatus(), port));
      return;
    }

    if (req.method === 'GET' && req.url === '/status') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(getStatus()));
      return;
    }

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

function buildStatusPage(status, port) {
  const profiles = PROFILES.map((p) => {
    const events = [...new Set(p.events.map((e) => e.name))];
    return { id: p.id, configPath: `~/${p.configPath}`, events };
  });

  const wsIndicator = status.wsConnected
    ? '<span class="dot green"></span> Connected'
    : '<span class="dot red"></span> Disconnected';

  const profileRows = profiles.map((p) =>
    `<tr>
      <td><code>${p.id}</code></td>
      <td><code>${p.configPath}</code></td>
      <td>${p.events.length} events</td>
    </tr>`
  ).join('\n');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Ping Island Bridge</title>
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, sans-serif;
    background: #0d1117; color: #c9d1d9;
    padding: 2rem; max-width: 720px; margin: 0 auto;
    line-height: 1.6;
  }
  h1 { color: #58a6ff; font-size: 1.5rem; margin-bottom: 0.25rem; }
  .subtitle { color: #8b949e; font-size: 0.85rem; margin-bottom: 2rem; }
  h2 { color: #c9d1d9; font-size: 1.1rem; margin: 1.5rem 0 0.75rem; border-bottom: 1px solid #21262d; padding-bottom: 0.4rem; }
  .card { background: #161b22; border: 1px solid #30363d; border-radius: 6px; padding: 1rem 1.25rem; margin-bottom: 1rem; }
  .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 0.75rem; }
  .stat-label { color: #8b949e; font-size: 0.8rem; text-transform: uppercase; letter-spacing: 0.04em; }
  .stat-value { font-size: 1rem; font-weight: 500; margin-top: 0.15rem; }
  .dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 6px; position: relative; top: -1px; }
  .green { background: #3fb950; box-shadow: 0 0 6px #3fb95066; }
  .red { background: #f85149; box-shadow: 0 0 6px #f8514966; }
  table { width: 100%; border-collapse: collapse; font-size: 0.85rem; }
  th { text-align: left; color: #8b949e; font-weight: 500; padding: 0.4rem 0.6rem; border-bottom: 1px solid #30363d; }
  td { padding: 0.4rem 0.6rem; border-bottom: 1px solid #21262d; }
  code { background: #1c2128; padding: 0.15em 0.4em; border-radius: 3px; font-size: 0.85em; }
  pre { background: #1c2128; border: 1px solid #30363d; border-radius: 6px; padding: 1rem; overflow-x: auto; font-size: 0.82rem; line-height: 1.5; }
  .step { margin-bottom: 1rem; }
  .step-num { display: inline-block; background: #58a6ff; color: #0d1117; width: 22px; height: 22px; border-radius: 50%; text-align: center; font-size: 0.75rem; font-weight: 700; line-height: 22px; margin-right: 0.5rem; }
  a { color: #58a6ff; text-decoration: none; }
  a:hover { text-decoration: underline; }
  .footer { margin-top: 2rem; color: #484f58; font-size: 0.75rem; text-align: center; }
</style>
</head>
<body>
  <h1>Ping Island Bridge</h1>
  <div class="subtitle">v${status.version} &middot; ${status.hostname} &middot; uptime ${status.uptime}</div>

  <h2>Status</h2>
  <div class="card grid">
    <div>
      <div class="stat-label">Bridge Server</div>
      <div class="stat-value"><span class="dot green"></span> Running on :${port}</div>
    </div>
    <div>
      <div class="stat-label">Ping Island App</div>
      <div class="stat-value">${wsIndicator}</div>
    </div>
    <div>
      <div class="stat-label">Queued Messages</div>
      <div class="stat-value">${status.queuedMessages}</div>
    </div>
    <div>
      <div class="stat-label">Pending Decisions</div>
      <div class="stat-value">${status.pendingDecisions}</div>
    </div>
  </div>

  <h2>API Endpoints</h2>
  <div class="card">
    <table>
      <tr><td><code>GET /</code></td><td>This status page</td></tr>
      <tr><td><code>GET /health</code></td><td>Health check (JSON)</td></tr>
      <tr><td><code>GET /status</code></td><td>Status info (JSON)</td></tr>
      <tr><td><code>POST /hook</code></td><td>Hook event receiver</td></tr>
      <tr><td><code>WebSocket /</code></td><td>Ping Island app connection</td></tr>
    </table>
  </div>

  <h2>Supported Agent CLIs</h2>
  <div class="card">
    <table>
      <tr><th>Profile</th><th>Config Path</th><th>Events</th></tr>
      ${profileRows}
    </table>
  </div>

  <h2>Setup</h2>
  <div class="card">
    <div class="step">
      <span class="step-num">1</span> <strong>Configure agent hooks</strong>
      <pre>npx @ping-island/bridge --setup-only${port !== 19526 ? ' --port ' + port : ''}</pre>
      <div style="color:#8b949e; font-size:0.8rem; margin-top:0.4rem;">
        Auto-detects installed agent CLIs (Claude Code, Codex, Qwen Code &hellip;), installs a hook script to
        <code>~/.ping-island/bin/</code>, and writes hook entries into each CLI&rsquo;s settings JSON so that
        every agent event is forwarded to <code>http://127.0.0.1:${port}/hook</code>.<br>
        Running the bridge without <code>--setup-only</code> does the same setup <em>and</em> starts the server.
      </div>
    </div>
    <div class="step">
      <span class="step-num">2</span> <strong>Port-forward this port to your Mac</strong>
      <div style="color:#8b949e; font-size:0.8rem; margin-top:0.4rem;">
        In your IDE (VS Code / Cursor / Windsurf &hellip;): forward remote <code>${port}</code> &rarr; local <code>${port}</code>.
      </div>
    </div>
    <div class="step">
      <span class="step-num">3</span> <strong>Connect Ping Island</strong>
      <div style="color:#8b949e; font-size:0.8rem; margin-top:0.4rem;">
        Ping Island app &gt; Settings &gt; Remote &gt; Add Port Forward &gt; <code>ws://localhost:${port}</code>
      </div>
    </div>
  </div>

  <h2>How It Works</h2>
  <div class="card">
    <pre style="background:none; border:none; padding:0; color:#8b949e;">Agent CLI  &xrarr;  hook script  &xrarr;  HTTP POST /hook  &xrarr;  Bridge  &xrarr;  WebSocket  &xrarr;  Ping Island app
                (stdin/stdout)     (127.0.0.1:${port})                          (port-forward)</pre>
    <div style="color:#8b949e; font-size:0.8rem; margin-top:0.75rem;">
      The hook script reads agent event JSON from <code>stdin</code>, enriches it with session/tool metadata,
      and POSTs to this bridge. For blocking events (<code>PermissionRequest</code>), the bridge holds the
      HTTP connection open until a decision arrives from the Ping Island app, then pipes it back via <code>stdout</code>.
    </div>
  </div>

  <h2>Minimal / Manual Hook</h2>
  <div class="card">
    <p style="margin-bottom:0.5rem; font-size:0.85rem;">
      If auto-setup didn&rsquo;t detect your CLI, you can forward hook events with a one-liner <code>curl</code>:
    </p>
    <pre>curl -sS -X POST http://127.0.0.1:${port}/hook -H Content-Type:application/json -d @-</pre>
    <div style="color:#8b949e; font-size:0.8rem; margin-top:0.6rem; margin-bottom:0.75rem;">
      Add it as a <code>command</code> hook in your agent&rsquo;s settings. Example (<code>~/.claude/settings.json</code>):
    </div>
    <pre>{
  "hooks": {
    "PreToolUse": [{ "matcher": "*", "hooks": [
      { "type": "command", "command": "curl -sS -X POST http://127.0.0.1:${port}/hook -H Content-Type:application/json -d @-" }
    ]}],
    "PostToolUse": [{ "matcher": "*", "hooks": [
      { "type": "command", "command": "curl -sS -X POST http://127.0.0.1:${port}/hook -H Content-Type:application/json -d @-" }
    ]}],
    "Notification": [{ "matcher": "*", "hooks": [
      { "type": "command", "command": "curl -sS -X POST http://127.0.0.1:${port}/hook -H Content-Type:application/json -d @-" }
    ]}]
  }
}</pre>
    <div style="color:#8b949e; font-size:0.8rem; margin-top:0.5rem;">
      This forwards raw stdin only &mdash; no payload enrichment or bidirectional decisions.
      For full functionality, prefer <code>npx @ping-island/bridge --setup-only</code>.
    </div>
  </div>

  <div class="footer">
    <a href="https://github.com/JiangGua/ping-island">Ping Island</a> &middot; Apache 2.0
  </div>
</body>
</html>`;
}

module.exports = { createServer };
