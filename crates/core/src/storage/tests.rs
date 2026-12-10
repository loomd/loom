use super::error::StorageError;
use super::manager::{load_config, save_config};
use super::models::{AppConfig, Category, CliTool, Template};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use uuid::Uuid;

static TEST_MUTEX: Mutex<()> = Mutex::new(());

fn run_test_with_temp_config<F>(f: F)
where
    F: FnOnce(&Path),
{
    let _lock = TEST_MUTEX.lock().unwrap();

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
		global_docs: Vec::new(),
		autostart: false,
		skipped_version: None,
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
		agent_skill_map: HashMap::new(),
		floating_sidebar_enabled: true,
		floating_sidebar_position: "right".to_string(),
		left_panel_enabled: true,
		right_panel_enabled: false,
		top_panel_enabled: false,
		bottom_panel_enabled: false,
		right_sidebar_width: 170,
		loom_agent_config: Default::default(),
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
            get_project_terminals, get_selected_project_id, save_project_layout,
            save_project_terminals, save_selected_project_id,
        };
        use super::models::PersistedTerminal;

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
        };

        // Save terminals and layout
        save_project_terminals(proj_id, vec![t1.clone(), t2.clone()]).unwrap();
        save_project_layout(proj_id, Some("1x2".to_string())).unwrap();
        assert!(get_current_state_path().exists());

        // Read terminals and layout
        let loaded = get_project_terminals(proj_id);
        assert_eq!(loaded.len(), 2);
        assert_eq!(loaded[0].id, "term_1");
        assert_eq!(loaded[1].opencode_session_id, Some("ses_abc456".to_string()));
        assert!(loaded[1].is_opencode);
        assert_eq!(get_project_layout(proj_id), Some("1x2".to_string()));

        // Clear terminals and layout
        clear_project_terminals(proj_id).unwrap();
        let after_clear = get_project_terminals(proj_id);
        assert!(after_clear.is_empty());
        assert_eq!(get_project_layout(proj_id), None);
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
        fs::write(temp_dir.join("notes.dll"), b"").unwrap();

        let prev_path = env::var_os("PATH");
        // Put the same directory twice (with trailing separator) to verify deduplication.
        let joined = env::join_paths([temp_dir.clone(), temp_dir.join("")]).unwrap();
        env::set_var("PATH", &joined);

        let first = scan_path_env().unwrap();
        assert!(first.iter().any(|t| t.name == "alpha"));
        assert!(!first.iter().any(|t| t.name == "notes"));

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
fn test_loom_agent_config_and_template_execution_resolution() {
    run_test_with_temp_config(|config_path| {
        use super::manager::{
            create_global_env_var, create_project, create_template, get_loom_agent_config,
            import_cli_tool, resolve_template_execution, save_loom_agent_config,
        };
        use super::models::LoomAgentConfig;

        let default_cfg = get_loom_agent_config().unwrap();
        assert_eq!(default_cfg.leader_ref, "");
        assert_eq!(default_cfg.worker_timeout_secs, 300);

        // 校验旧版本 loom_agent_config 字段兼容性（多余字段自动忽略）
        let legacy: LoomAgentConfig = serde_json::from_str(
            r#"{"protocol":"openai","base_url":"https://x","api_key":"k","model":"m","max_steps":12,"worker_timeout_secs":240}"#,
        )
        .unwrap();
        assert_eq!(legacy.leader_ref, "");
        assert_eq!(legacy.worker_timeout_secs, 240);

        assert!(save_loom_agent_config(LoomAgentConfig {
            worker_timeout_secs: 5,
            ..Default::default()
        })
        .is_err());

        let saved = save_loom_agent_config(LoomAgentConfig {
            leader_ref: " agy-default ".to_string(),
            system_prompt: Some(" Be concise ".to_string()),
            worker_timeout_secs: 180,
        })
        .unwrap();
        assert_eq!(saved.leader_ref, "agy-default");
        assert_eq!(saved.system_prompt.as_deref(), Some("Be concise"));
        assert_eq!(get_loom_agent_config().unwrap(), saved);

        let proj_dir = config_path.parent().unwrap().join("demo_proj");
        fs::create_dir_all(&proj_dir).unwrap();
        let proj = create_project(
            "demo".to_string(),
            proj_dir.to_string_lossy().to_string(),
        )
        .unwrap();

        let fake_cli = config_path.parent().unwrap().join("codex.exe");
        fs::write(&fake_cli, b"").unwrap();
        let tool = import_cli_tool(fake_cli.to_string_lossy().to_string()).unwrap();

        let gv = create_global_env_var("GLOBAL_KEY".to_string(), "g_val".to_string(), "".to_string()).unwrap();
        let mut tpl_env = HashMap::new();
        tpl_env.insert("LOCAL_KEY".to_string(), "l_val".to_string());
        let tpl = create_template(
            tool.id.clone(),
            "codex-review".to_string(),
            vec!["--yolo".to_string()],
            tpl_env,
            vec![gv.id],
            None,
            Some("isolated".to_string()),
        )
        .unwrap();

        let resolved = resolve_template_execution(&proj.id, "CODEX-REVIEW").unwrap();
        assert_eq!(resolved.template_id.as_deref(), Some(tpl.id.as_str()));
        assert_eq!(resolved.args, vec!["--yolo".to_string()]);
        assert_eq!(resolved.env.get("GLOBAL_KEY").map(String::as_str), Some("g_val"));
        assert_eq!(resolved.env.get("LOCAL_KEY").map(String::as_str), Some("l_val"));
        assert_eq!(resolved.cwd, proj_dir);
    });
}
