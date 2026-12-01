use std::{fs, path::Path};

use anyhow::{Context, Result};

use crate::config::{AppMode, Config};

enum DatabaseMode {
    Local(turso::Database),
    Cloud,
}

pub struct Database {
    mode: DatabaseMode,
}

impl Database {
    pub(crate) fn local_connection(&self) -> Result<turso::Connection> {
        let DatabaseMode::Local(database) = &self.mode else {
            anyhow::bail!("conexão local indisponível");
        };
        Ok(database.connect()?)
    }

    pub async fn connect(config: &Config) -> Result<Self> {
        let mode = match config.mode {
            AppMode::Local => {
                let path = config.local_database_path.to_str()
                    .context("TURSO_LOCAL_PATH deve ser um caminho UTF-8 válido")?;
                ensure_parent_directory(&config.local_database_path)?;
                let database = turso::Builder::new_local(path)
                    .build()
                    .await
                    .context("não foi possível abrir o banco Turso local")?;
                DatabaseMode::Local(database)
            }
            AppMode::Cloud => DatabaseMode::Cloud,
        };
        Ok(Self { mode })
    }
}

fn ensure_parent_directory(path: &Path) -> Result<()> {
    if let Some(parent) = path.parent().filter(|parent| !parent.as_os_str().is_empty()) {
        fs::create_dir_all(parent)
            .with_context(|| format!("não foi possível criar o diretório do banco {}", parent.display()))?;
    }
    Ok(())
}
