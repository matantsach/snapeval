import * as fs from 'node:fs';
import * as path from 'node:path';
import type { PermissionHandler, PreToolUseHandler } from '@github/copilot-sdk';

function resolveDir(dir: string): string {
  try {
    return fs.realpathSync(dir) + path.sep;
  } catch {
    return path.resolve(dir) + path.sep;
  }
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
