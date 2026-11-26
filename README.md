# Looplicator

Serverless loop maker: a Rust audio engine and a React browser app in one repository.

See [TODO.md](TODO.md) for the renderer compatibility work to complete before implementing the next features.

- `src/`: Rust engine, native CLI, and WASM exports.
- `web/`: React/Vite app. IndexedDB holds the sample library locally.
- `examples/profile_blenders.rs`: repeatable native mixer timing harness.
- `../beatcli/`: external PHP reference; not needed to build or run this project.

## Development

Requires Rust with `wasm32-unknown-unknown`, `wasm-pack`, and Node.js 22+.

```sh
rustup target add wasm32-unknown-unknown
cargo install wasm-pack --locked
npm ci
npm run build:wasm
npm run store:compile
npm run dev
```

Rebuild WASM after changing Rust. The root Cargo package stays in place, preserving CLI commands and paths. There is no copying into a sibling repository.

## Production

```sh
npm ci
npm run build
npm run preview
```

Publish **`web/dist/`** to the existing static host. Serve `.wasm` as `application/wasm`; use HTTPS outside localhost. No application server or cross-origin isolation headers are required. Revalidate `index.html` and `engine/v<version>/*` on each request (for example `Cache-Control: no-cache`), because each version uses stable WASM filenames inside its own namespace. Vite hashes the app and worker bundles. Upload the complete output together and invalidate the CDN after deployment. `npm run deploy` uses the existing S3 bucket and CloudFront distribution. Set matching explicit versions in root and web package.json, update the lockfile, and commit first. The script builds both the root site and a self-contained `/v<version>/` archive. It refuses to overwrite an existing release, uploads the archive first, publishes root index.html last, preserves all older root assets and archives, and waits for CDN invalidation. There is no automatic version bump or commit during deployment. Runtime WASM lives under `engine/v<version>/`, so a new release cannot replace the legacy `/w4v_pkg/` loader. Old v1.13.0 HTML references root assets; those are deliberately retained.

The React app keeps the previous `audioSamplerDB` / `audioFiles` IndexedDB schema. Existing samples remain accessible **on the same browser origin**; localhost, a different domain, or a different port has a separate library. The sibling Vue and PHP repositories have not been changed. The frontend was migrated as source files; its previous Git history has not been imported.

The library's **+** button offers **Load from my computer** (WAV files) or **Load from Looplicator store**. Deployment downloads the HTTPS `looplishop.json` feed once and precompiles a small pack index plus separate track lists. The store modal loads the compiled index from the app’s own host, reuses it while browsing, and fetches only the selected pack’s track list. It lists packs with thumbnails by date (newest first), and imports a selected or random pack. Missing artwork has a placeholder; random loading chooses only packs with MP3 tracks. Each MP3 is downloaded, decoded, normalized to stereo 44.1 kHz, encoded to WAV in a worker, and saved to IndexedDB before starting the next track. Imports automatically minimize to a compact progress panel in the library, leaving playback, generation, tempo, filters, and library controls usable. Show details reopens the modal; closing it during an import returns to background progress. Stop loading cancels the remaining work; completed tracks remain saved. Loading the pack again skips existing store tracks and retries missing ones. Store provenance and pack prices are saved with each track. Only tracks from packs with an explicit zero price can be exported as samples; paid or unknown-price store tracks are excluded from ZIPs, including mixed selections. The ZIP button is hidden when a filter contains only restricted store tracks. Restrictions survive favorite edits and reloads. The 40 MB / 60-second input limits also apply to store tracks. `npm run check` includes an isolated store regression using generated MP3 fixtures and mocked catalog/download requests.

The support prompt appears after every 10 successfully generated loops (including pattern previews). The counter is saved in localStorage, survives reloads, and resets when the prompt is shown or dismissed. Failed/cancelled generations and FX-only operations do not count. Automatic prompts wait while the app is processing or importing, the tab is hidden, or another modal is open. **I’ve already supported** is trusted without verification and saved in localStorage (`looplicator.support.v1`), permanently disabling automatic reminders in that browser. Open the prompt manually with `#support` (for example `https://looplicator.com/#support`); this explicit request also works for existing supporters. Closing consumes the hash while preserving the path and query. URLs with `?render=1` never mount the prompt or increment its counter, in either development or production, so video rendering cannot display it.

`npm run build` refreshes the store snapshot before building; the release archive build reuses that same snapshot. `npm run dev` and `npm run check` prepare a snapshot only if one is missing. Use `npm run store:compile` to refresh it manually, or `npm run store:compile -- --input /path/to/looplishop.json` for an offline source. Generated files live under the ignored `web/.generated/store/` directory. Content hashes keep each catalog and pack list tied to its build, and builds fail before upload if the upstream feed cannot be downloaded or compiled.

Local development also serves `/news/`, article pages, RSS, and news CSS directly; unknown news URLs return 404 rather than opening the DAW. JSON posts kept under `web/news/drafts/` appear in a **Drafts for review** section only during `npm run dev`, at `/news/drafts/<slug>/`. Drafts are marked as unpublished and excluded from production pages, RSS, and sitemap output. Refresh a news page after editing its source to see the latest text.

Audio engine startup is independent of library storage. Saved loops are read one at a time with an IndexedDB cursor, avoiding a single response containing the entire audio library. If the browser cannot open or read its saved library, mixers still load and the library offers **Retry library** or **Use temporary library**. Temporary mode supports imports, generation, saving, favorites, and deletion in memory for the current page; it never clears or replaces the persistent database, and its files disappear on reload. The recovery check injects database failures into an isolated browser and verifies that existing samples remain intact.

## Audio processing and freezes

The previous Vue component called `blend_js` and `apply_fx_js` synchronously on the main thread. All WASM calls, including initialization, now run in a dedicated worker. Requests have IDs, errors return to the UI, cancellation terminates the worker, and a 60-second timeout terminates jobs that do not complete. The next job creates a new worker. Cancellation also discards stale results during input decoding.

Imports are normalized to stereo 44.1 kHz PCM WAV. Inputs are limited to 40 MB / 60 seconds each to constrain memory use; these limits are not a guarantee against every out-of-memory condition. Decoding, encoding input PCM, and drawing the waveform still use browser APIs and some main-thread work. Moving WASM to a worker prevents synchronous engine work from blocking the UI; it does not make every mixer cheap or protect against browser-wide memory exhaustion.

Mosaic previously concatenated by decoding and re-encoding the accumulated output after every pattern character, causing quadratic copying. It now joins the selected segments once. A seeded regression test checks that audio bytes are preserved. The engine still uses encoded WAVs between many effects; a future decoded-PCM representation could remove more conversion overhead. No general PHP/Rust audio parity claim is made.

Seed fixes the engine randomness for a given ordered input set; sample selection and random mixer choice are separately randomized. Tempo is speed/pitch adjustment relative to an assumed 120 BPM source, not BPM detection or pitch-preserving time stretching.

CLI `blend` automatically converts selected WAVs to 44.1 kHz stereo before running any mixer, including `rand`. Conversion preserves duration and pitch, uses linear interpolation (as elsewhere in this engine), duplicates mono into stereo, and leaves source files untouched. Already compatible inputs retain their exact bytes. Other channel layouts are rejected; converted inputs are capped at 32 million samples (about 128 MB). After mixing, post-FX, and normalization, every successful CLI blend is exported as **44.1 kHz stereo, 16-bit PCM WAV**, matching the browser export format. This prevents intermittent sample-rate/channel mismatch failures when mixing files from different sources. Browser imports already normalize their format separately.

## Verification and profiling

```sh
cargo test
npm test
npm run build
cargo run --release --example profile_blenders -- AmenBreak.wav
```

The profiling harness runs all native mixers (the eight ports plus the experimental `experimental` selector) with seeds 0–2 using the supplied WAV for all three inputs. Native timing is useful for comparisons, but browser timings are the relevant measure for WASM. Use browser profiling tools to measure WASM and end-to-end generation time. For a failing pattern, record the mixer, ordered inputs, seed, effect, and browser, then compare with the PHP reference before changing musical behavior.

## Dim mixer

`dim` ports `../beatcli/mixers/dim.php` and appears automatically in the browser's mixer catalog after rebuilding WASM. It uses two inputs (the current browser UI still selects three for every mixer).

The first input optionally receives stereo center cancellation, is slowed to 0.2–0.6 speed, low-pass filtered at 200–600 Hz, and delayed by 0.2–0.6 seconds in the first channel. The delay tail is trimmed. If the resulting duration exceeds 40 seconds, it is halved once, matching PHP. The optional second layer is resized to that duration, attenuated by 30 dB, multiplied by an offset sine at 250–500 Hz, high-pass filtered at 3000 Hz, and given 80% tremolo at 0.1–0.9 Hz. Mixing uses unity gains, followed by the engine's standard final normalization.

The implementation processes decoded PCM directly and caps slowed intermediate audio at 32 million samples (about 128 MB). Inputs must have matching sample rates and channel counts; browser imports already normalize these. Random choices use the Rust seed, not PHP's random-number sequence. Linear interpolation differs from SoX's band-limited resampling, so this is not a bit-identical port.

The normal Rust suite checks duration, channel delay, both optional branches, registration, and repeatable seeds. An additional reference test runs four fixed parameter combinations against the installed SoX executable, with relative RMS error required below 3% on the synthetic test inputs:

```sh
cargo test compare_fixed_parameters_with_sox -- --ignored --nocapture
```

Filter design follows the standard [RBJ biquad equations](https://webaudio.github.io/Audio-EQ-Cookbook/audio-eq-cookbook.html); the port's SoX interpretation was checked against the legacy Sampler wrapper and SoX behavior.

## Glitch mixer

`glitch` ports `../beatcli/mixers/glitch.php` and is available in both the CLI and the browser mixer catalog after rebuilding WASM. It takes two inputs, keeps their first quarters, and randomly matches their duration to either the first input or their average. Sixteen pieces alternate randomly between the two sources and receive 5 ms logarithmic edge fades. Each piece receives either the cumulative upward pitch shift from the legacy sixteen pitch calls, a 16–99-slice stutter, or half-speed, pitch-preserving stretching cropped to the original piece length. The assembled cycle repeats four times, followed by standard post-FX and normalization, then a 3 dB output reduction to balance glitch against the other mixers. This reduction also applies when `rand` selects glitch.

This is a musical rather than bit-identical port: pitch shifting and stretching use Hann-windowed granular overlap-add with linear interpolation instead of SoX. The sixteen pitch calls are collapsed into a single shift with the same total cents, avoiding repeated DSP and encoding. Stutters retain the exact piece length with a minimum one-frame slice. Seeded choices are repeatable in Rust, but do not reproduce PHP's random sequence. Inputs must have matching rates/channels, finite samples, and at least 64 frames each; the output is capped at 32 million samples (about 128 MB).

Tests cover registration, two-input dispatch, seeded repeatability, duration normalization, identical repeated cycles, pitch/tempo behavior, SoX fade reference values, and invalid inputs. The browser compatibility check also generates a glitch loop through the real WASM worker with reverse FX and verifies the decoded output.

`bassy` and its dependency `samshuf` accept two input WAVs and are available in the CLI and browser. `samshuf` matches their durations, shuffles sixteen slices from the first quarter of one or both loops, stutters and fades slices, and repeats the result four times with optional reverb. `bassy` builds on that loop with a low-pass filter, overdrive, and optional oscillator modulation, stereo subtraction, and pitch shift. Both use the Rust engine's effects and seeded randomness. They are available by name through `blend` and can be selected by the CLI's `rand` mixer.

The `oops` effect puts the left-minus-right signal in both output channels. It requires a stereo WAV, and identical channels cancel to silence. The FX picker and CLI also expose `pitch`, `stretch`, `modulate`, `tremolo`, `delay`, and `overdrive`. Pitch changes preserve duration, stretch lengthens a loop at roughly the original pitch, and delay shifts the first channel while preserving length. FX parameters are selected by seed. Overdrive compensates for the distortion boost and keeps peak and RMS levels at least 2 dB below the input to that effect.

```sh
cargo run --release -- oops stereo.wav side.wav
cargo run --release -- --seed 42 fx input.wav output.wav pitch,tremolo
cargo run --release -- --seed 42 blend ./input-loops ./bassy.wav bassy oops
```

## Experimental mixers (CLI only)

Experimental mixers live separately in `src/blenders/experimental/`. The `experimental` mixer randomly chooses one of that catalog’s registered experiments (currently Orbit and Imprint). Native `rand` chooses among the regular mixers and `experimental`, never individual experiments. You can still request an experiment by name. Neither `experimental` nor the experimental catalog is compiled into WASM.

```sh
cargo run --release -- --seed 42 blend /path/to/samples output.wav experimental
```

### Orbit

`orbit` layers a repeating four-beat anchor, a three-beat motif, and a sparse six-beat answer. The shorter phrases move through different positions against the anchor. Their clocks run independently inside the output phrase and reset at its boundary. Fragments keep their original pitch; the mixer adds short fades, level balancing, and gentle stereo placement, with no built-in reverb or granular resynthesis.

```sh
cargo run --release -- --seed 42 orbit anchor.wav motif.wav answer.wav output.wav
cargo run --release -- --seed 43 orbit anchor.wav motif.wav answer.wav another.wav --fx reverb
# Alternatively, assign three random WAVs from a folder:
cargo run --release -- --seed 42 blend /path/to/samples output.wav orbit
```

The dry output is exactly **eight four-beat bars** at a seeded tempo of 104–144 BPM: roughly **13–18.5 seconds**, using 16 seconds as a reference rather than a fixed length. No events are scheduled after the final bar. Fragment tails wrap to keep the audio boundary continuous. Optional post-FX that extend the result beyond the limit are shortened only by whole halves, retaining four or two bars; if even two bars cannot fit below 24 seconds, that FX combination is rejected. The result never ends with a fractional or extra bar.

Inputs can have different sample rates and mono/stereo layouts through the CLI; they are normalized to 44.1 kHz stereo without changing source files. Output is 16-bit PCM WAV. `blend ... orbit` and `blend ... experimental` need at least three input files. Native `blend ... rand` can reach Orbit through `experimental`. The explicit command fixes the three source roles, making seeds reproducible for auditioning.

Orbit is native-only, with bounded input decoding and rejection of malformed/non-finite audio. It is excluded from the WASM build and browser catalog. The compiled CLI is `target/release/w4v` after `cargo build --release`.

### Imprint

`imprint` transfers the actual attacks and dynamics of a rhythm source onto overlapping grains from a texture source, with a third source supplying accents. The rhythm itself is not mixed into the result.

```sh
cargo run --release -- --seed 42 imprint rhythm.wav texture.wav accents.wav output.wav
cargo run --release -- --seed 42 blend /path/to/samples output.wav imprint
```

It analyzes up to the first six seconds of the rhythm, varies its timing scale by seed, creates four phrase variations, and keeps one randomly selected half. Maximum-length inputs produce about 7.2–11.4 seconds before optional FX; shorter inputs produce shorter loops. Post-FX output remains below 24 seconds. Input normalization, PCM export, and optional `--fx` work like Orbit. Imprint is experimental and CLI-only; `experimental` can select it, while `rand` reaches it only through `experimental`.

## News and release notes

`/news/` and each `/news/<slug>/` article are generated as complete static HTML during the Vite build. They have a small independent stylesheet and do not load React, the DAW bundle, workers, or WASM. The app only adds a News link. Builds also produce `/news/feed.xml`, `/sitemap.xml`, and `/robots.txt`; article pages include canonical URLs and BlogPosting structured data. Archived copies point to the canonical live news URLs.

To publish a release note, add a JSON file to `web/news/` with `slug`, `title`, `date` (YYYY-MM-DD), `version`, `summary`, and `body` (trusted author-written HTML). Use a unique lowercase hyphenated slug. Posts sort by date and then version. Keep earlier post files so the index, feed, and sitemap retain their links. `web/news/style.css` styles the static pages, and `scripts/build-news.mjs` renders them. News source is never imported into the DAW runtime bundle.

Update root and web package versions, refresh the lockfile with `npm install --package-lock-only --ignore-scripts`, run checks, and commit. Then `npm run deploy` builds and uploads both the app and all news files to S3, creates the new app archive, and invalidates CloudFront. Existing release archives remain unchanged. Rebuilds also refresh the news index and discovery files when adding an article. Content changes must use a fresh app version for deployment because published app archives cannot be overwritten.

Recent UI controls include compact players, waveform seeking/playhead, autoplay, eligible random Mixer/FX checkboxes, and output favorites. F generates, S saves, and X saves as a favorite; shortcuts ignore editing controls and modifier keys.

## Videos from your existing farm workflow

Keep using `aliases`, `.farmrc`, and the existing generate/save/repeat commands. The renderer reads completed WAVs from the directories those commands already populate; it does not change the framework, move files, or create a generation manifest inside it. The default input is `commits/` (kept loops). Use `stash/` for a broader pool, or pass both: duplicate audio files are identified by SHA-256 and rendered once.

```sh
npm ci
npx playwright install chromium --only-shell
# FFmpeg and ffprobe must also be installed on your system.

# Check the selection first; this does not launch a browser or write videos.
npm run render:videos -- --input commits --last 10 --list-only

# Ten newest unique saved loops, each first-quarter excerpt repeated four times, at 1080p / 30 fps.
npm run render:videos -- --input commits --last 10 --cycles 4

# Include stash as well, with content deduplication across both folders.
npm run render:videos -- --input commits --input stash --last 10 --cycles 2

# A quick low-frame-rate preview.
npm run render:videos -- --input commits --last 1 --seconds 2 --fps 6 --size 1280x800
```

The renderer starts its own loopback-only Vite server and isolated headless browser. `?render=1` provides a development-only bridge into the same app components. Each selected WAV is loaded directly into the output panel, without regeneration, normalization, tempo changes, or browser playback. Every selected loop appears in the capture library, with its original duration; these entries do not preload audio. The waveform playhead and timer are driven by explicit frame timestamps; FFmpeg combines the PNG frame stream with audio from the original WAV, trimmed to its first quarter by default and repeated as requested. The full waveform stays visible, and its playhead traverses only that excerpt. Intermediate MOV clips use H.264 video and uncompressed 32-bit float PCM audio. The final MP4 uses H.264 video and 384 kbps AAC-LC audio at 48 kHz stereo. Only the final step applies lossy audio compression. Audio is encoded from the original, not captured from a sound device. Visual timing is quantized to the chosen frame rate, while the soundtrack is trimmed to the requested duration. Rendering can take longer than playback.

`videos/` receives a MOV intermediate and PNG thumbnail per loop, one final MP4 compilation, and a JSON manifest per batch. Upload the final compilation to YouTube. The manifest records selected file paths, modification times, source content hashes, source/target durations, frame counts, UI fingerprint, app version, settings, encoding profile, and per-loop completion/failure status. Matching existing intermediates are skipped; changed UI source, app version, logo, audio, resolution, frame rate, or duration produces a new filename. Invalid loops are reported individually, and the batch exits unsuccessfully if any fail. A temporary snapshot protects each render from subsequent farm moves/overwrites. Inputs are never modified. Keep the UI source stable until the batch finishes; changed source causes the affected render to be discarded rather than mixing UI versions.

“Last” means **file modification time**, not the exact time you pressed your framework's save command. Moving an old WAV may preserve its original modification time. Hash-named files do not retain mixer/FX provenance, so the capture labels these as CLI output / not recorded instead of guessing. The render manifest describes the video job, not generation history. If exact save-event ordering becomes necessary later, a passive directory observer could record it without changing the framework. This first version deliberately requires no watcher or hooks.

Folders are scanned non-recursively, relative to the current working directory. `.farmrc` is not sourced or executed; use `--input` to choose any custom save folder. `--output` changes the video directory. `--browser-executable /path/to/chromium` uses an existing Chromium installation instead of Playwright's bundled one. Run `npm run render:videos -- --help` for all options. The capture bridge is removed from production builds; none of this launches a browser or adds rendering dependencies when someone visits the online DAW.

Video excerpts use `--portion 1/4` by default. Set `--portion 1/2` for the first half, `--portion 1` for the whole loop, or a decimal such as `--portion 0.1`. `--cycles` repeats the selected excerpt, and `--seconds` caps the total clip duration. Output identity also includes the selected library batch so a different library is not mistaken for an already-rendered video.

Each successful batch now also creates one `compilation.mp4` containing all selected clips in selection order, and prints its path as `Final video`. Individual MOV intermediates and thumbnails remain available. The manifest's `compilation` field records the final output and ordered segments. If any selected clip fails, no partial compilation is presented as a complete batch. Joining decodes/re-encodes the clips, resets timestamps, normalizes audio to 48 kHz stereo, and trims/pads each audio segment to its video's frame boundary to prevent timing drift across joins.

Use `--show-url` to display `https://daw.looplicator.com` in a compact header badge throughout the footage. This is a website-address overlay in the UI, rather than a simulated browser address bar; rendering still runs locally. The option participates in output identity, so URL-branded clips do not reuse unbranded files.

```sh
npm run render:videos -- --input commits --last 10 --portion 1/4 --show-url
```

The capture estimates BPM from the **full source loop** using `round(120 × 16 / durationSeconds)` (minimum 1 BPM). The slider displays this whole-number estimate and expands its bounds in capture mode if needed. This is the requested duration heuristic, not beat detection. It is display-only: playback timestamps and the soundtrack remain at the WAV's original speed even if a quarter excerpt is selected.

`--random-ui` fills the Mixer and FX dropdowns with randomly selected real engine options for each clip. These are visual presentation choices, not inferred generation metadata, and no effects or mixers are applied to the saved audio. Choices and estimated BPM are recorded in the manifest and included in cache identity. This optional flag needs the generated WASM catalog (`npm run build:wasm` if absent). Without it, unknown mixer/FX metadata remains labeled CLI output / not recorded.

Use `--mixer random --fx random` to display **random** in both disabled selects and leave both shuffle buttons toggled on in the video. Named values (for example `--mixer glitch --fx reverse`) are also accepted. Capture keeps the editing checklists collapsed so the output stays in frame. Explicit choices override `--random-ui` for that control. These are visual settings only; they do not process the input audio. The selected values remain in the manifest and cache identity. In the interactive DAW, enabling shuffle also displays **random**, while switching it off restores the last chosen mixer or FX.

```sh
npm run render:videos -- --input commits --last 10 --show-url --random-ui
```

Encoder settings are part of cache identity. Old AAC intermediate clips and their compilations are not reused by the PCM/384 kbps pipeline. The individual MOV files are larger; the final upload remains a compact fast-start MP4.

### Compilation history

`--last N` now selects the newest N **not-yet-compiled** unique WAVs. The tracked repository file `compiled-loops.txt` contains one filename per line. Matching basenames are excluded across input folders before applying the selection limit. Successful existing local compilation manifests were used to seed this file. The ledger tracks filenames, so intentionally renaming a loop makes it a new candidate.

Use `--random X` instead of `--last N` to sample X not-yet-compiled loops uniformly without replacement. History exclusions and content deduplication happen before the random draw, so duplicate copies do not get extra chances. If fewer than X are eligible, all eligible loops are used in a shuffled order. `--random` and `--last` cannot be combined. This works with configured input globs, `--list-only`, and `plan:videos`; random planning performs its own draw, so a later render can select a different batch.

```sh
npm run render:videos -- --random 10 --mixer random --fx random
npm run plan:videos -- --random 10 --portion 1/2 --json
```

Only a completed final compilation updates the ledger: failed or interrupted batches do not consume loops. The renderer commits **only** the ledger and runs `git push` automatically afterwards. Unrelated working/staged changes are left alone. Git push requires the current branch's normal remote/upstream and working credentials. A failed push returns an error but keeps the ledger and local commit; the next real run retries Git sync before selecting another batch. This prevents a failed push from causing already-compiled loops to be selected again.

`--list-only` is read-only and does not touch Git or history. `--history /path/to/file.txt` chooses a different ledger. `--no-history-sync` disables automatic Git operations while retaining local history updates (useful for isolated preview/test directories); it does not disable history filtering. To intentionally re-render earlier loops, use a separate history file. The normal default ledger belongs in Git and is not inside ignored `videos/`.


### Configured inputs and planning

Copy `.env.example` to `.env` and set a glob, for example:

```dotenv
VIDEO_INPUT_GLOB="commits/2026-*.wav"
# Or: VIDEO_INPUT_GLOB="{commits,stash}/**/*.wav"
```

Patterns support recursive `**`, character classes, and brace alternatives. Relative patterns use the command's working directory. Input precedence is `--glob`, then explicit `--input` folders, then the shell's VIDEO_INPUT_GLOB or repository `.env`, then `commits/`. Only nonempty WAV files are eligible. The same compiled-name ledger and content deduplication apply before selecting the newest N. `.env` is local/ignored; `.env.example` documents the shared configuration. `mkvid` now uses configured inputs, retaining `commits/` as its fallback.

Inspect the queue without rendering, writing history, committing, or pushing:

```sh
npm run plan:videos -- --last 10 --portion 1/4 --cycles 2
npm run plan:videos -- --glob 'commits/2026-*.wav' --last 20 --portion 1/2 --json
# After sourcing aliases: same half-loop default as mkvid
vidplan 10
```

The plan reports the total number of remaining unique matching loops, the number selected, how many would remain after success, requested audio duration, and frame-rounded estimated final video duration. It probes only the selected WAV durations, but scans/hashes eligible files to count unique contents. Actual final duration can differ by up to one frame per clip. Invalid selected audio is reported rather than giving a misleading duration.

Every successful render now replaces **`videos/compilation.mp4`** (or `<--output>/compilation.mp4`). It finishes in a temporary file before replacing the old compilation, so a failed render/join leaves the previous final video intact. Individual cached MOV intermediates still have unique names. Old hash-named compilations are left alone. Archive manifests refer to the fixed path, which represents the latest compilation rather than an immutable historical copy.

### Library mutation regression check

`npm run test:library` builds the frontend and tests it in an isolated headless browser with 80 synthetic WAVs. It checks a tempo-adjusted save through the export worker, individual deletion, a favorite edit, and bulk deletion. It asserts zero full-library IndexedDB reads during mutations, stable existing audio elements/preview URLs, and a single transaction for bulk deletion. Requires the generated WASM package and installed Playwright Chromium, as above; the test never touches your normal browser library.

Library edits now update only affected entries in React state. Favorite metadata shares the original preview source, and unchanged rows are memoized. At normal tempo, saving reuses the generated WAV bytes; tempo-adjusted WAV encoding happens in a separate worker. Storage-quota display updates run separately from write completion.

## UI and renderer compatibility gate

Before completing UI/renderer changes, run **`npm run check`**. After the first-time WASM/FFmpeg/Playwright setup, this runs the unit suite plus production, renderer, and library browser checks. `npm run test:renderer` runs the capture gate alone; `npm run test:compat` includes the library checks too. GitHub Actions runs the same gate on code pushes and pull requests (not ledger-only pushes).

The renderer now uses the versioned capture API (`loadBatch`, `showLoop`, `setPresentation`, `renderFrame`) and explicit capture targets. Contract details and change requirements live in [docs/capture-api.md](docs/capture-api.md) and [AGENTS.md](AGENTS.md). The development-only adapter is excluded from production and a build guard rejects accidental exposure. UI and encoding cache fingerprints remain active.

The library also shows import progress while adding each loop, counts filtered versus total loops, and provides brief accessible save/favorite notifications with visual feedback.

Open the DAW with `#randpack` to import one randomly selected Looplicator store pack. The app clears the hash when the request starts, so refreshing the page does not import another pack.
