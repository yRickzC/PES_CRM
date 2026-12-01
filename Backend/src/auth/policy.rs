use std::{
    collections::HashMap,
    net::IpAddr,
    sync::Mutex,
    time::{Duration, Instant},
};

use anyhow::{bail, Context, Result};
use axum::http::{header, HeaderMap, HeaderValue};
use reqwest::Url;

use super::{crypto::token_digest, error::ApiError};
use crate::config::{AppMode, Config};

pub const SESSION_SECONDS: u64 = 8 * 60 * 60;

pub struct Policy {
    pub origins: Vec<HeaderValue>,
    secure: bool,
    cross_site: bool,
}

impl Policy {
    pub fn new(config: &Config) -> Result<Self> {
        let same_site = std::env::var("AUTH_COOKIE_SAME_SITE").unwrap_or_else(|_| "lax".to_owned());
        Self::from_config(config.mode, &config.cors_origins, &same_site)
    }

    pub fn from_config(mode: AppMode, origins: &[String], same_site: &str) -> Result<Self> {
        let secure = mode == AppMode::Cloud;
        let cross_site = match same_site.to_ascii_lowercase().as_str() {
            "lax" => false,
            "none" if secure => true,
            _ => bail!("AUTH_COOKIE_SAME_SITE deve ser lax ou none (somente em cloud)"),
        };
        let mut allowed = Vec::new();
        if origins.is_empty() && secure {
            bail!("configure CORS_ORIGINS com as origens HTTPS autorizadas");
        }
        for origin in origins {
            let url = Url::parse(origin)
                .ok()
                .context("CORS_ORIGINS contém uma origem inválida")?;
            if !matches!(url.scheme(), "http" | "https")
                || (secure && url.scheme() != "https")
                || url.origin().ascii_serialization() != *origin
            {
                bail!("CORS_ORIGINS exige origens exatas, sem caminho ou barra final");
            }
            allowed.push(
                HeaderValue::from_str(origin).context("CORS_ORIGINS contém uma origem inválida")?,
            );
        }
        Ok(Self {
            origins: allowed,
            secure,
            cross_site,
        })
    }

    pub fn require_origin(&self, headers: &HeaderMap) -> Result<(), ApiError> {
        match headers.get(header::ORIGIN) {
            Some(origin) if self.origins.contains(origin) => Ok(()),
            _ => Err(ApiError::origin()),
        }
    }

    pub fn digest_from_cookie(&self, headers: &HeaderMap) -> Option<String> {
        headers
            .get_all(header::COOKIE)
            .iter()
            .filter_map(|header| header.to_str().ok())
            .flat_map(|cookies| cookies.split(';'))
            .filter_map(|cookie| cookie.trim().split_once('='))
            .find(|(key, _)| *key == self.cookie_name())
            .and_then(|(_, value)| token_digest(value))
    }

    pub fn cookie(&self, token: &str, max_age: u64) -> HeaderValue {
        let name = self.cookie_name();
        let same_site = if self.cross_site { "None" } else { "Lax" };
        let secure = if self.secure { "; Secure" } else { "" };
        HeaderValue::from_str(&format!(
            "{name}={token}; Path=/; HttpOnly; SameSite={same_site}; Max-Age={max_age}{secure}"
        ))
        .expect("session cookie is always ASCII")
    }

    fn cookie_name(&self) -> &'static str {
        if self.secure {
            "__Host-rcrm_session"
        } else {
            "rcrm_session"
        }
    }
}

pub struct AttemptLimit {
    window: Mutex<Window>,
}

struct Window {
    ends: Instant,
    total: u16,
    by_peer: HashMap<IpAddr, u8>,
    by_email: HashMap<String, u8>,
}

impl Window {
    fn new() -> Self {
        Self {
            ends: Instant::now() + Duration::from_secs(60),
            total: 0,
            by_peer: HashMap::new(),
            by_email: HashMap::new(),
        }
    }
}

impl AttemptLimit {
    pub fn new() -> Self {
        Self {
            window: Mutex::new(Window::new()),
        }
    }

    pub fn check(&self, email_index: &str, peer: Option<IpAddr>) -> Result<(), ApiError> {
        let mut window = self.window.lock().map_err(|_| ApiError::unavailable())?;
        if Instant::now() >= window.ends {
            *window = Window::new();
        }
        // Count admitted attempts only, so a flood against one account can't use up the global limit.
        if window.total >= 180
            || window.by_email.get(email_index).copied().unwrap_or(0) >= 10
            || peer.is_some_and(|ip| window.by_peer.get(&ip).copied().unwrap_or(0) >= 45)
        {
            return Err(ApiError::rate());
        }
        window.total += 1;
        *window.by_email.entry(email_index.to_owned()).or_default() += 1;
        if let Some(ip) = peer {
            *window.by_peer.entry(ip).or_default() += 1;
        }
        Ok(())
    }
}
