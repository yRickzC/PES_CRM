mod auth;
mod config;
mod database;
mod message_model;

use std::{net::SocketAddr, sync::Arc};

use anyhow::{Context, Result};
use axum::{
    extract::{MatchedPath, Request},
    http::{header, HeaderName, Method},
    routing::get,
    Json,
    Router,
};
use config::Config;
use database::Database;
use tower_http::{cors::CorsLayer, trace::TraceLayer};
use tracing::{error, info};
use tracing_subscriber::EnvFilter;

#[tokio::main]
async fn main() -> Result<()> {
    dotenvy::dotenv().ok();
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")),
        )
        .init();

    let config = Config::from_env()?;
    let database = Arc::new(Database::connect(&config).await?);
    let auth = auth::Auth::new(&config, Arc::clone(&database)).await?;
    let clients = Arc::clone(&auth).clients_router()?;
    let crm = Arc::clone(&auth).crm_router()?;
    let model_loaded = message_model::candidate_model().is_some();
    auth.spawn_cleanup();

    let cors = CorsLayer::new()
        .allow_origin(tower_http::cors::AllowOrigin::list(auth.origins()))
        .allow_credentials(true)
        .allow_methods([Method::GET, Method::POST, Method::PATCH, Method::DELETE])
        .allow_headers([
            header::CONTENT_TYPE,
            header::IF_MATCH,
            HeaderName::from_static("idempotency-key"),
            HeaderName::from_static("x-time-zone"),
        ])
        .expose_headers([header::ETAG, HeaderName::from_static("x-no-reply-removed")]);

    let app = Router::new()
        .route("/api/health", get(move || async move {
            Json(serde_json::json!({ "status": "ok", "modelLoaded": model_loaded }))
        }))
        .merge(auth.router())
        .merge(clients)
        .merge(crm)
        .layer(cors)
        .layer(
            TraceLayer::new_for_http().make_span_with(|request: &Request| {
                let route = request
                    .extensions()
                    .get::<MatchedPath>()
                    .map(MatchedPath::as_str);
                tracing::debug_span!("http_request", method = %request.method(), route)
            }),
        );

    let address = SocketAddr::new(config.host.parse()?, config.port);
    let listener = tokio::net::TcpListener::bind(address)
        .await
        .with_context(|| format!("não foi possível abrir {address}"))?;
    info!(%address, mode = ?config.mode, "API AI_CRM iniciada");

    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(shutdown_signal())
    .await?;
    Ok(())
}

async fn shutdown_signal() {
    if let Err(signal_error) = tokio::signal::ctrl_c().await {
        error!(error = %signal_error, "falha ao escutar sinal de encerramento");
    }
}
