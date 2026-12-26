import { describe, it, expect, vi, beforeEach } from "vitest";
import { invoke } from "@tauri-apps/api/core";

const mockInvoke = invoke as ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.clearAllMocks();
});

describe("api - CLI Tools", () => {
  it("getCliTools calls invoke with correct command", async () => {
    mockInvoke.mockResolvedValueOnce([]);
    const { getCliTools } = await import("../api");
    const result = await getCliTools();
    expect(mockInvoke).toHaveBeenCalledWith("get_cli_tools");
    expect(result).toEqual([]);
  });

  it("importCliTool calls invoke with path", async () => {
    mockInvoke.mockResolvedValueOnce({ id: "1", name: "git" });
    const { importCliTool } = await import("../api");
    const result = await importCliTool("/usr/bin/git");
    expect(mockInvoke).toHaveBeenCalledWith("import_cli_tool", { path: "/usr/bin/git" });
    expect(result.name).toBe("git");
  });

  it("syncKnownAgentTools calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce([]);
    const { syncKnownAgentTools } = await import("../api");
    const result = await syncKnownAgentTools();
    expect(mockInvoke).toHaveBeenCalledWith("sync_known_agent_tools");
    expect(result).toEqual([]);
  });

  it("resolveOrRegisterCliTool calls invoke with command", async () => {
    mockInvoke.mockResolvedValueOnce({ id: "2", name: "opencode" });
    const { resolveOrRegisterCliTool } = await import("../api");
    const result = await resolveOrRegisterCliTool("opencode");
    expect(mockInvoke).toHaveBeenCalledWith("resolve_or_register_cli_tool", { command: "opencode" });
    expect(result.name).toBe("opencode");
  });

  it("scanPathEnv calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce([]);
    const { scanPathEnv } = await import("../api");
    await scanPathEnv();
    expect(mockInvoke).toHaveBeenCalledWith("scan_path_env");
  });

  it("scanDirectory calls invoke with path", async () => {
    mockInvoke.mockResolvedValueOnce([]);
    const { scanDirectory } = await import("../api");
    await scanDirectory("/usr/local/bin");
    expect(mockInvoke).toHaveBeenCalledWith("scan_directory", { path: "/usr/local/bin" });
  });

  it("deleteCliTool calls invoke with cliId", async () => {
    mockInvoke.mockResolvedValueOnce(undefined);
    const { deleteCliTool } = await import("../api");
    await deleteCliTool("cli-1");
    expect(mockInvoke).toHaveBeenCalledWith("delete_cli_tool", { cliId: "cli-1" });
  });

  it("reorderCliTools calls invoke with ids", async () => {
    mockInvoke.mockResolvedValueOnce(undefined);
    const { reorderCliTools } = await import("../api");
    await reorderCliTools(["a", "b"]);
    expect(mockInvoke).toHaveBeenCalledWith("reorder_cli_tools", { ids: ["a", "b"] });
  });

  it("updateCliEnv calls invoke with cliId and env", async () => {
    mockInvoke.mockResolvedValueOnce(undefined);
    const { updateCliEnv } = await import("../api");
    await updateCliEnv("cli-1", { KEY: "val" });
    expect(mockInvoke).toHaveBeenCalledWith("update_cli_env", { cliId: "cli-1", env: { KEY: "val" } });
  });

  it("updateCliArgs calls invoke with cliId and args", async () => {
    mockInvoke.mockResolvedValueOnce(undefined);
    const { updateCliArgs } = await import("../api");
    await updateCliArgs("cli-1", ["--verbose"]);
    expect(mockInvoke).toHaveBeenCalledWith("update_cli_args", { cliId: "cli-1", args: ["--verbose"] });
  });
});

describe("api - Categories", () => {
  it("createCategory calls invoke with name and desc", async () => {
    mockInvoke.mockResolvedValueOnce({ id: "c-1", name: "Dev", description: "" });
    const { createCategory } = await import("../api");
    const result = await createCategory("Dev", "");
    expect(mockInvoke).toHaveBeenCalledWith("create_category", { name: "Dev", desc: "" });
    expect(result.name).toBe("Dev");
  });

  it("deleteCategory calls invoke with catId", async () => {
    mockInvoke.mockResolvedValueOnce(undefined);
    const { deleteCategory } = await import("../api");
    await deleteCategory("c-1");
    expect(mockInvoke).toHaveBeenCalledWith("delete_category", { catId: "c-1" });
  });

  it("assignCliCategory calls invoke with cliId and catId", async () => {
    mockInvoke.mockResolvedValueOnce(undefined);
    const { assignCliCategory } = await import("../api");
    await assignCliCategory("cli-1", "c-1");
    expect(mockInvoke).toHaveBeenCalledWith("assign_cli_category", { cliId: "cli-1", catId: "c-1" });
  });

  it("updateCategory calls invoke with catId, name, desc", async () => {
    mockInvoke.mockResolvedValueOnce({ id: "c-1", name: "Updated", description: "new" });
    const { updateCategory } = await import("../api");
    const result = await updateCategory("c-1", "Updated", "new");
    expect(mockInvoke).toHaveBeenCalledWith("update_category", { catId: "c-1", name: "Updated", desc: "new" });
    expect(result.name).toBe("Updated");
  });

  it("smartClassify calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce([5, 3]);
    const { smartClassify } = await import("../api");
    const result = await smartClassify();
    expect(mockInvoke).toHaveBeenCalledWith("smart_classify");
    expect(result).toEqual([5, 3]);
  });
});

describe("api - Global Env Vars", () => {
  it("getGlobalEnvVars calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce([]);
    const { getGlobalEnvVars } = await import("../api");
    await getGlobalEnvVars();
    expect(mockInvoke).toHaveBeenCalledWith("get_global_env_vars");
  });

  it("createGlobalEnvVar calls invoke with fields", async () => {
    mockInvoke.mockResolvedValueOnce({ id: "e-1", key: "K", value: "V", description: "D" });
    const { createGlobalEnvVar } = await import("../api");
    const result = await createGlobalEnvVar("K", "V", "D");
    expect(mockInvoke).toHaveBeenCalledWith("create_global_env_var", { key: "K", value: "V", description: "D" });
    expect(result.key).toBe("K");
  });

  it("updateGlobalEnvVar calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce({ id: "e-1", key: "K", value: "V2", description: "D" });
    const { updateGlobalEnvVar } = await import("../api");
    const result = await updateGlobalEnvVar("e-1", "K", "V2", "D");
    expect(mockInvoke).toHaveBeenCalledWith("update_global_env_var", { id: "e-1", key: "K", value: "V2", description: "D" });
    expect(result.value).toBe("V2");
  });

  it("deleteGlobalEnvVar calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce(undefined);
    const { deleteGlobalEnvVar } = await import("../api");
    await deleteGlobalEnvVar("e-1");
    expect(mockInvoke).toHaveBeenCalledWith("delete_global_env_var", { id: "e-1" });
  });
});

describe("api - Templates", () => {
  it("getTemplates calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce([]);
    const { getTemplates } = await import("../api");
    await getTemplates();
    expect(mockInvoke).toHaveBeenCalledWith("get_templates");
  });

  it("createTemplate calls invoke with all fields", async () => {
    mockInvoke.mockResolvedValueOnce({ id: "t-1", name: "Test", cli_id: "cli-1", args: [], env: {}, env_var_ids: [] });
    const { createTemplate } = await import("../api");
    const result = await createTemplate("cli-1", "Test", [], {}, [], "/tmp", "isolated");
    expect(mockInvoke).toHaveBeenCalledWith("create_template", {
      cliId: "cli-1", name: "Test", args: [], env: {}, envVarIds: [], pwd: "/tmp", envMode: "isolated",
    });
    expect(result.name).toBe("Test");
  });

  it("updateTemplate calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce({ id: "t-1", name: "Updated", cli_id: "cli-1", args: [], env: {}, env_var_ids: [] });
    const { updateTemplate } = await import("../api");
    const result = await updateTemplate("t-1", "Updated", [], {}, []);
    expect(mockInvoke).toHaveBeenCalledWith("update_template", {
      templateId: "t-1", name: "Updated", args: [], env: {}, envVarIds: [], pwd: undefined, envMode: undefined,
    });
    expect(result.name).toBe("Updated");
  });

  it("deleteTemplate calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce(undefined);
    const { deleteTemplate } = await import("../api");
    await deleteTemplate("t-1");
    expect(mockInvoke).toHaveBeenCalledWith("delete_template", { templateId: "t-1" });
  });

  it("reorderTemplates calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce(undefined);
    const { reorderTemplates } = await import("../api");
    await reorderTemplates(["a", "b"]);
    expect(mockInvoke).toHaveBeenCalledWith("reorder_templates", { ids: ["a", "b"] });
  });
});

describe("api - Process Lifecycle", () => {
  it("runCliTemplate calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce("inst-1");
    const { runCliTemplate } = await import("../api");
    const result = await runCliTemplate("t-1");
    expect(mockInvoke).toHaveBeenCalledWith("run_cli_template", { templateId: "t-1" });
    expect(result).toBe("inst-1");
  });

  it("killCliInstance calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce(undefined);
    const { killCliInstance } = await import("../api");
    await killCliInstance("inst-1");
    expect(mockInvoke).toHaveBeenCalledWith("kill_cli_instance", { instanceId: "inst-1" });
  });
});

describe("api - Language", () => {
  it("getLanguage calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce("zh");
    const { getLanguage } = await import("../api");
    const result = await getLanguage();
    expect(mockInvoke).toHaveBeenCalledWith("get_language");
    expect(result).toBe("zh");
  });

  it("setLanguage calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce(undefined);
    const { setLanguage } = await import("../api");
    await setLanguage("en");
    expect(mockInvoke).toHaveBeenCalledWith("set_language", { lang: "en" });
  });
});

describe("api - Theme & Font", () => {
  it("getTheme calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce("dark");
    const { getTheme } = await import("../api");
    const result = await getTheme();
    expect(mockInvoke).toHaveBeenCalledWith("get_theme");
    expect(result).toBe("dark");
  });

  it("setTheme calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce(undefined);
    const { setTheme } = await import("../api");
    await setTheme("day");
    expect(mockInvoke).toHaveBeenCalledWith("set_theme", { theme: "day" });
  });

  it("getProjectColumnAlign calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce("top");
    const { getProjectColumnAlign } = await import("../api");
    const result = await getProjectColumnAlign();
    expect(mockInvoke).toHaveBeenCalledWith("get_project_column_align");
    expect(result).toBe("top");
  });

  it("setProjectColumnAlign calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce(undefined);
    const { setProjectColumnAlign } = await import("../api");
    await setProjectColumnAlign("center");
    expect(mockInvoke).toHaveBeenCalledWith("set_project_column_align", { align: "center" });
  });

  it("getFontFamily calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce("Mono");
    const { getFontFamily } = await import("../api");
    const result = await getFontFamily();
    expect(mockInvoke).toHaveBeenCalledWith("get_font_family");
    expect(result).toBe("Mono");
  });

  it("setFontFamily calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce(undefined);
    const { setFontFamily } = await import("../api");
    await setFontFamily("Mono");
    expect(mockInvoke).toHaveBeenCalledWith("set_font_family", { font: "Mono" });
  });

  it("getFontSize calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce("14px");
    const { getFontSize } = await import("../api");
    const result = await getFontSize();
    expect(mockInvoke).toHaveBeenCalledWith("get_font_size");
    expect(result).toBe("14px");
  });

  it("setFontSize calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce(undefined);
    const { setFontSize } = await import("../api");
    await setFontSize("16px");
    expect(mockInvoke).toHaveBeenCalledWith("set_font_size", { size: "16px" });
  });

  it("getTerminalFontSize calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce("13px");
    const { getTerminalFontSize } = await import("../api");
    const result = await getTerminalFontSize();
    expect(mockInvoke).toHaveBeenCalledWith("get_terminal_font_size");
    expect(result).toBe("13px");
  });

  it("setTerminalFontSize calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce(undefined);
    const { setTerminalFontSize } = await import("../api");
    await setTerminalFontSize("14px");
    expect(mockInvoke).toHaveBeenCalledWith("set_terminal_font_size", { size: "14px" });
  });

  it("getTerminalFontFamily calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce("JetBrains Mono");
    const { getTerminalFontFamily } = await import("../api");
    const result = await getTerminalFontFamily();
    expect(mockInvoke).toHaveBeenCalledWith("get_terminal_font_family");
    expect(result).toBe("JetBrains Mono");
  });

  it("setTerminalFontFamily calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce(undefined);
    const { setTerminalFontFamily } = await import("../api");
    await setTerminalFontFamily("Fira Code");
    expect(mockInvoke).toHaveBeenCalledWith("set_terminal_font_family", { family: "Fira Code" });
  });

  it("getTerminalCjkFontFamily calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce("Sarasa Term SC");
    const { getTerminalCjkFontFamily } = await import("../api");
    const result = await getTerminalCjkFontFamily();
    expect(mockInvoke).toHaveBeenCalledWith("get_terminal_cjk_font_family");
    expect(result).toBe("Sarasa Term SC");
  });

  it("setTerminalCjkFontFamily calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce(undefined);
    const { setTerminalCjkFontFamily } = await import("../api");
    await setTerminalCjkFontFamily("LXGW WenKai Mono");
    expect(mockInvoke).toHaveBeenCalledWith("set_terminal_cjk_font_family", { family: "LXGW WenKai Mono" });
  });
});

describe("api - Projects", () => {
  it("getProjects calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce([]);
    const { getProjects } = await import("../api");
    await getProjects();
    expect(mockInvoke).toHaveBeenCalledWith("get_projects");
  });

  it("createProject calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce({ id: "p-1", name: "MyApp", root_path: "/app" });
    const { createProject } = await import("../api");
    const result = await createProject("MyApp", "/app");
    expect(mockInvoke).toHaveBeenCalledWith("create_project", { name: "MyApp", rootPath: "/app" });
    expect(result.name).toBe("MyApp");
  });

  it("deleteProject calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce(undefined);
    const { deleteProject } = await import("../api");
    await deleteProject("p-1");
    expect(mockInvoke).toHaveBeenCalledWith("delete_project", { id: "p-1" });
  });

  it("getProjectAgents calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce([]);
    const { getProjectAgents } = await import("../api");
    await getProjectAgents("p-1");
    expect(mockInvoke).toHaveBeenCalledWith("get_project_agents", { projectId: "p-1" });
  });

  it("spawnProjectAgent calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce("inst-1");
    const { spawnProjectAgent } = await import("../api");
    const result = await spawnProjectAgent("p-1", "npm", ["run", "test"], "inherit", {}, "/app");
    expect(mockInvoke).toHaveBeenCalledWith("spawn_project_agent", {
      projectId: "p-1", command: "npm", args: ["run", "test"], envMode: "inherit", customEnvs: {}, pwd: "/app",
    });
    expect(result).toBe("inst-1");
  });

  it("getAgentLogs calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce(["log1"]);
    const { getAgentLogs } = await import("../api");
    const result = await getAgentLogs("inst-1");
    expect(mockInvoke).toHaveBeenCalledWith("get_agent_logs", { instanceId: "inst-1" });
    expect(result).toEqual(["log1"]);
  });

  it("killAgentProcess calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce(undefined);
    const { killAgentProcess } = await import("../api");
    await killAgentProcess("inst-1");
    expect(mockInvoke).toHaveBeenCalledWith("kill_agent_process", { instanceId: "inst-1" });
  });

  it("bringAgentToForeground calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce(true);
    const { bringAgentToForeground } = await import("../api");
    const result = await bringAgentToForeground("inst-1");
    expect(mockInvoke).toHaveBeenCalledWith("bring_agent_to_foreground", { instanceId: "inst-1" });
    expect(result).toBe(true);
  });

  it("selectDirectory calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce("/path");
    const { selectDirectory } = await import("../api");
    const result = await selectDirectory();
    expect(mockInvoke).toHaveBeenCalledWith("select_directory");
    expect(result).toBe("/path");
  });

  it("reorderProjects calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce(undefined);
    const { reorderProjects } = await import("../api");
    await reorderProjects(["a", "b"]);
    expect(mockInvoke).toHaveBeenCalledWith("reorder_projects", { ids: ["a", "b"] });
  });

  it("getProjectSkills calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce([]);
    const { getProjectSkills } = await import("../api");
    await getProjectSkills("p-1");
    expect(mockInvoke).toHaveBeenCalledWith("get_project_skills", { projectId: "p-1" });
  });

  it("toggleProjectSkill calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce(undefined);
    const { toggleProjectSkill } = await import("../api");
    await toggleProjectSkill("p-1", "skill-x", true);
    expect(mockInvoke).toHaveBeenCalledWith("toggle_project_skill", {
      projectId: "p-1",
      skillName: "skill-x",
      enabled: true,
      scope: null,
    });
  });

  it("toggleProjectSkill passes explicit scope when provided", async () => {
    mockInvoke.mockResolvedValueOnce(undefined);
    const { toggleProjectSkill } = await import("../api");
    await toggleProjectSkill("p-1", "skill-x", false, "agents");
    expect(mockInvoke).toHaveBeenCalledWith("toggle_project_skill", {
      projectId: "p-1",
      skillName: "skill-x",
      enabled: false,
      scope: "agents",
    });
  });

  it("scanProjectAgentDocs calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce([]);
    const { scanProjectAgentDocs } = await import("../api");
    await scanProjectAgentDocs("p-1");
    expect(mockInvoke).toHaveBeenCalledWith("scan_project_agent_docs", { projectId: "p-1" });
  });

  it("createProjectAgentDoc calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce({ relative_path: "docs/guide.md", absolute_path: "/app/docs/guide.md", file_name: "guide.md" });
    const { createProjectAgentDoc } = await import("../api");
    const result = await createProjectAgentDoc("p-1", "docs/guide.md", "markdown");
    expect(mockInvoke).toHaveBeenCalledWith("create_project_agent_doc", { projectId: "p-1", relativePath: "docs/guide.md", docType: "markdown" });
    expect(result.file_name).toBe("guide.md");
  });
});

describe("api - Skill Hub & Project Context Flow", () => {
  it("skillHubUpsert calls invoke with optional fromDir", async () => {
    mockInvoke.mockResolvedValueOnce(undefined);
    const { skillHubUpsert } = await import("../api");
    await skillHubUpsert("", ["all"], true, null, null, "/tmp/local-skill");
    expect(mockInvoke).toHaveBeenCalledWith("skill_hub_upsert", {
      name: "",
      targets: ["all"],
      enabled: true,
      description: null,
      body: null,
      fromDir: "/tmp/local-skill",
    });
  });

  it("skillInspectDir calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce({ name: "my-skill", dir_path: "/tmp/my-skill", state: "enabled", files: [] });
    const { skillInspectDir } = await import("../api");
    const res = await skillInspectDir("/tmp/my-skill");
    expect(mockInvoke).toHaveBeenCalledWith("skill_inspect_dir", { dirPath: "/tmp/my-skill" });
    expect(res.name).toBe("my-skill");
  });

  it("importHubSkillToProject calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce({ name: "my-skill", scope: "agents" });
    const { importHubSkillToProject } = await import("../api");
    const res = await importHubSkillToProject("p-1", "my-skill");
    expect(mockInvoke).toHaveBeenCalledWith("import_hub_skill_to_project", {
      projectId: "p-1",
      skillName: "my-skill",
    });
    expect(res.name).toBe("my-skill");
  });

  it("promoteProjectSkillToHub calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce(undefined);
    const { promoteProjectSkillToHub } = await import("../api");
    await promoteProjectSkillToHub("p-1", "my-skill", "agents");
    expect(mockInvoke).toHaveBeenCalledWith("promote_project_skill_to_hub", {
      projectId: "p-1",
      skillName: "my-skill",
      scope: "agents",
    });
  });

  it("deleteProjectSkill calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce(undefined);
    const { deleteProjectSkill } = await import("../api");
    await deleteProjectSkill("p-1", "my-skill", "agents");
    expect(mockInvoke).toHaveBeenCalledWith("delete_project_skill", {
      projectId: "p-1",
      skillName: "my-skill",
      scope: "agents",
    });
  });
});

describe("api - Autostart", () => {
  it("getAutostart calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce(true);
    const { getAutostart } = await import("../api");
    const result = await getAutostart();
    expect(mockInvoke).toHaveBeenCalledWith("get_autostart");
    expect(result).toBe(true);
  });

  it("setAutostart calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce(undefined);
    const { setAutostart } = await import("../api");
    await setAutostart(true);
    expect(mockInvoke).toHaveBeenCalledWith("set_autostart", { enabled: true });
  });
});

describe("api - File Explorer", () => {
  it("listProjectFiles calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce([]);
    const { listProjectFiles } = await import("../api");
    await listProjectFiles("/app");
    expect(mockInvoke).toHaveBeenCalledWith("list_project_files", { dirPath: "/app" });
  });

  it("openFileWithSystem calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce(undefined);
    const { openFileWithSystem } = await import("../api");
    await openFileWithSystem("/app/file.txt");
    expect(mockInvoke).toHaveBeenCalledWith("open_file_with_system", { filePath: "/app/file.txt" });
  });

  it("openInManager calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce(undefined);
    const { openInManager } = await import("../api");
    await openInManager("/app");
    expect(mockInvoke).toHaveBeenCalledWith("open_in_manager", { itemPath: "/app" });
  });

  it("deleteFileEntry calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce(undefined);
    const { deleteFileEntry } = await import("../api");
    await deleteFileEntry("/app/file.txt", false);
    expect(mockInvoke).toHaveBeenCalledWith("delete_file_entry", { filePath: "/app/file.txt", isDir: false });
  });

  it("readTextFile calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce("file content");
    const { readTextFile } = await import("../api");
    const result = await readTextFile("/app/file.txt");
    expect(mockInvoke).toHaveBeenCalledWith("read_text_file", { filePath: "/app/file.txt" });
    expect(result).toBe("file content");
  });

  it("writeTextFile calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce(undefined);
    const { writeTextFile } = await import("../api");
    await writeTextFile("/app/file.txt", "content");
    expect(mockInvoke).toHaveBeenCalledWith("write_text_file", { filePath: "/app/file.txt", content: "content" });
  });

  it("openUrl calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce(undefined);
    const { openUrl } = await import("../api");
    await openUrl("https://example.com");
    expect(mockInvoke).toHaveBeenCalledWith("open_url", { url: "https://example.com" });
  });

  it("getSkippedVersion calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce(null);
    const { getSkippedVersion } = await import("../api");
    const result = await getSkippedVersion();
    expect(mockInvoke).toHaveBeenCalledWith("get_skipped_version");
    expect(result).toBeNull();
  });

  it("setSkippedVersion calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce(undefined);
    const { setSkippedVersion } = await import("../api");
    await setSkippedVersion("0.4.0");
    expect(mockInvoke).toHaveBeenCalledWith("set_skipped_version", { version: "0.4.0" });
  });

  it("getUpdateCheckInterval calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce("1h");
    const { getUpdateCheckInterval } = await import("../api");
    const result = await getUpdateCheckInterval();
    expect(mockInvoke).toHaveBeenCalledWith("get_update_check_interval");
    expect(result).toBe("1h");
  });

  it("setUpdateCheckInterval calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce(undefined);
    const { setUpdateCheckInterval } = await import("../api");
    await setUpdateCheckInterval("30min");
    expect(mockInvoke).toHaveBeenCalledWith("setUpdateCheckInterval" in mockInvoke ? "set_update_check_interval" : "set_update_check_interval", { interval: "30min" });
  });

  it("getSelectedProjectId calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce("proj-1");
    const { getSelectedProjectId } = await import("../api");
    const res = await getSelectedProjectId();
    expect(mockInvoke).toHaveBeenCalledWith("get_selected_project_id");
    expect(res).toBe("proj-1");
  });

  it("saveSelectedProjectId calls invoke with projectId", async () => {
    mockInvoke.mockResolvedValueOnce(undefined);
    const { saveSelectedProjectId } = await import("../api");
    await saveSelectedProjectId("proj-1");
    expect(mockInvoke).toHaveBeenCalledWith("save_selected_project_id", { projectId: "proj-1" });
  });

  it("getProjectTerminals calls invoke with projectId", async () => {
    mockInvoke.mockResolvedValueOnce([]);
    const { getProjectTerminals } = await import("../api");
    const res = await getProjectTerminals("proj-1");
    expect(mockInvoke).toHaveBeenCalledWith("get_project_terminals", { projectId: "proj-1" });
    expect(res).toEqual([]);
  });

  it("saveProjectTerminals calls invoke with projectId and terminals", async () => {
    mockInvoke.mockResolvedValueOnce(undefined);
    const { saveProjectTerminals } = await import("../api");
    const terminals = [
      { id: "t1", title: "Terminal 1", cwd: "/test", is_opencode: false },
    ];
    await saveProjectTerminals("proj-1", terminals);
    expect(mockInvoke).toHaveBeenCalledWith("save_project_terminals", { projectId: "proj-1", terminals });
  });

  it("getProjectLayout calls invoke with projectId", async () => {
    mockInvoke.mockResolvedValueOnce("1x2");
    const { getProjectLayout } = await import("../api");
    const res = await getProjectLayout("proj-1");
    expect(mockInvoke).toHaveBeenCalledWith("get_project_layout", { projectId: "proj-1" });
    expect(res).toBe("1x2");
  });

  it("saveProjectLayout calls invoke with projectId and layout", async () => {
    mockInvoke.mockResolvedValueOnce(undefined);
    const { saveProjectLayout } = await import("../api");
    await saveProjectLayout("proj-1", "1x2");
    expect(mockInvoke).toHaveBeenCalledWith("save_project_layout", { projectId: "proj-1", layout: "1x2" });
  });

  it("getProjectTerminalSlots calls invoke with projectId", async () => {
    mockInvoke.mockResolvedValueOnce(["t2", null]);
    const { getProjectTerminalSlots } = await import("../api");
    const res = await getProjectTerminalSlots("proj-1");
    expect(mockInvoke).toHaveBeenCalledWith("get_project_terminal_slots", { projectId: "proj-1" });
    expect(res).toEqual(["t2", null]);
  });

  it("saveProjectTerminalSlots calls invoke with projectId and slots", async () => {
    mockInvoke.mockResolvedValueOnce(undefined);
    const { saveProjectTerminalSlots } = await import("../api");
    await saveProjectTerminalSlots("proj-1", ["t2", "t1"]);
    expect(mockInvoke).toHaveBeenCalledWith("save_project_terminal_slots", {
      projectId: "proj-1",
      slots: ["t2", "t1"],
    });
  });

  it("getProjectSplitWeights calls invoke with projectId", async () => {
    const weights = { "2x1": { col: [1.4, 0.6], row: [1, 1] } };
    mockInvoke.mockResolvedValueOnce(weights);
    const { getProjectSplitWeights } = await import("../api");
    const res = await getProjectSplitWeights("proj-1");
    expect(mockInvoke).toHaveBeenCalledWith("get_project_split_weights", { projectId: "proj-1" });
    expect(res).toEqual(weights);
  });

  it("saveProjectSplitWeights calls invoke with projectId and weights", async () => {
    const weights = { "2x1": { col: [1.4, 0.6], row: [1, 1] } };
    mockInvoke.mockResolvedValueOnce(undefined);
    const { saveProjectSplitWeights } = await import("../api");
    await saveProjectSplitWeights("proj-1", weights);
    expect(mockInvoke).toHaveBeenCalledWith("save_project_split_weights", {
      projectId: "proj-1",
      weights,
    });
  });

  it("clearProjectTerminals calls invoke with projectId", async () => {
    mockInvoke.mockResolvedValueOnce(undefined);
    const { clearProjectTerminals } = await import("../api");
    await clearProjectTerminals("proj-1");
    expect(mockInvoke).toHaveBeenCalledWith("clear_project_terminals", { projectId: "proj-1" });
  });

  it("getRestoreTerminals calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce(true);
    const { getRestoreTerminals } = await import("../api");
    const res = await getRestoreTerminals();
    expect(mockInvoke).toHaveBeenCalledWith("get_restore_terminals");
    expect(res).toBe(true);
  });

  it("setRestoreTerminals calls invoke with enabled", async () => {
    mockInvoke.mockResolvedValueOnce(undefined);
    const { setRestoreTerminals } = await import("../api");
    await setRestoreTerminals(false);
    expect(mockInvoke).toHaveBeenCalledWith("set_restore_terminals", { enabled: false });
  });

  it("openProjectWindow calls invoke with projectId and title", async () => {
    mockInvoke.mockResolvedValueOnce(undefined);
    const { openProjectWindow } = await import("../api");
    await openProjectWindow("proj-123", "My Project");
    expect(mockInvoke).toHaveBeenCalledWith("open_project_window", {
      projectId: "proj-123",
      title: "My Project",
    });
  });

  it("getOpenProjectWindows calls invoke and returns string array", async () => {
    mockInvoke.mockResolvedValueOnce(["proj-1", "proj-2"]);
    const { getOpenProjectWindows } = await import("../api");
    const result = await getOpenProjectWindows();
    expect(mockInvoke).toHaveBeenCalledWith("get_open_project_windows");
    expect(result).toEqual(["proj-1", "proj-2"]);
  });

  it("getAgentNotificationEnabled calls invoke", async () => {
    mockInvoke.mockResolvedValueOnce(true);
    const { getAgentNotificationEnabled } = await import("../api");
    const res = await getAgentNotificationEnabled();
    expect(mockInvoke).toHaveBeenCalledWith("get_agent_notification_enabled");
    expect(res).toBe(true);
  });

  it("setAgentNotificationEnabled calls invoke with enabled", async () => {
    mockInvoke.mockResolvedValueOnce(undefined);
    const { setAgentNotificationEnabled } = await import("../api");
    await setAgentNotificationEnabled(false);
    expect(mockInvoke).toHaveBeenCalledWith("set_agent_notification_enabled", { enabled: false });
  });

  it("pollAgentState calls invoke with default foreground status and arguments", async () => {
    mockInvoke.mockResolvedValueOnce(null);
    const { pollAgentState } = await import("../api");
    await pollAgentState("C:/proj", "pty-1", "opencode", "MyProject", "Term-1");
    expect(mockInvoke).toHaveBeenCalledWith("poll_agent_state", expect.objectContaining({
      workspaceDir: "C:/proj",
      ptySessionId: "pty-1",
      agentType: "opencode",
      projectName: "MyProject",
      terminalTitle: "Term-1",
    }));
  });

  it("pollAgentState respects explicit isWindowFocused parameter", async () => {
    mockInvoke.mockResolvedValueOnce(null);
    const { pollAgentState } = await import("../api");
    await pollAgentState("C:/proj", "pty-1", "opencode", "MyProject", "Term-1", false);
    expect(mockInvoke).toHaveBeenCalledWith("poll_agent_state", {
      workspaceDir: "C:/proj",
      ptySessionId: "pty-1",
      agentType: "opencode",
      projectName: "MyProject",
      terminalTitle: "Term-1",
      isWindowFocused: false,
    });
  });

  it("getProjectAgentHistory passes default and explicit pagination args", async () => {
    const page = { items: [], total: 25, has_more: true };
    mockInvoke.mockResolvedValueOnce(page);
    const { getProjectAgentHistory } = await import("../api");
    const res = await getProjectAgentHistory("proj-1");
    expect(mockInvoke).toHaveBeenCalledWith("get_project_agent_history", {
      projectId: "proj-1",
      offset: 0,
      limit: 20,
    });
    expect(res).toEqual(page);

    mockInvoke.mockResolvedValueOnce({ items: [], total: 25, has_more: false });
    await getProjectAgentHistory("proj-1", 20, 20);
    expect(mockInvoke).toHaveBeenCalledWith("get_project_agent_history", {
      projectId: "proj-1",
      offset: 20,
      limit: 20,
    });
  });

  it("hubSync passes server filter and hubProbeEntry passes name", async () => {
    mockInvoke.mockResolvedValueOnce({ actions: [], written: 0, removed: 0, skipped: 0, failed: 0 });
    const { hubSync, hubProbeEntry } = await import("../api");
    await hubSync("zcode", true, "tavily");
    expect(mockInvoke).toHaveBeenCalledWith("hub_sync", { agent: "zcode", server: "tavily", force: true });

    mockInvoke.mockResolvedValueOnce({ agent: "hub", name: "tavily", state: "alive", code: "", detail: "", latency_ms: 10 });
    await hubProbeEntry("tavily");
    expect(mockInvoke).toHaveBeenCalledWith("hub_probe_entry", { name: "tavily" });
  });

  it("skillHub API helpers call expected Tauri commands", async () => {
    const {
      skillHubOverview,
      skillHubUpsert,
      skillHubDelete,
      skillHubSync,
      skillHubCollect,
      skillHubSetGroup,
      skillHubRenameGroup,
      skillHubSetEnabledBatch,
    } = await import("../api");

    mockInvoke.mockResolvedValueOnce({ hub_file: "", ledger_file: "", skills_dir: "", skills: [] });
    await skillHubOverview();
    expect(mockInvoke).toHaveBeenCalledWith("skill_hub_overview");

    mockInvoke.mockResolvedValueOnce("/path/SKILL.md");
    await skillHubUpsert("my-skill", ["zcode"], true, "desc", "# body");
    expect(mockInvoke).toHaveBeenCalledWith("skill_hub_upsert", {
      name: "my-skill",
      description: "desc",
      body: "# body",
      targets: ["zcode"],
      enabled: true,
      fromDir: null,
    });

    mockInvoke.mockResolvedValueOnce(true);
    await skillHubDelete("my-skill");
    expect(mockInvoke).toHaveBeenCalledWith("skill_hub_delete", { name: "my-skill" });

    mockInvoke.mockResolvedValueOnce({ actions: [], written: 1, removed: 0, skipped: 0, failed: 0 });
    await skillHubSync("zcode", true, "my-skill");
    expect(mockInvoke).toHaveBeenCalledWith("skill_hub_sync", { agent: "zcode", skill: "my-skill", force: true });

    mockInvoke.mockResolvedValueOnce({ imported: 1, names: ["s"], skipped_existing: 0, skipped_disabled: 0, conflicts: 0, failed: 0 });
    await skillHubCollect();
    expect(mockInvoke).toHaveBeenCalledWith("skill_hub_collect");

    mockInvoke.mockResolvedValueOnce(2);
    await skillHubSetGroup(["a", "b"], "Workflow");
    expect(mockInvoke).toHaveBeenCalledWith("skill_hub_set_group", { names: ["a", "b"], group: "Workflow" });

    mockInvoke.mockResolvedValueOnce(2);
    await skillHubRenameGroup("Workflow", "Core");
    expect(mockInvoke).toHaveBeenCalledWith("skill_hub_rename_group", { oldGroup: "Workflow", newGroup: "Core" });

    mockInvoke.mockResolvedValueOnce(2);
    await skillHubSetEnabledBatch(["a", "b"], false);
    expect(mockInvoke).toHaveBeenCalledWith("skill_hub_set_enabled_batch", { names: ["a", "b"], enabled: false });
  });

  it("mcpRegistry API helpers call expected Tauri commands", async () => {
    const {
      mcpRegistryGetSettings,
      mcpRegistrySaveSettings,
      mcpRegistrySearch,
      mcpRegistryRefreshRuntimes,
    } = await import("../api");

    const settings = {
      default_source: "curated" as const,
      custom_url: null,
      last_sync_targets: ["all"],
      detected_runtimes: ["npx"],
    };
    mockInvoke.mockResolvedValueOnce(settings);
    const got = await mcpRegistryGetSettings();
    expect(mockInvoke).toHaveBeenCalledWith("mcp_registry_get_settings");
    expect(got).toEqual(settings);

    const updated = { default_source: "custom" as const, custom_url: "https://mcp.example.com", last_sync_targets: ["mcode"] };
    mockInvoke.mockResolvedValueOnce(updated);
    await mcpRegistrySaveSettings(updated);
    expect(mockInvoke).toHaveBeenCalledWith("mcp_registry_save_settings", { settings: updated });

    const page = { source: "github", items: [], next_cursor: null, total_count: 0, available_runtimes: ["npx"] };
    mockInvoke.mockResolvedValueOnce(page);
    await mcpRegistrySearch("github", "context7", "c1", 20, null);
    expect(mockInvoke).toHaveBeenCalledWith("mcp_registry_search", {
      source: "github",
      query: "context7",
      cursor: "c1",
      limit: 20,
      customUrl: null,
    });

    mockInvoke.mockResolvedValueOnce(["npx", "uvx"]);
    const rt = await mcpRegistryRefreshRuntimes();
    expect(mockInvoke).toHaveBeenCalledWith("mcp_registry_refresh_runtimes");
    expect(rt).toEqual(["npx", "uvx"]);
  });
});

describe("api - Error Propagation", () => {
  it("propagates invoke error", async () => {
    mockInvoke.mockRejectedValueOnce(new Error("backend error"));
    const { getCliTools } = await import("../api");
    await expect(getCliTools()).rejects.toThrow("backend error");
  });
});
