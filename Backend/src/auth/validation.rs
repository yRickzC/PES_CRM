use reqwest::Url;
use serde::Deserialize;

use super::error::{ApiError, Fields};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Registration {
    name: Option<String>,
    email: Option<String>,
    password: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Credentials {
    email: Option<String>,
    password: Option<String>,
}

pub struct Email {
    pub address: String,
    pub normalized: String,
}

impl Registration {
    pub fn validate(self) -> Result<(String, Email, String), ApiError> {
        let mut errors = Fields::new();
        let name = self.name.as_deref().unwrap_or_default().trim();
        if name.is_empty() {
            errors.insert("name", "Informe seu nome completo.");
        } else if !(2..=100).contains(&name.chars().count()) || name.chars().any(char::is_control) {
            errors.insert("name", "Use de 2 a 100 caracteres válidos no nome.");
        }
        let (email, password) = validate_credentials(self.email, self.password, &mut errors);
        match email {
            Some(email) if errors.is_empty() => Ok((name.to_owned(), email, password)),
            _ => Err(ApiError::validation(errors)),
        }
    }
}

impl Credentials {
    pub fn validate(self) -> Result<(Email, String), ApiError> {
        let mut errors = Fields::new();
        let (email, password) = validate_credentials(self.email, self.password, &mut errors);
        match email {
            Some(email) if errors.is_empty() => Ok((email, password)),
            _ => Err(ApiError::validation(errors)),
        }
    }
}

fn validate_credentials(
    email: Option<String>,
    password: Option<String>,
    errors: &mut Fields,
) -> (Option<Email>, String) {
    let email = email.as_deref().unwrap_or_default().trim();
    let mut normalized = None;
    if email.is_empty() {
        errors.insert("email", "Informe seu e-mail.");
    } else if email.len() > 254 {
        errors.insert("email", "Use até 254 bytes no e-mail.");
    } else {
        normalized = normalize_email(email);
        if normalized.is_none() {
            errors.insert("email", "Informe um e-mail válido, como nome@exemplo.com.");
        }
    }

    let password = password.unwrap_or_default();
    match password.chars().count() {
        0 => {
            errors.insert("password", "Informe sua senha.");
        }
        1..=7 => {
            errors.insert("password", "Use pelo menos 8 caracteres na senha.");
        }
        129.. => {
            errors.insert("password", "Use até 128 caracteres na senha.");
        }
        _ => {}
    }
    let email = normalized.map(|normalized| Email {
        address: email.to_owned(),
        normalized,
    });
    (email, password)
}

pub(super) fn normalize_email(email: &str) -> Option<String> {
    let (local, domain) = email.split_once('@')?;
    if local.is_empty()
        || local.len() > 64
        || local.starts_with('.')
        || local.ends_with('.')
        || local.contains("..")
        || !local.chars().all(|character| {
            character.is_ascii_alphanumeric()
                || ".!#$%&'*+/=?^_`{|}~-".contains(character)
                || is_international(character)
        })
        || !domain.chars().all(|character| {
            character.is_ascii_alphanumeric()
                || ".-".contains(character)
                || is_international(character)
        })
    {
        return None;
    }
    let url = Url::parse(&format!("https://{domain}")).ok()?;
    let domain = url.domain()?;
    let (_, suffix) = domain.rsplit_once('.')?;
    let valid = local.len() + 1 + domain.len() <= 254
        && suffix.len() >= 2
        && suffix.bytes().any(|byte| byte.is_ascii_alphabetic())
        && domain.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
        });
    valid.then(|| format!("{}@{domain}", local.to_ascii_lowercase()))
}

fn is_international(character: char) -> bool {
    !character.is_ascii() && !character.is_whitespace() && !character.is_control()
}
