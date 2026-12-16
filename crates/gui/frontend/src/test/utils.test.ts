import { describe, it, expect } from "vitest";
import { buildAgyResumeArgs, buildMcodeResumeArgs, buildOpencodeResumeArgs, buildTraecliResumeArgs, buildZcodeResumeArgs, detectAgentTypeFromText, formatCommandLine, isTraecliText, isUuidFormat, maskSensitiveEnvValue, mergeCliArgs, parseEnvText, projectPathKey, resolveTraecliCommand, splitCommandLine } from "../utils";

describe("mergeCliArgs", () => {
  it("merges empty arrays", () => {
    expect(mergeCliArgs([], [])).toEqual([]);
  });

  it("returns base args when no override", () => {
    expect(mergeCliArgs(["status"], [])).toEqual(["status"]);
  });

  it("appends new override args", () => {
    expect(mergeCliArgs(["status"], ["--verbose"])).toEqual(["status", "--verbose"]);
  });

  it("overrides named arg value", () => {
    expect(mergeCliArgs(["--name", "foo"], ["--name", "bar"])).toEqual(["--name", "bar"]);
  });

  it("overrides named arg with = syntax", () => {
    expect(mergeCliArgs(["--name=foo"], ["--name=bar"])).toEqual(["--name=bar"]);
  });

  it("handles flag + named with same key (different types, no override)", () => {
    // base has --verbose as flag, override has --verbose as named=value
    // different key types -> both preserved
    expect(mergeCliArgs(["--verbose"], ["--verbose", "1"])).toEqual(["--verbose", "--verbose", "1"]);
  });

  it("handles positional args with override", () => {
    expect(mergeCliArgs(["input.txt"], ["output.txt"])).toEqual(["output.txt"]);
  });

  it("preserves base positional order when not overridden", () => {
    expect(mergeCliArgs(["input.txt", "--format", "json"], ["--format", "yaml"])).toEqual(["input.txt", "--format", "yaml"]);
  });

  it("handles -c config switch with same subkey overrides", () => {
    expect(mergeCliArgs(["-c", "key1=val1"], ["-c", "key1=val2"])).toEqual(["-c", "key1=val2"]);
  });

  it("handles -c config switch with different subkeys keeps both", () => {
    expect(mergeCliArgs(["-c", "key1=val1"], ["-c", "key2=val2"])).toEqual(["-c", "key1=val1", "-c", "key2=val2"]);
  });

  it("merges -c config with override adding new subkey", () => {
    const result = mergeCliArgs(["-c", "key1=val1"], ["--verbose"]);
    expect(result).toContain("-c");
    expect(result).toContain("key1=val1");
    expect(result).toContain("--verbose");
  });

  it("handles mixed positional, named, flags", () => {
    const base = ["input.txt", "--format", "json", "--verbose"];
    const override = ["--format", "yaml"];
    expect(mergeCliArgs(base, override)).toEqual(["input.txt", "--format", "yaml", "--verbose"]);
  });

  it("handles empty strings in args", () => {
    expect(mergeCliArgs(["", "--flag"], ["--name", ""])).toEqual(["--flag", "--name", ""]);
  });
});

describe("projectPathKey", () => {
  it("returns identical keys for the same path", () => {
    expect(projectPathKey("D:\\Develop\\loom")).toBe(projectPathKey("D:\\Develop\\loom"));
  });

  it("ignores letter case (Windows)", () => {
    expect(projectPathKey("D:\\Develop\\Loom")).toBe(projectPathKey("d:\\develop\\loom"));
  });

  it("normalizes forward slashes to backslashes", () => {
    expect(projectPathKey("D:/Develop/loom")).toBe(projectPathKey("D:\\Develop\\loom"));
  });

  it("ignores trailing separators", () => {
    expect(projectPathKey("D:\\Develop\\loom\\")).toBe(projectPathKey("D:\\Develop\\loom"));
    expect(projectPathKey("  D:\\Develop\\loom  ")).toBe(projectPathKey("D:\\Develop\\loom"));
  });

  it("keeps distinct paths distinct", () => {
    expect(projectPathKey("D:\\Develop\\loom")).not.toBe(projectPathKey("D:\\Develop\\other"));
  });
});

describe("buildMcodeResumeArgs", () => {
  it("removes --mode lightweight and injects --session", () => {
    const raw = ["--model", "custom_provider:loom/claude-opus-4-6-thinking", "--mode", "lightweight"];
    const result = buildMcodeResumeArgs(raw, "mvs_12345");
    expect(result).toEqual([
      "--model",
      "custom_provider:loom/claude-opus-4-6-thinking",
      "--session",
      "mvs_12345",
    ]);
  });

  it("removes --mode=lightweight syntax", () => {
    const raw = ["--mode=lightweight", "--ptc"];
    const result = buildMcodeResumeArgs(raw, "mvs_12345");
    expect(result).toEqual(["--ptc", "--session", "mvs_12345"]);
  });

  it("removes -c and --continue conflicting flags", () => {
    const raw = ["-c", "--model", "custom_provider:loom/claude-opus-4-6-thinking"];
    const result = buildMcodeResumeArgs(raw, "mvs_12345");
    expect(result).toEqual([
      "--model",
      "custom_provider:loom/claude-opus-4-6-thinking",
      "--session",
      "mvs_12345",
    ]);
  });

  it("replaces old --session and --resume arguments", () => {
    const raw = ["--session", "old_session", "--resume", "old_resume", "-m", "loom/model"];
    const result = buildMcodeResumeArgs(raw, "mvs_new");
    expect(result).toEqual(["-m", "loom/model", "--session", "mvs_new"]);
  });

  it("handles undefined or empty args cleanly", () => {
    expect(buildMcodeResumeArgs(undefined, "mvs_12345")).toEqual(["--session", "mvs_12345"]);
    expect(buildMcodeResumeArgs([], "mvs_12345")).toEqual(["--session", "mvs_12345"]);
  });
});

describe("buildOpencodeResumeArgs", () => {
  it("replaces old -s or --session with new sessionId", () => {
    const raw = ["-s", "old_sess", "--verbose"];
    const result = buildOpencodeResumeArgs(raw, "ses_new");
    expect(result).toEqual(["--verbose", "-s", "ses_new"]);
  });

  it("removes conflicting -c / --continue flags", () => {
    const raw = ["-c", "--continue", "--model", "anthropic/claude"];
    const result = buildOpencodeResumeArgs(raw, "ses_new");
    expect(result).toEqual(["--model", "anthropic/claude", "-s", "ses_new"]);
  });

  it("handles undefined or empty args cleanly", () => {
    expect(buildOpencodeResumeArgs(undefined, "ses_12345")).toEqual(["-s", "ses_12345"]);
    expect(buildOpencodeResumeArgs([], "ses_12345")).toEqual(["-s", "ses_12345"]);
  });
});

describe("buildAgyResumeArgs", () => {
  it("replaces old --conversation with new conversationId and retains model/permissions", () => {
    const raw = ["--conversation", "old_conv_id", "--model", "gemini-2.5-pro", "--dangerously-skip-permissions"];
    const result = buildAgyResumeArgs(raw, "b9bd2863-8cfb-45ce-a019-959bf2024c1a");
    expect(result).toEqual([
      "--model",
      "gemini-2.5-pro",
      "--dangerously-skip-permissions",
      "--conversation",
      "b9bd2863-8cfb-45ce-a019-959bf2024c1a",
    ]);
  });

  it("removes conflicting -c / --continue / --new-project / -p flags", () => {
    const raw = ["-c", "--continue", "--new-project", "-p", "hello", "--dangerously-skip-permissions"];
    const result = buildAgyResumeArgs(raw, "conv-new-123");
    expect(result).toEqual([
      "--dangerously-skip-permissions",
      "--conversation",
      "conv-new-123",
    ]);
  });

  it("handles undefined or empty args cleanly", () => {
    expect(buildAgyResumeArgs(undefined, "conv-123")).toEqual(["--conversation", "conv-123"]);
    expect(buildAgyResumeArgs([], "conv-123")).toEqual(["--conversation", "conv-123"]);
  });

  it("retains --settings path when resuming isolated gemini session", () => {
    const raw = [
      "--settings",
      "C:\\Users\\Test User\\.gemini\\antigravity-cli\\settings.gemini.json",
      "--model",
      "gemini-4-hydrogen-high",
      "--dangerously-skip-permissions",
      "--conversation",
      "old-id",
    ];
    expect(buildAgyResumeArgs(raw, "new-id")).toEqual([
      "--settings",
      "C:\\Users\\Test User\\.gemini\\antigravity-cli\\settings.gemini.json",
      "--model",
      "gemini-4-hydrogen-high",
      "--dangerously-skip-permissions",
      "--conversation",
      "new-id",
    ]);
  });
});

describe("buildZcodeResumeArgs", () => {
  it("replaces old --resume with new sessionId and retains model/mode", () => {
    const raw = ["--resume", "sess_old", "--model", "glm-5.3", "--mode", "plan"];
    const result = buildZcodeResumeArgs(raw, "sess_4788964c-e6e7-4c7e-9651-b93ba0fb4c69");
    expect(result).toEqual([
      "--model",
      "glm-5.3",
      "--mode",
      "plan",
      "--resume",
      "sess_4788964c-e6e7-4c7e-9651-b93ba0fb4c69",
    ]);
  });

  it("removes conflicting -r / -c / --continue / -p flags", () => {
    const raw = ["-r", "-c", "--continue", "-p", "hello", "--model", "glm-5.3"];
    const result = buildZcodeResumeArgs(raw, "sess_new_123");
    expect(result).toEqual([
      "--model",
      "glm-5.3",
      "--resume",
      "sess_new_123",
    ]);
  });

  it("handles undefined or empty args cleanly", () => {
    expect(buildZcodeResumeArgs(undefined, "sess_1")).toEqual(["--resume", "sess_1"]);
    expect(buildZcodeResumeArgs([], "sess_1")).toEqual(["--resume", "sess_1"]);
  });
});

describe("buildTraecliResumeArgs", () => {
  it("appends --resume=<id> as a single arg and keeps --permission-mode", () => {
    const raw = ["--permission-mode", "auto"];
    expect(buildTraecliResumeArgs(raw, "b93fd167-1d49-4560-b609-26504f9da3ee")).toEqual([
      "--permission-mode",
      "auto",
      "--resume=b93fd167-1d49-4560-b609-26504f9da3ee",
    ]);
  });

  it("replaces existing --resume forms", () => {
    const raw = ["--resume", "old-id", "--resume=older-id", "--permission-mode", "auto"];
    expect(buildTraecliResumeArgs(raw, "new-id")).toEqual([
      "--permission-mode",
      "auto",
      "--resume=new-id",
    ]);
  });

  it("handles undefined or empty args cleanly", () => {
    expect(buildTraecliResumeArgs(undefined, "abc")).toEqual(["--resume=abc"]);
    expect(buildTraecliResumeArgs([], "abc")).toEqual(["--resume=abc"]);
  });
});

describe("isUuidFormat", () => {
  it("identifies standard 36-character UUID strings", () => {
    expect(isUuidFormat("b93fd167-1d49-4560-b609-26504f9da3ee")).toBe(true);
    expect(isUuidFormat("B93FD167-1D49-4560-B609-26504F9DA3EE")).toBe(true);
  });

  it("rejects non-uuid strings or empty inputs", () => {
    expect(isUuidFormat("mvs_12345")).toBe(false);
    expect(isUuidFormat("sess_12345")).toBe(false);
    expect(isUuidFormat("ses_12345")).toBe(false);
    expect(isUuidFormat("")).toBe(false);
    expect(isUuidFormat(null)).toBe(false);
    expect(isUuidFormat(undefined)).toBe(false);
  });
});

describe("detectAgentTypeFromText", () => {
  it("识别 zcode 模板名中的模型厂商后缀，不会被误判成 mcode", () => {
    // zcode 模板名带 MiniMax 后缀，小写后含 "minimax"，必须优先命中 zcode
    expect(detectAgentTypeFromText("zcode minimax-m3.1-flash")).toBe("zcode");
    expect(detectAgentTypeFromText("zcode MiniMax-M3.1-Flash")).toBe("zcode");
    expect(detectAgentTypeFromText("zcode MiniMax-M4")).toBe("zcode");
    expect(detectAgentTypeFromText("zcode minimax-m4 --model loom/MiniMax-M4")).toBe("zcode");
  });

  it("识别 mcode 终端", () => {
    expect(detectAgentTypeFromText("mcode minimax-m3.1-flash")).toBe("mcode");
    expect(detectAgentTypeFromText("c:\\users\\me\\.minimax-code\\mcode.cmd")).toBe("mcode");
  });

  it("识别 traecli 终端（优先于 agy）", () => {
    expect(detectAgentTypeFromText("C:\\Users\\me\\AppData\\Local\\Programs\\TraeCLI\\bin\\trae-cli.cmd --permission-mode auto")).toBe("traecli");
    expect(detectAgentTypeFromText("traecli --resume=abc")).toBe("traecli");
    expect(detectAgentTypeFromText("trae cli")).toBe("traecli");
    expect(isTraecliText("Trae ds1214")).toBe(false);
  });

  it("解析 traecli 可执行命令名（保留已有或从工具列表提取）", () => {
    expect(resolveTraecliCommand(undefined, "trae-cli --resume=123")).toBe("trae-cli");
    expect(resolveTraecliCommand([{ name: "Trae", path: "C:\\Tools\\trae-cli.cmd" }])).toBe("trae-cli");
    expect(resolveTraecliCommand([{ name: "other", path: "opencode" }])).toBe("traecli");
  });

  it("识别 agy 与 opencode 终端", () => {
    expect(detectAgentTypeFromText("agy gemini-4-hydrogen-high")).toBe("agy");
    expect(detectAgentTypeFromText("antigravity-cli")).toBe("agy");
    expect(detectAgentTypeFromText("opencode")).toBe("opencode");
  });

  it("非 Agent 终端返回 undefined", () => {
    expect(detectAgentTypeFromText("powershell -NoLogo")).toBeUndefined();
    expect(detectAgentTypeFromText("")).toBeUndefined();
    expect(detectAgentTypeFromText(undefined)).toBeUndefined();
    expect(detectAgentTypeFromText(null)).toBeUndefined();
  });
});

describe("splitCommandLine & formatCommandLine", () => {
  it("保留含空格的 Windows 路径与引号参数", () => {
    const parts = splitCommandLine('"C:\\Program Files\\nodejs\\node.exe" "my script.js" --flag \'val with space\'');
    expect(parts).toEqual([
      "C:\\Program Files\\nodejs\\node.exe",
      "my script.js",
      "--flag",
      "val with space",
    ]);
  });

  it("处理空串、多余空白与引号往返一致", () => {
    expect(splitCommandLine("   ")).toEqual([]);
    const raw = ["C:\\Program Files\\Tool\\app.exe", "--name", "hello world", "-y"];
    const text = formatCommandLine(raw);
    expect(text).toBe('"C:\\Program Files\\Tool\\app.exe" --name "hello world" -y');
    expect(splitCommandLine(text)).toEqual(raw);
  });
});

describe("parseEnvText & maskSensitiveEnvValue", () => {
  it("解析多行环境变量并支持注释、export/$env:/set 前缀与引号剥离", () => {
    const input = [
      "# comment line",
      "// another comment",
      "",
      "export ANTHROPIC_API_KEY=\"sk-ant-123456\"",
      "$env:GOOGLE_GEMINI_BASE_URL='https://example.com/v1beta?foo=bar&baz=1'",
      "set CUSTOM_TOKEN=abc==def",
      "NO_EQUALS_LINE",
      "   =missing_key",
      "ANTHROPIC_API_KEY=sk-ant-override",
    ].join("\n");

    expect(parseEnvText(input)).toEqual([
      { k: "ANTHROPIC_API_KEY", v: "sk-ant-override" },
      { k: "GOOGLE_GEMINI_BASE_URL", v: "https://example.com/v1beta?foo=bar&baz=1" },
      { k: "CUSTOM_TOKEN", v: "abc==def" },
    ]);
  });

  it("敏感环境变量值自动脱敏，非敏感值原样显示", () => {
    expect(maskSensitiveEnvValue("OPENAI_API_KEY", "sk-1234567890")).toBe("sk-••••90");
    expect(maskSensitiveEnvValue("AUTH_TOKEN", "abc")).toBe("••••••");
    expect(maskSensitiveEnvValue("BASE_URL", "https://api.example.com")).toBe("https://api.example.com");
  });
});
