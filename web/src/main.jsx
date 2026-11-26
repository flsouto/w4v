import React, { memo, useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import JSZip from 'jszip';
import { Engine } from './engine.js';
import { prepareWav, download } from './audio.js';
import { encodeWavAsync } from './wav-export.js';
import { fileFromRecord, withFavorite, upsertFile, canDownloadFile } from './services/library-files.js';
import { SupportPrompt } from './components/SupportPrompt.jsx';
import { AddSamplesDialog } from './components/AddSamplesDialog.jsx';
import { importStorePack } from './services/looplicator-store.js';
import { storage } from './services/storage.js';
import { Icon, IconButton } from './components/Icon.jsx';
import { AudioPlayer } from './components/AudioPlayer.jsx';
import './style.css';
import builtInPatternText from '../../src/blenders/mosaic-patterns.txt?raw';
import { loadPatternSettings, PATTERN_STORAGE_KEY } from './services/mosaic-patterns.js';
import { MosaicPatterns } from './components/MosaicPatterns.jsx';
const HISTORY_LIMIT = 20;
const savedHistoryId = file => `saved-${file.id}`;
const builtInPatterns = builtInPatternText.trim().split('\n');

function App() {
  const captureRequested = new URLSearchParams(location.search).has('render');
  const renderMode = import.meta.env.DEV && captureRequested;
  const [supportGenerationCount, setSupportGenerationCount] = useState(0);
  const [renderTime, setRenderTime] = useState(renderMode ? 0 : undefined);
  const [patternSettings, setPatternSettings] = useState(() => renderMode ? { custom: [], excluded: [] } : loadPatternSettings());
  const mosaicPatterns = [...new Set([...builtInPatterns, ...patternSettings.custom])];
  function updatePatterns(settings) {
    setPatternSettings(settings);
    try { localStorage.setItem(PATTERN_STORAGE_KEY, JSON.stringify(settings)); }
    catch { setMessage('Could not save pattern settings in this browser. Changes apply for this session.'); }
  }
  const engine = useRef(null);
  if (!engine.current) engine.current = new Engine();
  const context = useRef(null), operation = useRef(0), savingOutput = useRef(false);
  const [files, setFiles] = useState([]), [filter, setFilter] = useState('all');
  const historyWrites = useRef(Promise.resolve());
  const savingHistory = useRef(new Set());
  const [catalog, setCatalog] = useState({ blenders: [], effects: [] });
  const [blender, setBlender] = useState(renderMode ? '' : 'mosaic'), [effect, setEffect] = useState('');
  const [random, setRandom] = useState(false), [enabled, setEnabled] = useState([]);
  const [randomFx, setRandomFx] = useState(false), [enabledFx, setEnabledFx] = useState([]);
  const [busy, setBusy] = useState(false), [ready, setReady] = useState(false);
  const [message, setMessage] = useState('Loading audio engine…'), [output, setOutput] = useState(null);
  const [bpm, setBpm] = useState(120), [randomBpm, setRandomBpm] = useState(false), [locked, setLocked] = useState(false);
  const [savedLoop, setSavedLoop] = useState(null), [saving, setSaving] = useState(false);
  const savedOutput = savedLoop?.url === output?.url && savedLoop?.bpm === bpm ? files.find(file => file.id === savedLoop.id) : null;
  const [range, setRange] = useState([80, 160]), [usage, setUsage] = useState(null);
  const [uploadProgress, setUploadProgress] = useState(null), [feedback, setFeedback] = useState(null);
  const [addingSamples, setAddingSamples] = useState(false), [samplesMinimized, setSamplesMinimized] = useState(false);
  const uploadInput = useRef(null);
  const [libraryError, setLibraryError] = useState(''), [temporaryLibrary, setTemporaryLibrary] = useState(false);
  const libraryOperation = useRef(0);
  const [loadingLibrary, setLoadingLibrary] = useState(!renderMode);
  const libraryBusy=Boolean(uploadProgress)||loadingLibrary;
  const uploading = useRef(false), feedbackTimer = useRef(null), feedbackSequence = useRef(0);
  useEffect(() => {
    if (captureRequested || libraryBusy || libraryError || addingSamples) return;
    function openRandomPack() {
      if (location.hash.toLowerCase() !== '#randpack' || uploading.current || document.querySelector('dialog[open]')) return;
      history.replaceState(history.state, '', location.pathname + location.search);
      setSamplesMinimized(false);
      setAddingSamples('random');
    }
    openRandomPack();
    window.addEventListener('hashchange', openRandomPack);
    document.addEventListener('close', openRandomPack, true);
    return () => {
      window.removeEventListener('hashchange', openRandomPack);
      document.removeEventListener('close', openRandomPack, true);
    };
  }, [captureRequested, libraryBusy, libraryError, addingSamples]);

  const notify = useCallback((kind, message, loopId) => {
    clearTimeout(feedbackTimer.current);
    setFeedback({kind,message,loopId,sequence:++feedbackSequence.current});
    feedbackTimer.current=setTimeout(()=>setFeedback(null),1800);
  }, []);
  useEffect(()=>()=>clearTimeout(feedbackTimer.current),[]);
  const audio = () => context.current ||= new AudioContext({ sampleRate: 44100 });
  const refreshUsage = useCallback(() => storage.getStorageInfo().then(setUsage).catch(error => setMessage(error.message)), []);
  async function readLibrary(retry = false) {
    const token = ++libraryOperation.current;
    setLoadingLibrary(true); setLibraryError('');
    try {
      if (retry) await storage.reconnect();
      const [saved, info] = await Promise.all([storage.getAllFiles(), storage.getStorageInfo()]);
      if (token !== libraryOperation.current) return;
      if (saved.filter(file => file.isHistory).length > HISTORY_LIMIT) {
        const { removed } = await storage.updateHistory(HISTORY_LIMIT);
        if (token !== libraryOperation.current) return;
        const deleted = new Set(removed);
        setFiles(saved.filter(file => !deleted.has(file.id)));
        refreshUsage();
      } else {
        setFiles(saved);
        setUsage(info);
      }
    } catch (error) {
      if (token === libraryOperation.current) setLibraryError(error.message || 'Browser storage is unavailable.');
    } finally { if (token === libraryOperation.current) setLoadingLibrary(false); }
  }
  function useTemporaryLibrary() {
    storage.useTemporaryLibrary(); setTemporaryLibrary(true); setLibraryError('');
    setFiles([]); refreshUsage();
  }
  useEffect(() => {
    let active = true;
    (renderMode ? Promise.resolve({result:{blenders:[],effects:[]}}) : engine.current.run('catalog')).then(({result}) => {
      if (!active) return;
      setCatalog(result); setEnabled(result.blenders); setEnabledFx(result.effects); setReady(true); setMessage('');
    }).catch(error => { if (active) setMessage(`Audio engine: ${error.message}`); });
    if (!renderMode) readLibrary();
    return () => { active = false; libraryOperation.current++; operation.current++; engine.current.cancel(); context.current?.close(); };
  }, []);
  useEffect(() => {
    if (!output) return;
    return () => URL.revokeObjectURL(output.url);
  }, [output]);
  useEffect(() => {
    if (!import.meta.env.DEV || !renderMode) return;
    let active = true;
    import('./render-bridge.js').then(({ createRenderBridge }) => {
      if (active) window.__looplicatorCapture = createRenderBridge({ setOutput, setFiles, setTime: setRenderTime, setBpm, setCatalog, setBlender, setEffect, setRandom, setRandomFx, setEnabled, setEnabledFx });
    });
    return () => { active = false; delete window.__looplicatorCapture; };
  }, [renderMode]);
  const libraryFiles = files.filter(file => !file.isHistory);
  const savedHistory = new Map(libraryFiles.map(file => [file.id, file]));
  const historyFiles = files.filter(file => file.isHistory).sort((a, b) => b.id.localeCompare(a.id));
  const visible = filter === 'history' ? historyFiles : libraryFiles.filter(file =>
    filter === 'all' || (filter === 'favorite' ? file.favorite : filter === 'generated' ? file.isGenerated : !file.isGenerated));
  const downloadableFiles = visible.filter(canDownloadFile);
  const report = useCallback(task => Promise.resolve().then(task).catch(error => setMessage(error.message)), []);
  const removeFile = useCallback(id => report(async () => {
    await storage.deleteFile(id);
    setFiles(previous=>previous.filter(file=>file.id!==id));
    refreshUsage();
  }), [report,refreshUsage]);
  const favoriteFile = useCallback(file => report(async () => {
    const favorite=!file.favorite;
    await storage.updateFileFavorite(file.id,favorite);
    setFiles(previous=>previous.map(item=>item.id===file.id ? withFavorite(item,favorite) : item));
    notify(favorite ? 'favorite' : 'unfavorite',favorite ? 'Added to favorites' : 'Removed from favorites',file.id);
  }), [report,notify]);
  function applyHistoryChange({ record, removed }) {
    const deleted = new Set(removed);
    setFiles(previous => {
      const remaining = previous.filter(file => !deleted.has(file.id));
      return record && !deleted.has(record.id) ? upsertFile(remaining, fileFromRecord(record)) : remaining;
    });
    refreshUsage();
  }
  const saveHistoryFile = useCallback((file, saved, toggleFavorite = false) => report(async () => {
    const id = savedHistoryId(file);
    if (savingHistory.current.has(id)) return;
    savingHistory.current.add(id);
    try {
      if (saved) {
        if (toggleFavorite) await favoriteFile(saved);
        return;
      }
      const copy = new File([file], file.name, {type:file.type, lastModified:file.lastModified});
      Object.defineProperty(copy, 'id', {value:id});
      const favorite = toggleFavorite || file.favorite;
      const retained = fileFromRecord(await storage.saveFile(copy, {isGenerated:true, favorite}));
      setFiles(previous => upsertFile(previous, retained));
      notify(toggleFavorite ? 'favorite' : 'save', toggleFavorite ? 'Saved to favorites' : 'Loop saved to library', id);
      refreshUsage();
    } finally {
      savingHistory.current.delete(id);
    }
  }), [report, favoriteFile, notify, refreshUsage]);
  async function upload(event) {
    const selected=[...event.target.files];event.target.value='';
    if(!selected.length || uploading.current)return;
    uploading.current=true;setUploadProgress({completed:0,total:selected.length});setMessage('');
    let added=0,lastId;const failures=[];
    try {
      for(const [index,file] of selected.entries()) {
        try {
          await prepareWav(file,audio());
          const saved=fileFromRecord(await storage.saveFile(file));
          setFiles(previous=>upsertFile(previous,saved));added++;lastId=saved.id;
        } catch(error) {failures.push(`${file.name}: ${error.message}`);}
        setUploadProgress({completed:index+1,total:selected.length});
        // Let React paint each addition before processing the next sample.
        await new Promise(resolve=>requestAnimationFrame(resolve));
      }
      if(added)notify('upload',`Added ${added} ${added===1?'loop':'loops'}`,lastId);
      if(failures.length)setMessage(failures.join('; '));
    } finally {uploading.current=false;setUploadProgress(null);refreshUsage();}
  }
  async function loadStorePack(pack, signal) {
    if (uploading.current) throw new Error('Another import is still running.');
    uploading.current = true; setMessage('');
    setUploadProgress({ completed: 0, total: pack.trackCount, stage: 'Starting', track: pack.title });
    let lastId;
    try {
      const result = await importStorePack(pack, {
        signal, existingIds: new Set(files.map(file => file.id)),
        convert: file => prepareWav(file, audio(), encodeWavAsync),
        save: file => storage.saveFile(file),
        onAdded: record => { const saved = fileFromRecord(record); setFiles(previous => upsertFile(previous, saved)); lastId = saved.id; },
        onProgress: setUploadProgress,
        yieldControl: () => new Promise(resolve => requestAnimationFrame(resolve)),
      });
      if (result.added) notify('upload', `Added ${result.added} ${result.added === 1 ? 'loop' : 'loops'} from ${pack.title}`, lastId);
      return result;
    } finally { uploading.current = false; setUploadProgress(null); refreshUsage(); }
  }
  async function generate(fxOnly = false, previewPattern = null) {
    const token = ++operation.current;
    setBusy(true); setMessage('');
    try {
      audio();
      if (token !== operation.current) return;
      const choices = previewPattern ? ['mosaic'] : !fxOnly && random ? enabled : [blender];
      if (!choices.length) throw new Error('Select at least one mixer for random selection.');
      const chosen = choices[Math.floor(Math.random() * choices.length)];
      const selectedPatterns = previewPattern ? [previewPattern] : mosaicPatterns.filter(pattern => !patternSettings.excluded.includes(pattern));
      if (!fxOnly && chosen === 'mosaic' && !selectedPatterns.length) throw new Error('Select at least one mosaic pattern.');
      const fxChoices = randomFx ? enabledFx : [effect];
      if (!previewPattern && !fxChoices.length) throw new Error('Select at least one FX for random selection.');
      const chosenFx = previewPattern ? '' : fxChoices[Math.floor(Math.random() * fxChoices.length)];
      const selectedSeed = String(Math.floor(Math.random() * Number.MAX_SAFE_INTEGER));
      let response;
      if (fxOnly) {
        response = await engine.current.run('effect', { wav: output.bytes.slice(), seed: selectedSeed, effect: chosenFx });
      } else {
        if (visible.length < 3) throw new Error('Add at least three samples to the current filter.');
        const pool = [...visible];
        for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
        const wavs = [];
        for (const file of pool.slice(0, 3)) {
          wavs.push(await prepareWav(file, audio()));
          if (token !== operation.current) return;
        }
        response = await engine.current.run('blend', { wavs, seed: selectedSeed, blender: chosen, effect: chosenFx, patterns: chosen === 'mosaic' ? selectedPatterns : undefined }, wavs.map(wav => wav.buffer));
      }
      if (token !== operation.current) return;
      const buffer = await audio().decodeAudioData(response.result.slice().buffer);
      if (token !== operation.current) return;
      const bytes = response.result, blob = new Blob([bytes], { type: 'audio/wav' });
      const nextOutput = { bytes, buffer, url: URL.createObjectURL(blob), pattern: fxOnly ? (chosenFx === 'reverse' ? output.pattern?.split('').reverse().join('') : output.pattern) : response.pattern, name: `generated-${fxOnly ? chosenFx : chosen}-${selectedSeed}.wav` };
      setOutput(nextOutput);
      if (!fxOnly && !captureRequested) setSupportGenerationCount(count => count + 1);
      if (random && !fxOnly) setBlender(chosen);
      if (randomFx && !previewPattern) setEffect(chosenFx);
      const tempo = randomBpm && !locked ? Math.floor(Math.random() * (range[1] - range[0] + 1)) + range[0] : bpm;
      if (randomBpm && !locked) setBpm(tempo);
      if (!captureRequested) {
        historyWrites.current = historyWrites.current.then(async () => {
          const file = await outputFile(nextOutput, tempo);
          applyHistoryChange(await storage.updateHistory(HISTORY_LIMIT, file));
        }).catch(error => setMessage(`Could not record loop history: ${error.message}`));
      }
      setMessage('');
    } catch (error) { if (token === operation.current) setMessage(error.message); }
    finally { if (token === operation.current) setBusy(false); }
  }
  const cancel = () => { operation.current++; engine.current.cancel(); setBusy(false); setMessage('Processing cancelled.'); };
  const outputFile = async (current = output, tempo = bpm) => new File([tempo === 120 ? current.bytes : await encodeWavAsync(current.buffer,tempo / 120)], current.name, {type:'audio/wav'});
  async function save(favorite = savedOutput?.favorite || false) {
    if (savingOutput.current) return;
    savingOutput.current = true; setSaving(true);
    const current = output, tempo = bpm;
    try {
      if (savedOutput) {
        if (savedOutput.favorite !== favorite) {
          await storage.updateFileFavorite(savedOutput.id,favorite);
          setFiles(previous=>previous.map(file=>file.id===savedOutput.id ? withFavorite(file,favorite) : file));
          notify(favorite ? 'favorite' : 'unfavorite',favorite ? 'Added to favorites' : 'Removed from favorites',savedOutput.id);
        } else notify('save','Loop is already in your library',savedOutput.id);
      } else {
        const file = await outputFile(current,tempo);
        const saved = fileFromRecord(await storage.saveFile(file,{isGenerated:true,favorite}));
        setSavedLoop({url:current.url,bpm:tempo,id:saved.id});
        setFiles(previous=>upsertFile(previous,saved));
        notify(favorite ? 'favorite' : 'save',favorite ? 'Saved to favorites' : 'Loop saved to library',saved.id);
        refreshUsage();
      }
      setMessage('');
    } finally { savingOutput.current = false; setSaving(false); }
  }
  useEffect(() => {
    function onShortcut(event) {
      if (event.defaultPrevented || event.repeat || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.target.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="slider"]')) return;
      if (document.querySelector('dialog[open]')) return;
      const key = event.key.toLowerCase();
      if (key === 'f' && ready && !busy && visible.length >= 3) {
        event.preventDefault();
        generate();
      } else if ((key === 's' || key === 'x') && output && !busy && !saving) {
        event.preventDefault();
        report(() => key === 'x' ? save(true) : save());
      }
    }
    window.addEventListener('keydown', onShortcut);
    return () => window.removeEventListener('keydown', onShortcut);
  });
  async function deleteFiltered() {
    if (!window.confirm(`Delete ${visible.length} samples from the library?`)) return;
    const ids = new Set(visible.map(file=>file.id));
    await storage.deleteFiles([...ids]);
    setFiles(previous=>previous.filter(file=>!ids.has(file.id)));
    refreshUsage();
  }
  async function zip() { if (!downloadableFiles.length) return; const archive = new JSZip(); for (const [i, file] of downloadableFiles.entries()) archive.file(`${i + 1}-${file.name}`, file); download(await archive.generateAsync({ type: 'blob' }), 'looplicator-samples.zip'); }
  return <div className="app" data-capture="app">
    <header data-capture="header"><img src={`${import.meta.env.BASE_URL}looplicator.png`} alt=""/><div><h1>Looplicator DAW</h1><span>Feed the loop. Fuel the machine.</span></div><div className="header-links"><a href="/news/">News</a><span className="badge">v{__APP_VERSION__}</span></div></header>
    <div className="layout"><aside><div className="row"><h2>Sample library</h2><IconButton icon={libraryBusy ? 'loader' : 'plus'} className={libraryBusy ? 'upload-button spin' : 'upload-button'} label="Add files" disabled={libraryBusy || Boolean(libraryError)} onClick={() => { setSamplesMinimized(false); setAddingSamples('manual'); }}/><input ref={uploadInput} disabled={libraryBusy || Boolean(libraryError)} aria-label="Add audio files" type="file" accept=".wav,audio/wav" multiple hidden onChange={upload}/></div>
      <p className="muted" data-capture="library-count">{visible.length} / {filter === 'history' ? historyFiles.length : libraryFiles.length} loops · {usage ? `${(usage.used / 1048576).toFixed(1)} MB ${temporaryLibrary ? 'in session' : 'stored'}` : 'Local storage'}</p>
      {libraryError && <div className="library-recovery" role="alert"><p>Your saved library could not be opened. Existing samples have not been changed.</p><div className="actions"><button type="button" onClick={() => readLibrary(true)}>Retry library</button><button type="button" onClick={useTemporaryLibrary}>Use temporary library</button></div><details><summary>Error details</summary><p>{libraryError}</p></details></div>}
      {temporaryLibrary && <p className="muted" role="status">Temporary library — files will be lost when this page is reloaded.</p>}
      {loadingLibrary && <div className="upload-progress" role="status"><span>Loading your library…</span><progress aria-label="Library loading"/></div>}
      {uploadProgress && !uploadProgress.stage && <div className="upload-progress" role="status"><span>Loading loops {uploadProgress.completed} / {uploadProgress.total}</span><progress aria-label="Loop upload progress" value={uploadProgress.completed} max={uploadProgress.total}/></div>}
    {addingSamples && <AddSamplesDialog startRandom={addingSamples === 'random'} onClose={() => setAddingSamples(false)} onComputer={() => uploadInput.current.click()} onLoadPack={loadStorePack} progress={uploadProgress} minimized={samplesMinimized} onMinimize={() => setSamplesMinimized(true)} onRestore={() => setSamplesMinimized(false)}/>}
      <nav>{['all', 'uploaded', 'generated', 'favorite', 'history'].map(value => <IconButton key={value} icon={{all: 'grid', uploaded: 'upload', generated: 'wave', favorite: 'star', history: 'history'}[value]} label={{all: 'All samples', uploaded: 'Uploaded samples', generated: 'Generated samples', favorite: 'Favorite samples', history: 'Loop history'}[value]} aria-pressed={filter === value} className={value === 'history' ? 'history-filter' : ''} onClick={() => setFilter(value)}/>)}</nav>
      <div className="files" data-capture="library">{!visible.length && !libraryBusy && <p className="empty">{filter === 'history' ? 'Generated loops will appear here.' : 'Add three WAV samples to start making loops.'}</p>}{visible.map(file => <LibraryFile key={file.id} file={file} savedHistory={file.isHistory ? savedHistory.get(savedHistoryId(file)) : undefined} highlighted={feedback?.loopId===file.id || (file.isHistory && feedback?.loopId===savedHistoryId(file))} onError={setMessage} onDelete={removeFile} onFavorite={favoriteFile} onSave={saveHistoryFile}/>)}</div>
      <div className="actions library-actions">{(!visible.length || downloadableFiles.length > 0) && <IconButton icon="download" label="Download filtered samples as ZIP" disabled={!downloadableFiles.length} onClick={() => report(zip)}/>}<IconButton icon="trash" label="Delete filtered samples" disabled={!visible.length} onClick={() => report(deleteFiltered)}/></div>
      {visible.length > downloadableFiles.length && <p className="muted">Paid store samples are unavailable for download.</p>}
    </aside><main><section className="generator-section" aria-label="Generator">
      <div className="controls">
        <div className="selector-group">
          <div className="mixer-control"><label>Mixer<select aria-label="Mixer" data-capture="mixer" value={random ? 'random' : blender} disabled={renderMode || random || busy} onChange={e => setBlender(e.target.value)}>{random && <option value="random">random</option>}{renderMode && <option value="">CLI output</option>}{catalog.blenders.map(name => <option key={name}>{name}</option>)}</select></label><IconButton icon="shuffle" data-capture="random-mixer" label="Random mixer" aria-pressed={random} aria-expanded={random && !renderMode} aria-controls="mixer-choices" className={random ? 'active' : ''} disabled={busy} onClick={() => setRandom(!random)}/></div>
          {random && !renderMode && <fieldset id="mixer-choices" className="choice-options" aria-label="Random mixer choices">{renderMode && <option value="">CLI output</option>}{catalog.blenders.map(name => <label className="check" key={name}><input type="checkbox" checked={enabled.includes(name)} disabled={busy} onChange={e => setEnabled(e.target.checked ? [...enabled, name] : enabled.filter(n => n !== name))}/>{name}</label>)}</fieldset>}
        </div>
        <div className="selector-group">
          <div className="mixer-control"><label>FX<select aria-label="FX" data-capture="fx" value={randomFx ? 'random' : effect} disabled={renderMode || randomFx || busy} onChange={e => setEffect(e.target.value)}>{randomFx && <option value="random">random</option>}<option value="">{renderMode ? 'Not recorded' : 'None'}</option>{catalog.effects.map(name => <option key={name}>{name}</option>)}</select></label><IconButton icon="shuffle" data-capture="random-fx" label="Random FX" aria-pressed={randomFx} aria-expanded={randomFx && !renderMode} aria-controls="fx-choices" className={randomFx ? 'active' : ''} disabled={busy} onClick={() => setRandomFx(!randomFx)}/></div>
          {randomFx && !renderMode && <fieldset id="fx-choices" className="choice-options" aria-label="Random FX choices">{catalog.effects.map(name => <label className="check" key={name}><input type="checkbox" checked={enabledFx.includes(name)} disabled={busy} onChange={e => setEnabledFx(e.target.checked ? [...enabledFx, name] : enabledFx.filter(n => n !== name))}/>{name}</label>)}</fieldset>}
        </div>
      </div>
      {!renderMode && (blender === 'mosaic' || (random && enabled.includes('mosaic'))) && <MosaicPatterns patterns={mosaicPatterns} settings={patternSettings} onChange={updatePatterns} onPreview={pattern => generate(false, pattern)} previewDisabled={!ready || visible.length < 3} disabled={busy}/>}
      <div className="tempo"><div className="tempo-main"><label>Playback tempo · {bpm} BPM<input type="range" data-capture="tempo" min={renderMode ? Math.min(40, bpm) : 40} max={renderMode ? Math.max(200, bpm) : 200} value={bpm} disabled={locked} onChange={e => setBpm(Number(e.target.value))}/></label><div className="actions tempo-actions"><IconButton icon={locked ? 'lock' : 'unlock'} label="Lock tempo" aria-pressed={locked} className={locked ? 'active' : ''} onClick={() => setLocked(!locked)}/><IconButton icon="shuffle" label="Random BPM" aria-pressed={randomBpm} className={randomBpm ? 'active' : ''} disabled={locked} onClick={() => setRandomBpm(!randomBpm)}/></div></div>{randomBpm && <div className="row">{range.map((value, i) => <label key={i}>{i ? 'Max' : 'Min'}<input type="number" min="40" max="200" value={value} disabled={locked} onChange={e => { const next = [...range]; next[i] = Math.max(40, Math.min(200, Number(e.target.value))); if (next[0] > next[1]) next[1 - i] = next[i]; setRange(next); }}/></label>)}</div>}</div>
      <div className="row"><IconButton icon="infinity" shortcut="f" label={busy ? 'Generating loop' : 'Generate loop'} className={`primary loop-generator ${busy ? 'processing' : ''}`} disabled={!ready || busy || visible.length < 3} onClick={() => generate()}/>{busy && <IconButton icon="close" label="Cancel processing" onClick={cancel}/>}</div><p role="status" className={message ? 'status' : 'sr-only'}>{message}</p>
    </section><section className="output-section" data-capture="output" aria-label="Loop output">{output ? <>
      <AudioPlayer key={output.url} src={output.url} name="loop output" autoPlay={!renderMode} renderTime={renderTime} buffer={output.buffer} pattern={output.pattern} rate={renderMode ? 1 : bpm / 120} onError={setMessage}/>
      <div className="output-footer"><p className="muted output-name" title={output.name}>{output.name}</p><div className="actions"><IconButton icon="download" label="Download WAV" onClick={() => report(async()=>download(await outputFile(),output.name))}/><IconButton className={feedback?.kind==='save' && feedback.loopId===savedOutput?.id ? 'is-flashing' : ''} icon="save" shortcut="s" label="Save to library" disabled={saving} onClick={() => report(() => save())}/><IconButton icon="star" shortcut="x" label={savedOutput?.favorite ? 'Remove output from favorites' : 'Favorite loop output'} aria-pressed={Boolean(savedOutput?.favorite)} className={`${savedOutput?.favorite ? 'active favorite' : ''} ${feedback?.kind==='favorite' && feedback.loopId===savedOutput?.id ? 'is-flashing' : ''}`} disabled={saving} onClick={() => report(() => save(!savedOutput?.favorite))}/><IconButton icon="loopFx" label="Apply selected effect" disabled={busy || (!randomFx && !effect)} onClick={() => generate(true)}/></div></div>
    </> : <p className="empty">Your next loop starts with three samples.</p>}</section>
    </main></div>

    {!captureRequested && <SupportPrompt generationCount={supportGenerationCount} blocked={!ready || busy || libraryBusy || saving || location.hash.toLowerCase() === '#randpack' || (addingSamples && !samplesMinimized)}/>}
    {feedback && <div key={feedback.sequence} className="feedback-toast" role="status"><Icon name={feedback.kind==='favorite' ? 'star' : 'check'}/><span>{feedback.message}</span></div>}
  </div>;
}
const LibraryFile = memo(function LibraryFile({ file, savedHistory, highlighted, onDelete, onFavorite, onSave, onError }) {
  const [url, setUrl] = useState(undefined);
  const audioSource = file.audioSource || file;
  const favorite = file.isHistory ? Boolean(savedHistory?.favorite) : file.favorite;
  useEffect(() => { const next = file.previewUrl || URL.createObjectURL(audioSource); setUrl(next); return () => { if (!file.previewUrl) URL.revokeObjectURL(next); }; }, [audioSource, file.previewUrl]);
  return <article className={highlighted ? 'recently-updated' : ''} data-capture="library-item" data-loop-id={file.id}><div className="row"><span className="filename" data-capture="library-name" title={file.name}>{file.name}</span><IconButton icon="star" label={favorite ? 'Remove favorite' : 'Favorite'} aria-pressed={favorite} className={favorite ? 'active favorite' : ''} onClick={() => file.isHistory ? onSave(file, savedHistory, true) : onFavorite(file)}/>{file.isHistory && <IconButton icon="save" label={savedHistory ? `${file.name} saved to library` : `Save ${file.name} to library`} disabled={Boolean(savedHistory)} onClick={() => onSave(file, savedHistory)}/>}
    {canDownloadFile(file) && <IconButton icon="download" label={`Download ${file.name}`} onClick={() => download(file, file.name)}/>}<IconButton icon="trash" label={`Delete ${file.name}`} onClick={() => onDelete(file.id)}/></div><AudioPlayer key={url || file.id} src={url} name={file.name} durationHint={file.duration} onError={onError}/></article>;
});
createRoot(document.getElementById('root')).render(<App/>);
