use aes_gcm::{
    aead::{Aead, KeyInit, Payload},
    Aes256Gcm, Nonce,
};
use anyhow::{anyhow, bail, Context, Result};
use argon2::{
    password_hash::{
        Error as VerifyError, PasswordHash, PasswordHasher, PasswordVerifier, SaltString,
    },
    Argon2,
};
use base64::{
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
    Engine as _,
};
use hmac_sha256::{Hash, HMAC};

const NONCE_BYTES: usize = 12;

pub struct Crypto {
    cipher: Aes256Gcm,
    email_key: [u8; 32],
}

impl Crypto {
    pub fn from_env() -> Result<Self> {
        Self::new(
            read_key("AUTH_ENCRYPTION_KEY")?,
            read_key("AUTH_EMAIL_INDEX_KEY")?,
        )
    }

    pub fn new(encryption_key: [u8; 32], email_key: [u8; 32]) -> Result<Self> {
        if encryption_key == email_key {
            bail!("AUTH_ENCRYPTION_KEY e AUTH_EMAIL_INDEX_KEY devem ser independentes");
        }
        Ok(Self {
            cipher: Aes256Gcm::new(&encryption_key.into()),
            email_key,
        })
    }

    pub fn email_index(&self, normalized_email: &str) -> String {
        URL_SAFE_NO_PAD.encode(HMAC::mac(normalized_email, self.email_key))
    }

    pub fn encrypt(&self, id: &str, field: &str, value: &str) -> Result<String> {
        encrypt_value(&self.cipher, &format!("accounts:{id}:{field}"), value)
    }

    pub fn decrypt(&self, id: &str, field: &str, value: &str) -> Result<String> {
        decrypt_value(&self.cipher, &format!("accounts:{id}:{field}"), value)
    }
}

pub(super) fn encrypt_value(cipher: &Aes256Gcm, associated_data: &str, value: &str) -> Result<String> {
    let nonce = random_bytes::<NONCE_BYTES>()?;
    let encrypted = cipher
        .encrypt(
            Nonce::from_slice(&nonce),
            Payload {
                msg: value.as_bytes(),
                aad: associated_data.as_bytes(),
            },
        )
        .map_err(|_| anyhow!("falha ao criptografar dados"))?;
    let mut stored = nonce.to_vec();
    stored.extend(encrypted);
    Ok(STANDARD.encode(stored))
}

pub(super) fn decrypt_value(cipher: &Aes256Gcm, associated_data: &str, value: &str) -> Result<String> {
    let stored = STANDARD.decode(value).context("conteúdo criptografado inválido")?;
    if stored.len() < NONCE_BYTES + 16 {
        bail!("conteúdo criptografado incompleto");
    }
    let (nonce, encrypted) = stored.split_at(NONCE_BYTES);
    let plaintext = cipher
        .decrypt(
            Nonce::from_slice(nonce),
            Payload {
                msg: encrypted,
                aad: associated_data.as_bytes(),
            },
        )
        .map_err(|_| anyhow!("falha ao autenticar conteúdo criptografado"))?;
    String::from_utf8(plaintext).map_err(|_| anyhow!("conteúdo criptografado inválido"))
}

pub(super) fn read_key(name: &str) -> Result<[u8; 32]> {
    let value = std::env::var(name)
        .ok()
        .with_context(|| format!("configure {name} no backend"))?;
    STANDARD
        .decode(value.trim())
        .ok()
        .and_then(|bytes| bytes.try_into().ok())
        .with_context(|| format!("{name} deve conter 32 bytes em Base64"))
}

pub fn random_bytes<const N: usize>() -> Result<[u8; N]> {
    let mut bytes = [0; N];
    getrandom::fill(&mut bytes).map_err(|_| anyhow!("falha ao obter aleatoriedade"))?;
    Ok(bytes)
}

pub fn random_id<const N: usize>() -> Result<String> {
    Ok(URL_SAFE_NO_PAD.encode(random_bytes::<N>()?))
}

pub fn token_digest(token: &str) -> Option<String> {
    let bytes = URL_SAFE_NO_PAD.decode(token).ok()?;
    (bytes.len() == 32).then(|| URL_SAFE_NO_PAD.encode(Hash::hash(&bytes)))
}

pub fn hash_password(password: &[u8]) -> Result<String> {
    let salt = SaltString::encode_b64(&random_bytes::<16>()?)
        .map_err(|_| anyhow!("falha ao gerar salt"))?;
    Argon2::default()
        .hash_password(password, &salt)
        .map(|hash| hash.to_string())
        .map_err(|_| anyhow!("falha ao proteger senha"))
}

pub fn verify_password(password: &[u8], stored: &str) -> Result<bool> {
    let hash = PasswordHash::new(stored).map_err(|_| anyhow!("hash de senha inválido"))?;
    match Argon2::default().verify_password(password, &hash) {
        Ok(()) => Ok(true),
        Err(VerifyError::Password) => Ok(false),
        Err(_) => bail!("falha ao verificar senha"),
    }
}
