use wasm_bindgen::prelude::*;
use clap::Parser;
use crate::utils::{get_samples, wrap_samples};

// Helper function from fade.rs
fn db_to_amplitude(db: f32) -> f32 {
    10.0_f32.powf(db / 20.0)
}

pub fn overdrive(input_wav: &[u8], gain_db: f32, output_gain_db: f32) -> Result<Vec<u8>, String> {
    let (mut samples, spec) = get_samples(input_wav)?;

    let input_amplitude = db_to_amplitude(gain_db);
    let output_amplitude = db_to_amplitude(output_gain_db);

    for sample in &mut samples {
        *sample = drive(*sample, input_amplitude, output_amplitude);
    }

    wrap_samples(samples, spec)
}

fn drive(sample: f32, input_gain: f32, output_gain: f32) -> f32 {
    ((sample * input_gain).tanh() * output_gain).tanh()
}

pub(crate) fn overdrive_fx(
    wav: &[u8], gain_db: f32, output_gain_db: f32,
) -> Result<Vec<u8>, String> {
    let (mut samples, spec) = get_samples(wav)?;
    let input_gain = db_to_amplitude(gain_db);
    let output_gain = db_to_amplitude(output_gain_db);
    let (mut dry_energy, mut wet_energy) = (0.0_f64, 0.0_f64);
    let (mut dry_peak, mut wet_peak) = (0.0_f32, 0.0_f32);
    for sample in &mut samples {
        let dry = *sample;
        *sample = drive(dry, input_gain, output_gain);
        dry_peak = dry_peak.max(dry.abs());
        wet_peak = wet_peak.max(sample.abs());
        dry_energy += f64::from(dry).powi(2);
        wet_energy += f64::from(*sample).powi(2);
    }
    if wet_peak > 0.0 {
        // Keep both the peak and RMS at least 2 dB below the dry signal.
        let trim = db_to_amplitude(-2.0);
        let rms_ratio = (dry_energy / wet_energy).sqrt() as f32;
        let compensation = (trim * rms_ratio.min(dry_peak / wet_peak)).min(1.0);
        for sample in &mut samples {
            *sample *= compensation;
        }
    }
    wrap_samples(samples, spec)
}

#[wasm_bindgen]
pub fn overdrive_js(
    input_wav: &[u8],
    gain_db: f32,
    output_gain_db: f32,
) -> Result<js_sys::Uint8Array, JsValue> {
    match overdrive(input_wav, gain_db, output_gain_db) {
        Ok(result_vec) => Ok(js_sys::Uint8Array::from(result_vec.as_slice())),
        Err(e) => Err(JsValue::from_str(&e)),
    }
}

#[derive(Parser, Debug)]
#[command(about = "Applies an overdrive effect to a WAV file", long_about = None)]
pub struct OverdriveArgs {
    /// Input WAV file
    #[arg()]
    pub input: String,

    /// Output WAV file
    #[arg()]
    pub output: String,

    /// Input gain in dB (e.g., 10.0 for 10dB gain before distortion)
    #[arg(allow_hyphen_values = true)]
    pub gain: f32,

    /// Output gain in dB (e.g., -3.0 for 3dB attenuation after distortion)
    #[arg(allow_hyphen_values = true)]
    pub output_gain: f32,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::utils::get_dummy;

    #[test]
    fn test_overdrive_effect() {
        let input_wav_bytes = get_dummy();
        let gain_db = 10.0;
        let output_gain_db = -3.0;

        let output_wav_bytes = overdrive(&input_wav_bytes, gain_db, output_gain_db)
            .expect("overdrive function failed");

        // Basic check: output should be different from input
        assert_ne!(input_wav_bytes, output_wav_bytes, "Output WAV content should be different from input WAV content");

        // Further checks could involve analyzing sample values for clipping/distortion
        // For now, just ensure it doesn't panic and produces output.
    }
}


#[cfg(test)]
mod compensation_tests {
    use super::*;
    use hound::{SampleFormat, WavSpec};

    #[test]
    fn overdrive_fx_attenuates_quiet_and_loud_inputs() {
        let spec = WavSpec {
            channels: 2,
            sample_rate: 44100,
            bits_per_sample: 32,
            sample_format: SampleFormat::Float,
        };
        for amplitude in [0.001, 0.05, 0.9] {
            let dry: Vec<f32> = (0..1024)
                .map(|index| amplitude * (index as f32 * 0.11).sin())
                .collect();
            let input = wrap_samples(dry.clone(), spec).unwrap();
            let output = overdrive_fx(&input, 35.0, -2.0).unwrap();
            let (wet, _) = get_samples(&output).unwrap();
            let peak = |data: &[f32]| data.iter().map(|x| x.abs()).fold(0.0_f32, f32::max);
            let energy = |data: &[f32]| data.iter().map(|x| x * x).sum::<f32>();
            assert!(peak(&wet) > 0.0 && peak(&wet) <= peak(&dry) * 0.8);
            assert!(energy(&wet) <= energy(&dry) * 0.64);
        }
    }
}
