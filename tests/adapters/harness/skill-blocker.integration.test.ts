import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import {
  createSkillBlockingPermissionHandler,
  createSkillBlockingHook,
} from '../../../src/adapters/harness/skill-blocker.js';

/**
 * Integration tests for skill-blocker — no mocks.
 * Creates real directories and files on disk, exercises both
 * blocking layers against real filesystem paths.
 */
describe('skill-blocker (integration, no mocks)', () => {
  let tmpDir: string;

  afterEach(() => {
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function setup() {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-blocker-'));
    const skillDir = path.join(tmpDir, 'my-skill');
    const siblingDir = path.join(tmpDir, 'my-skill-backup');
    const unrelatedDir = path.join(tmpDir, 'workspace');

    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '# My Skill\nCANARY_STRING_XYZ');
    fs.mkdirSync(path.join(skillDir, 'sub'), { recursive: true });
    fs.writeFileSync(path.join(skillDir, 'sub', 'helper.ts'), 'export const x = 1;');

    fs.mkdirSync(siblingDir, { recursive: true });
    fs.writeFileSync(path.join(siblingDir, 'SKILL.md'), '# Backup Skill');

    fs.mkdirSync(unrelatedDir, { recursive: true });
    fs.writeFileSync(path.join(unrelatedDir, 'output.txt'), 'some output');

    return { skillDir, siblingDir, unrelatedDir };
  }

  describe('permission handler with real paths', () => {
    it('blocks read to SKILL.md inside the skill directory', () => {
      const { skillDir } = setup();
      const handler = createSkillBlockingPermissionHandler(skillDir);

      const result = handler(
        { kind: 'read', path: path.join(skillDir, 'SKILL.md') },
        { sessionId: 'test' },
      );
      expect(result).toEqual({
        kind: 'denied-by-rules',
        rules: [{ reason: 'skill-access-blocked' }],
      });
    });

    it('blocks read to nested files inside the skill directory', () => {
      const { skillDir } = setup();
      const handler = createSkillBlockingPermissionHandler(skillDir);

      const result = handler(
        { kind: 'read', path: path.join(skillDir, 'sub', 'helper.ts') },
        { sessionId: 'test' },
      );
      expect(result).toEqual({
        kind: 'denied-by-rules',
        rules: [{ reason: 'skill-access-blocked' }],
      });
    });

    it('blocks read to the skill directory itself', () => {
      const { skillDir } = setup();
      const handler = createSkillBlockingPermissionHandler(skillDir);

      const result = handler(
        { kind: 'read', path: skillDir },
        { sessionId: 'test' },
      );
      expect(result).toEqual({
        kind: 'denied-by-rules',
        rules: [{ reason: 'skill-access-blocked' }],
      });
    });

    it('allows read to sibling directory with similar name', () => {
      const { skillDir, siblingDir } = setup();
      const handler = createSkillBlockingPermissionHandler(skillDir);

      const result = handler(
        { kind: 'read', path: path.join(siblingDir, 'SKILL.md') },
        { sessionId: 'test' },
      );
      expect(result).toEqual({ kind: 'approved' });
    });

    it('allows read to unrelated directory', () => {
      const { skillDir, unrelatedDir } = setup();
      const handler = createSkillBlockingPermissionHandler(skillDir);

      const result = handler(
        { kind: 'read', path: path.join(unrelatedDir, 'output.txt') },
        { sessionId: 'test' },
      );
      expect(result).toEqual({ kind: 'approved' });
    });

    it('allows non-read permission kinds even with skill path', () => {
      const { skillDir } = setup();
      const handler = createSkillBlockingPermissionHandler(skillDir);

      const result = handler(
        { kind: 'write', fileName: path.join(skillDir, 'SKILL.md'), diff: '' },
        { sessionId: 'test' },
      );
      expect(result).toEqual({ kind: 'approved' });
    });

    it('handles symlinks via realpathSync on macOS /tmp', () => {
      // On macOS, /tmp is a symlink to /private/tmp.
      // This test verifies both paths resolve to the same real path.
      const { skillDir } = setup();
      const realSkillDir = fs.realpathSync(skillDir);

      // If they differ, the skill dir went through a symlink
      if (realSkillDir !== skillDir) {
        // Create handler with the symlinked path
        const handler = createSkillBlockingPermissionHandler(skillDir);

        // Try reading with the resolved (real) path — should still be blocked
        const result = handler(
          { kind: 'read', path: path.join(realSkillDir, 'SKILL.md') },
          { sessionId: 'test' },
        );
        expect(result).toEqual({
          kind: 'denied-by-rules',
          rules: [{ reason: 'skill-access-blocked' }],
        });
      }
      // If they're the same (Linux), the symlink test is a no-op — covered by other tests
    });
  });

  describe('hook with real paths', () => {
    it('blocks tool call referencing skill file', () => {
      const { skillDir } = setup();
      const hook = createSkillBlockingHook(skillDir);

      const result = hook(
        {
          toolName: 'read_file',
          toolArgs: { path: path.join(skillDir, 'SKILL.md') },
          timestamp: Date.now(),
          cwd: tmpDir,
        },
        { sessionId: 'test' },
      );
      expect(result).toEqual({
        permissionDecision: 'deny',
        permissionDecisionReason: expect.stringContaining('read_file'),
      });
    });

    it('blocks shell command referencing skill directory', () => {
      const { skillDir } = setup();
      const hook = createSkillBlockingHook(skillDir);

      const result = hook(
        {
          toolName: 'shell',
          toolArgs: { command: `cat ${path.join(skillDir, 'SKILL.md')}` },
          timestamp: Date.now(),
          cwd: tmpDir,
        },
        { sessionId: 'test' },
      );
      expect(result).toEqual({
        permissionDecision: 'deny',
        permissionDecisionReason: expect.stringContaining('shell'),
      });
    });

    it('blocks tool call referencing nested skill file', () => {
      const { skillDir } = setup();
      const hook = createSkillBlockingHook(skillDir);

      const result = hook(
        {
          toolName: 'read_file',
          toolArgs: { path: path.join(skillDir, 'sub', 'helper.ts') },
          timestamp: Date.now(),
          cwd: tmpDir,
        },
        { sessionId: 'test' },
      );
      expect(result).toEqual({
        permissionDecision: 'deny',
        permissionDecisionReason: expect.stringContaining('read_file'),
      });
    });

    it('allows tool call referencing sibling directory', () => {
      const { skillDir, siblingDir } = setup();
      const hook = createSkillBlockingHook(skillDir);

      const result = hook(
        {
          toolName: 'read_file',
          toolArgs: { path: path.join(siblingDir, 'SKILL.md') },
          timestamp: Date.now(),
          cwd: tmpDir,
        },
        { sessionId: 'test' },
      );
      expect(result).toEqual({});
    });

    it('allows tool call referencing unrelated directory', () => {
      const { skillDir, unrelatedDir } = setup();
      const hook = createSkillBlockingHook(skillDir);

      const result = hook(
        {
          toolName: 'read_file',
          toolArgs: { path: path.join(unrelatedDir, 'output.txt') },
          timestamp: Date.now(),
          cwd: tmpDir,
        },
        { sessionId: 'test' },
      );
      expect(result).toEqual({});
    });

    it('handles symlinks via realpathSync on macOS /tmp', () => {
      const { skillDir } = setup();
      const realSkillDir = fs.realpathSync(skillDir);

      if (realSkillDir !== skillDir) {
        const hook = createSkillBlockingHook(skillDir);

        // Tool args use the resolved path — should still be blocked
        const result = hook(
          {
            toolName: 'read_file',
            toolArgs: { path: path.join(realSkillDir, 'SKILL.md') },
            timestamp: Date.now(),
            cwd: tmpDir,
          },
          { sessionId: 'test' },
        );
        expect(result).toEqual({
          permissionDecision: 'deny',
          permissionDecisionReason: expect.stringContaining('read_file'),
        });
      }
    });
  });

  describe('both layers working together', () => {
    it('permission handler and hook both block the same skill path', () => {
      const { skillDir } = setup();
      const handler = createSkillBlockingPermissionHandler(skillDir);
      const hook = createSkillBlockingHook(skillDir);
      const skillFile = path.join(skillDir, 'SKILL.md');

      // Layer 1: permission handler blocks read
      const permResult = handler(
        { kind: 'read', path: skillFile },
        { sessionId: 'test' },
      );
      expect(permResult).toHaveProperty('kind', 'denied-by-rules');

      // Layer 2: hook blocks tool call
      const hookResult = hook(
        {
          toolName: 'read_file',
          toolArgs: { path: skillFile },
          timestamp: Date.now(),
          cwd: tmpDir,
        },
        { sessionId: 'test' },
      );
      expect(hookResult).toHaveProperty('permissionDecision', 'deny');
    });

    it('both layers allow access to non-skill paths', () => {
      const { skillDir, unrelatedDir } = setup();
      const handler = createSkillBlockingPermissionHandler(skillDir);
      const hook = createSkillBlockingHook(skillDir);
      const safeFile = path.join(unrelatedDir, 'output.txt');

      const permResult = handler(
        { kind: 'read', path: safeFile },
        { sessionId: 'test' },
      );
      expect(permResult).toHaveProperty('kind', 'approved');

      const hookResult = hook(
        {
          toolName: 'read_file',
          toolArgs: { path: safeFile },
          timestamp: Date.now(),
          cwd: tmpDir,
        },
        { sessionId: 'test' },
      );
      expect(hookResult).toEqual({});
    });
  });
});
