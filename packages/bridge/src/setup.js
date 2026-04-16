'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { PROFILES } = require('./profiles');

const HOME = os.homedir();
const INSTALL_ROOT = path.join(HOME, '.ping-island');
const BIN_DIR = path.join(INSTALL_ROOT, 'bin');

/**
 * Detect installed CLIs and configure their hooks to use the bridge hook script.
 */
function setup(port) {
  console.log('[setup] Configuring hooks for detected agent CLIs...');

  // Ensure bin directory exists
  fs.mkdirSync(BIN_DIR, { recursive: true });

  // Install hook script
  const hookScriptSrc = path.join(__dirname, '..', 'bin', 'ping-island-hook.js');
  const hookScriptDst = path.join(BIN_DIR, 'ping-island-hook');
  fs.copyFileSync(hookScriptSrc, hookScriptDst);
  fs.chmodSync(hookScriptDst, 0o755);
  console.log(`[setup] Installed hook script: ${hookScriptDst}`);

  let installed = 0;
  for (const profile of PROFILES) {
    if (profile.installKind !== 'jsonHooks') continue;

    const configDir = path.dirname(path.join(HOME, profile.configPath));
    if (!fs.existsSync(configDir)) continue;

    try {
      installJsonHooksProfile(profile, port);
      installed++;
      console.log(`[setup] Configured: ${profile.id}`);
    } catch (e) {
      console.warn(`[setup] Failed to configure ${profile.id}: ${e.message}`);
    }
  }

  if (installed === 0) {
    console.log('[setup] No supported agent CLIs detected. You can configure hooks manually.');
  } else {
    console.log(`[setup] Done. Configured ${installed} CLI(s).`);
  }
}

function installJsonHooksProfile(profile, port) {
  const configPath = path.join(HOME, profile.configPath);
  let config = {};

  if (fs.existsSync(configPath)) {
    const content = fs.readFileSync(configPath, 'utf8');
    try {
      config = JSON.parse(stripJsonComments(content));
    } catch {
      config = {};
    }
  }

  if (!config.hooks) config.hooks = {};

  const hookCommand = buildHookCommand(profile, port);

  for (const event of profile.events) {
    const eventName = event.name;
    if (!config.hooks[eventName]) config.hooks[eventName] = [];

    const existing = config.hooks[eventName];

    // Remove any existing ping-island entries
    const filtered = existing.filter(
      (entry) => !isPingIslandEntry(entry)
    );

    // Add our hook entry
    const hookObj = { type: 'command', command: hookCommand };
    if (event.timeout) hookObj.timeout = event.timeout;

    const entry = event.matcher
      ? { matcher: event.matcher, hooks: [hookObj] }
      : { hooks: [hookObj] };

    filtered.push(entry);
    config.hooks[eventName] = filtered;
  }

  // Ensure directory exists
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n', 'utf8');
}

function buildHookCommand(profile, port) {
  const hookPath = path.join(BIN_DIR, 'ping-island-hook');
  const args = [`--source`, profile.source];
  if (profile.extraArgs) args.push(...profile.extraArgs);

  const envPrefix = port !== 19526 ? `PING_ISLAND_BRIDGE_PORT=${port} ` : '';
  return `${envPrefix}${hookPath} ${args.join(' ')}`;
}

function isPingIslandEntry(entry) {
  const hooks = entry.hooks || [entry];
  return hooks.some((h) => {
    const cmd = h.command || '';
    return cmd.includes('ping-island-hook') || cmd.includes('ping-island-bridge');
  });
}

/**
 * Strip single-line // comments and trailing commas from JSONC content.
 * (Needed for settings files that use JSONC format.)
 */
function stripJsonComments(text) {
  // Remove single-line comments (not inside strings)
  let result = '';
  let inString = false;
  let escape = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (escape) {
      result += ch;
      escape = false;
      continue;
    }

    if (ch === '\\' && inString) {
      result += ch;
      escape = true;
      continue;
    }

    if (ch === '"') {
      inString = !inString;
      result += ch;
      continue;
    }

    if (!inString && ch === '/' && text[i + 1] === '/') {
      // Skip until end of line
      while (i < text.length && text[i] !== '\n') i++;
      result += '\n';
      continue;
    }

    result += ch;
  }

  // Remove trailing commas before } or ]
  return result.replace(/,\s*([}\]])/g, '$1');
}

module.exports = { setup };
