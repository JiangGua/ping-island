'use strict';

/**
 * Format a decision response for the agent CLI's expected stdout format.
 * Port of HookPayloadMapper.stdoutPayload().
 */
function formatDecision(source, decision, eventType, reason, updatedInput) {
  if (!decision) return '{}';

  switch (source) {
    case 'claude':
      return formatClaudeDecision(decision, eventType, reason, updatedInput);
    case 'codex':
      return formatCodexDecision(decision, updatedInput);
    case 'copilot':
      return formatCopilotDecision(decision, reason, updatedInput);
    default:
      return formatClaudeDecision(decision, eventType, reason, updatedInput);
  }
}

function formatClaudeDecision(decision, eventType, reason, updatedInput) {
  switch (decision) {
    case 'allow':
    case 'approve':
    case 'approveForSession':
      return JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PermissionRequest',
          decision: { behavior: 'allow' },
        },
      });

    case 'deny':
    case 'cancel':
      return JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PermissionRequest',
          decision: { behavior: 'deny', message: reason || 'Denied from Island' },
        },
      });

    case 'answer': {
      const payload = updatedInput || {};
      const isQuestion = eventType && (
        eventType.includes('Question') ||
        eventType === 'UserInputRequest' ||
        eventType === 'UserPromptSubmit'
      );

      if (isQuestion) {
        return JSON.stringify({
          hookSpecificOutput: {
            hookEventName: eventType,
            permissionDecision: 'allow',
            updatedInput: payload,
          },
        });
      }

      return JSON.stringify({
        hookSpecificOutput: {
          hookEventName: eventType || 'PreToolUse',
          decision: { behavior: 'allow', updatedInput: payload },
        },
      });
    }

    default:
      return '{}';
  }
}

function formatCodexDecision(decision, updatedInput) {
  switch (decision) {
    case 'allow':
    case 'approve':
      return JSON.stringify({ decision: 'accept' });
    case 'approveForSession':
      return JSON.stringify({ decision: 'acceptForSession' });
    case 'deny':
      return JSON.stringify({ decision: 'decline' });
    case 'cancel':
      return JSON.stringify({ decision: 'cancel' });
    case 'answer':
      return JSON.stringify({ answers: updatedInput || {} });
    default:
      return '{}';
  }
}

function formatCopilotDecision(decision, reason, updatedInput) {
  switch (decision) {
    case 'allow':
    case 'approve':
    case 'approveForSession':
      return JSON.stringify({ permissionDecision: 'allow' });
    case 'deny':
    case 'cancel':
      return JSON.stringify({
        permissionDecision: 'deny',
        permissionDecisionReason: reason || 'Denied from Island',
      });
    case 'answer':
      return JSON.stringify({
        permissionDecision: 'allow',
        modifiedArgs: updatedInput || {},
      });
    default:
      return '{}';
  }
}

module.exports = { formatDecision };
