use crate::blenders::glitch::granular_frames;
use crate::utils::{get_samples, wrap_samples};
use rand::{Rng, rngs::StdRng};
use std::f64::consts::TAU;

pub(super) fn apply(wav: &[u8], rng: &mut StdRng, effect: &str) -> Result<Vec<u8>, String> {
    let (mut samples, spec) = get_samples(wav)?;
    let channels = spec.channels as usize;
    let rate = f64::from(spec.sample_rate);
    if channels == 0 || rate == 0.0 || samples.is_empty() {
        return Err("FX requires nonempty audio with a valid sample rate and channels".into());
    }
    let frames = samples.len() / channels;
    match effect {
        "pitch" | "stretch" => {
            let (pitch, speed) = if effect == "pitch" {
                let cents = rng.gen_range(100..=500) as f64;
                (2.0_f64.powf(cents / 1200.0), 1.0)
            } else {
                (1.0, rng.gen_range(0.65..=0.9))
            };
            let output_frames = (frames as f64 / speed).round() as usize;
            if output_frames > 32_000_000 / channels {
                return Err("FX output exceeds the 128 MB processing limit".into());
            }
            samples = granular_frames(
                &samples,
                channels,
                spec.sample_rate,
                pitch,
                speed,
                output_frames,
            );
        }
        "modulate" => {
            let sine = rng.gen_bool(0.5);
            let frequency = rng.gen_range(100..=500) as f64;
            let offset = rng.gen_range(0.2..=0.6);
            modulate(&mut samples, channels, rate, sine, frequency, offset);
        }
        "tremolo" => {
            let frequency = rng.gen_range(2.0..=8.0);
            for (index, frame) in samples.chunks_exact_mut(channels).enumerate() {
                let envelope = 0.6 + 0.4 * (TAU * frequency * index as f64 / rate).cos();
                for sample in frame {
                    *sample *= envelope as f32;
                }
            }
        }
        "delay" => {
            let offset = (rng.gen_range(0.02..=0.2) * rate).round() as usize;
            delay_first_channel(&mut samples, channels, offset.min(frames / 4));
        }
        _ => return Err(format!("FX not recognized: {effect}")),
    }
    wrap_samples(samples, spec)
}

pub(crate) fn delay_first_channel(samples: &mut [f32], channels: usize, offset: usize) {
    for frame in (0..samples.len() / channels).rev() {
        samples[frame * channels] = if frame >= offset {
            samples[(frame - offset) * channels]
        } else {
            0.0
        };
    }
}

pub(crate) fn modulate(
    samples: &mut [f32],
    channels: usize,
    rate: f64,
    sine: bool,
    frequency: f64,
    offset: f64,
) {
    for (index, frame) in samples.chunks_exact_mut(channels).enumerate() {
        let phase = (index as f64 * frequency / rate).fract();
        let wave = if sine {
            (TAU * phase).sin()
        } else if phase < 0.5 {
            1.0
        } else {
            -1.0
        };
        // SoX's synth fmod mode multiplies the input by a bipolar oscillator.
        let modulation = (wave * (1.0 - offset) + offset) as f32;
        for sample in frame {
            *sample *= modulation;
        }
    }
}
