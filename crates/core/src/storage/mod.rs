pub mod error;
pub mod manager;
pub mod models;

pub use error::{Result, StorageError};
pub use manager::{
    expand_env_vars, assign_cli_category, create_category, create_global_env_var,
    create_project, create_project_agent_doc, create_template,
    delete_ai_agent, delete_category, delete_cli_tool, delete_global_env_var,
    delete_project, delete_project_skill, rename_project, delete_template, delete_template_by_name,
    get_active_instances, get_active_instances_list, get_agent_skill_map, get_autostart_enabled,
    get_categories, get_cli_tools, get_config_path, get_release_config_paths, get_font_family, get_font_size, get_terminal_font_size,
    get_terminal_font_family, get_terminal_cjk_font_family,
    get_global_env_vars, get_language, get_onboarded_status,
    get_last_version, get_project_agents, get_project_skills, get_projects, get_skipped_version,
    get_skipped_agent_versions, skip_agent_versions, clear_skipped_agent_version,
    get_templates, get_templates_for_cli, resolve_cli_id, get_theme, get_project_column_align, get_update_check_interval, set_project_column_align,
    set_update_check_interval, get_floating_sidebar_enabled, set_floating_sidebar_enabled,
    get_floating_sidebar_position, set_floating_sidebar_position,
    get_sidebar_width, set_sidebar_width,
    get_left_panel_enabled, set_left_panel_enabled,
    get_right_panel_enabled, set_right_panel_enabled,
    get_top_panel_enabled, set_top_panel_enabled,
    get_bottom_panel_enabled, set_bottom_panel_enabled,
    get_right_sidebar_width, set_right_sidebar_width,
    get_bottom_panel_mode, set_bottom_panel_mode,
    get_bottom_panel_height, set_bottom_panel_height,
    get_restore_terminals, set_restore_terminals,
    get_shell_border_enabled, set_shell_border_enabled,
    get_shell_border_color, set_shell_border_color,
    get_shell_border_width, set_shell_border_width,
    get_agent_notification_enabled, set_agent_notification_enabled,
    get_window_material, set_window_material,
    get_window_opacity, set_window_opacity,
    normalize_window_material, clamp_window_opacity,
    get_current_state_path, get_current_state, save_current_state,
    get_selected_project_id, save_selected_project_id,
    get_project_terminals, save_project_terminals, clear_project_terminals,
    get_project_layout, save_project_layout,
    get_project_terminal_slots, save_project_terminal_slots,
    get_project_split_weights, save_project_split_weights,
    get_project_agent_history, get_project_agent_history_page, save_project_agent_history, delete_project_agent_history, MAX_PROJECT_AGENT_HISTORY,
    import_cli_tool, import_hub_skill_to_project, promote_project_skill_to_hub, resolve_or_register_cli_tool, sync_known_agent_tools,
    kill_cli_instance, read_agent_logs,
    reorder_cli_tools, reorder_projects, reorder_templates, run_cli_template, scan_and_classify_agents, create_agent_templates, scan_directory, toggle_cli_tool_agent,
    scan_path_env, scan_project_agent_docs, set_agent_skill_map,
    set_autostart_enabled, set_font_family, set_font_size, set_terminal_font_size, set_terminal_font_family, set_terminal_cjk_font_family, set_language, set_onboarded_status,
    set_skipped_version, set_theme, smart_classify, spawn_project_agent, sync_running_processes, toggle_project_skill,
    set_last_version, take_legacy_global_skills, update_category, update_cli_args, update_cli_env, update_global_env_var,
    update_cli_alias, update_template, set_template_color, StorageManager, ScanResult,
};
pub use models::{
    default_language, default_window_material, default_window_opacity, AgentDoc, AgentHistoryEntry, AgentHistoryPage, AgentInstance, AppConfig,
    Category, CliTool, CurrentState, GlobalEnvVar, GlobalSkillTemplate,
    LoomStorage, PersistedTerminal, Project, ProjectSkill, SplitWeights, Template,
};

#[cfg(test)]
mod tests;
