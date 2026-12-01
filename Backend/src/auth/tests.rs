use aes_gcm::{aead::KeyInit, Aes256Gcm};
use axum::{
    body::{to_bytes, Body},
    http::{header, Request},
    response::Response,
};
use serde_json::{json, Value};
use tower::ServiceExt;

use super::*;

const ORIGIN: &str = "http://localhost:4321";
const EMAIL: &str = "Ãlice+CRM@Exâmplo.com";
const PASSWORD: &str = "  maçã🍎123 ";
const CLIENT_KEY: [u8; 32] = [3; 32];

struct Fixture {
    config: Config,
    database: Arc<Database>,
    app: Router,
    _directory: tempfile::TempDir,
}

impl Fixture {
    async fn new() -> Self {
        let directory = tempfile::tempdir().unwrap();
        let config = Config {
            mode: AppMode::Local,
            host: "127.0.0.1".to_owned(),
            port: 3001,
            local_database_path: directory.path().join("accounts.db"),
            turso_database_url: None,
            turso_auth_token: None,
            cors_origins: vec![ORIGIN.to_owned()],
        };
        let database = Arc::new(Database::connect(&config).await.unwrap());
        let app = Self::app(&config, Arc::clone(&database)).await;
        Self {
            config,
            database,
            app,
            _directory: directory,
        }
    }

    async fn app(config: &Config, database: Arc<Database>) -> Router {
        let policy = Policy::from_config(AppMode::Local, &config.cors_origins, "lax").unwrap();
        let crypto = Crypto::new([1; 32], [2; 32]).unwrap();
        let auth = Auth::initialize(policy, crypto, Store::Local(database), true)
            .await
            .unwrap();
        let auth = Arc::new(auth);
        Arc::clone(&auth)
            .router()
            .merge(Arc::clone(&auth).crm_router_with_key(CLIENT_KEY))
            .merge(auth.clients_router_with_key(CLIENT_KEY))
    }
}

async fn send(
    app: &Router,
    endpoint: &str,
    origin: &str,
    body: Option<Value>,
    cookie: Option<&str>,
) -> Response {
    send_to(
        app,
        if endpoint == "session" { "GET" } else { "POST" },
        &format!("/api/auth/{endpoint}"),
        origin,
        body,
        cookie,
    )
    .await
}

async fn send_to(
    app: &Router,
    method: &str,
    path: &str,
    origin: &str,
    body: Option<Value>,
    cookie: Option<&str>,
) -> Response {
    let mut request = Request::builder()
        .method(method)
        .uri(path)
        .header(header::ORIGIN, origin);
    if let Some(cookie) = cookie {
        request = request.header(header::COOKIE, cookie);
    }
    let body = if let Some(value) = body {
        request = request.header(header::CONTENT_TYPE, "application/json");
        Body::from(value.to_string())
    } else {
        Body::empty()
    };
    app.clone()
        .oneshot(request.body(body).unwrap())
        .await
        .unwrap()
}

async fn data(response: Response) -> Value {
    let bytes = to_bytes(response.into_body(), 8192).await.unwrap();
    serde_json::from_slice(&bytes).unwrap()
}

fn cookie(response: &Response) -> &str {
    let value = response.headers()[header::SET_COOKIE].to_str().unwrap();
    assert!(value.contains("HttpOnly; SameSite=Lax"));
    assert!(!value.contains("Secure"));
    value.split(';').next().unwrap()
}

#[tokio::test]
async fn crm_profiles_are_private_and_require_current_revisions() {
    let fixture = Fixture::new().await;
    let app = &fixture.app;
    async fn sign_in(app: &Router, email: &str) -> String {
        let result = send(app, "register", ORIGIN,
            Some(json!({"name":"Operador CRM","email":email,"password":PASSWORD})), None).await;
        assert_eq!(result.status(), StatusCode::ACCEPTED);
        let login = send(app, "login", ORIGIN,
            Some(json!({"email":email,"password":PASSWORD})), None).await;
        assert_eq!(login.status(), StatusCode::OK);
        cookie(&login).to_owned()
    }

    let owner = sign_in(app, "dono@example.test").await;
    let other = sign_in(app, "outra@example.test").await;
    let submit = |company: &str| {
        Request::builder().method("POST").uri("/api/client-profiles")
            .header(header::ORIGIN, ORIGIN).header(header::COOKIE, owner.as_str())
            .header(header::CONTENT_TYPE, "application/json")
            .header("idempotency-key", "profile-retry")
            .body(Body::from(json!({"contact":{"company":company}}).to_string())).unwrap()
    };
    let created = app.clone().oneshot(submit("Empresa reservada")).await.unwrap();
    assert_eq!(created.status(), StatusCode::CREATED);
    let initial_revision = created.headers()[header::ETAG].clone();
    let profile = data(created).await;
    let id = profile["contact"]["id"].as_str().unwrap();
    assert_eq!(profile["contact"]["email"], "");
    assert_eq!(profile["contact"]["status"], "Prospect");
    let retry = app.clone().oneshot(submit("Empresa reservada")).await.unwrap();
    assert_eq!(retry.status(), StatusCode::CREATED);
    assert_eq!(retry.headers()[header::ETAG], initial_revision);
    assert_eq!(data(retry).await, profile);
    let changed = app.clone().oneshot(submit("Outro conteúdo")).await.unwrap();
    assert_eq!(changed.status(), StatusCode::CONFLICT);

    let path = format!("/api/client-profiles/{id}");
    assert_eq!(send_to(app,"GET",&path,ORIGIN,None,Some(&other)).await.status(), StatusCode::NOT_FOUND);
    let list = send_to(app,"GET","/api/clients",ORIGIN,None,Some(&other)).await;
    assert_eq!(data(list).await["total"], 0);
    let update = || {
        Request::builder().method("PATCH").uri(path.as_str())
            .header(header::ORIGIN, ORIGIN).header(header::COOKIE, owner.as_str())
            .header(header::IF_MATCH, initial_revision.clone()).header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(json!({"contact":{"notes":"Anotação privada"}}).to_string())).unwrap()
    };
    let saved = app.clone().oneshot(update()).await.unwrap();
    assert_eq!(saved.status(), StatusCode::OK);
    assert_ne!(saved.headers()[header::ETAG], initial_revision);
    assert_eq!(data(saved).await["contact"]["notes"], "Anotação privada");
    assert_eq!(app.clone().oneshot(update()).await.unwrap().status(), StatusCode::PRECONDITION_FAILED);
}

#[tokio::test]
async fn client_registration_validates_fields_and_encrypts_them_for_the_session_owner() {
    let fixture = Fixture::new().await;
    let app = &fixture.app;
    let registration = json!({"name": "Alice Ávila", "email": EMAIL, "password": PASSWORD});
    assert_eq!(
        send(app, "register", ORIGIN, Some(registration), None)
            .await
            .status(),
        StatusCode::ACCEPTED
    );
    let credentials = json!({"email": EMAIL, "password": PASSWORD});
    let login = send(app, "login", ORIGIN, Some(credentials), None).await;
    let active = cookie(&login);
    let profile = data(send(app, "session", ORIGIN, None, Some(active)).await).await;
    let account_id = profile["account"]["id"].as_str().unwrap();

    let path = "/api/clients";
    let anonymous = send_to(app, "POST", path, ORIGIN, Some(json!({})), None).await;
    assert_eq!(anonymous.status(), StatusCode::UNAUTHORIZED);
    let forbidden = send_to(
        app,
        "POST",
        path,
        "https://other.example",
        Some(json!({})),
        Some(active),
    )
    .await;
    assert_eq!(forbidden.status(), StatusCode::FORBIDDEN);
    let invalid = send_to(
        app,
        "POST",
        path,
        ORIGIN,
        Some(json!({"company": "  "})),
        Some(active),
    )
    .await;
    assert_eq!(invalid.status(), StatusCode::UNPROCESSABLE_ENTITY);
    let errors = data(invalid).await;
    for key in [
        "company", "phone", "email", "digitalPresence", "products", "difficulties",
        "improvements", "positioning", "objections", "needs",
    ] {
        assert!(errors["fields"][key].is_string(), "missing error for {key}");
    }

    let fields = json!({
        "company": "Loja do Bairro", "phone": "+55 (11) 99999-0000",
        "products": "Moda", "digitalPresence": "Redes sociais",
        "difficulties": "Prazo de entrega", "improvements": "Catálogo online",
        "positioning": "Atendimento de bairro", "objections": "Orçamento", "needs": "Controle de pedidos"
    });
    let mut spoofed = fields.clone();
    spoofed["accountId"] = json!("outra-conta");
    let rejected = send_to(app, "POST", path, ORIGIN, Some(spoofed), Some(active)).await;
    assert_eq!(rejected.status(), StatusCode::BAD_REQUEST);
    let created = send_to(app, "POST", path, ORIGIN, Some(fields.clone()), Some(active)).await;
    assert_eq!(created.status(), StatusCode::CREATED);
    assert_eq!(created.headers()[header::CACHE_CONTROL], "no-store");
    let body = data(created).await;
    let id = body["id"].as_str().unwrap();
    assert_eq!(body, json!({"id": id}));

    let connection = fixture.database.local_connection().unwrap();
    let mut rows = connection
        .query("SELECT id, account_id, payload_encrypted FROM crm_clients", ())
        .await
        .unwrap();
    let stored = rows.next().await.unwrap().unwrap();
    assert_eq!(stored.get::<String>(0).unwrap(), id);
    assert_eq!(stored.get::<String>(1).unwrap(), account_id);
    assert!(rows.next().await.unwrap().is_none());
    let encrypted = stored.get::<String>(2).unwrap();
    let cipher = Aes256Gcm::new(&CLIENT_KEY.into());
    assert!(!encrypted.contains("Loja do Bairro"));
    assert!(crypto::decrypt_value(
        &cipher,
        &clients::client_aad("outra-conta", id),
        &encrypted,
    )
    .is_err());
    let decrypted =
        crypto::decrypt_value(&cipher, &clients::client_aad(account_id, id), &encrypted).unwrap();
    let saved: Value = serde_json::from_str(&decrypted).unwrap();
    let mut expected = fields;
    for optional in ["email", "status", "notes", "segment", "size"] {
        expected[optional] = json!("");
    }
    assert_eq!(saved, expected);
}

#[tokio::test]
async fn sessions_and_accounts_persist_and_duplicates_share_the_same_response() {
    let mut fixture = Fixture::new().await;
    let original = json!({"name": "  Alice Ávila  ", "email": EMAIL, "password": PASSWORD});
    let normalized_email = validation::normalize_email(EMAIL).unwrap();
    let duplicate =
        json!({"name": "Outro Nome", "email": normalized_email, "password": "outra senha"});
    let added = send(&fixture.app, "register", ORIGIN, Some(original), None).await;
    let repeated = send(&fixture.app, "register", ORIGIN, Some(duplicate), None).await;
    assert_eq!(added.status(), StatusCode::ACCEPTED);
    assert_eq!(repeated.status(), added.status());
    assert_eq!(data(added).await, data(repeated).await);

    let connection = fixture.database.local_connection().unwrap();
    let mut rows = connection.query(
        "SELECT id, name_encrypted, email_encrypted, email_index, password_hash, created_at, updated_at FROM accounts",
        (),
    ).await.unwrap();
    let row = rows.next().await.unwrap().unwrap();
    let id = row.get::<String>(0).unwrap();
    let name = row.get::<String>(1).unwrap();
    let email = row.get::<String>(2).unwrap();
    let index = row.get::<String>(3).unwrap();
    let hash = row.get::<String>(4).unwrap();
    assert_eq!(row.get::<String>(5).unwrap(), row.get::<String>(6).unwrap());
    assert!(hash.starts_with("$argon2id$v=19$m=19456,t=2,p=1$"));
    assert!(!hash.contains(PASSWORD));
    assert_ne!(hash, hash_password(PASSWORD.as_bytes()).unwrap());
    assert!(!name.contains("Alice"));
    assert!(!email.contains(EMAIL));
    let crypto = Crypto::new([1; 32], [2; 32]).unwrap();
    assert_eq!(crypto.email_index(&normalized_email), index);
    assert_eq!(crypto.decrypt(&id, "name", &name).unwrap(), "Alice Ávila");
    assert!(crypto.decrypt(&id, "email", &name).is_err());
    assert_ne!(crypto.encrypt(&id, "name", "Alice Ávila").unwrap(), name);
    assert!(rows.next().await.unwrap().is_none());
    drop(rows);
    drop(connection);

    let wrong = send(
        &fixture.app,
        "login",
        ORIGIN,
        Some(json!({"email": EMAIL, "password": PASSWORD.trim()})),
        None,
    )
    .await;
    let unknown = send(
        &fixture.app,
        "login",
        ORIGIN,
        Some(json!({"email": "new@example.com", "password": PASSWORD})),
        None,
    )
    .await;
    assert_eq!(wrong.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(unknown.status(), wrong.status());
    assert!(!wrong.headers().contains_key(header::SET_COOKIE));
    assert_eq!(data(wrong).await, data(unknown).await);

    let body = json!({"email": normalized_email, "password": PASSWORD});
    let login = send(&fixture.app, "login", ORIGIN, Some(body.clone()), None).await;
    assert_eq!(login.status(), StatusCode::OK);
    let first = cookie(&login).to_owned();
    let rotated = send(&fixture.app, "login", ORIGIN, Some(body), Some(&first)).await;
    assert_eq!(rotated.status(), StatusCode::OK);
    let active = cookie(&rotated).to_owned();
    assert_ne!(active, first);

    fixture.app = Router::new();
    let reopened = Arc::new(Database::connect(&fixture.config).await.unwrap());
    fixture.database = Arc::clone(&reopened);
    fixture.app = Fixture::app(&fixture.config, reopened).await;

    let old = send(&fixture.app, "session", ORIGIN, None, Some(&first)).await;
    assert_eq!(old.status(), StatusCode::UNAUTHORIZED);
    let profile = send(&fixture.app, "session", ORIGIN, None, Some(&active)).await;
    assert_eq!(profile.status(), StatusCode::OK);
    assert_eq!(profile.headers()[header::CACHE_CONTROL], "no-store");
    assert_eq!(
        data(profile).await,
        json!({"account": {"id": id, "name": "Alice Ávila", "email": EMAIL}})
    );

    let denied = send(
        &fixture.app,
        "logout",
        "https://invalid.example",
        None,
        Some(&active),
    )
    .await;
    assert_eq!(denied.status(), StatusCode::FORBIDDEN);
    let closed = send(&fixture.app, "logout", ORIGIN, None, Some(&active)).await;
    assert_eq!(closed.status(), StatusCode::OK);
    assert!(closed.headers()[header::SET_COOKIE]
        .to_str()
        .unwrap()
        .contains("Max-Age=0"));
    let replay = send(&fixture.app, "session", ORIGIN, None, Some(&active)).await;
    assert_eq!(replay.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(data(replay).await["code"], "session_expired");
}

#[tokio::test]
async fn database_rejects_concurrent_duplicates_and_expired_sessions() {
    let fixture = Fixture::new().await;
    let values = json!({"name": "Alice Ávila", "email": EMAIL, "password": PASSWORD});
    let (a, b) = tokio::join!(
        send(&fixture.app, "register", ORIGIN, Some(values.clone()), None),
        send(&fixture.app, "register", ORIGIN, Some(values), None),
    );
    assert_eq!(a.status(), StatusCode::ACCEPTED);
    assert_eq!(b.status(), StatusCode::ACCEPTED);

    let db = fixture.database.local_connection().unwrap();
    let mut rows = db.query("SELECT id FROM accounts", ()).await.unwrap();
    let id = rows
        .next()
        .await
        .unwrap()
        .unwrap()
        .get::<String>(0)
        .unwrap();
    assert!(rows.next().await.unwrap().is_none());
    drop(rows);
    let token = random_id::<32>().unwrap();
    let digest = token_digest(&token).unwrap();
    db.execute("INSERT INTO auth_sessions VALUES (?1, ?2, 0)", [digest, id])
        .await
        .unwrap();
    let expired = send(
        &fixture.app,
        "session",
        ORIGIN,
        None,
        Some(&format!("rcrm_session={token}")),
    )
    .await;
    assert_eq!(expired.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(data(expired).await["code"], "session_expired");
}

#[tokio::test]
async fn validates_required_fields_limits_and_payload() {
    let fixture = Fixture::new().await;
    let result = send(&fixture.app, "register", ORIGIN, Some(json!({})), None).await;
    assert_eq!(result.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(data(result).await["fields"].as_object().unwrap().len(), 3);
    let invalid = json!({"name": "　 ", "email": "a@ex..com", "password": "curta"});
    let result = send(&fixture.app, "register", ORIGIN, Some(invalid), None).await;
    assert_eq!(result.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(
        data(result).await["fields"]["password"],
        "Use pelo menos 8 caracteres na senha."
    );

    let input = json!({"name": "á".repeat(100), "email": format!("{}@{}.{}.{}", "a".repeat(64),
        "b".repeat(63), "c".repeat(63), "d".repeat(61)), "password": "🍎".repeat(128)});
    let result = send(&fixture.app, "register", ORIGIN, Some(input.clone()), None).await;
    assert_eq!(result.status(), StatusCode::ACCEPTED);
    let mut excess = input;
    excess["name"] = json!("á".repeat(101));
    excess["email"] = json!(format!("d{}", excess["email"].as_str().unwrap()));
    excess["password"] = json!("🍎".repeat(129));
    let result = send(&fixture.app, "register", ORIGIN, Some(excess), None).await;
    assert_eq!(result.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(data(result).await["fields"].as_object().unwrap().len(), 3);
    let result = send(
        &fixture.app,
        "login",
        ORIGIN,
        Some(json!({"password": "a".repeat(9000)})),
        None,
    )
    .await;
    assert_eq!(result.status(), StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(data(result).await["code"], "payload_too_large");
}

#[test]
fn rate_limit_and_cloud_cookie_policy() {
    let limit = AttemptLimit::new();
    for _ in 0..10 {
        limit.check("one-account", None).unwrap();
    }
    let response = limit
        .check("one-account", None)
        .unwrap_err()
        .into_response();
    assert_eq!(response.status(), StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(response.headers()[header::RETRY_AFTER], "60");
    assert!(limit.check("different-account", None).is_ok());

    assert!(Policy::from_config(AppMode::Local, &[ORIGIN.into()], "none").is_err());
    assert!(Policy::from_config(AppMode::Cloud, &[ORIGIN.into()], "lax").is_err());
    assert!(Policy::from_config(AppMode::Cloud, &["*".into()], "lax").is_err());
    let origins = ["https://frontend.example".into()];
    let cloud = Policy::from_config(AppMode::Cloud, &origins, "none").unwrap();
    assert_eq!(
        cloud.cookie("test", 0),
        "__Host-rcrm_session=test; Path=/; HttpOnly; SameSite=None; Max-Age=0; Secure"
    );
    let cloud = Policy::from_config(AppMode::Cloud, &origins, "lax").unwrap();
    assert!(cloud
        .cookie("test", 0)
        .to_str()
        .unwrap()
        .contains("SameSite=Lax"));
}
