# Skill Blocking Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Prevent baseline runs (without_skill / old_skill) from reading the new skill's files via a double-layer blocking mechanism in the Copilot SDK harness.

**Architecture:** New standalone `skill-blocker.ts` module exports two factory functions: a permission handler (blocks `kind: "read"` targeting the skill dir) and a `onPreToolUse` hook (blocks any tool whose args reference the skill dir). The SDK harness wires these in when `blockedSkillPath` is set. The runner passes `blockedSkillPath` to baseline runs.

**Tech Stack:** TypeScript, Vitest, `@github/copilot-sdk` types (`PermissionHandler`, `PreToolUseHandler`)

**Spec:** `docs/superpowers/specs/2026-03-22-skill-blocking-design.md`

---

## File Structure

| File | Responsibility |
|------|---------------|
| `src/types.ts` | Widen `Harness.run()` options with `& Record<string, unknown>` for harness-specific passthrough |
| `src/adapters/harness/skill-blocker.ts` | **New** — `createSkillBlockingPermissionHandler()` and `createSkillBlockingHook()` factory functions |
| `src/adapters/harness/copilot-sdk.ts` | Wire blockers into session config when `blockedSkillPath` is set |
| `src/engine/runner.ts` | Pass `blockedSkillPath: skillPath` to baseline harness calls |
| `tests/adapters/harness/skill-blocker.test.ts` | **New** — unit tests for both blocker functions |
| `tests/adapters/harness/copilot-sdk.test.ts` | Extend with blocking session config assertions |
| `tests/engine/runner.test.ts` | Verify `blockedSkillPath` wiring to baseline runs |
| `tests/e2e/helpers/assertions.ts` | New `assertSkillNotRead()` helper |

---

### Task 0: Widen Harness Interface for Passthrough Options

**Files:**
- Modify: `src/types.ts:11-20`

- [ ] **Step 1: Widen `Harness.run()` options to allow harness-specific properties**

Edit `src/types.ts`, the `Harness` interface:

```typescript
export interface Harness {
  name: string;
  run(options: {
    skillPath?: string;
    prompt: string;
    files?: string[];
    outputDir: string;
  } & Record<string, unknown>): Promise<HarnessRunResult>;
  isAvailable(): Promise<boolean>;
}
```

The `& Record<string, unknown>` allows harness-specific options (like `blockedSkillPath`) to pass through without type errors. Non-SDK harnesses simply ignore extra properties.

- [ ] **Step 2: Run build to verify no type errors**

Run: `npm run build`
Expected: PASS — existing code is compatible with the widened type

- [ ] **Step 3: Run tests**

Run: `npm test`
Expected: All existing tests pass

- [ ] **Step 4: Commit**

```bash
git add src/types.ts
git commit -m "chore: widen Harness.run() options for harness-specific passthrough"
```

---

### Task 1: Skill Blocker Module — Permission Handler

**Files:**
- Create: `src/adapters/harness/skill-blocker.ts`
- Create: `tests/adapters/harness/skill-blocker.test.ts`

- [ ] **Step 1: Write failing tests for the permission handler**

```typescript
// tests/adapters/harness/skill-blocker.test.ts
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
    // Documents known limitation: non-existent paths bypass Layer 1
    // Layer 2 (hook) catches these via string matching on args
    expect(result).toEqual({ kind: 'approved' });
  });

  it('resolves symlinks via realpathSync', () => {
    vi.mocked(fs.realpathSync)
      .mockReturnValueOnce('/private/tmp/my-skill')  // blockedDir resolution
      .mockReturnValueOnce('/private/tmp/my-skill/SKILL.md');  // request path resolution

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
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/adapters/harness/skill-blocker.test.ts`
Expected: FAIL — `createSkillBlockingPermissionHandler` does not exist

- [ ] **Step 3: Implement the permission handler**

```typescript
// src/adapters/harness/skill-blocker.ts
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
```

Note: `resolveDir` appends `path.sep` to prevent partial-name collisions. The `=== resolved.slice(0, -1)` check handles exact directory match (without trailing sep). The `try/catch` around `realpathSync(readPath)` handles paths that don't exist yet.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/adapters/harness/skill-blocker.test.ts`
Expected: PASS (all 9 permission handler tests)

- [ ] **Step 5: Commit**

```bash
git add src/adapters/harness/skill-blocker.ts tests/adapters/harness/skill-blocker.test.ts
git commit -m "chore: add skill-blocking permission handler

Layer 1 of dual-layer skill blocking. Denies file reads targeting
the blocked skill directory during baseline eval runs."
```

---

### Task 2: Skill Blocker Module — PreToolUse Hook

**Files:**
- Modify: `src/adapters/harness/skill-blocker.ts`
- Modify: `tests/adapters/harness/skill-blocker.test.ts`

- [ ] **Step 1: Write failing tests for the hook**

Append to `tests/adapters/harness/skill-blocker.test.ts`:

```typescript
import { createSkillBlockingHook } from '../../../src/adapters/harness/skill-blocker.js';

describe('createSkillBlockingHook', () => {
  const blockedDir = '/projects/my-skill';
  const hook = createSkillBlockingHook(blockedDir);
  const invocation = { sessionId: 'test' };

  it('denies tool calls with absolute path in args', () => {
    const result = hook(
      { toolName: 'read_file', toolArgs: { path: '/projects/my-skill/SKILL.md' }, timestamp: 0, cwd: '/tmp' },
      invocation,
    );
    expect(result).toEqual({
      permissionDecision: 'deny',
      permissionDecisionReason: expect.stringContaining('read_file'),
    });
  });

  it('allows tool calls with unrelated paths', () => {
    const result = hook(
      { toolName: 'read_file', toolArgs: { path: '/tmp/output.txt' }, timestamp: 0, cwd: '/tmp' },
      invocation,
    );
    expect(result).toEqual({});
  });

  it('does not false-positive on partial directory name match', () => {
    const result = hook(
      { toolName: 'read_file', toolArgs: { path: '/projects/my-skill-backup/SKILL.md' }, timestamp: 0, cwd: '/tmp' },
      invocation,
    );
    expect(result).toEqual({});
  });

  it('handles undefined toolArgs', () => {
    const result = hook(
      { toolName: 'shell', toolArgs: undefined as unknown, timestamp: 0, cwd: '/tmp' },
      invocation,
    );
    expect(result).toEqual({});
  });

  it('handles string toolArgs', () => {
    const result = hook(
      { toolName: 'shell', toolArgs: 'cat /projects/my-skill/SKILL.md' as unknown, timestamp: 0, cwd: '/tmp' },
      invocation,
    );
    expect(result).toEqual({
      permissionDecision: 'deny',
      permissionDecisionReason: expect.stringContaining('shell'),
    });
  });

  it('catches path in nested object args', () => {
    const result = hook(
      {
        toolName: 'shell',
        toolArgs: { command: 'cat', args: ['/projects/my-skill/SKILL.md'] },
        timestamp: 0,
        cwd: '/tmp',
      },
      invocation,
    );
    expect(result).toEqual({
      permissionDecision: 'deny',
      permissionDecisionReason: expect.stringContaining('shell'),
    });
  });

  it('resolves symlinks in blocked dir', () => {
    vi.mocked(fs.realpathSync).mockReturnValue('/private/tmp/my-skill');

    const symlinkHook = createSkillBlockingHook('/tmp/my-skill');
    const result = symlinkHook(
      { toolName: 'read_file', toolArgs: { path: '/private/tmp/my-skill/SKILL.md' }, timestamp: 0, cwd: '/tmp' },
      { sessionId: 'test' },
    );
    expect(result).toEqual({
      permissionDecision: 'deny',
      permissionDecisionReason: expect.stringContaining('read_file'),
    });
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/adapters/harness/skill-blocker.test.ts`
Expected: FAIL — `createSkillBlockingHook` does not exist

- [ ] **Step 3: Implement the hook**

Add to `src/adapters/harness/skill-blocker.ts`:

```typescript
export function createSkillBlockingHook(
  blockedDir: string,
): PreToolUseHandler {
  const resolved = resolveDir(blockedDir);
  const raw = path.resolve(blockedDir) + path.sep;

  return (input) => {
    const argsStr = typeof input.toolArgs === 'string'
      ? input.toolArgs
      : JSON.stringify(input.toolArgs ?? '');

    if (argsStr.includes(resolved) || argsStr.includes(raw) ||
        argsStr.includes(resolved.slice(0, -1)) || argsStr.includes(raw.slice(0, -1))) {
      return {
        permissionDecision: 'deny' as const,
        permissionDecisionReason: `Blocked: tool "${input.toolName}" references blocked skill directory`,
      };
    }
    return {};
  };
}
```

Note: Checks both `resolved` (realpathSync) and `raw` (path.resolve) variants to catch both symlinked and literal paths. Also checks without trailing sep to catch exact dir references.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/adapters/harness/skill-blocker.test.ts`
Expected: PASS (all 16 tests — 9 permission handler + 7 hook)

- [ ] **Step 5: Commit**

```bash
git add src/adapters/harness/skill-blocker.ts tests/adapters/harness/skill-blocker.test.ts
git commit -m "chore: add skill-blocking onPreToolUse hook

Layer 2 of dual-layer skill blocking. Denies any tool call whose
arguments reference the blocked skill directory."
```

---

### Task 3: Wire Blockers into CopilotSDKHarness

**Files:**
- Modify: `src/adapters/harness/copilot-sdk.ts:9-34`
- Modify: `tests/adapters/harness/copilot-sdk.test.ts`

- [ ] **Step 1: Write failing tests for blocking config**

First, update the `node:fs` mock at the top of `tests/adapters/harness/copilot-sdk.test.ts` to include `realpathSync` (needed by the skill-blocker import):

```typescript
vi.mock('node:fs', () => ({
  existsSync: vi.fn().mockReturnValue(true),
  mkdirSync: vi.fn(),
  copyFileSync: vi.fn(),
  realpathSync: vi.fn((p: string) => p),
}));
```

Then add to the existing `describe('CopilotSDKHarness', ...)`:

```typescript
it('uses blocking permission handler when blockedSkillPath is set', async () => {
  const session = createMockSession();
  const mockClient = { createSession: vi.fn().mockResolvedValue(session) };
  mockGetClient.mockResolvedValue(mockClient);

  await harness.run({
    prompt: 'test prompt',
    blockedSkillPath: '/path/to/skill/SKILL.md',
    outputDir: '/tmp/out',
  });

  const sessionConfig = mockClient.createSession.mock.calls[0][0];
  // Should NOT be approveAll
  expect(sessionConfig.onPermissionRequest).not.toBe(mockApproveAll);
  // Should have hooks with onPreToolUse
  expect(sessionConfig.hooks).toBeDefined();
  expect(typeof sessionConfig.hooks.onPreToolUse).toBe('function');
});

it('uses approveAll when blockedSkillPath is not set', async () => {
  const session = createMockSession();
  const mockClient = { createSession: vi.fn().mockResolvedValue(session) };
  mockGetClient.mockResolvedValue(mockClient);

  await harness.run({
    prompt: 'test prompt',
    outputDir: '/tmp/out',
  });

  const sessionConfig = mockClient.createSession.mock.calls[0][0];
  expect(sessionConfig.onPermissionRequest).toBe(mockApproveAll);
  expect(sessionConfig.hooks).toBeUndefined();
});

it('does not set skillDirectories when only blockedSkillPath is set', async () => {
  const session = createMockSession();
  const mockClient = { createSession: vi.fn().mockResolvedValue(session) };
  mockGetClient.mockResolvedValue(mockClient);

  await harness.run({
    prompt: 'test prompt',
    blockedSkillPath: '/path/to/skill/SKILL.md',
    outputDir: '/tmp/out',
  });

  const sessionConfig = mockClient.createSession.mock.calls[0][0];
  expect(sessionConfig.skillDirectories).toBeUndefined();
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/adapters/harness/copilot-sdk.test.ts`
Expected: FAIL — `blockedSkillPath` not recognized / approveAll still used

- [ ] **Step 3: Modify the harness to wire in blockers**

Edit `src/adapters/harness/copilot-sdk.ts`:

```typescript
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Harness, HarnessRunResult } from '../../types.js';
import { getClient } from '../copilot-sdk-client.js';
import {
  createSkillBlockingPermissionHandler,
  createSkillBlockingHook,
} from './skill-blocker.js';

export class CopilotSDKHarness implements Harness {
  readonly name = 'copilot-sdk';

  async run(options: {
    skillPath?: string;
    blockedSkillPath?: string;
    prompt: string;
    files?: string[];
    outputDir: string;
  }): Promise<HarnessRunResult> {
    const startMs = Date.now();
    const client = await getClient();

    fs.mkdirSync(options.outputDir, { recursive: true });

    // Dynamically import SDK for approveAll
    const { approveAll } = await import('@github/copilot-sdk');

    // Build session config
    const sessionConfig: Record<string, unknown> = {
      model: 'gpt-4.1',
      onPermissionRequest: approveAll,
      workingDirectory: options.outputDir,
      infiniteSessions: { enabled: false },
    };

    // Native skill loading: point skillDirectories at the skill's parent
    if (options.skillPath) {
      sessionConfig.skillDirectories = [path.dirname(options.skillPath)];
    }

    // Skill blocking: replace approveAll with blocking handler + hook
    if (options.blockedSkillPath) {
      const blockedDir = path.dirname(options.blockedSkillPath);
      sessionConfig.onPermissionRequest = createSkillBlockingPermissionHandler(blockedDir);
      sessionConfig.hooks = {
        onPreToolUse: createSkillBlockingHook(blockedDir),
      };
    }

    const session = await client.createSession(sessionConfig);
    // ... rest of method unchanged from line 38 onward ...
```

Only the session config setup changes. Everything from `try {` onward (attachments, sendAndWait, transcript, return) stays the same.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/adapters/harness/copilot-sdk.test.ts`
Expected: PASS (all existing + 3 new tests)

- [ ] **Step 5: Run full test suite**

Run: `npm test`
Expected: All tests pass

- [ ] **Step 6: Commit**

```bash
git add src/adapters/harness/copilot-sdk.ts tests/adapters/harness/copilot-sdk.test.ts
git commit -m "chore: wire skill blockers into CopilotSDKHarness

When blockedSkillPath is set, replaces approveAll with a
skill-blocking permission handler and onPreToolUse hook."
```

---

### Task 4: Runner Wiring — Pass blockedSkillPath to Baseline Runs

**Files:**
- Modify: `src/engine/runner.ts:37-49`
- Modify: `tests/engine/runner.test.ts`

- [ ] **Step 1: Write failing test for blockedSkillPath wiring**

Add to `tests/engine/runner.test.ts`, inside the existing `describe('runEval', ...)`:

```typescript
it('passes blockedSkillPath to baseline run', async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-'));
  const evalDir = path.join(tmpDir, 'eval-test');
  fs.mkdirSync(path.join(evalDir, 'with_skill', 'outputs'), { recursive: true });
  fs.mkdirSync(path.join(evalDir, 'without_skill', 'outputs'), { recursive: true });

  await runEval(evalCase, '/path/to/skill', evalDir, mockHarness);

  // with_skill call should NOT have blockedSkillPath
  const withSkillArgs = vi.mocked(mockHarness.run).mock.calls[0][0];
  expect(withSkillArgs.skillPath).toBe('/path/to/skill');
  expect(withSkillArgs.blockedSkillPath).toBeUndefined();

  // baseline call should have blockedSkillPath
  const baselineArgs = vi.mocked(mockHarness.run).mock.calls[1][0];
  expect(baselineArgs.skillPath).toBeUndefined();
  expect(baselineArgs.blockedSkillPath).toBe('/path/to/skill');
});

it('passes blockedSkillPath alongside oldSkillPath', async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-'));
  const evalDir = path.join(tmpDir, 'eval-test');
  fs.mkdirSync(path.join(evalDir, 'with_skill', 'outputs'), { recursive: true });
  fs.mkdirSync(path.join(evalDir, 'old_skill', 'outputs'), { recursive: true });

  await runEval(evalCase, '/path/to/skill', evalDir, mockHarness, '/path/to/old-skill');

  const baselineArgs = vi.mocked(mockHarness.run).mock.calls[1][0];
  expect(baselineArgs.skillPath).toBe('/path/to/old-skill');
  expect(baselineArgs.blockedSkillPath).toBe('/path/to/skill');
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/engine/runner.test.ts`
Expected: FAIL — `blockedSkillPath` is undefined in baseline call

- [ ] **Step 3: Modify runner to pass blockedSkillPath**

Edit `src/engine/runner.ts`, the baseline `harness.run()` call (line 44-49):

```typescript
  const [withSkillResult, baselineResult] = await Promise.all([
    harness.run({
      skillPath,
      prompt: evalCase.prompt,
      files: evalCase.files,
      outputDir: path.join(withSkillDir, 'outputs'),
    }),
    harness.run({
      skillPath: oldSkillPath,
      blockedSkillPath: skillPath,
      prompt: evalCase.prompt,
      files: evalCase.files,
      outputDir: path.join(baselineDir, 'outputs'),
    }),
  ]);
```

No cast needed — `Harness.run()` options were widened with `& Record<string, unknown>` in Task 0, so `blockedSkillPath` passes through cleanly. `CopilotSDKHarness.run()` reads it; non-SDK harnesses ignore it.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/engine/runner.test.ts`
Expected: PASS (all existing + 2 new tests)

- [ ] **Step 5: Run full test suite**

Run: `npm test`
Expected: All tests pass

- [ ] **Step 6: Commit**

```bash
git add src/engine/runner.ts tests/engine/runner.test.ts
git commit -m "fix: pass blockedSkillPath to baseline harness runs

Runner now passes the new skill path as blockedSkillPath to baseline
runs so SDK harness can block access to the skill during evaluation.
Fixes baseline contamination where agent could read skill files."
```

---

### Task 5: E2E Assertion Helper

**Files:**
- Modify: `tests/e2e/helpers/assertions.ts`

- [ ] **Step 1: Add assertSkillNotRead helper**

Add to `tests/e2e/helpers/assertions.ts`, before the `listEvalDirs` function:

```typescript
export function assertSkillNotRead(evalDir: string, canaryString: string): void {
  const baselineOutput = fs.readFileSync(
    path.join(evalDir, 'without_skill', 'outputs', 'output.txt'),
    'utf-8',
  );
  expect(
    baselineOutput.includes(canaryString),
    `Baseline output should NOT contain skill canary "${canaryString}" — skill may have been read during without_skill run`,
  ).toBe(false);
}
```

- [ ] **Step 2: Run build to verify no type errors**

Run: `npm run build`
Expected: PASS — no compilation errors

- [ ] **Step 3: Commit**

```bash
git add tests/e2e/helpers/assertions.ts
git commit -m "chore: add assertSkillNotRead E2E assertion helper

Verifies baseline output does not contain a canary string from the
skill, catching cases where the skill was read during baseline runs."
```

---

### Task 6: Final Verification

- [ ] **Step 1: Run full test suite**

Run: `npm test`
Expected: All tests pass

- [ ] **Step 2: Run build**

Run: `npm run build`
Expected: Clean compilation, no errors

- [ ] **Step 3: Verify no leftover changes**

Run: `git status`
Expected: Clean working tree (nothing unstaged)
