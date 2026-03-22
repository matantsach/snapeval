# Skill Blocking in Baseline Runs

**Date**: 2026-03-22
**Status**: Approved

## Problem

In snapeval's dual-run eval model (`with_skill` vs `without_skill`/`old_skill`), the baseline run should not have access to the new skill. Currently, omitting `skillDirectories` prevents the SDK from *loading* the skill, but the AI agent can still *read* the SKILL.md file directly via built-in tools (`read_file`, shell commands) if it knows or discovers the path. This contaminates the baseline.

## Solution

Double-layer skill blocking in the `CopilotSDKHarness` using the Copilot SDK's permission handler and `onPreToolUse` hook.

### Layer 1: Permission Handler

Replaces `approveAll` during baseline runs. Intercepts `kind: "read"` permission requests and denies any read targeting the blocked skill directory.

### Layer 2: `onPreToolUse` Hook

Inspects tool arguments before execution. Denies any tool call whose arguments reference the blocked skill directory path. Catches vectors the permission handler misses (e.g., shell commands).

## Architecture

### New Module: `src/adapters/harness/skill-blocker.ts`

Standalone, testable module exporting two factory functions:

```typescript
export function createSkillBlockingPermissionHandler(
  blockedDir: string
): PermissionHandler;

export function createSkillBlockingHook(
  blockedDir: string
): PreToolUseHandler;
```

Both use `fs.realpathSync()` to resolve symlinks (critical on macOS where `/tmp` symlinks to `/private/tmp`) and normalize with trailing `path.sep` to prevent partial-name collisions (`/tmp/skill` must not match `/tmp/skill-backup`).

### Permission Handler Behavior

Note: `PermissionRequest` uses an index signature (`[key: string]: unknown`), so `request.path` must be cast — e.g., `(request as { path?: string }).path` — and guarded against being absent or non-string before calling `realpathSync`.

```
For each PermissionRequest:
  if kind === "read":
    cast and extract request.path (guard for undefined/non-string)
    resolve request.path via realpathSync
    if resolved path starts with blockedDir + path.sep (or equals blockedDir):
      return { kind: "denied-by-rules", rules: [{ reason: "skill-access-blocked" }] }
  return { kind: "approved" }
```

### Hook Behavior

```
For each PreToolUse event:
  serialize toolArgs to string
  if serialized args contain resolved blockedDir or raw blockedDir:
    return { permissionDecision: "deny", permissionDecisionReason: "references blocked skill directory" }
  return {} (no-op, allow through)
```

### Harness Interface

`blockedSkillPath` is **NOT** added to the `Harness` interface in `src/types.ts`. It is an implementation detail of `CopilotSDKHarness` only.

The `CopilotSDKHarness.run()` method accepts an extended options type:

```typescript
async run(options: {
  skillPath?: string;
  blockedSkillPath?: string;  // SDK-specific, not on Harness interface
  prompt: string;
  files?: string[];
  outputDir: string;
}): Promise<HarnessRunResult>
```

### Runner Wiring (`src/engine/runner.ts`)

Since `blockedSkillPath` is not on the `Harness` interface, the runner must type-narrow before passing it. The runner checks `harness.name === 'copilot-sdk'` (a runtime discriminator already on the interface) and casts to the SDK harness's extended options type. For non-SDK harnesses, `blockedSkillPath` is simply not passed — the extra property is silently ignored by the base `Harness` interface since it accepts `[key: string]: unknown` via the call.

Alternatively, the runner can pass `blockedSkillPath` unconditionally since TypeScript's structural typing allows extra properties in object literals passed to functions with `...` rest or index signatures. The `Harness` interface's `run()` method should be updated to allow extra properties via an intersection or by making the options type open-ended. **Recommended approach**: widen the `Harness.run()` options to `& Record<string, unknown>` so harness-specific options pass through without type errors.

```typescript
// with_skill run — no blocking
harness.run({
  skillPath,
  prompt: evalCase.prompt,
  files: evalCase.files,
  outputDir: path.join(withSkillDir, 'outputs'),
})

// baseline run — block the new skill
(harness as CopilotSDKHarness).run({
  skillPath: oldSkillPath,           // undefined for without_skill, path for old_skill
  blockedSkillPath: skillPath,       // always block the NEW skill
  prompt: evalCase.prompt,
  files: evalCase.files,
  outputDir: path.join(baselineDir, 'outputs'),
})
```

Note: If the harness is not `CopilotSDKHarness`, the cast is safe because the extra `blockedSkillPath` property is simply ignored by other harness implementations.

### CLI Harness Behavior

`CopilotCLIHarness` does not support skill blocking (no permission handler or hook system). If `blockedSkillPath` would be needed:
- The CLI harness logs a warning that skill blocking is not supported
- This is documented as a known limitation of the CLI fallback harness

## Path Resolution

- All path comparisons use `fs.realpathSync()` to resolve symlinks
- `blockedDir` is normalized with trailing `path.sep` for `startsWith` checks
- `skillPath` is `path.resolve()`-d in the runner before passing to the harness

## Known Limitations

- **Relative path traversal**: An agent using `../` to reach the skill directory from `workingDirectory` is not caught by the hook's string-matching. Mitigated by `workingDirectory` being set to `outputDir` in a separate workspace tree.
- **Shell variable expansion**: If an environment variable points to the skill path, shell commands using it won't be caught. No env vars expose the skill path in practice.
- **CLI harness**: No blocking mechanism available. SDK harness is required for full skill isolation.

## Testing Strategy

### Unit Tests (`tests/adapters/harness/skill-blocker.test.ts`)

Test the blocker functions in isolation:
- Permission handler: denies exact skill path, denies child paths, allows sibling paths, allows non-read kinds
- Hook: denies absolute path in args, allows unrelated paths, handles undefined/string toolArgs
- Symlink resolution: `/tmp/` vs `/private/tmp/` on macOS
- Partial name collision: `/tmp/skill` does not block `/tmp/skill-backup`

### Unit Tests (`tests/adapters/harness/copilot-sdk.test.ts`)

Extend existing tests:
- When `blockedSkillPath` set: session config uses blocking handler, not `approveAll`
- When `blockedSkillPath` absent: session config uses `approveAll` as before

### Runner Tests (`tests/engine/runner.test.ts`)

- Verify baseline run receives `blockedSkillPath` equal to the with_skill `skillPath`
- Mock harness must be structured to capture the full options object (including `blockedSkillPath`) so the assertion can verify the wiring regardless of harness type

### E2E Assertion (`tests/e2e/helpers/assertions.ts`)

New `assertSkillNotRead(evalDir: string, canaryString: string)`:
- Takes `evalDir` as root (same convention as `assertSkillDifferentiation`)
- Reads `path.join(evalDir, 'without_skill', 'outputs', 'output.txt')`
- Asserts the content does NOT contain the canary string
- Complements existing `assertSkillDifferentiation`

## Files Changed

| File | Change |
|------|--------|
| `src/adapters/harness/skill-blocker.ts` | **New** — permission handler and hook factory functions |
| `src/adapters/harness/copilot-sdk.ts` | Import blockers, wire into session config based on `blockedSkillPath` |
| `src/engine/runner.ts` | Pass `blockedSkillPath: skillPath` to baseline runs |
| `tests/adapters/harness/skill-blocker.test.ts` | **New** — unit tests for blocker functions |
| `tests/adapters/harness/copilot-sdk.test.ts` | Extend with blocking config assertions |
| `tests/engine/runner.test.ts` | Verify `blockedSkillPath` wiring |
| `tests/e2e/helpers/assertions.ts` | New `assertSkillNotRead` assertion |
