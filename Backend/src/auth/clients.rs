use std::sync::Arc;

use aes_gcm::{aead::KeyInit, Aes256Gcm};
use axum::{
    extract::{rejection::JsonRejection, DefaultBodyLimit, State},
    http::{HeaderMap, StatusCode},
    middleware,
    routing::post,
    Json, Router,
};
use serde::{Deserialize, Serialize};

use super::{
    crypto::{encrypt_value, random_id, read_key},
    error::{ApiError, Fields},
    no_store, validation::normalize_email, Auth,
};

const RELATIONSHIPS: &[&str] = &["Ativo", "Prospect", "Inativo"];
const COMPANY_SIZES: &[&str] = &["MEI", "Micro", "Pequeno", "Médio", "Grande"];
const DIGITAL_PRESENCES: &[&str] = &[
    "Sem presença digital",
    "Redes sociais",
    "Site próprio",
    "Site e redes sociais",
    "Outra",
];

struct ClientRegistration {
    auth: Arc<Auth>,
    cipher: Aes256Gcm,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
struct ClientFields {
    company: String,
    email: String,
    phone: String,
    status: String,
    notes: String,
    segment: String,
    size: String,
    products: String,
    digital_presence: String,
    difficulties: String,
    improvements: String,
    positioning: String,
    objections: String,
    needs: String,
}

#[derive(Serialize)]
struct CreatedClient {
    id: String,
}

impl Auth {
    pub fn clients_router(self: Arc<Self>) -> anyhow::Result<Router> {
        Ok(self.clients_router_with_key(read_key("CRM_CLIENT_ENCRYPTION_KEY")?))
    }

    pub(super) fn clients_router_with_key(self: Arc<Self>, key: [u8; 32]) -> Router {
        let state = ClientRegistration {
            auth: self,
            cipher: Aes256Gcm::new(&key.into()),
        };
        Router::new()
            .route("/api/clients", post(create_client))
            .layer(DefaultBodyLimit::max(128 * 1024))
            .layer(middleware::from_fn(no_store))
            .with_state(Arc::new(state))
    }
}

async fn create_client(
    State(state): State<Arc<ClientRegistration>>,
    headers: HeaderMap,
    payload: Result<Json<ClientFields>, JsonRejection>,
) -> Result<(StatusCode, Json<CreatedClient>), ApiError> {
    let auth = &state.auth;
    auth.policy.require_origin(&headers)?;
    let digest = auth
        .policy
        .digest_from_cookie(&headers)
        .ok_or_else(ApiError::session)?;
    let account = auth
        .store
        .find_session(&digest)
        .await
        .map_err(unavailable)?
        .ok_or_else(ApiError::session)?;

    let fields = payload?.0.validate()?;
    let id = random_id::<16>().map_err(unavailable)?;
    let json = serde_json::to_string(&fields).map_err(unavailable)?;
    let encrypted =
        encrypt_value(&state.cipher, &client_aad(&account.id, &id), &json).map_err(unavailable)?;

    if !auth
        .store
        .insert_client(&digest, &account.id, &id, &encrypted)
        .await
        .map_err(unavailable)?
    {
        return Err(ApiError::session());
    }
    Ok((StatusCode::CREATED, Json(CreatedClient { id })))
}

pub(super) fn client_aad(account_id: &str, client_id: &str) -> String {
    format!("crm_clients:v1:{account_id}:{client_id}")
}

impl ClientFields {
    fn validate(mut self) -> Result<Self, ApiError> {
        let mut errors = Fields::new();
        for (key, value, required, max) in [
            ("company", &mut self.company, true, 200),
            ("email", &mut self.email, false, 254),
            ("phone", &mut self.phone, false, 40),
            ("status", &mut self.status, false, 40),
            ("notes", &mut self.notes, false, 4_000),
            ("segment", &mut self.segment, false, 200),
            ("size", &mut self.size, false, 40),
            ("products", &mut self.products, true, 4_000),
            ("digitalPresence", &mut self.digital_presence, true, 40),
            ("difficulties", &mut self.difficulties, true, 4_000),
            ("improvements", &mut self.improvements, true, 4_000),
            ("positioning", &mut self.positioning, true, 4_000),
            ("objections", &mut self.objections, true, 4_000),
            ("needs", &mut self.needs, true, 4_000),
        ] {
            *value = value.trim().to_owned();
            if required && value.is_empty() {
                errors.insert(key, "Preencha este campo.");
            } else if value.chars().count() > max {
                errors.insert(key, "O valor excede o tamanho permitido.");
            }
        }

        if self.email.is_empty() && self.phone.is_empty() {
            errors.insert("email", "Informe um e-mail ou telefone.");
            errors.insert("phone", "Informe um e-mail ou telefone.");
        }
        if !self.email.is_empty()
            && (self.email.len() > 254 || normalize_email(&self.email).is_none())
        {
            errors.entry("email").or_insert("Informe um e-mail válido.");
        }
        if !self.phone.is_empty() && !valid_phone(&self.phone) {
            errors.entry("phone").or_insert("Informe um telefone válido.");
        }
        for (key, value, choices) in [
            ("status", self.status.as_str(), RELATIONSHIPS),
            ("size", self.size.as_str(), COMPANY_SIZES),
            (
                "digitalPresence",
                self.digital_presence.as_str(),
                DIGITAL_PRESENCES,
            ),
        ] {
            if !value.is_empty() && !choices.contains(&value) {
                errors.entry(key).or_insert("Selecione uma opção válida.");
            }
        }

        if errors.is_empty() {
            Ok(self)
        } else {
            Err(ApiError::validation(errors))
        }
    }
}

fn valid_phone(phone: &str) -> bool {
    let number = phone.strip_prefix('+').unwrap_or(phone);
    number
        .chars()
        .all(|character| character.is_ascii_digit() || " ()-.".contains(character))
        && (7..=15).contains(&number.bytes().filter(u8::is_ascii_digit).count())
}

fn unavailable(_: impl std::fmt::Debug) -> ApiError {
    tracing::warn!("operação de cadastro de clientes indisponível");
    ApiError::client_unavailable()
}
