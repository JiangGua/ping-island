#!/usr/bin/env node
'use strict';

const http = require('http');
const path = require('path');

// Resolve payload-mapper relative to this script's installed location.
// When installed via setup.js, this script is copied to ~/.ping-island/bin/ping-island-hook
// but the source modules live in the npm package. We try both locations.
let buildPayload;
try {
  buildPayload = require(path.join(__dirname, '..', 'src', 'payload-mapper.js')).buildPayload;
} catch {
  // Fallback: when running from npm package directly
  try {
    buildPayload = require('../src/payload-mapper.js').buildPayload;
  } catch {
    // Inline minimal mapper if modules are not found
    buildPayload = null;
  }
}

let formatDecision;
try {
  formatDecision = require(path.join(__dirname, '..', 'src', 'stdout-formatter.js')).formatDecision;
} catch {
  try {
    formatDecision = require('../src/stdout-formatter.js').formatDecision;
  } catch {
    formatDecision = null;
  }
}

const PORT = parseInt(process.env.PING_ISLAND_BRIDGE_PORT, 10) || 19526;
const args = process.argv.slice(2);

// Parse --source flag
let source = 'claude';
const sourceIdx = args.indexOf('--source');
if (sourceIdx >= 0 && args[sourceIdx + 1]) {
  source = args[sourceIdx + 1];
}

// Read stdin
let stdinData = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { stdinData += chunk; });
process.stdin.on('end', () => {
  let stdinJSON = {};
  try {
    if (stdinData.trim()) stdinJSON = JSON.parse(stdinData);
  } catch {
    // Invalid JSON from stdin, proceed with empty payload
  }

  let payload;
  if (buildPayload) {
    payload = buildPayload(source, args, process.env, stdinJSON);
  } else {
    // Minimal fallback: forward raw data
    payload = buildMinimalPayload(source, args, process.env, stdinJSON);
  }

  postToServer(payload);
});

// If stdin is a TTY (no pipe), end immediately
if (process.stdin.isTTY) {
  process.stdin.emit('end');
}

function buildMinimalPayload(src, hookArgs, env, stdin) {
  const crypto = require('crypto');
  const eventType = stdin.hook_event_name || stdin.event || stdin.type || 'UnknownEvent';
  const sessionID = stdin.session_id || stdin.sessionId || env.CLAUDE_SESSION_ID || env.SESSION_ID || 'unknown';

  return {
    requestID: crypto.randomUUID(),
    sessionID,
    cwd: stdin.cwd || env.PWD || '',
    event: eventType,
    status: eventType === 'PermissionRequest' ? 'waiting_for_approval' : 'processing',
    provider: src,
    pid: parseInt(env.PPID, 10) || null,
    tty: env.TTY || null,
    tool: stdin.tool_name || null,
    toolInput: stdin.tool_input || null,
    toolUseID: stdin.tool_use_id || null,
    notificationType: stdin.notification_type || null,
    message: stdin.message || null,
    expectsResponse: eventType === 'PermissionRequest',
    clientInfo: {
      kind: src === 'codex' ? 'codexCLI' : 'claudeCode',
      profileID: null, name: null, bundleIdentifier: null,
      launchURL: null, origin: null, originator: null,
      threadSource: null, transport: null, remoteHost: null,
      sessionFilePath: null, terminalBundleIdentifier: null,
      terminalProgram: env.TERM_PROGRAM || null,
      terminalSessionIdentifier: null, iTermSessionIdentifier: null,
      tmuxSessionIdentifier: null, tmuxPaneIdentifier: null,
      processName: null,
    },
  };
}

function postToServer(payload) {
  const body = JSON.stringify(payload);

  const req = http.request(
    {
      hostname: '127.0.0.1',
      port: PORT,
      path: '/hook',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
      },
      timeout: 5 * 60 * 1000, // 5 min (matching PermissionRequest timeout)
    },
    (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        if (res.statusCode === 204 || !data.trim()) {
          // No response needed (non-blocking events)
          process.exit(0);
          return;
        }

        // Parse decision and format for the agent CLI
        try {
          const decision = JSON.parse(data);
          if (decision.decision && formatDecision) {
            const stdout = formatDecision(
              source,
              decision.decision,
              payload.event,
              decision.reason,
              decision.updatedInput
            );
            process.stdout.write(stdout);
          } else if (decision.decision) {
            // Fallback: write raw decision
            process.stdout.write(data);
          }
        } catch {
          // Not JSON, ignore
        }
        process.exit(0);
      });
    }
  );

  req.on('error', (err) => {
    // Server not running — silently exit (don't block the agent CLI)
    process.exit(0);
  });

  req.on('timeout', () => {
    req.destroy();
    process.exit(0);
  });

  req.write(body);
  req.end();
}
