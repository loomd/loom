use crate::i18n;
use thiserror::Error;

#[derive(Error, Debug)]
pub enum StorageError {
    #[error("{}", i18n::msg("storage.error.directory"))]
    DirectoryResolutionError,

    #[error("{}", i18n::msgf("storage.error.io", &[("detail", &.0.to_string())]))]
    IoError(#[from] std::io::Error),

    #[error("{}", i18n::msgf("storage.error.serialization", &[("detail", &.0.to_string())]))]
    SerializationError(#[from] serde_json::Error),

    #[error("{}", i18n::msgf("storage.error.cli_tool_not_found", &[("name", &.0)]))]
    CliToolNotFound(String),

    #[error("{}", i18n::msgf("storage.error.category_not_found", &[("name", &.0)]))]
    CategoryNotFound(String),

    #[error("{}", i18n::msgf("storage.error.template_not_found", &[("name", &.0)]))]
    TemplateNotFound(String),

    #[error("{}", i18n::msgf("storage.error.validation", &[("detail", &.0)]))]
    Validation(String),
}

pub type Result<T> = std::result::Result<T, StorageError>;
