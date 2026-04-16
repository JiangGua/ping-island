'use strict';

/**
 * Hook profiles for supported agent CLIs.
 * Mirrors the remoteManagedHookProfiles from the Swift codebase.
 */

const PROFILES = [
  {
    id: 'claude-hooks',
    configPath: '.claude/settings.json',
    installKind: 'jsonHooks',
    source: 'claude',
    extraArgs: [],
    events: [
      { name: 'UserPromptSubmit', matcher: null },
      { name: 'PreToolUse', matcher: '*' },
      { name: 'PostToolUse', matcher: '*' },
      { name: 'Notification', matcher: '*' },
      { name: 'Stop', matcher: null },
      { name: 'PreCompact', matcher: 'auto' },
      { name: 'PreCompact', matcher: 'manual' },
      { name: 'PermissionRequest', matcher: '*', timeout: 86400 },
      { name: 'SessionStart', matcher: null },
      { name: 'SessionEnd', matcher: null },
    ],
  },
  {
    id: 'codex-hooks',
    configPath: '.codex/hooks.json',
    installKind: 'jsonHooks',
    source: 'codex',
    extraArgs: [],
    events: [
      { name: 'UserPromptSubmit', matcher: null },
      { name: 'PreToolUse', matcher: '*' },
      { name: 'PostToolUse', matcher: '*' },
      { name: 'Notification', matcher: '*' },
      { name: 'Stop', matcher: null },
      { name: 'PermissionRequest', matcher: '*', timeout: 86400 },
      { name: 'SessionStart', matcher: null },
      { name: 'SessionEnd', matcher: null },
    ],
  },
  {
    id: 'qwen-code-hooks',
    configPath: '.qwen/settings.json',
    installKind: 'jsonHooks',
    source: 'claude',
    extraArgs: ['--client-kind', 'qwen-code', '--client-name', 'Qwen Code'],
    events: [
      { name: 'UserPromptSubmit', matcher: null },
      { name: 'PreToolUse', matcher: '*' },
      { name: 'PostToolUse', matcher: '*' },
      { name: 'Notification', matcher: '*' },
      { name: 'Stop', matcher: null },
      { name: 'PreCompact', matcher: 'auto' },
      { name: 'PreCompact', matcher: 'manual' },
      { name: 'PermissionRequest', matcher: '*', timeout: 86400 },
    ],
  },
  {
    id: 'qoder-hooks',
    configPath: '.qoder/settings.json',
    installKind: 'jsonHooks',
    source: 'claude',
    extraArgs: ['--client-kind', 'qoder'],
    events: [
      { name: 'UserPromptSubmit', matcher: null },
      { name: 'PreToolUse', matcher: '*' },
      { name: 'PostToolUse', matcher: '*' },
      { name: 'Notification', matcher: '*' },
      { name: 'Stop', matcher: null },
      { name: 'PreCompact', matcher: 'auto' },
      { name: 'PreCompact', matcher: 'manual' },
      { name: 'PermissionRequest', matcher: '*', timeout: 86400 },
    ],
  },
  {
    id: 'qoderwork-hooks',
    configPath: '.qoderwork/settings.json',
    installKind: 'jsonHooks',
    source: 'claude',
    extraArgs: ['--client-kind', 'qoderwork'],
    events: [
      { name: 'UserPromptSubmit', matcher: null },
      { name: 'PreToolUse', matcher: '*' },
      { name: 'PostToolUse', matcher: '*' },
      { name: 'Notification', matcher: '*' },
      { name: 'Stop', matcher: null },
      { name: 'PreCompact', matcher: 'auto' },
      { name: 'PreCompact', matcher: 'manual' },
      { name: 'PermissionRequest', matcher: '*', timeout: 86400 },
    ],
  },
];

module.exports = { PROFILES };
