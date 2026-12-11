import { execa } from 'execa';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { describe, test, expect, beforeEach, afterAll } from 'vitest';

const CLI_BINARY = path.resolve(__dirname, '../../target/debug/loom');
const CONFIG_PATH = path.resolve(__dirname, '../temp_config_cli.json');

/**
 * Helper to dynamically read the current workspace version from Cargo.toml.
 * Choosing a dynamic parser avoids breaking E2E tests during version bumps.
 */
function getExpectedVersion(): string {
  const cargoPath = path.resolve(__dirname, '../../Cargo.toml');
  const cargoContent = fs.readFileSync(cargoPath, 'utf8');

  // Match the version inside [workspace.package]
  const match = cargoContent.match(/\[workspace\.package\][\s\S]*?version\s*=\s*"([^"]+)"/);
  if (match && match[1]) {
    return match[1];
  }
  throw new Error('Could not parse version from Cargo.toml');
}

async function runCli(args: string[], env: any = {}) {
  const ext = process.platform === 'win32' ? '.exe' : '';
  const binPath = `${CLI_BINARY}${ext}`;
  return await execa(binPath, args, {
    env: {
      LOOM_CONFIG_PATH: CONFIG_PATH,
      ...env
    },
    reject: false
  });
}

function writeMockConfig(data: any) {
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(data, null, 2));
}

describe('loom CLI E2E tests', () => {
  beforeEach(() => {
    if (fs.existsSync(CONFIG_PATH)) {
      fs.unlinkSync(CONFIG_PATH);
    }
  });

  afterAll(() => {
    if (fs.existsSync(CONFIG_PATH)) {
      fs.unlinkSync(CONFIG_PATH);
    }
  });

  // F5: loom CLI Tool (5 tests)
  test('test_cli_help_menu', async () => {
    const res = await runCli(['--help']);
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toContain('多项目统一管理，多agent并行开发');
    expect(res.stdout).toContain('Usage:');

    const resShort = await runCli(['-h']);
    expect(resShort.exitCode).toBe(0);
    expect(resShort.stdout).toContain('多项目统一管理，多agent并行开发');
  });

  test('test_cli_version_info', async () => {
    const res = await runCli(['--version']);
    const expected = `loom ${getExpectedVersion()}`;
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toContain(expected);

    const resShort = await runCli(['-V']);
    expect(resShort.exitCode).toBe(0);
    expect(resShort.stdout).toContain(expected);
  });

  test('test_cli_list_default_table', async () => {
    writeMockConfig({
      cli_tools: [
        {
          id: '1',
          name: 'git',
          path: 'C:\\Program Files\\Git\\cmd\\git.exe',
          version: '2.40.0',
          category_id: 'category-dev',
          custom_env: {}
        }
      ],
      categories: [],
      templates: []
    });

    const res = await runCli(['list']);
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toContain('Name');
    expect(res.stdout).toContain('Path');
    expect(res.stdout).toContain('git');
    expect(res.stdout).toContain('category-dev');
  });

  test('test_cli_list_json_format', async () => {
    writeMockConfig({
      cli_tools: [
        {
          id: '1',
          name: 'git',
          path: 'C:\\Program Files\\Git\\cmd\\git.exe',
          version: '2.40.0',
          category_id: 'category-dev',
          custom_env: {}
        }
      ],
      categories: [],
      templates: []
    });

    const res = await runCli(['list', '--json']);
    expect(res.exitCode).toBe(0);
    const parsed = JSON.parse(res.stdout);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].name).toBe('git');
    expect(parsed[0].path).toBe('C:\\Program Files\\Git\\cmd\\git.exe');
  });

  test('test_cli_search_by_query', async () => {
    writeMockConfig({
      cli_tools: [
        {
          id: '1',
          name: 'git',
          path: 'C:\\Program Files\\Git\\cmd\\git.exe',
          version: '2.40.0',
          category_id: 'category-dev',
          custom_env: {}
        },
        {
          id: '2',
          name: 'npm',
          path: 'C:\\Program Files\\nodejs\\npm.cmd',
          version: '9.0.0',
          category_id: 'category-node',
          custom_env: {}
        }
      ],
      categories: [],
      templates: []
    });

    const res = await runCli(['search', 'git']);
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toContain('git');
    expect(res.stdout).not.toContain('npm');

    const resJson = await runCli(['search', 'npm', '--json']);
    expect(resJson.exitCode).toBe(0);
    const parsed = JSON.parse(resJson.stdout);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].name).toBe('npm');
  });

  // Boundary/Corner Cases (5 tests)
  test('test_cli_unknown_subcommand', async () => {
    const res = await runCli(['invalid_cmd']);
    expect(res.exitCode).toBe(1);
    expect(res.stderr).toContain("Error: Unknown command 'invalid_cmd'");
  });

  test('test_cli_search_empty_query', async () => {
    const res = await runCli(['search']);
    expect(res.exitCode).toBe(1);
  });

  test('test_cli_list_invalid_format', async () => {
    const res = await runCli(['list', '--format', 'invalid']);
    expect(res.exitCode).toBe(1);
    expect(res.stderr).toContain("invalid format 'invalid'");
  });

  test('test_cli_excessive_arguments', async () => {
    const res = await runCli(['list', 'extra', 'arg1', 'arg2']);
    expect(res.exitCode).toBe(1);
  });

  test('test_cli_json_parse_empty_db', async () => {
    // Write an empty structure
    writeMockConfig({
      cli_tools: [],
      categories: [],
      templates: []
    });

    const res = await runCli(['list', '--json']);
    expect(res.exitCode).toBe(0);
    const parsed = JSON.parse(res.stdout);
    expect(parsed).toEqual([]);
  });

  // F7: Tool Alias
  test('test_cli_run_alias_tool', async () => {
    writeMockConfig({
      cli_tools: [
        {
          id: 'cli-override-1',
          name: 'mocktool',
          path: CLI_BINARY,
          version: '1.0.0',
          category_id: null,
          custom_env: { TEST_VAR: 'hello-env' },
          custom_args: ['mock-run', '--'],
          alias: 'custom-override'
        }
      ],
      categories: [],
      templates: []
    });

    // Run the alias command: alias args (custom_args) + extra args
    const res = await runCli(['custom-override', '--stdout', 'hello-override-stdout']);
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toContain('hello-override-stdout');

    // Verify tool custom env is passed
    const resEnv = await runCli(['custom-override', '--print-env', 'TEST_VAR']);
    expect(resEnv.exitCode).toBe(0);
    expect(resEnv.stdout).toContain('hello-env');
  });

  test('test_cli_run_alias_not_found', async () => {
    writeMockConfig({
      cli_tools: [],
      categories: [],
      templates: []
    });

    const res = await runCli(['non-existent-override']);
    expect(res.exitCode).toBe(1);
    expect(res.stderr).toContain("Error: Unknown command 'non-existent-override'");
  });

  test('test_cli_mcp_hub_and_skill_hub_sandbox_lifecycle', async () => {
    const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-e2e-hub-'));
    const hubEnv = {
      LOOM_MCP_HUB_DIR: path.join(sandbox, 'hub'),
      LOOM_SKILL_HUB_DIR: path.join(sandbox, 'hub'),
      MINIMAX_DATA_DIR: path.join(sandbox, 'minimax'),
      ZCODE_DATA_BASE_DIR: path.join(sandbox, 'zcode'),
      LOOM_MCODE_SKILLS_DIR: path.join(sandbox, 'minimax', 'skills'),
      LOOM_AGENTS_SKILLS_DIR: path.join(sandbox, 'agents', 'skills'),
      LOOM_OPENCODE_SKILLS_DIR: path.join(sandbox, 'opencode', 'skills'),
      LOOM_AGY_SKILLS_DIR: path.join(sandbox, 'agy', 'skills'),
      LOOM_CLAUDE_SKILLS_DIR: path.join(sandbox, 'claude', 'skills'),
    };
    try {
      // 1) mcp-hub: add -> list -> sync -> rm -> sync
      const addMcp = await runCli(
        ['mcp-hub', 'add', 'demo-srv', '--command', 'npx', '--arg=-y', '--arg=demo-pkg', '--target', 'mcode,zcode'],
        hubEnv,
      );
      expect(addMcp.exitCode).toBe(0);

      const listMcp = await runCli(['mcp-hub', 'list', '--json'], hubEnv);
      expect(listMcp.exitCode).toBe(0);
      expect(JSON.parse(listMcp.stdout).servers.some((s: any) => s.name === 'demo-srv')).toBe(true);

      const syncMcp = await runCli(['mcp-hub', 'sync', '--server', 'demo-srv', '--json'], hubEnv);
      expect(syncMcp.exitCode).toBe(0);
      expect(JSON.parse(syncMcp.stdout).written).toBe(2);

      const rmMcp = await runCli(['mcp-hub', 'rm', 'demo-srv'], hubEnv);
      expect(rmMcp.exitCode).toBe(0);

      const reclaimMcp = await runCli(['mcp-hub', 'sync', '--server', 'demo-srv', '--json'], hubEnv);
      expect(reclaimMcp.exitCode).toBe(0);
      expect(JSON.parse(reclaimMcp.stdout).removed).toBe(2);

      // 2) skill-hub: add -> list -> sync -> rm -> sync
      const addSkill = await runCli(
        ['skill-hub', 'add', 'e2e-skill', '--description', 'E2E test skill', '--body', '# Hello E2E', '--target', 'mcode,zcode'],
        hubEnv,
      );
      expect(addSkill.exitCode).toBe(0);

      const listSkill = await runCli(['skill-hub', 'list', '--json'], hubEnv);
      expect(listSkill.exitCode).toBe(0);
      expect(JSON.parse(listSkill.stdout).skills.some((s: any) => s.name === 'e2e-skill')).toBe(true);

      const syncSkill = await runCli(['skill-hub', 'sync', '--skill', 'e2e-skill', '--json'], hubEnv);
      expect(syncSkill.exitCode).toBe(0);
      expect(JSON.parse(syncSkill.stdout).written).toBe(2);
      expect(fs.existsSync(path.join(hubEnv.LOOM_AGENTS_SKILLS_DIR, 'e2e-skill', 'SKILL.md'))).toBe(true);

      const rmSkill = await runCli(['skill-hub', 'rm', 'e2e-skill'], hubEnv);
      expect(rmSkill.exitCode).toBe(0);

      const reclaimSkill = await runCli(['skill-hub', 'sync', '--skill', 'e2e-skill', '--json'], hubEnv);
      expect(reclaimSkill.exitCode).toBe(0);
      expect(JSON.parse(reclaimSkill.stdout).removed).toBe(2);
      expect(fs.existsSync(path.join(hubEnv.LOOM_AGENTS_SKILLS_DIR, 'e2e-skill'))).toBe(false);
    } finally {
      fs.rmSync(sandbox, { recursive: true, force: true });
    }
  });
});
