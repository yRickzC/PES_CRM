mod clients;
mod crm;
mod crypto;
mod error;
mod policy;
mod store;
mod validation;

#[cfg(test)]
mod tests;

use std::{net::SocketAddr, sync::Arc, time::Duration};

use anyhow::{anyhow, Context, Result};
use axum::{
    extract::{rejection::JsonRejection, ConnectInfo, DefaultBodyLimit, Request, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
    Extension, Json, Router,
};
use serde::Serialize;
use tokio::sync::Semaphore;

use crate::{
    config::{AppMode, Config},
    database::Database,
};

use self::{
    crypto::{hash_password, random_id, token_digest, verify_password, Crypto},
    error::ApiError,
    policy::{AttemptLimit, Policy, SESSION_SECONDS},
    store::{Account, Store},
    validation::{Credentials, Registration},
};

pub struct Auth {
    policy: Policy,
    crypto: Crypto,
    store: Store,
    limit: AttemptLimit,
    password_slots: Arc<Semaphore>,
    dummy_hash: String,
    rate_limit_by_peer: bool,
}

#[derive(Serialize)]
struct Message {
    code: &'static str,
    message: &'static str,
}

#[derive(Serialize)]
struct Session {
    account: Profile,
}

#[derive(Serialize)]
struct Profile {
    id: String,
    name: String,
    email: String,
}

impl Auth {
    pub async fn new(config: &Config, db: Arc<Database>) -> Result<Arc<Self>> {
        let auth = Self::initialize(
            Policy::new(config)?,
            Crypto::from_env()?,
            Store::new(config, db)?,
            config.mode == AppMode::Local,
        )
        .await?;
        Ok(Arc::new(auth))
    }

    async fn initialize(
        policy: Policy,
        crypto: Crypto,
        store: Store,
        rate_limit_by_peer: bool,
    ) -> Result<Self> {
        store
            .migrate()
            .await
            .map_err(|_| anyhow!("não foi possível aplicar migrações de contas e clientes"))?;
        let dummy_hash =
            tokio::task::spawn_blocking(|| hash_password(random_id::<32>()?.as_bytes()))
                .await
                .context("falha ao preparar autenticação")??;
        Ok(Self {
            policy,
            crypto,
            store,
            dummy_hash,
            rate_limit_by_peer,
            limit: AttemptLimit::new(),
            password_slots: Arc::new(Semaphore::new(4)),
        })
    }

    pub fn origins(&self) -> Vec<HeaderValue> {
        self.policy.origins.clone()
    }

    pub fn spawn_cleanup(self: &Arc<Self>) {
        let auth = Arc::clone(self);
        tokio::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_secs(3600));
            loop {
                interval.tick().await;
                if auth.store.delete_expired_sessions().await.is_err() {
                    tracing::warn!("falha ao remover sessões expiradas");
                }
            }
        });
    }

    pub fn router(self: Arc<Self>) -> Router {
        Router::new()
            .route("/api/auth/register", post(register))
            .route("/api/auth/login", post(login))
            .route("/api/auth/session", get(session))
            .route("/api/auth/logout", post(logout))
            .layer(DefaultBodyLimit::max(8192))
            .layer(middleware::from_fn(no_store))
            .with_state(self)
    }

    async fn password_task<T: Send + 'static>(
        &self,
        task: impl FnOnce() -> Result<T> + Send + 'static,
    ) -> Result<T, ApiError> {
        let permit = self
            .password_slots
            .clone()
            .try_acquire_owned()
            .map_err(|_| ApiError::rate())?;
        tokio::task::spawn_blocking(move || {
            let _permit = permit;
            task()
        })
        .await
        .map_err(unavailable)?
        .map_err(unavailable)
    }

    fn check_attempt(
        &self,
        index: &str,
        peer: Option<Extension<ConnectInfo<SocketAddr>>>,
    ) -> Result<(), ApiError> {
        let ip = if self.rate_limit_by_peer {
            peer.map(|Extension(ConnectInfo(addr))| addr.ip())
        } else {
            None
        };
        self.limit.check(index, ip)
    }
}

async fn register(
    State(auth): State<Arc<Auth>>,
    peer: Option<Extension<ConnectInfo<SocketAddr>>>,
    headers: HeaderMap,
    payload: Result<Json<Registration>, JsonRejection>,
) -> Result<impl IntoResponse, ApiError> {
    auth.policy.require_origin(&headers)?;
    let (name, email, password) = payload?.0.validate()?;
    let email_index = auth.crypto.email_index(&email.normalized);
    auth.check_attempt(&email_index, peer)?;
    // One insert checks uniqueness atomically and gives both cases the same network and password work.
    let password_hash = auth
        .password_task(move || hash_password(password.as_bytes()))
        .await?;
    let id = random_id::<16>().map_err(unavailable)?;
    let name_encrypted = auth
        .crypto
        .encrypt(&id, "name", &name)
        .map_err(unavailable)?;
    let email_encrypted = auth
        .crypto
        .encrypt(&id, "email", &email.address)
        .map_err(unavailable)?;
    auth.store
        .insert_account(Account {
            id,
            name_encrypted,
            email_encrypted,
            email_index,
            password_hash,
        })
        .await
        .map_err(unavailable)?;
    Ok((
        StatusCode::ACCEPTED,
        Json(Message {
            code: "registration_received",
            message: "Solicitação recebida. Entre com seu e-mail e senha para continuar.",
        }),
    ))
}

async fn login(
    State(auth): State<Arc<Auth>>,
    peer: Option<Extension<ConnectInfo<SocketAddr>>>,
    headers: HeaderMap,
    payload: Result<Json<Credentials>, JsonRejection>,
) -> Result<impl IntoResponse, ApiError> {
    auth.policy.require_origin(&headers)?;
    let (email, password) = payload?.0.validate()?;
    let index = auth.crypto.email_index(&email.normalized);
    auth.check_attempt(&index, peer)?;
    let found = auth
        .store
        .find_credentials(&index)
        .await
        .map_err(unavailable)?;
    let (account, hash) = match found {
        Some([id, hash]) => (Some(id), hash),
        None => (None, auth.dummy_hash.clone()),
    };
    let valid = auth
        .password_task(move || verify_password(password.as_bytes(), &hash))
        .await?;
    let account = account
        .filter(|_| valid)
        .ok_or_else(ApiError::credentials)?;

    let previous = auth.policy.digest_from_cookie(&headers);
    let token = random_id::<32>().map_err(unavailable)?;
    let digest = token_digest(&token).ok_or_else(ApiError::unavailable)?;
    auth.store
        .rotate_session(&digest, &account, SESSION_SECONDS, previous.as_deref())
        .await
        .map_err(unavailable)?;
    Ok((
        [(
            header::SET_COOKIE,
            auth.policy.cookie(&token, SESSION_SECONDS),
        )],
        Json(Message {
            code: "signed_in",
            message: "Sessão iniciada.",
        }),
    ))
}

async fn session(
    State(auth): State<Arc<Auth>>,
    headers: HeaderMap,
) -> Result<Json<Session>, ApiError> {
    let digest = auth
        .policy
        .digest_from_cookie(&headers)
        .ok_or_else(ApiError::session)?;
    let profile = auth
        .store
        .find_session(&digest)
        .await
        .map_err(unavailable)?
        .ok_or_else(ApiError::session)?;
    let name = auth
        .crypto
        .decrypt(&profile.id, "name", &profile.name_encrypted)
        .map_err(unavailable)?;
    let email = auth
        .crypto
        .decrypt(&profile.id, "email", &profile.email_encrypted)
        .map_err(unavailable)?;
    Ok(Json(Session {
        account: Profile {
            id: profile.id,
            name,
            email,
        },
    }))
}

async fn logout(
    State(auth): State<Arc<Auth>>,
    headers: HeaderMap,
) -> Result<impl IntoResponse, ApiError> {
    auth.policy.require_origin(&headers)?;
    if let Some(digest) = auth.policy.digest_from_cookie(&headers) {
        auth.store
            .delete_session(&digest)
            .await
            .map_err(unavailable)?;
    }
    Ok((
        [(header::SET_COOKIE, auth.policy.cookie("", 0))],
        Json(Message {
            code: "signed_out",
            message: "Sessão encerrada.",
        }),
    ))
}

async fn no_store(request: Request, next: Next) -> Response {
    let mut response = next.run(request).await;
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

fn unavailable(_: impl std::fmt::Debug) -> ApiError {
    tracing::warn!("operação de autenticação indisponível");
    ApiError::unavailable()
}
