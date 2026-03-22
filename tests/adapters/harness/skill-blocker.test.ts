import { describe, it, expect, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createSkillBlockingPermissionHandler } from '../../../src/adapters/harness/skill-blocker.js';

// Mock realpathSync to return the input path (no symlinks in test env)
vi.mock('node:fs', async () => {
  const actual = await vi.importActual<typeof import('node:fs')>('node:fs');
  return {
    ...actual,
    realpathSync: vi.fn((p: string) => p),
  };
});

describe('createSkillBlockingPermissionHandler', () => {
  const blockedDir = '/projects/my-skill';
  const handler = createSkillBlockingPermissionHandler(blockedDir);

  it('denies read requests targeting the blocked directory', () => {
    const result = handler(
      { kind: 'read', path: '/projects/my-skill/SKILL.md' },
      { sessionId: 'test' },
    );
    expect(result).toEqual({
      kind: 'denied-by-rules',
      rules: [{ reason: 'skill-access-blocked' }],
    });
  });

  it('denies read requests targeting child paths', () => {
    const result = handler(
      { kind: 'read', path: '/projects/my-skill/sub/file.txt' },
      { sessionId: 'test' },
    );
    expect(result).toEqual({
      kind: 'denied-by-rules',
      rules: [{ reason: 'skill-access-blocked' }],
    });
  });

  it('allows read requests for sibling directories', () => {
    const result = handler(
      { kind: 'read', path: '/projects/my-skill-backup/SKILL.md' },
      { sessionId: 'test' },
    );
    expect(result).toEqual({ kind: 'approved' });
  });

  it('allows non-read permission kinds', () => {
    const result = handler(
      { kind: 'shell', fullCommandText: 'ls /projects/my-skill' },
      { sessionId: 'test' },
    );
    expect(result).toEqual({ kind: 'approved' });
  });

  it('allows read requests for unrelated paths', () => {
    const result = handler(
      { kind: 'read', path: '/tmp/workspace/output.txt' },
      { sessionId: 'test' },
    );
    expect(result).toEqual({ kind: 'approved' });
  });

  it('handles missing path gracefully', () => {
    const result = handler(
      { kind: 'read' },
      { sessionId: 'test' },
    );
    expect(result).toEqual({ kind: 'approved' });
  });

  it('handles non-string path gracefully', () => {
    const result = handler(
      { kind: 'read', path: 123 },
      { sessionId: 'test' },
    );
    expect(result).toEqual({ kind: 'approved' });
  });

  it('approves non-existent path under skill dir (known limitation)', () => {
    vi.mocked(fs.realpathSync).mockImplementationOnce(() => {
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    });
    const result = handler(
      { kind: 'read', path: '/projects/my-skill/phantom.txt' },
      { sessionId: 'test' },
    );
    expect(result).toEqual({ kind: 'approved' });
  });

  it('resolves symlinks via realpathSync', () => {
    vi.mocked(fs.realpathSync)
      .mockReturnValueOnce('/private/tmp/my-skill')
      .mockReturnValueOnce('/private/tmp/my-skill/SKILL.md');

    const symlinkHandler = createSkillBlockingPermissionHandler('/tmp/my-skill');
    const result = symlinkHandler(
      { kind: 'read', path: '/tmp/my-skill/SKILL.md' },
      { sessionId: 'test' },
    );
    expect(result).toEqual({
      kind: 'denied-by-rules',
      rules: [{ reason: 'skill-access-blocked' }],
    });
  });
});
