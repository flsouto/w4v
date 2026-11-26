//! Rust port of the legacy beatcli samshuf mixer.
use super::glitch::resize;
use crate::utils::{get_samples, wrap_samples};
use crate::{len, reverb};
use rand::{Rng, rngs::StdRng, seq::SliceRandom};

const PIECES: usize = 16;
const MAX_SAMPLES: usize = 32_000_000;

pub fn samshuf(wavs: &[&[u8]], rng: &mut StdRng) -> Result<Vec<u8>, String> {
    let [first, second, ..] = wavs else {
        return Err("samshuf requires two input WAVs".into());
    };
    let (a, spec) = get_samples(first)?;
    let (b, other) = get_samples(second)?;
    let channels = spec.channels as usize;
    if channels == 0
        || spec.sample_rate == 0
        || spec.channels != other.channels
        || spec.sample_rate != other.sample_rate
    {
        return Err("samshuf inputs must have matching channels and sample rates".into());
    }
    if [&a, &b].iter().any(|samples| {
        samples.len() % channels != 0
            || samples.len() / channels < PIECES * 4
            || samples.iter().any(|sample| !sample.is_finite())
    }) {
        return Err("samshuf requires finite audio with at least 64 frames per input".into());
    }

    // Match the durations by changing speed, then keep the first quarter.
    let target_frames = if rng.gen_bool(0.5) {
        (a.len() / channels + b.len() / channels) / 2
    } else {
        a.len() / channels
    };
    let quarter = target_frames / 4 / PIECES * PIECES;
    let output_len = (quarter * 4)
        .checked_mul(channels)
        .filter(|&size| size <= MAX_SAMPLES)
        .ok_or("samshuf output exceeds the 128 MB processing limit; use shorter inputs")?;
    let include_second = rng.gen_bool(0.5);
    let a = resize(&a[..(a.len() / channels / 4) * channels], channels, quarter);
    let mut sources = vec![shuffled_pieces(&a, rng)];
    let second_quarter;
    if include_second {
        second_quarter = resize(&b[..(b.len() / channels / 4) * channels], channels, quarter);
        sources.push(shuffled_pieces(&second_quarter, rng));
    }

    let mut loop_samples = Vec::with_capacity(output_len);
    for index in 0..PIECES {
        let piece = sources.choose(rng).unwrap()[index];
        let frames = piece.len() / channels;
        let stutter_frames = if rng.gen_ratio(1, 4) {
            (frames / rng.gen_range(2..=8)).max(1)
        } else {
            frames
        };
        // Legacy Sampler delegates its gain fade to pydub, which interpolates amplitude.
        let end_gain = 10.0_f32.powf(-(rng.gen_range(20..=50) as f32) / 20.0);
        for frame in 0..frames {
            let begin = (frame % stutter_frames) * channels;
            let gain = 1.0 + (end_gain - 1.0) * frame as f32 / frames as f32;
            loop_samples.extend(
                piece[begin..begin + channels]
                    .iter()
                    .map(|sample| sample * gain),
            );
        }
    }
    let cycle = loop_samples.len();
    loop_samples.extend_from_within(..cycle);
    loop_samples.extend_from_within(..cycle * 2);
    let mut wav = wrap_samples(loop_samples, spec)?;
    if rng.gen_bool(0.5) {
        wav = reverb(&wav, 120, 0.4)?;
    }
    if len(&wav)? > 20.0 {
        wav = crate::resize(&wav, rng.gen_range(9..=20) as f32)?;
    }
    Ok(wav)
}

fn shuffled_pieces<'a>(samples: &'a [f32], rng: &mut StdRng) -> Vec<&'a [f32]> {
    let mut pieces: Vec<_> = samples.chunks_exact(samples.len() / PIECES).collect();
    pieces.shuffle(rng);
    pieces
}
