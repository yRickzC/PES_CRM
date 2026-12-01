use std::{env, path::PathBuf};

use anyhow::{bail, Context, Result};
use reqwest::Url;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AppMode {
    Local,
    Cloud,
}

pub struct Config {
    pub mode: AppMode,
    pub host: String,
    pub port: u16,
    pub local_database_path: PathBuf,
    pub turso_database_url: Option<String>,
    pub turso_auth_token: Option<String>,
    pub cors_origins: Vec<String>,
}

impl Config {
    pub fn from_env() -> Result<Self> {
        let mode = match env::var("APP_MODE")
            .unwrap_or_else(|_| "local".to_owned())
            .to_ascii_lowercase()
            .as_str()
        {
            "local" | "dev" | "development" => AppMode::Local,
            "cloud" | "production" | "prod" => AppMode::Cloud,
            value => bail!("APP_MODE inválido: {value}; use local ou cloud"),
        };

        let default_host = match mode {
            AppMode::Local => "127.0.0.1",
            AppMode::Cloud => "0.0.0.0",
        };
        let host = env::var("BACKEND_HOST").unwrap_or_else(|_| default_host.to_owned());
        let port = env::var("BACKEND_PORT")
            .or_else(|_| env::var("PORT"))
            .unwrap_or_else(|_| "3001".to_owned())
            .parse::<u16>()
            .context("BACKEND_PORT/PORT deve ser uma porta válida")?;
        let local_database_path = env::var("TURSO_LOCAL_PATH")
            .map(PathBuf::from)
            .unwrap_or_else(|_| PathBuf::from("./data/ai_crm.db"));
        let turso_database_url = non_empty_env("TURSO_DATABASE_URL")
            .filter(|_| mode == AppMode::Cloud)
            .map(|url| turso_origin(&url).map(|parsed| parsed.to_string()))
            .transpose()?;
        let turso_auth_token = non_empty_env("TURSO_AUTH_TOKEN");
        if mode == AppMode::Cloud && (turso_database_url.is_none() || turso_auth_token.is_none()) {
            bail!("APP_MODE=cloud exige TURSO_DATABASE_URL e TURSO_AUTH_TOKEN");
        }

        let cors_origins = env::var("CORS_ORIGINS")
            .unwrap_or_else(|_| match mode {
                AppMode::Local => "http://localhost:4321,http://127.0.0.1:4321".to_owned(),
                AppMode::Cloud => String::new(),
            })
            .split(',')
            .map(str::trim)
            .filter(|origin| !origin.is_empty())
            .map(str::to_owned)
            .collect();

        Ok(Self {
            mode,
            host,
            port,
            local_database_path,
            turso_database_url,
            turso_auth_token,
            cors_origins,
        })
    }
}

fn non_empty_env(name: &str) -> Option<String> {
    env::var(name).ok().filter(|value| !value.trim().is_empty())
}

fn turso_origin(url: &str) -> Result<Url> {
    let https = url
        .strip_prefix("libsql://")
        .or_else(|| url.strip_prefix("turso://"))
        .map(|host| format!("https://{host}"));
    let origin = Url::parse(https.as_deref().unwrap_or(url))
        .ok()
        .context("TURSO_DATABASE_URL inválida")?;
    if origin.scheme() != "https"
        || origin.host_str().is_none()
        || !origin.username().is_empty()
        || origin.password().is_some()
        || origin.query().is_some()
        || origin.fragment().is_some()
        || origin.path() != "/"
    {
        bail!("TURSO_DATABASE_URL deve indicar a origem HTTPS, libsql ou turso do banco");
    }
    Ok(origin)
}

#[cfg(test)]
#[test]
fn cloud_database_urls_use_https_and_only_accept_origins() {
    for scheme in ["https", "libsql", "turso"] {
        let url = format!("{scheme}://db.example.test");
        assert_eq!(
            turso_origin(&url).unwrap().as_str(),
            "https://db.example.test/"
        );
    }
    for url in [
        "http://db.example.test",
        "https://user@db.example.test",
        "https://db.example.test/private",
        "https://db.example.test/?query",
    ] {
        assert!(turso_origin(url).is_err());
    }
}
