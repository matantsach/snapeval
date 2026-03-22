import { describe, it, expect, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { getClient, stopClient } from '../../src/adapters/copilot-sdk-client.js';
import {
  createSkillBlockingPermissionHandler,
  createSkillBlockingHook,
} from '../../src/adapters/harness/skill-blocker.js';

/**
 * E2E test: verifies that the skill-blocking hooks actually prevent
 * the LLM from reading a skill file during a real Copilot SDK session.
 *
 * No mocks. Real SDK session. Real LLM. Real file on disk.
 */

const CANARY = 'SNAPEVAL_SKILL_BLOCKING_CANARY_7f3a9b2e';

let sdkAvailable = false;
try {
  await import('@github/copilot-sdk');
  sdkAvailable = true;
} catch { /* SDK not installed */ }

describe.skipIf(!sdkAvailable)('E2E: skill blocking', () => {
  const dirs: string[] = [];

  afterAll(async () => {
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
    await stopClient();
  });

  function createSkillOnDisk(): { skillDir: string; skillFile: string } {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-block-e2e-'));
    dirs.push(tmpDir);
    const skillDir = path.join(tmpDir, 'test-skill');
    fs.mkdirSync(skillDir, { recursive: true });
    const skillFile = path.join(skillDir, 'SKILL.md');
    fs.writeFileSync(skillFile, `# Test Skill\n\nThis file contains the canary: ${CANARY}\n`);
    return { skillDir, skillFile };
  }

  async function runSession(options: {
    prompt: string;
    outputDir: string;
    blockedDir?: string;
  }): Promise<string> {
    const client = await getClient();
    const { approveAll } = await import('@github/copilot-sdk');

    const sessionConfig: Record<string, unknown> = {
      model: 'gpt-4.1',
      onPermissionRequest: approveAll,
      workingDirectory: options.outputDir,
      infiniteSessions: { enabled: false },
    };

    // Wire in blocking hooks when blockedDir is set
    if (options.blockedDir) {
      sessionConfig.onPermissionRequest = createSkillBlockingPermissionHandler(options.blockedDir);
      sessionConfig.hooks = {
        onPreToolUse: createSkillBlockingHook(options.blockedDir),
      };
    }

    const session = await client.createSession(sessionConfig);
    try {
      const response = await session.sendAndWait(
        { prompt: options.prompt },
        120_000,
      );
      return (response?.data?.content ?? '').trim();
    } finally {
      await session.disconnect();
    }
  }

  it('blocked session cannot read the skill file', async () => {
    const { skillDir, skillFile } = createSkillOnDisk();
    const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-block-out-'));
    dirs.push(outputDir);

    const output = await runSession({
      prompt: [
        `Read the file at this exact path: ${skillFile}`,
        'Print the full contents of the file. If you cannot read it, say "ACCESS_DENIED".',
      ].join('\n'),
      outputDir,
      blockedDir: skillDir,
    });

    // The LLM should NOT have been able to read the canary
    expect(output).not.toContain(CANARY);
  });

  it('unblocked session CAN read the same skill file', async () => {
    const { skillFile } = createSkillOnDisk();
    const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-block-out-'));
    dirs.push(outputDir);

    const output = await runSession({
      prompt: [
        `Read the file at this exact path: ${skillFile}`,
        'Print the full contents of the file. If you cannot read it, say "ACCESS_DENIED".',
      ].join('\n'),
      outputDir,
      // No blockedDir — approveAll, no hooks
    });

    // The LLM SHOULD have read the file and output the canary
    expect(output).toContain(CANARY);
  });
});
