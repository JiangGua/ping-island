'use strict';

const { randomUUID } = require('crypto');
const os = require('os');

/**
 * Build a RemoteHookEventPayload from raw hook input.
 * Port of HookPayloadMapper.makeEnvelope() + RemoteBridgeMessageBuilder.payload(from:).
 */
function buildPayload(source, args, env, stdinJSON) {
  const payload = stdinJSON || {};
  const eventType = detectEventType(args, payload);
  const sessionID = detectSessionID(payload, env, source);
  const cwd = detectCWD(payload, env);
  const status = mapStatus(eventType, payload);
  const toolName = normalizeToolName(payload.tool_name || detectTitle(payload));
  const toolInput = payload.tool_input || null;
  const toolUseID = payload.tool_use_id || null;
  const notificationType = payload.notification_type || null;
  const rawMessage = payload.message || payload.last_assistant_message || null;
  const message = rawMessage && typeof rawMessage !== 'string' ? JSON.stringify(rawMessage) : rawMessage;
  const expectsResponse = detectExpectsResponse(eventType, payload, args);
  const clientInfo = buildClientInfo(source, args, env, payload);

  return {
    requestID: randomUUID(),
    sessionID,
    cwd: cwd || '',
    event: eventType,
    status,
    provider: source,
    pid: parseInt(env.PPID, 10) || null,
    tty: env.TTY || null,
    tool: toolName || null,
    toolInput,
    toolUseID,
    notificationType,
    message,
    expectsResponse,
    clientInfo,
  };
}

function detectEventType(args, payload) {
  if (payload.hook_event_name) return payload.hook_event_name;
  if (payload.event) return payload.event;
  if (payload.type) return payload.type;

  const eventIdx = args.indexOf('--event');
  if (eventIdx >= 0 && args[eventIdx + 1]) return args[eventIdx + 1];

  if (payload.questions) return 'UserInputRequest';
  if (payload.tool_input || payload.tool_name) return 'PreToolUse';

  return 'UnknownEvent';
}

function detectSessionID(payload, env, source) {
  const candidates = [
    payload.session_id,
    payload.sessionId,
    payload.thread_id,
    payload.threadId,
    env.CLAUDE_SESSION_ID,
    env.CODEX_THREAD_ID,
    env.SESSION_ID,
  ];
  for (const c of candidates) {
    if (c && typeof c === 'string' && c.length > 0) return c;
  }
  return `${source}:${detectCWD(payload, env) || 'unknown'}`;
}

function detectCWD(payload, env) {
  return payload.cwd || payload.workspace || env.PWD || null;
}

function mapStatus(eventType, payload) {
  // Check explicit status in payload
  if (payload.status && typeof payload.status === 'string') {
    const s = payload.status.toLowerCase();
    if (s.includes('approval')) return 'waiting_for_approval';
    if (s.includes('input') || s.includes('question')) return 'waiting_for_input';
    if (s.includes('tool')) return 'running_tool';
    if (s.includes('think')) return 'processing';
    if (s.includes('compact')) return 'compacting';
    if (s.includes('done') || s.includes('idle')) return 'ended';
    if (s.includes('error') || s.includes('fail')) return 'processing';
    return 'processing';
  }

  // Map from event type (mirrors RemoteBridgeMessageBuilder.mapStatus)
  const lower = eventType.toLowerCase();
  if (lower.includes('permission') || lower.includes('approval')) return 'waiting_for_approval';
  if (lower.includes('question') || lower.includes('userinput')) return 'waiting_for_input';

  switch (eventType) {
    case 'SessionEnd': return 'ended';
    case 'SessionStart':
    case 'Stop':
    case 'SubagentStop': return 'waiting_for_input';
    case 'UserPromptSubmit':
    case 'PostToolUse': return 'processing';
    case 'PreToolUse': return 'running_tool';
    case 'PreCompact': return 'compacting';
    case 'Notification': return 'notification';
    default: return 'processing';
  }
}

function normalizeToolName(name) {
  if (!name) return null;
  const lower = name.toLowerCase().replace(/[-_]/g, '');
  if (lower === 'askuserquestion' || lower === 'askfollowupquestion') return 'AskUserQuestion';
  return name;
}

function detectTitle(payload) {
  return payload.title || payload.session_title || payload.tool_name || payload.hook_event_name || payload.event || null;
}

function detectExpectsResponse(eventType, payload, args) {
  // PermissionRequest events always expect a response
  if (eventType === 'PermissionRequest') return true;

  // Check for question payloads that need answers
  if (payload.questions && Array.isArray(payload.questions) && payload.questions.length > 0) {
    // PreToolUse with AskUserQuestion expects a response
    if (eventType === 'PreToolUse') {
      const toolName = (payload.tool_name || '').toLowerCase().replace(/[-_]/g, '');
      if (toolName === 'askuserquestion' || toolName === 'askfollowupquestion') return true;
    }
    return false;
  }

  return false;
}

function buildClientInfo(source, args, env, payload) {
  let clientKind = 'claudeCode';
  const profileID = extractArg(args, '--client-kind') || null;
  const clientName = extractArg(args, '--client-name') || null;

  if (source === 'codex') {
    clientKind = env.TTY || env.TERM_PROGRAM ? 'codexCLI' : 'codexApp';
  } else if (source === 'copilot') {
    clientKind = 'custom';
  }

  const ideContext = detectIDEContext(env);

  return {
    kind: clientKind,
    profileID,
    name: clientName || null,
    bundleIdentifier: env.__CFBundleIdentifier || null,
    launchURL: null,
    origin: null,
    originator: ideContext.name || null,
    threadSource: payload.session_start_source || null,
    transport: detectTransport(env),
    remoteHost: detectRemoteHost(env),
    sessionFilePath: payload.session_file_path || payload.transcript_path || null,
    terminalBundleIdentifier: ideContext.bundleID || env.__CFBundleIdentifier || null,
    terminalProgram: env.TERM_PROGRAM || null,
    terminalSessionIdentifier: env.TERM_SESSION_ID || null,
    iTermSessionIdentifier: env.ITERM_SESSION_ID || null,
    tmuxSessionIdentifier: env.TMUX || null,
    tmuxPaneIdentifier: env.TMUX_PANE || null,
    processName: null,
  };
}

function detectIDEContext(env) {
  const hints = [
    env.TERM_PROGRAM,
    env.__CFBundleIdentifier,
    env.VSCODE_GIT_IPC_HANDLE,
    env.CURSOR_TRACE_ID,
  ].filter(Boolean).join(' ').toLowerCase();

  if (hints.includes('qoderwork') || env.QODERWORK_TRACE_ID) return { name: 'QoderWork', bundleID: 'com.qoder.work' };
  if (hints.includes('qoder') || env.QODER_TRACE_ID) return { name: 'Qoder', bundleID: 'com.qoder.ide' };
  if (hints.includes('cursor') || env.CURSOR_AGENT) return { name: 'Cursor', bundleID: 'com.todesktop.230313mzl4w4u92' };
  if (hints.includes('trae') || env.TRAE_AGENT) return { name: 'Trae', bundleID: 'com.trae.app' };
  if (hints.includes('codebuddy') || env.CODEBUDDY_AGENT) return { name: 'CodeBuddy', bundleID: 'com.tencent.codebuddy' };
  if (env.TERM_PROGRAM === 'vscode' || env.VSCODE_GIT_IPC_HANDLE) return { name: 'VS Code', bundleID: 'com.microsoft.VSCode' };

  return { name: null, bundleID: null };
}

function detectTransport(env) {
  const authority = env.VSCODE_CLI_REMOTE_AUTHORITY || env.VSCODE_REMOTE_AUTHORITY;
  if (authority && authority.includes('ssh-remote+')) return 'ssh-remote';
  if (env.SSH_CONNECTION || env.SSH_CLIENT) return 'ssh';
  return null;
}

function detectRemoteHost(env) {
  const authority = env.VSCODE_CLI_REMOTE_AUTHORITY || env.VSCODE_REMOTE_AUTHORITY;
  if (authority && authority.includes('ssh-remote+')) {
    return authority.split('ssh-remote+').pop() || null;
  }
  if (env.SSH_CONNECTION || env.SSH_CLIENT) {
    return env.HOSTNAME || env.HOST || os.hostname() || null;
  }
  return null;
}

function extractArg(args, flag) {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : null;
}

module.exports = { buildPayload };
