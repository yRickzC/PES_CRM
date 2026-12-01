mod analysis;
mod commands;
mod imports;
mod queries;
mod records;

use std::{collections::HashMap, sync::Arc};
use aes_gcm::{aead::KeyInit, Aes256Gcm};
use axum::{
    extract::{DefaultBodyLimit, FromRequest, Query, Request, State},
    http::{header, HeaderValue, Method, StatusCode},
    middleware, response::{IntoResponse, Response}, routing::{get, post},
    Json, Router,
};
use serde_json::{json, Value};
use super::{crypto::read_key, error::ApiError, no_store, Auth};
use records::Records;

type Result<T> = std::result::Result<T, ApiError>;
type Params = HashMap<String, String>;

struct Crm {
    auth: Arc<Auth>,
    cipher: Aes256Gcm,
}

struct Reply {
    body: Value,
    status: StatusCode,
    revision: Option<String>,
    removed: bool,
}

impl Reply {
    fn ok(body: Value) -> Self {
        Self { body, status: StatusCode::OK, revision: None, removed: false }
    }
    fn created(body: Value) -> Self {
        Self { status: StatusCode::CREATED, ..Self::ok(body) }
    }
    fn empty() -> Self {
        Self { status: StatusCode::NO_CONTENT, ..Self::ok(Value::Null) }
    }
    fn revision(mut self, revision: &str) -> Self {
        self.revision = Some(revision.to_owned());
        self
    }
    fn into_http(self) -> Response {
        let mut response = if self.status == StatusCode::NO_CONTENT {
            self.status.into_response()
        } else {
            (self.status, Json(self.body)).into_response()
        };
        if let Some(tag) = self.revision.and_then(|value| HeaderValue::from_str(&format!("\"{value}\"")).ok()) {
            response.headers_mut().insert(header::ETAG, tag);
        }
        if self.removed {
            response.headers_mut().insert("x-no-reply-removed", HeaderValue::from_static("true"));
        }
        response
    }
}

impl Auth {
    pub fn crm_router(self: Arc<Self>) -> anyhow::Result<Router> {
        Ok(self.crm_router_with_key(read_key("CRM_CLIENT_ENCRYPTION_KEY")?))
    }

    pub(super) fn crm_router_with_key(self: Arc<Self>, key: [u8; 32]) -> Router {
        let state = Arc::new(Crm {
            auth: self,
            cipher: Aes256Gcm::new(&key.into()),
        });
        Router::new()
            .route("/api/clients", get(handle))
            .route("/api/client-profiles", post(handle))
            .route("/api/client-profiles/{id}", get(handle).patch(handle))
            .route("/api/clients/facets", get(handle))
            .route("/api/clients/resolve", get(handle))
            .route("/api/clients/imports", post(handle))
            .route("/api/clients/{id}", axum::routing::delete(handle))
            .route("/api/clients/{id}/conversations", get(handle).post(handle))
            .route("/api/clients/{id}/conversation-imports", post(handle))
            .route("/api/clients/{id}/reminder", axum::routing::patch(handle))
            .route("/api/clients/{id}/no-reply-days", post(handle))
            .route("/api/clients/{id}/no-reply-days/{date}", axum::routing::delete(handle))
            .route("/api/clients/{id}/events", get(handle))
            .route("/api/clients/{id}/estimate", get(handle))
            .route("/api/clients/{id}/persona-insights", get(handle))
            .route("/api/clients/{id}/message-evaluations", post(handle))
            .route("/api/conversations/{id}", get(handle).patch(handle).delete(handle))
            .route("/api/conversations/{id}/example-draft", get(handle))
            .route("/api/inbox", get(handle))
            .route("/api/opportunities", get(handle).post(handle))
            .route("/api/opportunities/{id}", get(handle).patch(handle).delete(handle))
            .route("/api/opportunities/{id}/example-draft", get(handle))
            .route("/api/examples", post(handle))
            .route("/api/examples/{id}", get(handle).patch(handle).delete(handle))
            .route("/api/estimates", get(handle))
            .route("/api/dashboard", get(handle))
            .route("/api/dashboard/clients", get(handle))
            .route("/api/search", get(handle))
            .route("/api/legacy-imports", post(handle))
            .layer(DefaultBodyLimit::max(2 * 1024 * 1024))
            .layer(middleware::from_fn(no_store))
            .with_state(state)
    }
}

async fn handle(State(state): State<Arc<Crm>>, request: Request) -> Result<Response> {
    let method = if request.method() == Method::HEAD { Method::GET } else { request.method().clone() };
    let headers = request.headers().clone();
    if method != Method::GET {
        state.auth.policy.require_origin(&headers)?;
    }
    let digest = state.auth.policy.digest_from_cookie(&headers).ok_or_else(ApiError::session)?;
    let account = state.auth.store.find_session(&digest).await.map_err(unavailable)?
        .ok_or_else(ApiError::session)?.id;
    let path = request.uri().path().to_owned();
    let parts: Vec<_> = path.trim_start_matches("/api/").split('/').collect();
    let Query(params) = Query::<Params>::try_from_uri(request.uri()).map_err(|_| bad())?;
    let (today, clock) = analysis::calendar(&headers)?;
    let body = if method == Method::POST || method == Method::PATCH {
        let Json(body) = Json::<Value>::from_request(request, &state).await?;
        body
    } else { Value::Null };
    let operation = if method == Method::POST && params.get("mode").map(String::as_str) != Some("preview") {
        records::operation(&headers, &path, &params, &body)?
    } else { None };
    for _ in 0..4 {
        let mut records = Records::load(&state, &account).await?;
        if let Some(op) = &operation {
            if let Some(reply) = records.replay(op)? { return Ok(reply.into_http()); }
        }
        let reply = if method == Method::GET {
            queries::read(&records, &parts, &params, &today)?
        } else {
            commands::write(&mut records, &method, &parts, &params, &headers, &body, &today, &clock)?
        };
        if let Some(op) = &operation {
            if records.changed() { records.remember(op, &reply)?; }
        }
        if !records.changed() || records.commit(&state, &account, &digest).await? {
            return Ok(reply.into_http());
        }
        if state.auth.store.find_session(&digest).await.map_err(unavailable)?.is_none() {
            return Err(ApiError::session());
        }
    }
    Err(conflict("A conta foi atualizada. Tente novamente."))
}

fn unavailable(_: impl std::fmt::Debug) -> ApiError {
    tracing::warn!("operação comercial indisponível");
    ApiError::client_unavailable()
}
fn bad() -> ApiError {
    ApiError::new(StatusCode::BAD_REQUEST, "invalid_parameter", "Verifique os parâmetros da consulta.")
}
fn missing() -> ApiError {
    ApiError::new(StatusCode::NOT_FOUND, "not_found", "Registro indisponível.")
}
fn conflict(message: &'static str) -> ApiError {
    ApiError::new(StatusCode::CONFLICT, "conflict", message)
}
fn field(key: &'static str, message: &'static str) -> ApiError {
    ApiError::validation([(key, message)].into_iter().collect())
}
fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value[key].as_str().unwrap_or_default()
}
fn identity(contact: &Value) -> Value {
    json!({"id":contact["id"],"name":contact["name"],"company":contact["company"]})
}
