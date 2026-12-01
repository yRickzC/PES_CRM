use std::collections::BTreeMap;

use axum::{
    extract::rejection::JsonRejection,
    http::{header, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde::Serialize;

pub type Fields = BTreeMap<&'static str, &'static str>;

#[derive(Debug)]
pub struct ApiError {
    status: StatusCode,
    code: &'static str,
    message: &'static str,
    fields: Fields,
}

#[derive(Serialize)]
struct ErrorBody {
    code: &'static str,
    message: &'static str,
    fields: Fields,
}

impl ApiError {
    pub(super) fn detail(&self) -> &'static str {
        self.fields.values().next().copied().unwrap_or(self.message)
    }

    pub(super) fn is_unavailable(&self) -> bool {
        self.status == StatusCode::SERVICE_UNAVAILABLE
    }

    pub(super) fn new(status: StatusCode, code: &'static str, message: &'static str) -> Self {
        Self {
            status,
            code,
            message,
            fields: Fields::new(),
        }
    }

    pub fn validation(fields: Fields) -> Self {
        Self {
            fields,
            ..Self::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "validation_error",
                "Revise os campos indicados para continuar.",
            )
        }
    }

    pub fn credentials() -> Self {
        Self::new(
            StatusCode::UNAUTHORIZED,
            "invalid_credentials",
            "E-mail ou senha incorretos.",
        )
    }

    pub fn session() -> Self {
        Self::new(
            StatusCode::UNAUTHORIZED,
            "session_expired",
            "Sua sessão expirou ou foi encerrada. Entre novamente.",
        )
    }

    pub fn origin() -> Self {
        Self::new(
            StatusCode::FORBIDDEN,
            "origin_forbidden",
            "Origem da solicitação não autorizada.",
        )
    }

    pub fn rate() -> Self {
        Self::new(
            StatusCode::TOO_MANY_REQUESTS,
            "too_many_attempts",
            "Muitas tentativas. Aguarde um minuto e tente novamente.",
        )
    }

    pub fn unavailable() -> Self {
        Self::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "unavailable",
            "O serviço de autenticação está indisponível. Tente novamente em instantes.",
        )
    }

    pub(super) fn client_unavailable() -> Self {
        Self::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "unavailable",
            "O cadastro de clientes está indisponível. Tente novamente em instantes.",
        )
    }
}

impl From<JsonRejection> for ApiError {
    fn from(error: JsonRejection) -> Self {
        match error.status() {
            StatusCode::PAYLOAD_TOO_LARGE => Self::new(
                StatusCode::PAYLOAD_TOO_LARGE,
                "payload_too_large",
                "A solicitação excede o tamanho permitido.",
            ),
            StatusCode::UNSUPPORTED_MEDIA_TYPE => Self::new(
                StatusCode::UNSUPPORTED_MEDIA_TYPE,
                "invalid_content_type",
                "Envie os dados no formato JSON.",
            ),
            _ => Self::new(
                StatusCode::BAD_REQUEST,
                "invalid_request",
                "Os dados enviados são inválidos.",
            ),
        }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let mut response = (
            self.status,
            Json(ErrorBody {
                code: self.code,
                message: self.message,
                fields: self.fields,
            }),
        )
            .into_response();
        if self.status == StatusCode::TOO_MANY_REQUESTS {
            response
                .headers_mut()
                .insert(header::RETRY_AFTER, HeaderValue::from_static("60"));
        }
        response
    }
}
