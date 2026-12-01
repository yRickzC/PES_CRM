use std::time::Duration;

use anyhow::{bail, Context, Result};
use reqwest::{Client, Url};
use serde::Deserialize;
use serde_json::json;

pub struct Remote {
    endpoint: Url,
    token: String,
    http: Client,
}

#[derive(Deserialize)]
struct Pipeline {
    results: Vec<Step>,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum Step {
    Ok { response: Response },
    Error,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum Response {
    Execute { result: Rows },
    Close,
}

#[derive(Deserialize)]
struct Rows {
    rows: Vec<Vec<Cell>>,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum Cell {
    Text { value: String },
}

impl Remote {
    pub fn new(url: &str, token: &str) -> Result<Self> {
        let mut endpoint = Url::parse(url)
            .ok()
            .context("TURSO_DATABASE_URL inválida")?;
        endpoint.set_path("/v2/pipeline");
        let http = Client::builder()
            .https_only(true)
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(3))
            .timeout(Duration::from_secs(6))
            .build()?;
        Ok(Self {
            endpoint,
            token: token.to_owned(),
            http,
        })
    }

    pub async fn rows(&self, sql: &str, args: &[&str]) -> Result<Vec<Vec<String>>> {
        let args = args
            .iter()
            .map(|value| json!({ "type": "text", "value": value }))
            .collect::<Vec<_>>();
        let response = self
            .http
            .post(self.endpoint.clone())
            .bearer_auth(&self.token)
            .json(&json!({ "requests": [
                { "type": "execute", "stmt": { "sql": sql, "args": args } },
                { "type": "close" }
            ] }))
            .send()
            .await?
            .error_for_status()?
            .json::<Pipeline>()
            .await?;
        let [Step::Ok {
            response: Response::Execute { result },
        }, Step::Ok {
            response: Response::Close,
        }] = response.results.as_slice()
        else {
            bail!("Turso recusou a operação de conta");
        };
        Ok(result.rows.iter().map(|row|
                row.iter()
                    .map(|cell| match cell {
                        Cell::Text { value } => value.clone(),
                    })
                    .collect()
        ).collect())
    }

    pub async fn run(&self, sql: &str, args: &[&str]) -> Result<Option<Vec<String>>> {
        let mut rows = self.rows(sql, args).await?;
        match rows.len() {
            0 | 1 => Ok(rows.pop()),
            _ => bail!("Turso retornou mais de um registro de conta"),
        }
    }
}
