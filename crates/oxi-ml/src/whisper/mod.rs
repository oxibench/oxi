//! Whisper speech recognition through `rten`.
//!
//! The models are the Hugging Face Optimum ONNX exports: an encoder
//! (`input_features` `[1, n_mels, 3000]` → `last_hidden_state` `[1, T, D]`)
//! and a decoder (`input_ids` + `encoder_hidden_states` → `logits`), either
//! the "merged" decoder with `past_key_values.*` / `present.*` caches and a
//! `use_cache_branch` flag, or a plain decoder that is re-run on the whole
//! sequence each step. Every declared and returned shape is checked before
//! use, so a model with another architecture fails with `E-ML-INFER`.
//!
//! Decoding is greedy, with OpenAI's timestamp rules, per 30-second window.

pub(crate) mod mel;
pub(crate) mod tokenizer;

use crate::infer::{guarded, infer_err, load_model};
use crate::preprocess::Segment;
use mel::{MelFrontEnd, N_FRAMES, N_SAMPLES, Resampler, SAMPLE_RATE};
use oxi_core::ir::Audio;
use oxi_core::{Ctx, OxiError, Result};
use rten::{Dimension, Model, NodeId, Value as RValue, ValueOrView};
use rten_tensor::prelude::*;
use rten_tensor::{NdTensor, Tensor};
use tokenizer::Tokenizer;

/// Decoder context length of every Whisper size.
const N_TEXT_CTX: usize = 448;
/// Tokens sampled per window (`sample_len` in OpenAI's decoder).
const SAMPLE_LEN: usize = N_TEXT_CTX / 2;
/// Previous-window tokens kept as the prompt.
const MAX_PREV: usize = N_TEXT_CTX / 2 - 1;
/// Largest accepted encoder width and sequence, and vocabulary.
const MAX_DIM: usize = 4_096;
const MAX_VOCAB: usize = 1 << 20;
/// The first timestamp may not be later than 1 s.
const MAX_INITIAL_TS: u32 = 50;
/// Seconds per timestamp step.
const TS_STEP: f64 = 0.02;

/// Language decision for [`Whisper::transcribe`].
pub(crate) enum Lang {
    Auto,
    Code(String),
}

/// What [`Whisper::transcribe`] returns.
pub(crate) struct Transcript {
    pub segments: Vec<Segment>,
    pub language: String,
}

/// One self- or cross-attention cache input and its output.
struct KvSlot {
    input: NodeId,
    output: NodeId,
    heads: usize,
    size: usize,
    cross: bool,
}

struct DecoderIo {
    input_ids: NodeId,
    hidden: NodeId,
    logits: NodeId,
    use_cache: Option<(NodeId, bool)>,
    kv: Vec<KvSlot>,
}

pub(crate) struct Whisper {
    encoder: Model,
    enc_in: NodeId,
    enc_out: NodeId,
    decoder: Model,
    dec: DecoderIo,
    tok: Tokenizer,
    mel: MelFrontEnd,
}

fn fixed(d: Option<&Dimension>) -> Option<usize> {
    match d {
        Some(Dimension::Fixed(n)) => Some(*n),
        _ => None,
    }
}

fn node(model: &Model, name: &str, what: &str) -> Result<NodeId> {
    model.find_node(name).ok_or_else(|| {
        infer_err(format!("the Whisper {what} has no `{name}` node"))
            .with_hint("use the Optimum ONNX export listed in MODELS.md")
    })
}

fn shape_of(model: &Model, id: NodeId) -> Option<Vec<Dimension>> {
    model.node_info(id).and_then(|i| i.shape())
}

impl Whisper {
    pub(crate) fn load(encoder: Vec<u8>, decoder: Vec<u8>, tokenizer: &[u8]) -> Result<Self> {
        let tok = Tokenizer::from_json(tokenizer)?;
        let encoder = load_model("whisper encoder", encoder)?;
        let decoder = load_model("whisper decoder", decoder)?;

        let enc_in = node(&encoder, "input_features", "encoder")?;
        let enc_out = node(&encoder, "last_hidden_state", "encoder")?;
        let n_mels = match shape_of(&encoder, enc_in) {
            Some(dims) => {
                if dims.len() != 3 || fixed(dims.get(2)).is_some_and(|n| n != N_FRAMES) {
                    return Err(infer_err(format!(
                        "the Whisper encoder takes {dims:?}; expected [1, n_mels, {N_FRAMES}]"
                    )));
                }
                match fixed(dims.get(1)) {
                    Some(n @ (80 | 128)) => n,
                    None => 80,
                    Some(n) => {
                        return Err(infer_err(format!(
                            "the Whisper encoder takes {n} mel bands; expected 80 or 128"
                        )));
                    }
                }
            }
            None => 80,
        };
        let mel = MelFrontEnd::new(n_mels)?;

        let input_ids = node(&decoder, "input_ids", "decoder")?;
        let hidden = node(&decoder, "encoder_hidden_states", "decoder")?;
        let logits = node(&decoder, "logits", "decoder")?;
        let use_cache = match decoder.find_node("use_cache_branch") {
            None => None,
            Some(id) => match shape_of(&decoder, id).as_deref() {
                None | Some([]) => Some((id, false)),
                Some([Dimension::Fixed(1)]) => Some((id, true)),
                Some(other) => {
                    return Err(infer_err(format!(
                        "use_cache_branch has shape {other:?}; expected [] or [1]"
                    )));
                }
            },
        };
        let mut kv = Vec::new();
        for &id in decoder.input_ids() {
            let Some(info) = decoder.node_info(id) else {
                continue;
            };
            let Some(name) = info.name() else { continue };
            let Some(rest) = name.strip_prefix("past_key_values.") else {
                continue;
            };
            let (layer, kind) = rest.split_once('.').ok_or_else(|| {
                infer_err(format!("cache input `{name}` is not past_key_values.N.*"))
            })?;
            if layer.parse::<u16>().is_err() {
                return Err(infer_err(format!(
                    "cache input `{name}` has no layer number"
                )));
            }
            let cross = kind.starts_with("encoder.");
            let out_name = format!("present.{rest}");
            let output = node(&decoder, &out_name, "decoder")?;
            let dims = info.shape().unwrap_or_default();
            let (heads, size) = match (dims.len(), fixed(dims.get(1)), fixed(dims.get(3))) {
                (4, Some(h), Some(s)) if (1..=64).contains(&h) && (1..=1024).contains(&s) => (h, s),
                _ => {
                    return Err(infer_err(format!(
                        "cache input `{name}` has shape {dims:?}; expected [batch, heads, seq, size] with fixed heads and size"
                    )));
                }
            };
            kv.push(KvSlot {
                input: id,
                output,
                heads,
                size,
                cross,
            });
        }
        if !kv.is_empty() && use_cache.is_none() {
            // A decoder-with-past alone cannot start a sequence.
            return Err(infer_err(
                "the Whisper decoder takes a cache but has no use_cache_branch input",
            )
            .with_hint("use decoder_model_merged.onnx or decoder_model.onnx"));
        }
        if let Some(dims) = shape_of(&decoder, logits)
            && dims.len() != 3
        {
            return Err(infer_err(format!(
                "the Whisper decoder returns logits {dims:?}; expected [batch, seq, vocab]"
            )));
        }
        Ok(Self {
            encoder,
            enc_in,
            enc_out,
            decoder,
            dec: DecoderIo {
                input_ids,
                hidden,
                logits,
                use_cache,
                kv,
            },
            tok,
            mel,
        })
    }

    /// Run the encoder on one window of 16 kHz mono samples.
    fn encode(&self, ctx: &Ctx, samples: &[f32]) -> Result<NdTensor<f32, 3>> {
        let feats = self.mel.window_features(ctx, samples)?;
        let input = NdTensor::try_from_data([1, self.mel.n_mels(), N_FRAMES], feats)
            .map_err(|e| OxiError::internal(format!("mel tensor: {e}")))?;
        ctx.check_cancelled()?;
        let out = guarded("running the Whisper encoder", || {
            self.encoder
                .run(vec![(self.enc_in, input.into())], &[self.enc_out], None)
        })?
        .map_err(|e| infer_err(format!("the Whisper encoder failed: {e}")))?;
        let value = out
            .into_iter()
            .next()
            .ok_or_else(|| infer_err("the Whisper encoder returned nothing"))?;
        let tensor = value
            .into_tensor::<f32>()
            .ok_or_else(|| infer_err("the Whisper encoder output is not a float tensor"))?;
        let shape = tensor.shape().to_vec();
        let ok = matches!(shape.as_slice(), [1, t, d] if (1..=MAX_DIM).contains(t) && (1..=MAX_DIM).contains(d));
        if !ok {
            return Err(infer_err(format!(
                "the Whisper encoder returned {shape:?}; expected [1, T, D]"
            )));
        }
        if tensor.iter().any(|v| !v.is_finite()) {
            return Err(infer_err(
                "the Whisper encoder returned a value that is not finite",
            ));
        }
        let [_, t, d] = [shape[0], shape[1], shape[2]];
        NdTensor::try_from_data([1, t, d], tensor.to_vec())
            .map_err(|e| OxiError::internal(format!("encoder tensor: {e}")))
    }

    /// Transcribe `audio`. `max_seconds` was checked by the caller.
    pub(crate) fn transcribe(&self, ctx: &Ctx, audio: &Audio, lang: &Lang) -> Result<Transcript> {
        let rs = Resampler::new(
            &audio.samples,
            usize::from(audio.channels),
            audio.sample_rate,
        )?;
        let total = rs.len;
        let mut segments: Vec<Segment> = Vec::new();
        let mut prev: Vec<u32> = Vec::new();
        let mut language: Option<(u32, String)> = match lang {
            Lang::Auto => None,
            Lang::Code(code) => {
                let id = self.tok.language_id(code).ok_or_else(|| {
                    OxiError::usage("E-ML-LANG", format!("Whisper has no language `{code}`"))
                        .with_hint("use auto, or a code such as en, de, fr, es, ja")
                })?;
                Some((id, code.clone()))
            }
        };
        let mut seek = 0usize;
        let windows = total.div_ceil(N_SAMPLES).max(1) as u64;
        let mut guard = 0u64;
        while seek < total {
            guard += 1;
            // Each step advances at least one second, so this bounds the loop.
            if guard > (total as u64 / u64::from(SAMPLE_RATE)) + 2 {
                return Err(OxiError::internal(
                    "the Whisper window loop did not advance",
                ));
            }
            ctx.check_cancelled()?;
            ctx.progress((seek / N_SAMPLES) as u64, windows, "window");
            let chunk = rs.window(ctx, seek, N_SAMPLES)?;
            let chunk_len = chunk.len();
            let last = seek + chunk_len >= total;
            let hidden = self.encode(ctx, &chunk)?;
            let lang_id = match &language {
                Some((id, _)) => *id,
                None => {
                    let id = self.detect_language(ctx, &hidden)?;
                    let code = self.tok.language_code(id).unwrap_or("en").to_string();
                    language = Some((id, code));
                    id
                }
            };
            let tail = prev.len().saturating_sub(MAX_PREV);
            let mut prompt = Vec::new();
            if prev.len() > tail {
                prompt.push(self.tok.specials.sot_prev);
                prompt.extend(prev.get(tail..).unwrap_or(&[]));
            }
            let sot_index = prompt.len();
            prompt.extend([self.tok.specials.sot, lang_id, self.tok.specials.transcribe]);
            let out = self.decode_window(ctx, &hidden, &prompt, sot_index)?;
            let offset = seek as f64 / f64::from(SAMPLE_RATE);
            let window_secs = chunk_len as f64 / f64::from(SAMPLE_RATE);
            let parsed = self.split_segments(&out.tokens, offset, window_secs, last);
            let skip = out.no_speech > 0.6 && out.avg_logprob < -1.0;
            if !skip {
                segments.extend(parsed.segments);
                prev = out.tokens.clone();
            } else {
                prev.clear();
            }
            let advance = match parsed.resume_at {
                Some(ts) if !skip && ts >= 1.0 => (ts * f64::from(SAMPLE_RATE)) as usize,
                _ => chunk_len.max(1),
            };
            seek = seek.saturating_add(advance.clamp(1, N_SAMPLES));
        }
        ctx.progress(windows, windows, "window");
        Ok(Transcript {
            segments,
            language: language.map(|(_, c)| c).unwrap_or_else(|| "en".into()),
        })
    }

    fn detect_language(&self, ctx: &Ctx, hidden: &NdTensor<f32, 3>) -> Result<u32> {
        let mut state = DecodeState::default();
        let logits = self.step(ctx, hidden, &[self.tok.specials.sot], &mut state)?;
        let row = logits
            .last()
            .ok_or_else(|| infer_err("the Whisper decoder returned no logits"))?;
        self.tok
            .languages
            .iter()
            .filter_map(|(id, _)| row.get(*id as usize).map(|v| (*id, *v)))
            .max_by(|a, b| a.1.total_cmp(&b.1))
            .map(|(id, _)| id)
            .ok_or_else(|| infer_err("the Whisper decoder returned no language scores"))
    }

    fn decode_window(
        &self,
        ctx: &Ctx,
        hidden: &NdTensor<f32, 3>,
        prompt: &[u32],
        sot_index: usize,
    ) -> Result<WindowOut> {
        let mut state = DecodeState::default();
        let mut tokens: Vec<u32> = Vec::new();
        let mut sum_logprob = 0.0f64;
        let mut no_speech = 0.0f32;
        let mut feed: Vec<u32> = prompt.to_vec();
        let budget = SAMPLE_LEN.min(N_TEXT_CTX.saturating_sub(prompt.len()));
        let no_speech_id = self.no_speech_id();
        for step in 0..budget {
            ctx.check_cancelled()?;
            let rows = self.step(ctx, hidden, &feed, &mut state)?;
            if step == 0
                && let (Some(id), Some(row)) = (no_speech_id, rows.get(sot_index))
            {
                no_speech = softmax_at(row, id as usize);
            }
            let mut row = rows
                .into_iter()
                .last()
                .ok_or_else(|| infer_err("the Whisper decoder returned no logits"))?;
            self.apply_rules(&mut row, &tokens);
            let (best, logprob) = argmax_logprob(&row)
                .ok_or_else(|| infer_err("the Whisper decoder returned no usable logits"))?;
            if best == self.tok.specials.eot {
                break;
            }
            sum_logprob += f64::from(logprob);
            tokens.push(best);
            feed = if state.cached {
                vec![best]
            } else {
                let mut all = prompt.to_vec();
                all.extend(&tokens);
                all
            };
        }
        let avg_logprob = sum_logprob / (tokens.len().max(1) as f64);
        Ok(WindowOut {
            tokens,
            no_speech,
            avg_logprob,
        })
    }

    fn no_speech_id(&self) -> Option<u32> {
        // `<|nocaptions|>` (older vocabularies) or `<|nospeech|>`, right
        // after `<|startofprev|>`.
        let id = self.tok.specials.sot_prev + 1;
        (id < self.tok.specials.no_timestamps).then_some(id)
    }

    /// OpenAI's `SuppressTokens` and `ApplyTimestampRules`, on one row.
    fn apply_rules(&self, row: &mut [f32], tokens: &[u32]) {
        let s = self.tok.specials;
        let ts_first = s.ts_first as usize;
        let ts_last = s.ts_last as usize;
        // Never sample control tokens other than end-of-text and timestamps.
        for id in s.sot..s.ts_first {
            if let Some(v) = row.get_mut(id as usize) {
                *v = f32::NEG_INFINITY;
            }
        }
        // Ids past the timestamps (padding rows in some exports).
        if let Some(rest) = row.get_mut(ts_last + 1..) {
            rest.fill(f32::NEG_INFINITY);
        }
        let is_ts = |t: &u32| self.tok.is_timestamp(*t);
        let last_ts = tokens.last().is_some_and(is_ts);
        let penult_ts = tokens.len() < 2 || tokens.get(tokens.len() - 2).is_some_and(is_ts);
        if last_ts {
            if penult_ts {
                // A segment just closed: the next token is text or end.
                if let Some(r) = row.get_mut(ts_first..) {
                    r.fill(f32::NEG_INFINITY);
                }
            } else if let Some(r) = row.get_mut(..s.eot as usize) {
                // A segment end needs another timestamp (or end of text).
                r.fill(f32::NEG_INFINITY);
            }
        }
        // Timestamps never go backwards.
        if let Some(&prev) = tokens.iter().rev().find(|t| is_ts(t)) {
            let floor = if last_ts && !penult_ts {
                prev
            } else {
                prev + 1
            };
            if let Some(r) = row.get_mut(ts_first..(floor as usize).min(row.len())) {
                r.fill(f32::NEG_INFINITY);
            }
        }
        if tokens.is_empty() {
            // Start with a timestamp no later than 1 s.
            if let Some(r) = row.get_mut(..ts_first) {
                r.fill(f32::NEG_INFINITY);
            }
            let cap = ts_first + MAX_INITIAL_TS as usize + 1;
            if let Some(r) = row.get_mut(cap.min(row.len())..) {
                r.fill(f32::NEG_INFINITY);
            }
        }
        // When timestamps are likelier in total than any text token, take one.
        let lse = |r: &[f32]| -> f32 {
            let m = r.iter().copied().fold(f32::NEG_INFINITY, f32::max);
            if !m.is_finite() {
                return f32::NEG_INFINITY;
            }
            m + r.iter().map(|v| (v - m).exp()).sum::<f32>().ln()
        };
        let ts_mass = row.get(ts_first..).map(lse).unwrap_or(f32::NEG_INFINITY);
        let text_max = row
            .get(..ts_first)
            .map(|r| r.iter().copied().fold(f32::NEG_INFINITY, f32::max))
            .unwrap_or(f32::NEG_INFINITY);
        if ts_mass > text_max
            && let Some(r) = row.get_mut(..ts_first)
        {
            r.fill(f32::NEG_INFINITY);
        }
    }

    /// One decoder run. Returns one logits row per fed token.
    fn step(
        &self,
        ctx: &Ctx,
        hidden: &NdTensor<f32, 3>,
        feed: &[u32],
        state: &mut DecodeState,
    ) -> Result<Vec<Vec<f32>>> {
        ctx.check_cancelled()?;
        let n = feed.len();
        if n == 0 || state.pos.saturating_add(n) > N_TEXT_CTX {
            return Err(OxiError::internal("Whisper decoder sequence out of range"));
        }
        let ids: Vec<i32> = feed
            .iter()
            .map(|t| i32::try_from(*t).unwrap_or(i32::MAX))
            .collect();
        let ids = NdTensor::try_from_data([1, n], ids)
            .map_err(|e| OxiError::internal(format!("token tensor: {e}")))?;
        let mut inputs: Vec<(NodeId, ValueOrView)> = vec![
            (self.dec.input_ids, ids.into()),
            (self.dec.hidden, hidden.view().into()),
        ];
        let cached = !self.dec.kv.is_empty();
        if let Some((id, one_d)) = self.dec.use_cache {
            let flag = i32::from(state.pos > 0);
            let v: ValueOrView = if one_d {
                NdTensor::from([flag]).into()
            } else {
                Tensor::from(flag).into()
            };
            inputs.push((id, v));
        }
        let nkv = self.dec.kv.len();
        if state.kv.len() != nkv {
            state.kv = (0..nkv).map(|_| None).collect();
            state.cross = (0..nkv).map(|_| None).collect();
        }
        let DecodeState { kv, cross, .. } = &mut *state;
        let mut outputs = Vec::with_capacity(nkv + 1);
        for (i, slot) in self.dec.kv.iter().enumerate() {
            let held = if slot.cross {
                cross.get(i).and_then(Option::as_ref).map(ValueOrView::from)
            } else {
                kv.get_mut(i).and_then(Option::take).map(ValueOrView::from)
            };
            let past = held
                .unwrap_or_else(|| NdTensor::<f32, 4>::zeros([1, slot.heads, 0, slot.size]).into());
            inputs.push((slot.input, past));
            outputs.push(slot.output);
        }
        outputs.push(self.dec.logits);
        let mut out = guarded("running the Whisper decoder", || {
            self.decoder.run(inputs, &outputs, None)
        })?
        .map_err(|e| infer_err(format!("the Whisper decoder failed: {e}")))?;
        if out.len() != outputs.len() {
            return Err(infer_err(
                "the Whisper decoder returned the wrong number of outputs",
            ));
        }
        let logits = out
            .pop()
            .and_then(RValue::into_tensor::<f32>)
            .ok_or_else(|| infer_err("the Whisper decoder logits are not a float tensor"))?;
        let seq_after = state.pos + n;
        for (i, (slot, value)) in self.dec.kv.iter().zip(out).enumerate() {
            let shape = value.shape().to_vec();
            if slot.cross && shape.iter().product::<usize>() == 0 {
                // Merged exports return an empty cross cache after the first
                // step; the one from the first step stays.
                if state.cross.get(i).is_some_and(Option::is_some) {
                    continue;
                }
            }
            let ok = matches!(shape.as_slice(), [1, h, s, d]
                if *h == slot.heads && *d == slot.size
                    && (if slot.cross { (1..=MAX_DIM).contains(s) } else { *s == seq_after }));
            if !ok {
                return Err(infer_err(format!(
                    "a Whisper decoder cache output has shape {shape:?}; expected [1, {}, seq, {}]",
                    slot.heads, slot.size
                )));
            }
            if value.dtype() != rten::ValueType::Tensor(rten::DataType::Float) {
                return Err(infer_err("a Whisper decoder cache output is not float"));
            }
            let store = if slot.cross {
                &mut state.cross
            } else {
                &mut state.kv
            };
            if let Some(held) = store.get_mut(i) {
                *held = Some(value);
            }
        }
        state.pos = seq_after;
        state.cached = cached;

        let shape = logits.shape().to_vec();
        let vocab = match shape.as_slice() {
            [1, s, v] if *s == n && *v <= MAX_VOCAB => *v,
            _ => {
                return Err(infer_err(format!(
                    "the Whisper decoder returned logits {shape:?}; expected [1, {n}, vocab]"
                )));
            }
        };
        if vocab <= self.tok.specials.ts_last as usize {
            return Err(infer_err(format!(
                "the Whisper decoder has {vocab} logits, fewer than the tokenizer's {} ids",
                self.tok.specials.ts_last + 1
            ))
            .with_hint("the decoder and tokenizer.json come from different models"));
        }
        let data = logits.to_vec();
        let mut rows = Vec::with_capacity(n);
        for r in 0..n {
            let row = data
                .get(r * vocab..(r + 1) * vocab)
                .ok_or_else(|| infer_err("the Whisper logits are shorter than their shape"))?;
            if row.iter().any(|v| v.is_nan()) {
                return Err(infer_err("the Whisper decoder returned NaN logits"));
            }
            rows.push(row.to_vec());
        }
        Ok(rows)
    }

    /// Turn `<|t0|> text <|t1|>` runs into segments.
    fn split_segments(&self, tokens: &[u32], offset: f64, window: f64, last: bool) -> Parsed {
        let ts_time = |t: u32| f64::from(t - self.tok.specials.ts_first) * TS_STEP;
        let mut segments = Vec::new();
        let mut start: Option<f64> = None;
        let mut text: Vec<u32> = Vec::new();
        let mut last_end: Option<f64> = None;
        for &t in tokens {
            if self.tok.is_timestamp(t) {
                match start {
                    Some(s) => {
                        let e = ts_time(t);
                        let words = self.tok.decode(&text);
                        if !words.trim().is_empty() {
                            segments.push(Segment {
                                start: centi(offset + s),
                                end: centi(offset + e.max(s)),
                                text: words.trim().to_string(),
                            });
                        }
                        last_end = Some(e);
                        text.clear();
                        start = None;
                    }
                    None => start = Some(ts_time(t)),
                }
            } else {
                text.push(t);
            }
        }
        // Single timestamp ending: the window's speech is complete.
        let single_ending = tokens.len() >= 2
            && tokens.last().is_some_and(|t| self.tok.is_timestamp(*t))
            && !tokens
                .get(tokens.len() - 2)
                .is_some_and(|t| self.tok.is_timestamp(*t));
        let open = start.is_some() || !text.is_empty();
        if open && last {
            let s = start.unwrap_or(last_end.unwrap_or(0.0));
            let words = self.tok.decode(&text);
            if !words.trim().is_empty() {
                segments.push(Segment {
                    start: centi(offset + s),
                    end: centi(offset + window.max(s)),
                    text: words.trim().to_string(),
                });
            }
        }
        let resume_at = if single_ending || last {
            None
        } else {
            last_end
        };
        Parsed {
            segments,
            resume_at,
        }
    }
}

#[derive(Default)]
struct DecodeState {
    pos: usize,
    cached: bool,
    kv: Vec<Option<RValue>>,
    cross: Vec<Option<RValue>>,
}

struct WindowOut {
    tokens: Vec<u32>,
    no_speech: f32,
    avg_logprob: f64,
}

struct Parsed {
    segments: Vec<Segment>,
    /// Seconds into the window where the next window starts, when the
    /// window ended in the middle of a segment.
    resume_at: Option<f64>,
}

/// Round seconds to the 10 ms grid, so 9.2 does not print as 9.200000000000001.
fn centi(secs: f64) -> f64 {
    (secs * 100.0).round() / 100.0
}

fn softmax_at(row: &[f32], id: usize) -> f32 {
    let m = row.iter().copied().fold(f32::NEG_INFINITY, f32::max);
    if !m.is_finite() {
        return 0.0;
    }
    let sum: f32 = row.iter().map(|v| (v - m).exp()).sum();
    row.get(id).map(|v| (v - m).exp() / sum).unwrap_or(0.0)
}

/// Best id and its log-probability among the finite logits.
fn argmax_logprob(row: &[f32]) -> Option<(u32, f32)> {
    let (best, max) = row
        .iter()
        .enumerate()
        .filter(|(_, v)| v.is_finite())
        .max_by(|a, b| a.1.total_cmp(b.1))?;
    let sum: f32 = row
        .iter()
        .filter(|v| v.is_finite())
        .map(|v| (v - max).exp())
        .sum();
    Some((u32::try_from(best).ok()?, -sum.ln()))
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
pub(crate) mod tests {
    use super::*;
    use oxi_core::Registry;
    use std::sync::Arc;

    fn ctx() -> Ctx {
        Ctx::new(Arc::new(Registry::new()))
    }

    /// 16-bit PCM WAV, any rate and channel count.
    pub(crate) fn read_wav(bytes: &[u8]) -> Audio {
        let mut at = 12;
        let (mut rate, mut channels) = (0u32, 0u16);
        while at + 8 <= bytes.len() {
            let id = &bytes[at..at + 4];
            let len = u32::from_le_bytes(bytes[at + 4..at + 8].try_into().unwrap()) as usize;
            let body = &bytes[at + 8..(at + 8 + len).min(bytes.len())];
            if id == b"fmt " {
                channels = u16::from_le_bytes(body[2..4].try_into().unwrap());
                rate = u32::from_le_bytes(body[4..8].try_into().unwrap());
            } else if id == b"data" {
                let samples = body
                    .as_chunks::<2>()
                    .0
                    .iter()
                    .map(|c| f32::from(i16::from_le_bytes(*c)) / 32_768.0)
                    .collect();
                return Audio {
                    sample_rate: rate,
                    channels,
                    samples,
                    tags: Vec::new(),
                    source_bits: Some(16),
                };
            }
            at += 8 + len + (len & 1);
        }
        panic!("no data chunk");
    }

    use crate::onnx_fixture::{Attr, Dim, Init, Node, model, model_io};

    fn tok_json() -> Vec<u8> {
        serde_json::to_vec(&tokenizer::tests::tiny_json()).unwrap()
    }

    /// `[1, 80, 3000]` features → transpose → `[1, 3000, 80]` hidden states.
    fn fake_encoder(frames: i64) -> Vec<u8> {
        model(
            (
                "input_features",
                &[Dim::Fixed(1), Dim::Fixed(80), Dim::Fixed(frames)],
            ),
            (
                "last_hidden_state",
                &[Dim::Fixed(1), Dim::Fixed(frames), Dim::Fixed(80)],
            ),
            &[Node {
                op: "Transpose",
                inputs: vec!["input_features"],
                output: "last_hidden_state",
                attrs: vec![("perm", Attr::Ints(vec![0, 2, 1]))],
            }],
            &[],
        )
    }

    /// Cache-less decoder: `logits[.., v] = input_id * weights[v]`.
    fn fake_decoder(weights: Vec<f32>) -> Vec<u8> {
        let v = weights.len() as i64;
        model_io(
            &[
                ("input_ids", 7, &[Dim::Fixed(1), Dim::Sym("seq")]),
                (
                    "encoder_hidden_states",
                    1,
                    &[Dim::Fixed(1), Dim::Sym("t"), Dim::Fixed(80)],
                ),
            ],
            &[("logits", &[Dim::Fixed(1), Dim::Sym("seq"), Dim::Fixed(v)])],
            &[
                Node {
                    op: "Cast",
                    inputs: vec!["input_ids"],
                    output: "ids_f",
                    attrs: vec![("to", Attr::Int(1))],
                },
                Node {
                    op: "Unsqueeze",
                    inputs: vec!["ids_f", "axis"],
                    output: "col",
                    attrs: vec![],
                },
                Node {
                    op: "Mul",
                    inputs: vec!["col", "weights"],
                    output: "logits",
                    attrs: vec![],
                },
            ],
            &[
                Init::I64("axis", vec![1], vec![2]),
                Init::F32("weights", vec![v], weights),
            ],
        )
    }

    /// Weights over the 1519 ids of the test tokenizer: end-of-text is the
    /// strongest token, `<|de|>` the strongest language, `<|0.00|>` the
    /// strongest timestamp.
    fn steering() -> Vec<f32> {
        let mut w = vec![0.0f32; 1_519];
        w[10] = 1.0;
        w[13] = 0.5;
        w[18] = 0.25;
        w
    }

    fn tone(rate: u32, n: usize) -> Audio {
        Audio {
            sample_rate: rate,
            channels: 1,
            samples: (0..n).map(|i| (i as f32 * 0.05).sin() * 0.3).collect(),
            tags: Vec::new(),
            source_bits: None,
        }
    }

    #[test]
    fn a_cacheless_decoder_runs_with_language_detection_and_timestamp_rules() {
        let w = Whisper::load(fake_encoder(3_000), fake_decoder(steering()), &tok_json()).unwrap();
        assert!(w.dec.kv.is_empty());
        // 40 s of 8 kHz audio: two windows, each ends at once with <|0.00|>.
        let out = w
            .transcribe(&ctx(), &tone(8_000, 320_000), &Lang::Auto)
            .unwrap();
        assert_eq!(out.language, "de");
        assert!(out.segments.is_empty());
        let out = w
            .transcribe(&ctx(), &tone(16_000, 100), &Lang::Code("en".into()))
            .unwrap();
        assert_eq!(out.language, "en");
        let err = w
            .transcribe(&ctx(), &tone(16_000, 100), &Lang::Code("xx".into()))
            .err()
            .unwrap();
        assert_eq!(err.code, "E-ML-LANG");
    }

    #[test]
    fn corrupt_and_wrong_architecture_models_are_e_ml_infer() {
        let tok = tok_json();
        let garbage = b"\x08\x07definitely not onnx".to_vec();
        let code = |r: Result<Whisper>| r.err().unwrap().code.clone();
        assert_eq!(
            code(Whisper::load(
                garbage.clone(),
                fake_decoder(steering()),
                &tok
            )),
            "E-ML-INFER"
        );
        assert_eq!(
            code(Whisper::load(fake_encoder(3_000), garbage, &tok)),
            "E-ML-INFER"
        );
        // A matting model has no input_features.
        assert_eq!(
            code(Whisper::load(
                crate::onnx_fixture::mean_matte(),
                fake_decoder(steering()),
                &tok
            )),
            "E-ML-INFER"
        );
        // An encoder declared for 100 frames instead of 3000.
        assert_eq!(
            code(Whisper::load(
                fake_encoder(100),
                fake_decoder(steering()),
                &tok
            )),
            "E-ML-INFER"
        );
        // Encoder and decoder swapped.
        assert_eq!(
            code(Whisper::load(
                fake_decoder(steering()),
                fake_encoder(3_000),
                &tok
            )),
            "E-ML-INFER"
        );
        // A broken tokenizer.
        assert_eq!(
            code(Whisper::load(
                fake_encoder(3_000),
                fake_decoder(steering()),
                b"[]"
            )),
            "E-ML-TOKENIZER"
        );
    }

    #[test]
    fn wrong_vocabulary_and_nan_logits_are_errors_at_run_time() {
        let c = ctx();
        // Ten logits cannot cover the tokenizer's 1519 ids.
        let w = Whisper::load(
            fake_encoder(3_000),
            fake_decoder(vec![1.0; 10]),
            &tok_json(),
        )
        .unwrap();
        let err = w
            .transcribe(&c, &tone(16_000, 1_000), &Lang::Auto)
            .err()
            .unwrap();
        assert_eq!(err.code, "E-ML-INFER");
        assert!(err.message.contains("fewer than"), "{err}");
        let mut nan = steering();
        nan[3] = f32::NAN;
        let w = Whisper::load(fake_encoder(3_000), fake_decoder(nan), &tok_json()).unwrap();
        let err = w
            .transcribe(&c, &tone(16_000, 1_000), &Lang::Auto)
            .err()
            .unwrap();
        assert_eq!(err.code, "E-ML-INFER");
        assert!(err.message.contains("NaN"), "{err}");
        // An encoder whose output width differs from what the decoder can take
        // still runs here (the fake decoder ignores it), so check cancellation.
        let w = Whisper::load(fake_encoder(3_000), fake_decoder(steering()), &tok_json()).unwrap();
        c.cancel.cancel();
        let err = w
            .transcribe(&c, &tone(16_000, 1_000), &Lang::Auto)
            .err()
            .unwrap();
        assert_eq!(err.code, "E-CANCELLED");
    }

    #[test]
    fn segments_follow_timestamp_pairs() {
        let w = Whisper::load(fake_encoder(3_000), fake_decoder(steering()), &tok_json()).unwrap();
        // <|0.00|> Hello <|1.00|><|1.00|> world! <|2.00|>
        let toks = [18, 0, 68, 68, 1, 2, 118];
        let p = w.split_segments(&toks, 30.0, 30.0, false);
        let got: Vec<(f64, f64, &str)> = p
            .segments
            .iter()
            .map(|s| (s.start, s.end, s.text.as_str()))
            .collect();
        assert_eq!(got, [(30.0, 31.0, "Hello"), (31.0, 32.0, "world!")]);
        // Single timestamp ending: move on by a whole window.
        assert_eq!(p.resume_at, None);
        // Cut off mid-segment: resume at the last closed timestamp and drop
        // the open text, unless this is the last window.
        let toks = [18, 0, 68, 68, 1];
        let p = w.split_segments(&toks, 0.0, 30.0, false);
        assert_eq!(p.segments.len(), 1);
        assert_eq!(p.resume_at, Some(1.0));
        let p = w.split_segments(&toks, 0.0, 12.5, true);
        assert_eq!(p.segments.len(), 2);
        assert_eq!(p.segments[1].end, 12.5);
    }

    #[test]
    fn timestamp_rules_force_pairs_and_order() {
        let w = Whisper::load(fake_encoder(3_000), fake_decoder(steering()), &tok_json()).unwrap();
        let best = |tokens: &[u32]| {
            let mut row = vec![0.0f32; 1_519];
            row[0] = 5.0; // text "Hello" is always likeliest before the rules
            row[1_000] = 1.0; // a late timestamp
            w.apply_rules(&mut row, tokens);
            argmax_logprob(&row).unwrap().0
        };
        // First token: a timestamp no later than 1 s, never text.
        let first = best(&[]);
        assert!((18..=68).contains(&first), "{first}");
        // After an opening timestamp, text is allowed.
        assert_eq!(best(&[18]), 0);
        // After text then a timestamp (a closed segment), no text: a timestamp
        // not earlier than the last one, or end of text.
        let t = best(&[18, 0, 300]);
        assert!(t == 10 || (300..=1_518).contains(&t), "{t}");
        // Control tokens are never chosen.
        let mut row = vec![0.0f32; 1_519];
        row[11] = 100.0;
        row[17] = 100.0;
        w.apply_rules(&mut row, &[18]);
        let pick = argmax_logprob(&row).unwrap().0;
        assert!(pick != 11 && pick != 17);
    }

    /// `OXI_WHISPER_DIR` holds encoder_model.onnx, decoder_model_merged.onnx
    /// and tokenizer.json; `OXI_WHISPER_WAV` is a 16-bit WAV file.
    #[test]
    fn real_whisper_transcribes_a_wav_when_present() {
        let (Ok(dir), Ok(wav)) = (
            std::env::var("OXI_WHISPER_DIR"),
            std::env::var("OXI_WHISPER_WAV"),
        ) else {
            return;
        };
        let dir = std::path::Path::new(&dir);
        let enc = std::env::var("OXI_WHISPER_ENC").unwrap_or("encoder_model.onnx".into());
        let dec = std::env::var("OXI_WHISPER_DEC").unwrap_or("decoder_model_merged.onnx".into());
        let t0 = std::time::Instant::now();
        let w = Whisper::load(
            std::fs::read(dir.join(enc)).unwrap(),
            std::fs::read(dir.join(dec)).unwrap(),
            &std::fs::read(dir.join("tokenizer.json")).unwrap(),
        )
        .unwrap();
        let loaded = t0.elapsed();
        let audio = read_wav(&std::fs::read(wav).unwrap());
        let t1 = std::time::Instant::now();
        let out = w.transcribe(&ctx(), &audio, &Lang::Auto).unwrap();
        eprintln!(
            "load {:?}, transcribe {:?}, language {}",
            loaded,
            t1.elapsed(),
            out.language
        );
        for s in &out.segments {
            eprintln!("[{:.2} -> {:.2}] {}", s.start, s.end, s.text);
        }
        assert!(!out.segments.is_empty());
    }
}
