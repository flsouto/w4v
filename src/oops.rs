pub(crate) fn subtract_stereo(samples: &mut [f32]) {
    for frame in samples.chunks_exact_mut(2) {
        let difference = (frame[0] - frame[1]).clamp(-1.0, 1.0);
        frame.fill(difference);
    }
}

pub fn oops(wav: &[u8]) -> Result<Vec<u8>, String> {
    let (mut samples, spec) = crate::utils::get_samples(wav)?;
    if spec.channels != 2 {
        return Err("oops requires a stereo WAV".into());
    }
    subtract_stereo(&mut samples);
    crate::utils::wrap_samples(samples, spec)
}

#[cfg(not(target_arch = "wasm32"))]
#[derive(clap::Parser)]
#[command(about = "Copy the left-minus-right signal to both stereo channels")]
pub struct OopsArgs {
    #[arg()]
    pub input: String,
    #[arg()]
    pub output: String,
}

#[cfg(test)]
mod tests {
    use crate::utils::{get_samples, wrap_samples};
    use hound::{SampleFormat, WavSpec};

    #[test]
    fn named_fx_copies_the_stereo_difference_and_preserves_format() {
        use rand::{SeedableRng, rngs::StdRng};
        let spec = WavSpec {
            channels: 2,
            sample_rate: 44100,
            bits_per_sample: 32,
            sample_format: SampleFormat::Float,
        };
        let input = wrap_samples(vec![0.5, 0.5, 0.25, 0.5, 0.75, -0.75], spec).unwrap();
        let mut rng = StdRng::seed_from_u64(42);
        let output = crate::fx::apply_fx_with_rng(&input, &mut rng, "oops,reverse".into()).unwrap();
        let (samples, output_spec) = get_samples(&output).unwrap();
        assert_eq!(output_spec, spec);
        assert_eq!(samples, [1.0, 1.0, -0.25, -0.25, 0.0, 0.0]);
        let mono = wrap_samples(
            vec![0.5],
            WavSpec {
                channels: 1,
                ..spec
            },
        )
        .unwrap();
        assert!(super::oops(&mono).is_err());
    }
}
