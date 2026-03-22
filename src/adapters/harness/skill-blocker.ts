import * as fs from 'node:fs';
import * as path from 'node:path';
import type { PermissionHandler } from '@github/copilot-sdk';

// PreToolUseHandler is not re-exported from @github/copilot-sdk's public API,
// so we define the minimal type inline matching the SDK's internal definition.
type PreToolUseHookInput = { toolName: string; toolArgs: unknown; timestamp: number; cwd: string };
type PreToolUseHookOutput = { permissionDecision?: 'allow' | 'deny' | 'ask'; permissionDecisionReason?: string };
type PreToolUseHandler = (input: PreToolUseHookInput, invocation: { sessionId: string }) => PreToolUseHookOutput | void;

function resolveDir(dir: string): string {
  try {
    return fs.realpathSync(dir) + path.sep;
  } catch {
    return path.resolve(dir) + path.sep;
  }
}

export function createSkillBlockingHook(
  blockedDir: string,
): PreToolUseHandler {
  const resolved = resolveDir(blockedDir);
  const raw = path.resolve(blockedDir) + path.sep;

  return (input) => {
    const argsStr = typeof input.toolArgs === 'string'
      ? input.toolArgs
      : JSON.stringify(input.toolArgs ?? '');

    if (argsStr.includes(resolved) || argsStr.includes(raw)) {
      return {
        permissionDecision: 'deny' as const,
        permissionDecisionReason: `Blocked: tool "${input.toolName}" references blocked skill directory`,
      };
    }
    return {};
  };
}

export function createSkillBlockingPermissionHandler(
  blockedDir: string,
): PermissionHandler {
  const resolved = resolveDir(blockedDir);

  return (request) => {
    if (request.kind === 'read') {
      const readPath = (request as { path?: unknown }).path;
      if (typeof readPath === 'string') {
        try {
          const resolvedPath = fs.realpathSync(readPath);
          if (resolvedPath === resolved.slice(0, -1) || resolvedPath.startsWith(resolved)) {
            return { kind: 'denied-by-rules', rules: [{ reason: 'skill-access-blocked' }] };
          }
        } catch {
          // Path doesn't exist — can't be the skill dir
        }
      }
    }
    return { kind: 'approved' };
  };
}
