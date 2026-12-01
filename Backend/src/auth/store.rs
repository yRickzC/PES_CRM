mod remote;

use std::{sync::Arc, time::Duration};

use anyhow::{Context, Result};

use crate::{
    config::{AppMode, Config},
    database::Database,
};

use self::remote::Remote;

pub enum Store {
    Local(Arc<Database>),
    Cloud(Remote),
}

pub struct Account {
    pub id: String,
    pub name_encrypted: String,
    pub email_encrypted: String,
    pub email_index: String,
    pub password_hash: String,
    // Creation and update timestamps are set by the database on insert.
}

pub struct ProtectedProfile {
    pub id: String,
    pub name_encrypted: String,
    pub email_encrypted: String,
}

impl Store {
    pub fn new(config: &Config, database: Arc<Database>) -> Result<Self> {
        match config.mode {
            AppMode::Local => Ok(Self::Local(database)),
            AppMode::Cloud => Ok(Self::Cloud(Remote::new(
                config
                    .turso_database_url
                    .as_deref()
                    .context("configure TURSO_DATABASE_URL")?,
                config
                    .turso_auth_token
                    .as_deref()
                    .context("configure TURSO_AUTH_TOKEN")?,
            )?)),
        }
    }

    pub async fn migrate(&self) -> Result<()> {
        for sql in [
            include_str!("../../migrations/001_accounts.sql"),
            include_str!("../../migrations/002_auth_sessions.sql"),
            include_str!("../../migrations/003_auth_session_expiry.sql"),
            include_str!("../../migrations/004_crm_clients.sql"),
            include_str!("../../migrations/005_crm_client_accounts.sql"),
            include_str!("../../migrations/006_crm_records.sql"),
            include_str!("../../migrations/007_crm_record_lookup.sql"),
        ] {
            self.execute(sql, []).await?;
        }
        Ok(())
    }

    pub async fn insert_account(&self, account: Account) -> Result<()> {
        self.execute(
            "INSERT INTO accounts (id, name_encrypted, email_encrypted, email_index, password_hash)
             VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT(email_index) DO NOTHING",
            [
                &account.id,
                &account.name_encrypted,
                &account.email_encrypted,
                &account.email_index,
                &account.password_hash,
            ],
        )
        .await
    }

    pub async fn find_credentials(&self, index: &str) -> Result<Option<[String; 2]>> {
        self.query(
            "SELECT id, password_hash FROM accounts WHERE email_index = ?1",
            [index],
        )
        .await
    }

    pub async fn rotate_session(
        &self,
        digest: &str,
        account: &str,
        lifetime: u64,
        previous: Option<&str>,
    ) -> Result<()> {
        self.execute(
            "INSERT INTO auth_sessions (token_digest, account_id, expires_at)
             VALUES (COALESCE((SELECT token_digest FROM auth_sessions WHERE token_digest = ?4), ?1),
                     ?2, unixepoch() + CAST(?3 AS INTEGER))
             ON CONFLICT(token_digest) DO UPDATE SET token_digest = ?1,
                 account_id = excluded.account_id, expires_at = excluded.expires_at",
            [
                digest,
                account,
                &lifetime.to_string(),
                previous.unwrap_or_default(),
            ],
        )
        .await
    }

    pub async fn find_session(&self, digest: &str) -> Result<Option<ProtectedProfile>> {
        Ok(self
            .query(
                "SELECT accounts.id, accounts.name_encrypted, accounts.email_encrypted
             FROM auth_sessions JOIN accounts ON accounts.id = auth_sessions.account_id
             WHERE auth_sessions.token_digest = ?1 AND auth_sessions.expires_at > unixepoch()",
                [digest],
            )
            .await?
            .map(|[id, name_encrypted, email_encrypted]| ProtectedProfile {
                id,
                name_encrypted,
                email_encrypted,
            }))
    }

    pub(super) async fn insert_client(
        &self,
        digest: &str,
        account_id: &str,
        client_id: &str,
        encrypted: &str,
    ) -> Result<bool> {
        let inserted: Option<[String; 1]> = self
            .query(
                "INSERT INTO crm_clients (id, account_id, payload_encrypted)
                 SELECT ?3, accounts.id, ?4
                 FROM auth_sessions JOIN accounts ON accounts.id = auth_sessions.account_id
                 WHERE auth_sessions.token_digest = ?1 AND accounts.id = ?2
                   AND auth_sessions.expires_at > unixepoch()
                 RETURNING id",
                [digest, account_id, client_id, encrypted],
            )
            .await?;
        Ok(inserted.is_some())
    }

    pub async fn delete_session(&self, digest: &str) -> Result<()> {
        self.execute(
            "DELETE FROM auth_sessions WHERE token_digest = ?1",
            [digest],
        )
        .await
    }

    pub async fn delete_expired_sessions(&self) -> Result<()> {
        self.execute(
            "DELETE FROM auth_sessions WHERE expires_at <= unixepoch()",
            [],
        )
        .await
    }

    fn connection(database: &Database) -> Result<turso::Connection> {
        let connection = database.local_connection()?;
        connection.busy_timeout(Duration::from_secs(3))?;
        Ok(connection)
    }

    async fn execute<const N: usize>(&self, sql: &str, args: [&str; N]) -> Result<()> {
        match self {
            Self::Local(db) => {
                Self::connection(db)?.execute(sql, args.to_vec()).await?;
            }
            Self::Cloud(db) => {
                db.run(sql, &args).await?;
            }
        }
        Ok(())
    }

    pub(super) async fn all<const C: usize, const N: usize>(
        &self,
        sql: &str,
        args: [&str; N],
    ) -> Result<Vec<[String; C]>> {
        let rows = match self {
            Self::Local(db) => {
                let connection = Self::connection(db)?;
                let mut rows = connection.query(sql, args.to_vec()).await?;
                let mut result = Vec::new();
                while let Some(row) = rows.next().await? {
                    result.push((0..C).map(|index| row.get::<String>(index))
                        .collect::<Result<Vec<_>, _>>()?);
                }
                result
            }
            Self::Cloud(db) => db.rows(sql, &args).await?,
        };
        rows.into_iter().map(|row| row.try_into().ok().context("resultado do banco inválido")).collect()
    }

    pub(super) async fn query<const C: usize, const N: usize>(
        &self,
        sql: &str,
        args: [&str; N],
    ) -> Result<Option<[String; C]>> {
        let values = match self {
            Self::Local(db) => {
                let connection = Self::connection(db)?;
                let mut rows = connection.query(sql, args.to_vec()).await?;
                let Some(row) = rows.next().await? else {
                    return Ok(None);
                };
                let values = (0..C)
                    .map(|index| row.get::<String>(index))
                    .collect::<Result<Vec<_>, _>>()?;
                anyhow::ensure!(
                    rows.next().await?.is_none(),
                    "mais de um registro retornado"
                );
                values
            }
            Self::Cloud(db) => {
                let Some(row) = db.run(sql, &args).await? else {
                    return Ok(None);
                };
                row
            }
        };
        Ok(Some(
            values
                .try_into()
                .ok()
                .context("resultado do banco inválido")?,
        ))
    }
}
