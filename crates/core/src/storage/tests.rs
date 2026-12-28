use super::error::StorageError;
use super::manager::{load_config, save_config};
use super::models::{AppConfig, Category, CliTool, Template};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use uuid::Uuid;

fn run_test_with_temp_config<F>(f: F)
where
    F: FnOnce(&Path),
{
    let _lock = crate::ENV_TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());

    let temp_dir = tempfile::tempdir().expect("Failed to create temp directory");
    let temp_config_path = temp_dir.path().join("loom.json");

    std::env::set_var("LOOM_CONFIG_PATH", &temp_config_path);

    // Run the test
    f(&temp_config_path);

    // Clean up
    std::env::remove_var("LOOM_CONFIG_PATH");
}

#[test]
fn test_serialization_fidelity() {
    let mut custom_env = HashMap::new();
    custom_env.insert("GIT_DIR".to_string(), ".git".to_string());

    let tool_uuid = "753b8118-2041-4770-b74c-47dbdf0e806c".to_string();
    let tool = CliTool {
        id: tool_uuid.clone(),
        name: "git".to_string(),
        path: PathBuf::from("/usr/bin/git"),
        version: "2.40.1".to_string(),
        category_id: Some("category-dev".to_string()),
        custom_env,
        custom_args: Vec::new(),
        is_agent: false,
        alias: None,
    };

    let category = Category {
        id: "category-dev".to_string(),
        name: "Development".to_string(),
        description: "Tools for software development".to_string(),
    };

    let mut template_env = HashMap::new();
    template_env.insert("GIT_PAGER".to_string(), "cat".to_string());

    let template = Template {
        id: "template-git-status".to_string(),
        cli_id: tool_uuid,
        name: "git status".to_string(),
        args: vec!["status".to_string(), "-sb".to_string()],
        env: template_env,
        env_var_ids: Vec::new(),
        pwd: Some(PathBuf::from("/projects/my-app")),
        last_run: Some("1687258210".to_string()),
        env_mode: None,
        color: None,
    };

let original = AppConfig {
		cli_tools: vec![tool],
		categories: vec![category],
		templates: vec![template],
		env_vars: Vec::new(),
		language: "zh".to_string(),
		theme: "gray".to_string(),
		font_family: "Plus Jakarta Sans".to_string(),
		font_size: "15px".to_string(),
		terminal_font_size: "13px".to_string(),
		terminal_font_family: "Consolas, \"Courier New\", monospace".to_string(),
		terminal_cjk_font_family: "Sarasa Term SC".to_string(),
		project_column_align: "top".to_string(),
		projects: Vec::new(),
		agent_instances: Vec::new(),
		global_skills: Vec::new(),
		autostart: false,
		skipped_version: None,
		skipped_agent_versions: HashMap::new(),
		last_version: None,
		update_check_interval: String::new(),
		has_onboarded: false,
		sidebar_width: 170,
		bottom_panel_mode: "embedded".to_string(),
		bottom_panel_height: 0,
		restore_terminals: true,
		shell_border_enabled: false,
		shell_border_color: "#8b5cf6".to_string(),
		shell_border_width: "1px".to_string(),
		agent_notification_enabled: true,
		window_material: "acrylic".to_string(),
		window_opacity: 88,
		agent_skill_map: HashMap::new(),
		floating_sidebar_enabled: true,
		floating_sidebar_position: "right".to_string(),
		left_panel_enabled: true,
		right_panel_enabled: false,
		top_panel_enabled: false,
		bottom_panel_enabled: false,
		right_sidebar_width: 170,
	};

    // Serialize
    let serialized = serde_json::to_string_pretty(&original).expect("Failed to serialize");

    // Deserialize
    let deserialized: AppConfig = serde_json::from_str(&serialized).expect("Failed to deserialize");

    // Equality verification
    assert_eq!(original, deserialized);
}

#[test]
fn test_default_initialization() {
    run_test_with_temp_config(|config_path| {
        assert!(!config_path.exists());

        let loaded = load_config().expect("failed to load config");
        assert_eq!(loaded, AppConfig::default());

        assert!(config_path.exists());
        let file_content = fs::read_to_string(config_path).expect("failed to read written config");
        let parsed: serde_json::Value =
            serde_json::from_str(&file_content).expect("written config is not valid JSON");

        // Verify it has empty lists
        assert_eq!(parsed["cli_tools"], serde_json::json!([]));
        assert_eq!(parsed["categories"], serde_json::json!([]));
        assert_eq!(parsed["templates"], serde_json::json!([]));
    });
}

#[test]
fn test_atomic_save_load_roundtrip() {
    run_test_with_temp_config(|_config_path| {
        let mut config = load_config().expect("failed to load config");

        // Modify configuration
        let new_tool = CliTool {
            id: Uuid::new_v4().to_string(),
            name: "test-tool".to_string(),
            path: PathBuf::from("/path/to/tool"),
            version: "1.0.0".to_string(),
            category_id: None,
            custom_env: HashMap::new(),
            custom_args: Vec::new(),
            is_agent: false,
            alias: None,
        };
        config.cli_tools.push(new_tool);

        save_config(&config).expect("failed to save config");

        let loaded = load_config().expect("failed to reload config");
        assert_eq!(loaded, config);
    });
}

#[test]
fn test_malformed_json_error() {
    run_test_with_temp_config(|config_path| {
        fs::write(config_path, "invalid json { [").expect("failed to write malformed json");

        let result = load_config();
        assert!(result.is_err());
        match result.unwrap_err() {
            StorageError::SerializationError(_) => {} // expected
            other => panic!(
                "expected StorageError::SerializationError error, got: {:?}",
                other
            ),
        }
    });
}

#[test]
fn test_crash_safety_on_failed_write() {
    run_test_with_temp_config(|config_path| {
        // 1. Save a valid configuration first
        let mut original_config = AppConfig::default();
        original_config.cli_tools.push(CliTool {
            id: Uuid::new_v4().to_string(),
            name: "original-tool".to_string(),
            path: PathBuf::from("/path/to/original"),
            version: "1.0.0".to_string(),
            category_id: None,
            custom_env: HashMap::new(),
            custom_args: Vec::new(),
            is_agent: false,
            alias: None,
        });
        save_config(&original_config).expect("failed to save original config");

        // 2. Create a directory where the temp file path is expected.
        // This will cause fs::File::create(temp_path) to fail because
        // a directory exists at that path.
        let temp_path = config_path.with_extension("tmp");
        fs::create_dir(&temp_path).expect("failed to create dummy temp dir");

        // 3. Attempt to save a modified configuration
        let mut modified_config = original_config.clone();
        modified_config.cli_tools[0].name = "modified-tool".to_string();

        let save_result = save_config(&modified_config);
        assert!(save_result.is_err());

        // 4. Verify that the original config remains intact
        let loaded_config = load_config().expect("failed to load config");
        assert_eq!(loaded_config, original_config);

        // Cleanup the directory so temp_dir deletion works cleanly
        let _ = fs::remove_dir(&temp_path);
    });
}

#[test]
fn test_get_set_theme() {
    run_test_with_temp_config(|_config_path| {
        use super::manager::{get_theme, set_theme};

        // Default theme should be "gray"
        let default_theme = get_theme().expect("Failed to get default theme");
        assert_eq!(default_theme, "gray");

        // Set and get theme
        set_theme("day".to_string()).expect("Failed to set theme");
        let updated_theme = get_theme().expect("Failed to get updated theme");
        assert_eq!(updated_theme, "day");
    });
}

#[test]
fn test_get_set_window_material_and_opacity() {
    run_test_with_temp_config(|_config_path| {
        use super::manager::{
            get_window_material, get_window_opacity, set_window_material, set_window_opacity,
        };

        assert_eq!(get_window_material().expect("default material"), "acrylic");
        assert_eq!(get_window_opacity().expect("default opacity"), 88);

        set_window_material("off".to_string()).expect("set off");
        assert_eq!(get_window_material().expect("get off"), "off");

        set_window_material("acrylic".to_string()).expect("set acrylic");
        assert_eq!(get_window_material().expect("get acrylic"), "acrylic");

        set_window_material("none".to_string()).expect("set none -> off");
        assert_eq!(get_window_material().expect("get off"), "off");

        set_window_material("mica".to_string()).expect("set mica -> off");
        assert_eq!(get_window_material().expect("get off fallback"), "off");

        set_window_material("unknown".to_string()).expect("set unknown -> off");
        assert_eq!(get_window_material().expect("get unknown fallback"), "off");

        set_window_opacity(10).expect("clamp low");
        assert_eq!(get_window_opacity().expect("get low clamped"), 30);

        set_window_opacity(120).expect("clamp high");
        assert_eq!(get_window_opacity().expect("get high clamped"), 100);

        set_window_opacity(55).expect("set 55");
        assert_eq!(get_window_opacity().expect("get 55"), 55);
    });
}

#[test]
fn test_get_set_skipped_version() {
    run_test_with_temp_config(|_config_path| {
        use super::manager::{get_skipped_version, set_skipped_version};

        // Default should be None
        let default_version = get_skipped_version().expect("Failed to get default skipped version");
        assert_eq!(default_version, None);

        // Set a skipped version
        set_skipped_version(Some("0.2.1".to_string()))
            .expect("Failed to set skipped version");
        let updated = get_skipped_version().expect("Failed to get updated skipped version");
        assert_eq!(updated, Some("0.2.1".to_string()));

        // Clear by setting None
        set_skipped_version(None).expect("Failed to clear skipped version");
        let cleared = get_skipped_version().expect("Failed to get cleared skipped version");
        assert_eq!(cleared, None);
    });
}

#[test]
fn test_skipped_version_persistence() {
    run_test_with_temp_config(|_config_path| {
        use super::manager::{get_skipped_version, set_skipped_version};

        // Set version
        set_skipped_version(Some("1.0.0-rc.3".to_string()))
            .expect("Failed to set skipped version");

        // Read directly from config to verify persistence
        let config = load_config().expect("Failed to load config");
        assert_eq!(config.skipped_version, Some("1.0.0-rc.3".to_string()));

        // Reload via getter (simulates fresh load)
        let reloaded = get_skipped_version().expect("Failed to reload skipped version");
        assert_eq!(reloaded, Some("1.0.0-rc.3".to_string()));
    });
}

#[test]
fn test_get_set_last_version() {
    run_test_with_temp_config(|_config_path| {
        use super::manager::{get_last_version, set_last_version};

        // Default should be None
        let default_version = get_last_version().expect("Failed to get default last version");
        assert_eq!(default_version, None);

        // Set a last version
        set_last_version(Some("0.6.5".to_string()))
            .expect("Failed to set last version");
        let updated = get_last_version().expect("Failed to get updated last version");
        assert_eq!(updated, Some("0.6.5".to_string()));

        // Clear by setting None
        set_last_version(None).expect("Failed to clear last version");
        let cleared = get_last_version().expect("Failed to get cleared last version");
        assert_eq!(cleared, None);
    });
}

#[test]
fn test_get_set_terminal_font_family() {
    run_test_with_temp_config(|_config_path| {
        use super::manager::{get_terminal_font_family, set_terminal_font_family};

        let default_family = get_terminal_font_family().expect("Failed to get default terminal font family");
        assert_eq!(default_family, "Consolas, \"Courier New\", monospace");

        set_terminal_font_family("JetBrains Mono".to_string()).expect("Failed to set terminal font family");
        let updated = get_terminal_font_family().expect("Failed to get updated terminal font family");
        assert_eq!(updated, "JetBrains Mono");
    });
}

#[test]
fn test_get_set_terminal_cjk_font_family() {
    run_test_with_temp_config(|_config_path| {
        use super::manager::{get_terminal_cjk_font_family, set_terminal_cjk_font_family};

        let default_cjk = get_terminal_cjk_font_family().expect("Failed to get default terminal CJK font family");
        assert_eq!(default_cjk, "Sarasa Term SC");

        set_terminal_cjk_font_family("LXGW WenKai Mono".to_string()).expect("Failed to set terminal CJK font family");
        let updated = get_terminal_cjk_font_family().expect("Failed to get updated terminal CJK font family");
        assert_eq!(updated, "LXGW WenKai Mono");
    });
}

#[test]
fn test_last_version_persistence() {
    run_test_with_temp_config(|_config_path| {
        use super::manager::{get_last_version, set_last_version};

        set_last_version(Some("0.6.5".to_string())).expect("Failed to set last version");

        let config = load_config().expect("Failed to load config");
        assert_eq!(config.last_version, Some("0.6.5".to_string()));

        let reloaded = get_last_version().expect("Failed to reload last version");
        assert_eq!(reloaded, Some("0.6.5".to_string()));
    });
}


#[test]
fn test_project_crud() {
    run_test_with_temp_config(|_config_path| {
        use super::manager::{create_project, delete_project, get_project_agents, get_projects};

        let initial_projects = get_projects().expect("Failed to get initial projects");
        assert_eq!(initial_projects.len(), 0);

        let current_dir = std::env::current_dir().expect("Failed to get current dir");
        let current_dir_str = current_dir.to_string_lossy().to_string();

        let new_proj = create_project("Loom Test".to_string(), current_dir_str.clone())
            .expect("Failed to create project");
        assert_eq!(new_proj.name, "Loom Test");
        assert_eq!(new_proj.root_path, current_dir);

        let projects_list = get_projects().expect("Failed to list projects");
        assert_eq!(projects_list.len(), 1);
        assert_eq!(projects_list[0].id, new_proj.id);

        let agents = get_project_agents(new_proj.id.clone()).expect("Failed to get agents");
        assert_eq!(agents.len(), 0);

        delete_project(new_proj.id.clone()).expect("Failed to delete project");
        let final_projects = get_projects().expect("Failed to list final projects");
        assert_eq!(final_projects.len(), 0);
    });
}

#[test]
fn test_project_reorder() {
    run_test_with_temp_config(|_config_path| {
        use super::manager::{create_project, get_projects, reorder_projects};

        let current_dir = std::env::current_dir().expect("Failed to get current dir");
        let current_dir_str = current_dir.to_string_lossy().to_string();

        let p1 = create_project("Proj 1".to_string(), current_dir_str.clone()).unwrap();
        let p2 = create_project("Proj 2".to_string(), current_dir_str.clone()).unwrap();
        let p3 = create_project("Proj 3".to_string(), current_dir_str.clone()).unwrap();

        let list = get_projects().unwrap();
        assert_eq!(list.len(), 3);
        assert_eq!(list[0].id, p1.id);
        assert_eq!(list[1].id, p2.id);
        assert_eq!(list[2].id, p3.id);

        // Reorder to: p2, p3, p1
        reorder_projects(vec![p2.id.clone(), p3.id.clone(), p1.id.clone()]).unwrap();

        let reordered_list = get_projects().unwrap();
        assert_eq!(reordered_list.len(), 3);
        assert_eq!(reordered_list[0].id, p2.id);
        assert_eq!(reordered_list[1].id, p3.id);
        assert_eq!(reordered_list[2].id, p1.id);

        // Reorder with a subset, ensuring the omitted one (p3) is appended to the end
        reorder_projects(vec![p1.id.clone(), p2.id.clone()]).unwrap();

        let final_list = get_projects().unwrap();
        assert_eq!(final_list.len(), 3);
        assert_eq!(final_list[0].id, p1.id);
        assert_eq!(final_list[1].id, p2.id);
        assert_eq!(final_list[2].id, p3.id);
    });
}

#[test]
fn test_cli_tools_reorder() {
    run_test_with_temp_config(|config_path| {
        use super::manager::{get_cli_tools, import_cli_tool, reorder_cli_tools};

        let temp_dir_path = config_path.parent().unwrap();
        let ext = ".exe";
        let path1 = temp_dir_path.join(format!("tool1{}", ext));
        let path2 = temp_dir_path.join(format!("tool2{}", ext));
        let path3 = temp_dir_path.join(format!("tool3{}", ext));

        std::fs::write(&path1, "").unwrap();
        std::fs::write(&path2, "").unwrap();
        std::fs::write(&path3, "").unwrap();

        let t1 = import_cli_tool(path1.to_string_lossy().to_string()).unwrap();
        let t2 = import_cli_tool(path2.to_string_lossy().to_string()).unwrap();
        let t3 = import_cli_tool(path3.to_string_lossy().to_string()).unwrap();

        let list = get_cli_tools().unwrap();
        assert_eq!(list.len(), 3);
        assert_eq!(list[0].id, t1.id);
        assert_eq!(list[1].id, t2.id);
        assert_eq!(list[2].id, t3.id);

        // Reorder to: t2, t3, t1
        reorder_cli_tools(vec![t2.id.clone(), t3.id.clone(), t1.id.clone()]).unwrap();

        let reordered = get_cli_tools().unwrap();
        assert_eq!(reordered.len(), 3);
        assert_eq!(reordered[0].id, t2.id);
        assert_eq!(reordered[1].id, t3.id);
        assert_eq!(reordered[2].id, t1.id);

        // Reorder with subset: t1, t2 -> t3 appended at end
        reorder_cli_tools(vec![t1.id.clone(), t2.id.clone()]).unwrap();

        let final_list = get_cli_tools().unwrap();
        assert_eq!(final_list.len(), 3);
        assert_eq!(final_list[0].id, t1.id);
        assert_eq!(final_list[1].id, t2.id);
        assert_eq!(final_list[2].id, t3.id);
    });
}

#[test]
fn test_template_cli_management() {
    run_test_with_temp_config(|config_path| {
        use super::manager::{
            create_template, delete_template_by_name, get_templates_for_cli, import_cli_tool,
            resolve_cli_id, update_cli_alias,
        };
        use std::collections::HashMap;

        let temp_dir_path = config_path.parent().unwrap();
        let ext = if cfg!(target_os = "windows") {
            ".exe"
        } else {
            ""
        };
        let exe_path = temp_dir_path.join(format!("opencode{}", ext));
        std::fs::write(&exe_path, "").unwrap();
        let tool = import_cli_tool(exe_path.to_string_lossy().to_string()).unwrap();

        // resolve_cli_id: by name (case-insensitive)
        assert_eq!(resolve_cli_id("OpenCode").unwrap(), tool.id);
        // by id
        assert_eq!(resolve_cli_id(&tool.id).unwrap(), tool.id);
        // by alias
        update_cli_alias(tool.id.clone(), Some("oc".to_string())).unwrap();
        assert_eq!(resolve_cli_id("oc").unwrap(), tool.id);
        // unknown agent
        assert!(resolve_cli_id("no-such-agent").is_err());

        // create templates
        let mut env = HashMap::new();
        env.insert("KEY".to_string(), "value".to_string());
        create_template(
            tool.id.clone(),
            "model-a".to_string(),
            vec!["--model".to_string(), "p/a".to_string()],
            env,
            vec![],
            None,
            Some("inherit".to_string()),
        )
        .unwrap();
        create_template(
            tool.id.clone(),
            "model-b".to_string(),
            vec![],
            HashMap::new(),
            vec![],
            None,
            None,
        )
        .unwrap();

        // get_templates_for_cli filters by cli
        let tpls = get_templates_for_cli(&tool.id).unwrap();
        assert_eq!(tpls.len(), 2);

        // delete_template_by_name is case-insensitive
        delete_template_by_name(&tool.id, "MODEL-A").unwrap();
        let remaining = get_templates_for_cli(&tool.id).unwrap();
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0].name, "model-b");

        // deleting a non-existent template errors
        assert!(delete_template_by_name(&tool.id, "MODEL-A").is_err());
    });
}

#[test]
fn test_current_state_persistence() {
    run_test_with_temp_config(|_config_path| {
        use super::manager::{
            clear_project_terminals, get_current_state_path, get_project_layout,
            get_project_split_weights, get_project_terminal_slots, get_project_terminals,
            get_selected_project_id, save_project_layout, save_project_split_weights,
            save_project_terminal_slots, save_project_terminals, save_selected_project_id,
        };
        use super::models::{PersistedTerminal, SplitWeights};
        use std::collections::HashMap;

        let proj_id = "proj_test_123";
        // Initially empty
        let initial = get_project_terminals(proj_id);
        assert!(initial.is_empty());
        assert_eq!(get_project_layout(proj_id), None);
        assert_eq!(get_selected_project_id(), None);

        // Save selected project id
        save_selected_project_id(Some(proj_id.to_string())).unwrap();
        assert_eq!(get_selected_project_id(), Some(proj_id.to_string()));

        let t1 = PersistedTerminal {
            id: "term_1".to_string(),
            title: "Terminal 1".to_string(),
            cwd: "/path/to/project".to_string(),
            command: None,
            args: None,
            env: None,
            is_opencode: false,
            opencode_session_id: None,
            initial_command: None,
            tab_type: None,
            plugin_id: None,
            plugin_scope: None,
            plugin_project_id: None,
        };

        let t2 = PersistedTerminal {
            id: "term_2".to_string(),
            title: "opencode mini".to_string(),
            cwd: "/path/to/project".to_string(),
            command: Some("opencode".to_string()),
            args: Some(vec!["--model".to_string(), "gpt-4o".to_string()]),
            env: None,
            is_opencode: true,
            opencode_session_id: Some("ses_abc456".to_string()),
            initial_command: None,
            tab_type: None,
            plugin_id: None,
            plugin_scope: None,
            plugin_project_id: None,
        };

        let t3 = PersistedTerminal {
            id: "plugin:my-panel".to_string(),
            title: "My Panel".to_string(),
            cwd: "/path/to/project".to_string(),
            command: None,
            args: None,
            env: None,
            is_opencode: false,
            opencode_session_id: None,
            initial_command: None,
            tab_type: Some("plugin".to_string()),
            plugin_id: Some("my-panel".to_string()),
            plugin_scope: None,
            plugin_project_id: None,
        };

        // Save terminals (including plugin tabs), layout, terminal slots, and split weights
        save_project_terminals(proj_id, vec![t1.clone(), t2.clone(), t3.clone()]).unwrap();
        save_project_layout(proj_id, Some("2x1".to_string())).unwrap();
        save_project_terminal_slots(
            proj_id,
            vec![Some("term_2".to_string()), Some("term_1".to_string())],
        )
        .unwrap();
        let mut weights = HashMap::new();
        weights.insert(
            "2x1".to_string(),
            SplitWeights {
                col: vec![1.4, 0.6],
                row: vec![1.0, 1.0],
            },
        );
        weights.insert(
            "1x2".to_string(),
            SplitWeights {
                col: vec![1.0, 1.0],
                row: vec![1.0, 1.0],
            },
        );
        save_project_split_weights(proj_id, weights).unwrap();
        assert!(get_current_state_path().exists());

        // Read terminals, layout, slots, and weights
        let loaded = get_project_terminals(proj_id);
        assert_eq!(loaded.len(), 3);
        assert_eq!(loaded[0].id, "term_1");
        assert_eq!(loaded[1].opencode_session_id, Some("ses_abc456".to_string()));
        assert!(loaded[1].is_opencode);
        assert_eq!(loaded[2].tab_type, Some("plugin".to_string()));
        assert_eq!(loaded[2].plugin_id, Some("my-panel".to_string()));
        assert_eq!(get_project_layout(proj_id), Some("2x1".to_string()));
        assert_eq!(
            get_project_terminal_slots(proj_id),
            vec![Some("term_2".to_string()), Some("term_1".to_string())]
        );
        let loaded_weights = get_project_split_weights(proj_id);
        assert_eq!(loaded_weights.len(), 1);
        assert_eq!(loaded_weights["2x1"].col, vec![1.4, 0.6]);
        assert_eq!(loaded_weights["2x1"].row, vec![1.0, 1.0]);

        // Clear terminals, layout, and slots (keep user split weight preferences)
        clear_project_terminals(proj_id).unwrap();
        let after_clear = get_project_terminals(proj_id);
        assert!(after_clear.is_empty());
        assert_eq!(get_project_layout(proj_id), None);
        assert!(get_project_terminal_slots(proj_id).is_empty());
        assert_eq!(get_project_split_weights(proj_id)["2x1"].col, vec![1.4, 0.6]);

        // Invalid or default weights clear the entry
        let mut reset_weights = HashMap::new();
        reset_weights.insert(
            "2x1".to_string(),
            SplitWeights {
                col: vec![f64::NAN, 1.0],
                row: vec![1.0],
            },
        );
        save_project_split_weights(proj_id, reset_weights).unwrap();
        assert!(get_project_split_weights(proj_id).is_empty());
    });
}

#[test]
fn test_restore_terminals_setting() {
    run_test_with_temp_config(|_config_path| {
        use super::manager::{get_restore_terminals, set_restore_terminals};

        // Default should be true
        assert!(get_restore_terminals().unwrap());

        // Update to false
        set_restore_terminals(false).unwrap();
        assert!(!get_restore_terminals().unwrap());

        // Update back to true
        set_restore_terminals(true).unwrap();
        assert!(get_restore_terminals().unwrap());
    });
}

#[test]
fn test_agent_notification_setting() {
    run_test_with_temp_config(|_config_path| {
        use super::manager::{get_agent_notification_enabled, set_agent_notification_enabled};

        // Default should be true
        assert!(get_agent_notification_enabled().unwrap());

        // Update to false
        set_agent_notification_enabled(false).unwrap();
        assert!(!get_agent_notification_enabled().unwrap());

        // Update back to true
        set_agent_notification_enabled(true).unwrap();
        assert!(get_agent_notification_enabled().unwrap());
    });
}



#[test]
fn test_save_project_agent_history_limit() {
    run_test_with_temp_config(|_config_path| {
        use super::manager::{
            delete_project_agent_history, get_project_agent_history, get_project_agent_history_page,
            save_project_agent_history, MAX_PROJECT_AGENT_HISTORY,
        };
        use crate::storage::AgentHistoryEntry;

        let proj_id = "proj_test_history";

        // Insert 105 entries with increasing timestamps
        for i in 1..=105 {
            let entry = AgentHistoryEntry {
                session_id: format!("ses_{}", i),
                title: format!("Title {}", i),
                session_title: None,
                agent_type: "opencode".to_string(),
                cwd: ".".to_string(),
                command: None,
                args: None,
                env: None,
                last_seen: i as u64,
            };
            save_project_agent_history(proj_id, entry).unwrap();
        }

        let history = get_project_agent_history(proj_id);
        // Should truncate to maximum 100 items
        assert_eq!(history.len(), MAX_PROJECT_AGENT_HISTORY);
        // Should be sorted descending by last_seen
        assert_eq!(history[0].session_id, "ses_105");
        assert_eq!(history[99].session_id, "ses_6");

        // Pagination check
        let page1 = get_project_agent_history_page(proj_id, 0, 20);
        assert_eq!(page1.total, 100);
        assert!(page1.has_more);
        assert_eq!(page1.items.len(), 20);
        assert_eq!(page1.items[0].session_id, "ses_105");
        assert_eq!(page1.items[19].session_id, "ses_86");

        let page_last = get_project_agent_history_page(proj_id, 95, 20);
        assert_eq!(page_last.total, 100);
        assert!(!page_last.has_more);
        assert_eq!(page_last.items.len(), 5);
        assert_eq!(page_last.items[0].session_id, "ses_10");
        assert_eq!(page_last.items[4].session_id, "ses_6");

        let page_oob = get_project_agent_history_page(proj_id, 200, 20);
        assert_eq!(page_oob.total, 100);
        assert!(!page_oob.has_more);
        assert!(page_oob.items.is_empty());

        // Delete one entry
        delete_project_agent_history(proj_id, "ses_105").unwrap();
        let history_after = get_project_agent_history(proj_id);
        assert_eq!(history_after.len(), 99);
        assert_eq!(history_after[0].session_id, "ses_104");
    });
}

#[test]
fn test_scan_path_env_dedup_and_existing_index() {
    run_test_with_temp_config(|config_path| {
        use std::env;
        use super::manager::{get_cli_tools, scan_path_env};

        let temp_dir = config_path.parent().unwrap().join("mock_bin");
        fs::create_dir_all(&temp_dir).unwrap();
        fs::write(temp_dir.join("alpha.exe"), b"").unwrap();
        fs::write(temp_dir.join("claude.exe"), b"").unwrap();
        fs::write(temp_dir.join("claude-code.cmd"), b"").unwrap();
        fs::write(temp_dir.join("ccr.exe"), b"").unwrap();
        fs::write(temp_dir.join("notes.dll"), b"").unwrap();

        let prev_path = env::var_os("PATH");
        // Put the same directory twice (with trailing separator) to verify deduplication.
        let joined = env::join_paths([temp_dir.clone(), temp_dir.join("")]).unwrap();
        env::set_var("PATH", &joined);

        let first = scan_path_env().unwrap();
        assert!(first.iter().any(|t| t.name == "alpha"));
        assert!(!first.iter().any(|t| t.name == "claude"));
        assert!(!first.iter().any(|t| t.name == "claude-code"));
        assert!(!first.iter().any(|t| t.name == "ccr"));
        assert!(!first.iter().any(|t| t.name == "notes"));

        // Directory scan, manual import, and resolve_or_register must also filter/reject Claude Code CLI.
        let dir_scanned = super::manager::scan_directory(temp_dir.to_string_lossy().to_string()).unwrap();
        assert!(dir_scanned.iter().any(|t| t.name == "alpha"));
        assert!(!dir_scanned.iter().any(|t| t.name == "claude"));
        assert!(!dir_scanned.iter().any(|t| t.name == "claude-code"));
        assert!(!dir_scanned.iter().any(|t| t.name == "ccr"));
        assert!(super::manager::import_cli_tool(temp_dir.join("claude.exe").to_string_lossy().to_string()).is_err());
        assert!(super::manager::resolve_or_register_cli_tool("claude".to_string()).is_err());
        assert!(super::manager::resolve_or_register_cli_tool("ccr".to_string()).is_err());

        let saved_after_first = get_cli_tools().unwrap();
        let alpha_count = saved_after_first.iter().filter(|t| t.name == "alpha").count();
        assert_eq!(alpha_count, 1);

        // Second scan with unchanged tools should remain idempotent and not duplicate entries.
        let second = scan_path_env().unwrap();
        assert!(second.iter().any(|t| t.name == "alpha"));
        let saved_after_second = get_cli_tools().unwrap();
        assert_eq!(saved_after_second.len(), saved_after_first.len());

        if let Some(val) = prev_path {
            env::set_var("PATH", val);
        } else {
            env::remove_var("PATH");
        }
    });
}

#[test]
fn test_resolve_default_language_by_country_and_locale() {
    use super::models::resolve_default_language;

    // Chinese regions & Windows GeoIDs -> zh
    assert_eq!(resolve_default_language(Some("CN"), Some("en-US")), "zh");
    assert_eq!(resolve_default_language(Some("cn"), None), "zh");
    assert_eq!(resolve_default_language(Some("TW"), None), "zh");
    assert_eq!(resolve_default_language(Some("HK"), None), "zh");
    assert_eq!(resolve_default_language(Some("MO"), None), "zh");
    assert_eq!(resolve_default_language(Some("45"), None), "zh");
    assert_eq!(resolve_default_language(Some("237"), None), "zh");
    assert_eq!(resolve_default_language(Some("104"), None), "zh");
    assert_eq!(resolve_default_language(Some("151"), None), "zh");

    // Non-Chinese country with non-zh locale -> en
    assert_eq!(resolve_default_language(Some("US"), Some("en-US")), "en");
    assert_eq!(resolve_default_language(Some("JP"), Some("ja-JP")), "en");
    assert_eq!(resolve_default_language(Some("GB"), Some("en-GB")), "en");
    assert_eq!(resolve_default_language(Some("DE"), None), "en");

    // Locale fallbacks (Unix/macOS)
    assert_eq!(resolve_default_language(None, Some("zh_CN.UTF-8")), "zh");
    assert_eq!(resolve_default_language(None, Some("zh-Hant-TW")), "zh");
    assert_eq!(resolve_default_language(None, Some("en_CN")), "zh");
    assert_eq!(resolve_default_language(None, Some("en_US.UTF-8")), "en");
    assert_eq!(resolve_default_language(None, Some("C.UTF-8")), "en");
    assert_eq!(resolve_default_language(None, None), "en");
}

#[test]
fn test_default_language_override_and_persistence() {
    run_test_with_temp_config(|config_path| {
        use std::env;
        use super::manager::{get_language, set_language};

        let prev_country = env::var_os("LOOM_COUNTRY_CODE");

        // Remove file so load_or_init initializes from region
        let _ = fs::remove_file(config_path);
        env::set_var("LOOM_COUNTRY_CODE", "US");
        assert_eq!(get_language().unwrap(), "en");

        // User-selected language persists regardless of region override
        set_language("zh".to_string()).unwrap();
        assert_eq!(get_language().unwrap(), "zh");

        // Fresh initialization in CN -> zh
        let _ = fs::remove_file(config_path);
        env::set_var("LOOM_COUNTRY_CODE", "CN");
        assert_eq!(get_language().unwrap(), "zh");

        if let Some(val) = prev_country {
            env::set_var("LOOM_COUNTRY_CODE", val);
        } else {
            env::remove_var("LOOM_COUNTRY_CODE");
        }
    });
}

#[test]
fn test_sync_known_agent_tools_is_idempotent() {
    run_test_with_temp_config(|_| {
        use std::env;
        use super::manager::{get_cli_tools, sync_known_agent_tools};

        let bin_dir = tempfile::tempdir().unwrap();
        #[cfg(target_os = "windows")]
        let agent_bin = bin_dir.path().join("roocode.cmd");
        #[cfg(not(target_os = "windows"))]
        let agent_bin = bin_dir.path().join("roocode");
        fs::write(&agent_bin, "echo roocode").unwrap();

        let prev_path = env::var_os("PATH");
        let joined = match &prev_path {
            Some(old) => {
                let mut paths: Vec<PathBuf> = env::split_paths(old).collect();
                paths.push(bin_dir.path().to_path_buf());
                env::join_paths(paths).unwrap()
            }
            None => env::join_paths([bin_dir.path()]).unwrap(),
        };
        env::set_var("PATH", &joined);

        let first = sync_known_agent_tools().unwrap();
        assert!(first
            .iter()
            .any(|t| t.name.eq_ignore_ascii_case("roocode") && t.is_agent));

        let second = sync_known_agent_tools().unwrap();
        assert_eq!(second.len(), first.len());
        assert_eq!(get_cli_tools().unwrap().len(), first.len());

        if let Some(val) = prev_path {
            env::set_var("PATH", val);
        } else {
            env::remove_var("PATH");
        }
    });
}

#[test]
fn test_resolve_or_register_cli_tool_variants() {
    run_test_with_temp_config(|_| {
        use std::env;
        use super::manager::{get_cli_tools, resolve_or_register_cli_tool};

        // 1. 空命令返回校验错误
        let err = resolve_or_register_cli_tool("   ".to_string()).unwrap_err();
        assert!(matches!(err, StorageError::Validation(_)));

        let bin_dir = tempfile::tempdir().unwrap();
        #[cfg(target_os = "windows")]
        let cmd_file = bin_dir.path().join("my_custom_cli_test_99123.cmd");
        #[cfg(not(target_os = "windows"))]
        let cmd_file = bin_dir.path().join("my_custom_cli_test_99123");
        fs::write(&cmd_file, "echo custom").unwrap();

        #[cfg(target_os = "windows")]
        let direct_file = bin_dir.path().join("direct_cli_test.bat");
        #[cfg(not(target_os = "windows"))]
        let direct_file = bin_dir.path().join("direct_cli_test.sh");
        fs::write(&direct_file, "echo direct").unwrap();

        let prev_path = env::var_os("PATH");
        let joined = env::join_paths([bin_dir.path()]).unwrap();
        env::set_var("PATH", &joined);

        // 2. 通过命令名从 PATH 自动解析并注册
        let tool1 = resolve_or_register_cli_tool("my_custom_cli_test_99123".to_string()).unwrap();
        assert_eq!(tool1.name, "my_custom_cli_test_99123");

        // 3. 再次传入同一命令名直接命中已注册工具（幂等）
        let tool1_again = resolve_or_register_cli_tool("my_custom_cli_test_99123".to_string()).unwrap();
        assert_eq!(tool1.id, tool1_again.id);

        // 4. 直接传入可执行文件完整路径
        let direct_tool = resolve_or_register_cli_tool(direct_file.to_string_lossy().to_string()).unwrap();
        assert_eq!(direct_tool.name, "direct_cli_test");
        assert_eq!(get_cli_tools().unwrap().len(), 2);

        // 5. 不存在的命令名返回校验错误
        let missing = resolve_or_register_cli_tool("nonexistent_tool_xyz_99123".to_string()).unwrap_err();
        assert!(matches!(missing, StorageError::Validation(_)));

        if let Some(val) = prev_path {
            env::set_var("PATH", val);
        } else {
            env::remove_var("PATH");
        }
    });
}

#[test]
fn test_project_skills_scan_toggle_hub_flow_and_docs() {
    run_test_with_temp_config(|config_path| {
        use super::manager::{
            create_project, delete_project_skill, get_project_skills, import_hub_skill_to_project,
            promote_project_skill_to_hub, scan_project_agent_docs, toggle_project_skill,
        };

        let sandbox = config_path.parent().unwrap().to_path_buf();
        let hub_dir = sandbox.join("hub");
        let prev_hub = std::env::var_os("LOOM_SKILL_HUB_DIR");
        std::env::set_var("LOOM_SKILL_HUB_DIR", &hub_dir);

        let proj_dir = sandbox.join("demo-proj");
        fs::create_dir_all(&proj_dir).unwrap();
        let project = create_project(
            "demo".to_string(),
            proj_dir.to_string_lossy().to_string(),
        )
        .unwrap();

        // Write hub skill
        crate::skill_hub::skill_hub_upsert(
            "hub-skill",
            Some("From hub"),
            Some("# Hub Body"),
            None,
            vec!["all".into()],
            true,
        )
        .unwrap();

        // Import from Hub -> project .agents/skills
        let imported = import_hub_skill_to_project(project.id.clone(), "hub-skill".to_string()).unwrap();
        assert_eq!(imported.name, "hub-skill");
        assert_eq!(imported.scope, "agents");
        assert!(imported.enabled);
        assert!(imported.in_hub);
        assert_eq!(imported.description.as_deref(), Some("From hub"));

        // Create a local .agents/skills entry directly on disk
        let local_skill = proj_dir.join(".agents").join("skills").join("local-only");
        fs::create_dir_all(local_skill.join("references")).unwrap();
        fs::write(
            local_skill.join("SKILL.md.disabled"),
            "---\nname: local-only\ndescription: Local rule\nversion: 1.0.0\n---\n# Rule",
        )
        .unwrap();
        fs::write(local_skill.join("references").join("note.md"), "note").unwrap();

        let skills = get_project_skills(project.id.clone()).unwrap();
        assert_eq!(skills.len(), 2);
        let l_view = skills.iter().find(|s| s.name == "local-only").unwrap();
        assert_eq!(l_view.scope, "agents");
        assert!(!l_view.enabled);
        assert!(!l_view.in_hub);
        assert_eq!(l_view.file_count, 2);

        // Toggle .agents skill enabled
        toggle_project_skill(
            project.id.clone(),
            "local-only".to_string(),
            true,
            Some("agents".to_string()),
        )
        .unwrap();
        assert!(local_skill.join("SKILL.md").is_file());

        // Toggle disabled then promote to Hub -> Hub copy should still have SKILL.md enabled
        toggle_project_skill(
            project.id.clone(),
            "local-only".to_string(),
            false,
            Some("agents".to_string()),
        )
        .unwrap();
        let promoted_md = promote_project_skill_to_hub(
            project.id.clone(),
            "local-only".to_string(),
            Some("agents".to_string()),
        )
        .unwrap();
        assert!(Path::new(&promoted_md).is_file());

        // Explicit legacy "claude" scope must be rejected
        assert!(toggle_project_skill(
            project.id.clone(),
            "local-only".to_string(),
            true,
            Some("claude".to_string()),
        )
        .is_err());

        // Scan project docs includes .github/copilot-instructions.md and .cursorrules, ignores CLAUDE.md
        fs::create_dir_all(proj_dir.join(".github")).unwrap();
        fs::write(proj_dir.join("AGENTS.md"), "# Agents").unwrap();
        fs::write(proj_dir.join("CLAUDE.md"), "# Legacy").unwrap();
        fs::write(proj_dir.join(".cursorrules"), "rules").unwrap();
        fs::write(proj_dir.join(".github").join("copilot-instructions.md"), "# Copilot").unwrap();
        let docs = scan_project_agent_docs(project.id.clone()).unwrap();
        let rels: Vec<String> = docs.into_iter().map(|d| d.relative_path).collect();
        assert!(rels.contains(&"./AGENTS.md".to_string()));
        assert!(!rels.contains(&"./CLAUDE.md".to_string()));
        assert!(rels.contains(&"./.cursorrules".to_string()));
        assert!(rels.contains(&"./.github/copilot-instructions.md".to_string()));

        // Delete project skill
        delete_project_skill(
            project.id.clone(),
            "local-only".to_string(),
            Some("agents".to_string()),
        )
        .unwrap();
        assert!(!local_skill.exists());

        if let Some(val) = prev_hub {
            std::env::set_var("LOOM_SKILL_HUB_DIR", val);
        } else {
            std::env::remove_var("LOOM_SKILL_HUB_DIR");
        }
    });
}

#[test]
fn test_skipped_agent_versions_persistence() {
    run_test_with_temp_config(|_config_path| {
        let initial = super::manager::get_skipped_agent_versions().unwrap();
        assert!(initial.is_empty());

        let mut entries = HashMap::new();
        entries.insert("MCode".to_string(), " 1.2.3 ".to_string());
        entries.insert("opencode".to_string(), "0.5.0".to_string());
        entries.insert("".to_string(), "9.9.9".to_string());
        entries.insert("zcode".to_string(), "   ".to_string());
        let saved = super::manager::skip_agent_versions(entries).unwrap();
        assert_eq!(saved.len(), 2);
        assert_eq!(saved.get("mcode").map(String::as_str), Some("1.2.3"));
        assert_eq!(saved.get("opencode").map(String::as_str), Some("0.5.0"));

        let reloaded = super::manager::get_skipped_agent_versions().unwrap();
        assert_eq!(reloaded, saved);

        let cleared = super::manager::clear_skipped_agent_version("MCODE").unwrap();
        assert!(!cleared.contains_key("mcode"));
        assert_eq!(cleared.get("opencode").map(String::as_str), Some("0.5.0"));
    });
}
