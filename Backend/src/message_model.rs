use std::{collections::HashMap, sync::LazyLock};

use anyhow::{ensure, Context, Result};
use hmac_sha256::Hash;
use icu_normalizer::ComposingNormalizer;
use prost::Message;
use serde::{Deserialize, Serialize};

const MODEL_NAME: &str = "gym_candidate_probe";
const MODEL_BYTES: &[u8] = include_bytes!("../models/gym_candidate_probe.onnx");
const WIDTH: usize = 16_000;
const NGRAMS: [usize; 3] = [3, 4, 5];
const CHANNELS: [&str; 3] = ["candidate.seller", "history.seller", "history.customer"];

static MODEL: LazyLock<Option<CandidateModel>> = LazyLock::new(|| {
    match CandidateModel::load() {
        Ok(model) => Some(model),
        Err(error) => {
            tracing::warn!(%error, "modelo de avaliação de mensagens indisponível");
            None
        }
    }
});

pub(crate) fn candidate_model() -> Option<&'static CandidateModel> {
    MODEL.as_ref()
}

#[derive(Deserialize)]
struct Manifest {
    model_sha256: String,
    profile: String,
    origin: String,
    target: String,
    language: String,
    domain: String,
    history_messages: usize,
    feature_transform: FeatureTransform,
}

#[derive(Deserialize)]
struct FeatureTransform {
    normalization: String,
    ngram_sizes: Vec<usize>,
    feature_key: String,
    term_frequency: String,
    normalization_vector: String,
    terms: Vec<String>,
    idf: Vec<f64>,
}

// The bundled model is a single logistic head. Only this exact graph is supported.
#[derive(Clone, PartialEq, Message)]
struct ModelProto {
    #[prost(message, optional, tag = "7")]
    graph: Option<GraphProto>,
    #[prost(message, repeated, tag = "8")]
    opsets: Vec<OpsetProto>,
}

#[derive(Clone, PartialEq, Message)]
struct OpsetProto {
    #[prost(string, tag = "1")]
    domain: String,
    #[prost(int64, tag = "2")]
    version: i64,
}

#[derive(Clone, PartialEq, Message)]
struct GraphProto {
    #[prost(message, repeated, tag = "1")]
    nodes: Vec<NodeProto>,
    #[prost(string, tag = "2")]
    name: String,
    #[prost(message, repeated, tag = "5")]
    initializers: Vec<TensorProto>,
}

#[derive(Clone, PartialEq, Message)]
struct NodeProto {
    #[prost(string, repeated, tag = "1")]
    inputs: Vec<String>,
    #[prost(string, repeated, tag = "2")]
    outputs: Vec<String>,
    #[prost(string, tag = "4")]
    operator: String,
    #[prost(bytes = "vec", repeated, tag = "5")]
    attributes: Vec<Vec<u8>>,
    #[prost(string, tag = "7")]
    domain: String,
}

impl NodeProto {
    fn matches(&self, operator: &str, inputs: &[&str], output: &str) -> bool {
        self.operator == operator && self.domain.is_empty() && self.attributes.is_empty()
            && self.inputs.iter().map(String::as_str).eq(inputs.iter().copied())
            && self.outputs.iter().map(String::as_str).eq([output])
    }
}

#[derive(Clone, PartialEq, Message)]
struct TensorProto {
    #[prost(int64, repeated, tag = "1")]
    dimensions: Vec<i64>,
    #[prost(int32, tag = "2")]
    data_type: i32,
    #[prost(string, tag = "8")]
    name: String,
    #[prost(bytes = "vec", tag = "9")]
    raw_data: Vec<u8>,
    #[prost(int32, tag = "14")]
    data_location: i32,
}

fn tensor(graph: &GraphProto, name: &str, dimensions: &[i64], length: usize) -> Result<Vec<f32>> {
    let value = graph.initializers.iter().find(|tensor| tensor.name == name)
        .with_context(|| format!("tensor {name} ausente"))?;
    ensure!(value.data_type == 1 && value.data_location == 0
        && value.dimensions.as_slice() == dimensions && value.raw_data.len() == length * 4,
        "formato inválido no tensor {name}");
    let floats: Vec<_> = value.raw_data.chunks_exact(4)
        .map(|bytes| f32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]))
        .collect();
    ensure!(floats.iter().all(|value| value.is_finite()), "tensor {name} contém valores inválidos");
    Ok(floats)
}

pub(crate) struct CandidateModel {
    vocabulary: [HashMap<String, usize>; 3],
    idf: Vec<f64>,
    weights: Vec<f32>,
    bias: f32,
}

#[derive(Serialize)]
pub(crate) struct CandidateReview {
    model: &'static str,
    target: &'static str,
    language: &'static str,
    domain: &'static str,
    experimental: bool,
    score: Option<f32>,
}

impl CandidateModel {
    fn load() -> Result<Self> {
        let manifest: Manifest = serde_json::from_str(include_str!("../models/gym_candidate_probe_features.json"))?;
        let hash: String = Hash::hash(MODEL_BYTES).iter().map(|byte| format!("{byte:02x}")).collect();
        ensure!(manifest.model_sha256 == hash, "modelo ONNX e vocabulário não correspondem");
        ensure!(manifest.profile == "gym_synthetic_b2c_en_candidate_probe"
            && manifest.origin == "synthetic" && manifest.target == "gym_final_success"
            && manifest.language == "en" && manifest.domain == "academia_b2c"
            && manifest.history_messages == 2, "perfil do modelo incompatível");

        let model = ModelProto::decode(MODEL_BYTES)?;
        ensure!(matches!(model.opsets.as_slice(), [opset] if opset.domain.is_empty() && opset.version == 13),
            "opset ONNX incompatível");
        let graph = model.graph.context("grafo ONNX ausente")?;
        ensure!(graph.name == MODEL_NAME && graph.initializers.len() == 2
            && matches!(graph.nodes.as_slice(), [multiply, add, sigmoid]
                if multiply.matches("MatMul", &["tfidf", "weights"], "product")
                    && add.matches("Add", &["product", "bias"], "logit")
                    && sigmoid.matches("Sigmoid", &["logit"], "probability")),
            "grafo ONNX incompatível");
        let weights = tensor(&graph, "weights", &[WIDTH as i64, 1], WIDTH)?;
        let bias = tensor(&graph, "bias", &[1], 1)?[0];

        let transform = manifest.feature_transform;
        ensure!(transform.terms.len() == WIDTH && transform.idf.len() == WIDTH
            && transform.idf.iter().all(|weight| weight.is_finite() && *weight > 0.0)
            && transform.ngram_sizes.as_slice() == NGRAMS.as_slice()
            && transform.feature_key == "<channel>|<ngram>"
            && transform.term_frequency == "1 + ln(count)" && transform.normalization_vector == "L2"
            && transform.normalization == "NFKC; Unicode lower per code point; ASCII whitespace collapse and trim",
            "transformação TF-IDF incompatível");
        let mut vocabulary: [HashMap<String, usize>; 3] = Default::default();
        for (index, term) in transform.terms.into_iter().enumerate() {
            let (channel, ngram) = term.split_once('|').context("termo TF-IDF inválido")?;
            let channel = CHANNELS.iter().position(|&supported| supported == channel)
                .context("canal TF-IDF incompatível")?;
            ensure!(NGRAMS.contains(&ngram.chars().count())
                && vocabulary[channel].insert(ngram.to_owned(), index).is_none(), "termo TF-IDF inválido ou duplicado");
        }
        Ok(Self { vocabulary, idf: transform.idf, weights, bias })
    }

    pub(crate) fn review(&self, message: &str, history: &[(&str, &str)]) -> CandidateReview {
        let mut counts = vec![0_u32; WIDTH];
        let found_candidate = self.count_ngrams(0, message, &mut counts);
        let score = found_candidate.then(|| {
            for (index, direction) in [(1, "sent"), (2, "received")] {
                let channel = history.iter().rev().filter(|(kind, _)| *kind == direction)
                    .map(|(_, message)| *message).collect::<Vec<_>>().join(" ");
                self.count_ngrams(index, &channel, &mut counts);
            }
            let vector: Vec<_> = counts.iter().zip(&self.idf).map(|(&count, &idf)| {
                if count == 0 { 0.0 } else { (1.0 + f64::from(count).ln()) * idf }
            }).collect();
            let norm = vector.iter().map(|value| value * value).sum::<f64>().sqrt();
            let product = vector.iter().zip(&self.weights).map(|(&value, &weight)| {
                f64::from((value / norm) as f32) * f64::from(weight)
            }).sum::<f64>() as f32;
            let logit = product + self.bias;
            1.0 / (1.0 + (-logit).exp())
        });
        CandidateReview {
            model: MODEL_NAME, target: "gym_final_success", language: "en",
            domain: "academia_b2c", experimental: true, score,
        }
    }

    fn count_ngrams(&self, channel: usize, value: &str, counts: &mut [u32]) -> bool {
        let normalized: Vec<_> = normalize(value).chars().collect();
        let mut found = false;
        for width in NGRAMS {
            for window in normalized.windows(width) {
                let ngram: String = window.iter().copied().collect();
                if let Some(&index) = self.vocabulary[channel].get(ngram.as_str()) {
                    counts[index] += 1;
                    found = true;
                }
            }
        }
        found
    }
}

fn normalize(value: &str) -> String {
    let lower: String = ComposingNormalizer::new_nfkc().normalize(value)
        .chars().flat_map(char::to_lowercase).collect();
    lower.split([' ', '\t', '\n', '\r', '\u{000b}', '\u{000c}'])
        .filter(|part| !part.is_empty()).collect::<Vec<_>>().join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn applies_the_bundled_transform_and_model() {
        let model = CandidateModel::load().unwrap();
        assert_eq!(normalize("  Ａ\u{000b}ΟΣ\r\n"), "a οσ");
        assert_eq!(model.review("🙂", &[]).score, None);
        let message = "Hi! Would you like a free gym trial?";
        let without_history = model.review(message, &[]).score.unwrap();
        let with_history = model.review(message, &[
            ("received", "I want to start working out three times a week."),
            ("sent", "We have flexible memberships and personal trainers."),
        ]).score.unwrap();
        assert!((0.0..=1.0).contains(&without_history));
        assert_ne!(without_history, with_history);
    }
}
