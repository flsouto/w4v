//! Rust port of the legacy beatcli bassy mixer.
use super::{glitch::granular, samshuf::samshuf};
use crate::utils::{get_samples, wrap_samples};
use crate::{len, lowpass, overdrive, speed};
use rand::{Rng, rngs::StdRng};

pub fn bassy(wavs: &[&[u8]], rng: &mut StdRng) -> Result<Vec<u8>, String> {
    let shuffled = samshuf(wavs, rng)?;
    let filtered = lowpass(&shuffled, rng.gen_range(150..=200) as f32)?;
    let driven = overdrive(&filtered, rng.gen_range(20..=30) as f32, 0.0)?;
    let (mut samples, spec) = get_samples(&driven)?;
    let channels = spec.channels as usize;
    if rng.gen_bool(0.5) {
        if rng.gen_bool(0.5) {
            let sine = rng.gen_bool(0.5);
            let frequency = rng.gen_range(100..=150) as f64;
            let offset = rng.gen_range(20..=80) as f64 / 100.0;
            crate::fx::mixer_fx::modulate(
                &mut samples,
                channels,
                spec.sample_rate as f64,
                sine,
                frequency,
                offset,
            );
        }
        if rng.gen_bool(0.5)
            && channels == 2
            && samples.chunks_exact(2).any(|frame| frame[0] != frame[1])
        {
            // SoX oops copies the stereo difference to both channels.
            // Skip it for dual mono, where it would erase the entire loop.
            crate::oops::subtract_stereo(&mut samples);
        }
        if rng.gen_bool(0.5) {
            let cents = rng.gen_range(0..=300);
            if cents > 0 {
                let ratio = 2.0_f64.powf(cents as f64 / 1200.0);
                samples = granular(&samples, channels, spec.sample_rate, ratio, 1.0);
            }
        }
    }

    let trim = 10.0_f32.powf(-2.0 / 20.0);
    for sample in &mut samples {
        *sample *= trim;
    }
    let wav = wrap_samples(samples, spec)?;
    if len(&wav)? > 7.0 {
        return speed(&wav, rng.gen_range(10..=20) as f32 / 10.0);
    }
    Ok(wav)
}
