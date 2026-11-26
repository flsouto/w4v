// Isolated browser regression check: never reads or changes the user's browser library.
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname,resolve,join } from 'node:path';
import { preview } from 'vite';
import { chromium } from 'playwright';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
let server,browser;
try {
  server=await preview({root:join(root,'web'),configFile:join(root,'web/vite.config.js'),logLevel:'error',preview:{host:'127.0.0.1',port:28000+Math.floor(Math.random()*1000),strictPort:false}});
  browser=await chromium.launch({headless:true});
  const context=await browser.newContext(),page=await context.newPage();
  const requests=[];page.on('request',request=>requests.push(request.url()));
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`);
  await page.waitForFunction(()=>Array.from(document.querySelector('select[aria-label="Mixer"]')?.options || []).some(option=>option.value==='glitch'));
  await page.evaluate(async()=>{
    const db=await new Promise((resolve,reject)=>{const r=indexedDB.open('audioSamplerDB',1);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
    const frames=44100*4,raw=new ArrayBuffer(44+frames*4),view=new DataView(raw);
    const put=(offset,text)=>[...text].forEach((c,i)=>view.setUint8(offset+i,c.charCodeAt(0)));
    put(0,'RIFF');view.setUint32(4,raw.byteLength-8,true);put(8,'WAVE');put(12,'fmt ');view.setUint32(16,16,true);view.setUint16(20,1,true);view.setUint16(22,2,true);view.setUint32(24,44100,true);view.setUint32(28,176400,true);view.setUint16(32,4,true);view.setUint16(34,16,true);put(36,'data');view.setUint32(40,frames*4,true);
    for(let i=0;i<frames;i++){view.setInt16(44+i*4,Math.sin(i*.03)*10000,true);view.setInt16(46+i*4,Math.sin(i*.05)*10000,true);}
    const tx=db.transaction('audioFiles','readwrite');
    for (let i=0; i<80; i++) {
      const storePack = i === 2 ? {price:0} : i === 3 ? {price:5} : null;
      const id = i >= 2 && i <= 4 ? `store:fixture-${i}` : `fixture-${i}`;
      tx.objectStore('audioFiles').put({id,name:`fixture-${i}.wav`,type:'audio/wav',size:raw.byteLength,data:raw,lastModified:Date.now(),favorite:false,isGenerated:false,storePack});
    }
    await new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);});db.close();
  });
  await page.reload();
  await page.waitForFunction(()=>document.querySelectorAll('article').length===80 && [...document.querySelectorAll('article audio')].every(a=>a.src.startsWith('blob:')));
  for (const index of [1, 2]) {
    const filename = `fixture-${index}.wav`;
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', {name:`Download ${filename}`, exact:true}).click(),
    ]);
    assert.equal(download.suggestedFilename(), filename);
    assert.equal(await download.failure(), null);
  }
  for (const index of [3, 4]) {
    assert.equal(await page.getByRole('button', {name:`Download fixture-${index}.wav`, exact:true}).count(), 0);
  }
  await page.getByLabel('FX',{exact:true}).selectOption('reverb');
  await page.getByRole('button',{name:'Random mixer',exact:true}).click();
  await page.getByRole('button',{name:'Random FX',exact:true}).click();
  for (const name of ['Mixer','FX']) {
    const select=page.getByLabel(name,{exact:true});
    assert.equal(await select.inputValue(),'random');assert.equal(await select.isDisabled(),true);
  }
  await page.getByRole('button',{name:'Random mixer',exact:true}).click();
  await page.getByRole('button',{name:'Random FX',exact:true}).click();
  assert.equal(await page.getByLabel('Mixer',{exact:true}).inputValue(),'mosaic');
  assert.equal(await page.getByLabel('FX',{exact:true}).inputValue(),'reverb');
  await page.getByLabel('FX',{exact:true}).selectOption('');
  // Pattern controls and persistence use this isolated browser context only.
  const patternPanel = page.locator('.mosaic-patterns');
  await patternPanel.locator('summary').click();
  assert.match(await patternPanel.locator('summary').innerText(), /430 \/ 430/);
  await patternPanel.getByRole('button', {name:'Clear selection', exact:true}).click();
  await patternPanel.getByLabel('Custom pattern', {exact:true}).fill('z_y_z___');
  await patternPanel.getByRole('button', {name:'Add pattern', exact:true}).click();
  assert.match(await patternPanel.locator('summary').innerText(), /1 \/ 431/);
  assert.equal(await patternPanel.locator('.pattern-row').last().locator('.pattern-new-chip').innerText(), 'New');
  const addedVisible = await patternPanel.locator('.pattern-row').last().evaluate(row => {
    const bounds = row.getBoundingClientRect(), list = row.parentElement.getBoundingClientRect();
    return bounds.top >= list.top && bounds.bottom <= list.bottom + 1;
  });
  assert.equal(addedVisible, true, 'Adding a pattern scrolls its row into the visible list');
  await page.reload();
  await page.waitForFunction(()=>document.querySelectorAll('article').length===80);
  await patternPanel.locator('summary').click();
  assert.match(await patternPanel.locator('summary').innerText(), /1 \/ 431/);
  assert.equal(await patternPanel.locator('.pattern-new-chip').count(), 0, 'New chips mark additions in the current session');
  assert.equal(await patternPanel.getByRole('searchbox').count(), 0);
  assert.equal(await patternPanel.locator('.pattern-row').count(), 431);
  await patternPanel.getByRole('button', {name:'Edit', exact:true}).click();
  await patternPanel.getByLabel('Custom pattern', {exact:true}).fill('z_y_z__');
  await patternPanel.getByRole('button', {name:'Save pattern', exact:true}).click();
  await patternPanel.getByRole('button', {name:'Delete pattern z_y_z__', exact:true}).click();
  assert.match(await patternPanel.locator('summary').innerText(), /0 \/ 430/);
  await page.getByRole('button', {name:'Generate loop', exact:true}).click();
  await page.getByText('Select at least one mosaic pattern.', {exact:true}).waitFor();
  await page.evaluate(() => {
    window.previewRequests = [];
    const send = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function(message, ...args) {
      if (message.type === 'blend') window.previewRequests.push(message.payload);
      return send.call(this, message, ...args);
    };
  });
  await page.getByRole('button', {name:'Random mixer', exact:true}).click();
  await patternPanel.getByLabel('Custom pattern', {exact:true}).fill('q_q_');
  await patternPanel.getByRole('button', {name:'Preview pattern', exact:true}).click();
  await page.waitForFunction(() => document.querySelector('.waveform-player audio') || document.querySelector('p.status')?.textContent);
  assert.equal(await page.locator('p.status').count(), 0, await page.locator('p[role=status]').textContent());
  await page.getByRole('button', {name:'Generate loop', exact:true}).waitFor();
  const previewResult = await page.evaluate(() => ({ requests: window.previewRequests.map(p => ({blender:p.blender, patterns:p.patterns})), settings: JSON.parse(localStorage.getItem('looplicator.mosaic-patterns.v1')) }));
  assert.deepEqual(previewResult.requests, [{blender:'mosaic', patterns:['q_q_']}]);
  assert.equal(await page.locator('.pattern-marker').count(), 16);
  assert.equal(await page.locator('.pattern-markers').innerText(), 'q\n_\nq\n_\nq\n_\nq\n_\nq\n_\nq\n_\nq\n_\nq\n_');
  const markerPositions = await page.locator('.pattern-marker').evaluateAll(markers => markers.map(marker => parseFloat(marker.style.left)));
  assert.deepEqual(markerPositions, Array.from({length:16}, (_, index) => index * 100 / 16));
  assert.deepEqual(previewResult.settings.custom, []);
  assert.match(await patternPanel.locator('summary').innerText(), /0 \/ 430/);
  await page.getByRole('button', {name:'Random mixer', exact:true}).click();
  await patternPanel.getByRole('checkbox', {name:'abcb', exact:true}).check();
  await page.getByLabel('FX', {exact:true}).selectOption('reverse');
  const previewSource = await page.locator('.waveform-player audio').getAttribute('src');
  await page.getByRole('button', {name:'Generate loop', exact:true}).click();
  await page.waitForFunction(previous => document.querySelector('.waveform-player audio')?.getAttribute('src') !== previous, previewSource);
  assert.equal(await page.locator('.pattern-markers').getAttribute('aria-label'), 'Mosaic pattern: bcba, repeated four times');
  await page.getByRole('button', {name:'Apply selected effect', exact:true}).click();
  await page.waitForFunction(() => document.querySelector('.pattern-markers')?.getAttribute('aria-label') === 'Mosaic pattern: abcb, repeated four times');
  await page.getByLabel('FX', {exact:true}).selectOption('');
  await patternPanel.getByRole('button', {name:'Select all', exact:true}).click();
  await patternPanel.locator('summary').click();
  await page.evaluate(()=>{
    window.fullReads=0;for(const method of ['getAll','openCursor']) {const original=IDBObjectStore.prototype[method];IDBObjectStore.prototype[method]=function(...args){window.fullReads++;return original.apply(this,args);};}
    window.initialPlayers=new Map([...document.querySelectorAll('article')].map(row=>[row.querySelector('.filename').textContent,{audio:row.querySelector('audio'),src:row.querySelector('audio').src}]));
    const play=HTMLMediaElement.prototype.play;HTMLMediaElement.prototype.play=function(){this.muted=true;return play.call(this);};
  });
  await page.getByLabel('Mixer',{exact:true}).selectOption('samplicat');
  await page.getByRole('button',{name:'Generate loop',exact:true}).click();
  await page.waitForFunction(() => document.querySelector('.output-name')?.textContent.startsWith('generated-samplicat-'));
  assert.equal(await page.locator('.pattern-markers').count(), 0, 'Other mixers clear mosaic annotations');
  await page.locator('.tempo input[type=range]').fill('160');
  await page.getByRole('button',{name:'Save to library',exact:true}).click();
  await page.waitForFunction(()=>document.querySelectorAll('article').length===81);
  await page.getByText('Loop saved to library',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Delete fixture-0.wav',exact:true}).click();
  await page.waitForFunction(()=>document.querySelectorAll('article').length===80);
  const favorite=page.locator('article').filter({has:page.locator('[title="fixture-1.wav"]')});
  await favorite.getByRole('button',{name:'Favorite',exact:true}).click();
  await favorite.getByRole('button',{name:'Remove favorite',exact:true}).waitFor();
  const result=await page.evaluate(()=>({fullReads:window.fullReads,preservedPlayers:[...document.querySelectorAll('article')].every(row=>{const previous=window.initialPlayers.get(row.querySelector('.filename').textContent);return !previous||(previous.audio===row.querySelector('audio')&&previous.src===row.querySelector('audio').src);})}));
  assert.equal(result.fullReads,0,'Mutations must not reload every WAV');
  assert.equal(result.preservedPlayers,true,'Unrelated and metadata-only edits must retain audio players');
  assert.ok(requests.some(url=>url.includes('wav-worker')),'Tempo-adjusted save must use the WAV worker');
  await page.evaluate(()=>{window.bulkWrites=0;const transaction=IDBDatabase.prototype.transaction;IDBDatabase.prototype.transaction=function(names,mode,...rest){if(mode==='readwrite')window.bulkWrites++;return transaction.call(this,names,mode,...rest);};});
  page.once('dialog',dialog=>dialog.accept());
  await page.getByRole('button',{name:'Delete filtered samples',exact:true}).click();
  await page.waitForFunction(()=>document.querySelectorAll('article').length===0);
  const bulk=await page.evaluate(()=>({writes:window.bulkWrites,reads:window.fullReads}));
  assert.equal(bulk.writes,1,'Bulk deletion should use one transaction');assert.equal(bulk.reads,0);
  await page.evaluate(async()=>{
    window.uploadSnapshots=[];
    const observer=new MutationObserver(()=>{
      const progress=document.querySelector('progress[aria-label="Loop upload progress"]');
      if(progress)window.uploadSnapshots.push({count:document.querySelectorAll('article').length,completed:progress.value,total:progress.max});
    });
    observer.observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['value']});window.uploadObserver=observer;
    const bytes=await (await fetch(document.querySelector('.waveform-player audio').src)).arrayBuffer();
    const files=new DataTransfer();for(let i=0;i<3;i++)files.items.add(new File([bytes],`uploaded-${i}.wav`,{type:'audio/wav'}));
    const input=document.querySelector('input[type=file]');input.files=files.files;input.dispatchEvent(new Event('change',{bubbles:true}));
  });
  await page.waitForFunction(()=>document.querySelectorAll('article').length===3&&!document.querySelector('progress[aria-label="Loop upload progress"]'));
  const progress=await page.evaluate(()=>{window.uploadObserver.disconnect();return window.uploadSnapshots;});
  assert.ok(progress.some(step=>step.count===1&&step.total===3),'First upload should paint before the batch ends');
  assert.ok(progress.some(step=>step.count===2&&step.total===3),'Second upload should paint before the batch ends');
  await page.getByRole('button',{name:'Generated samples',exact:true}).click();
  assert.match(await page.locator('[data-capture="library-count"]').innerText(),/^0 \/ 3 loops/);
  await page.getByRole('button',{name:'Uploaded samples',exact:true}).click();
  assert.match(await page.locator('[data-capture="library-count"]').innerText(),/^3 \/ 3 loops/);
  await page.locator('article').first().getByRole('button',{name:'Favorite',exact:true}).click();
  await page.getByText('Added to favorites',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Favorite samples',exact:true}).click();
  assert.match(await page.locator('[data-capture="library-count"]').innerText(),/^1 \/ 3 loops/);
  const historyButton = page.getByRole('button', {name:'Loop history', exact:true});
  const rows = page.locator('article');
  assert.equal(await page.getByRole('button', {name:'Advanced settings', exact:true}).count(), 0);
  const historyAtRight = await historyButton.evaluate(button =>
    Math.abs(button.getBoundingClientRect().right - button.parentElement.getBoundingClientRect().right) < 1);
  assert.equal(historyAtRight, true);
  await historyButton.click();
  await rows.first().waitFor();
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', {name:'Delete filtered samples', exact:true}).click();
  await page.getByText('Generated loops will appear here.', {exact:true}).waitFor();
  async function generateLoop() {
    const previous = await page.evaluate(() => document.querySelector('.output-name')?.textContent ?? null);
    await page.getByRole('button', {name:'Generate loop', exact:true}).click();
    await page.waitForFunction(name => {
      const current = document.querySelector('.output-name')?.textContent;
      return current && current !== name;
    }, previous);
    return page.locator('.output-name').textContent();
  }
  await page.getByRole('button', {name:'All samples', exact:true}).click();
  const generated = [];
  for (let i = 0; i < 3; i++) generated.unshift(await generateLoop());
  assert.equal(await rows.count(), 3, 'History leaves the saved library count unchanged');
  await historyButton.click();
  await page.waitForFunction(() => document.querySelectorAll('article').length === 3);
  assert.deepEqual(await rows.locator('.filename').allTextContents(), generated);
  const newest = await generateLoop();
  await rows.getByText(newest, {exact:true}).waitFor();
  assert.deepEqual(await rows.locator('.filename').allTextContents(), [newest, ...generated]);
  const newestRow = rows.first();
  await newestRow.getByRole('button', {name:'Favorite', exact:true}).click();
  await newestRow.getByRole('button', {name:'Remove favorite', exact:true}).waitFor();
  const [historyDownload] = await Promise.all([
    page.waitForEvent('download'),
    newestRow.getByRole('button', {name:`Download ${newest}`, exact:true}).click(),
  ]);
  assert.equal(historyDownload.suggestedFilename(), newest);
  assert.equal(await historyDownload.failure(), null);
  const saveName = generated[0];
  await rows.getByRole('button', {name:`Save ${saveName} to library`, exact:true}).click();
  await page.getByText('Loop saved to library', {exact:true}).waitFor();
  await newestRow.getByRole('button', {name:`${newest} saved to library`, exact:true}).waitFor();
  await page.getByRole('button', {name:'Favorite samples', exact:true}).click();
  await rows.getByText(newest, {exact:true}).waitFor();
  await page.getByRole('button', {name:'Generated samples', exact:true}).click();
  assert.deepEqual((await rows.locator('.filename').allTextContents()).sort(), [newest, saveName].sort());
  await page.reload();
  await historyButton.click();
  await rows.getByText(newest, {exact:true}).waitFor();
  assert.deepEqual(await rows.locator('.filename').allTextContents(), [newest, ...generated]);
  await newestRow.getByRole('button', {name:'Remove favorite', exact:true}).waitFor();
  await page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('audioSamplerDB', 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const transaction = db.transaction('audioFiles', 'readwrite');
    const store = transaction.objectStore('audioFiles');
    const source = store.getAll(IDBKeyRange.bound('history:', 'history;'));
    source.onsuccess = () => {
      const [fixture] = source.result;
      for (let i = 1; i <= 18; i++) {
        store.put({...fixture, id:`history:${String(i).padStart(15, '0')}:legacy`, name:`legacy-${i}.wav`});
      }
    };
    await new Promise((resolve, reject) => {
      transaction.oncomplete = resolve;
      transaction.onabort = () => reject(transaction.error);
    });
    db.close();
  });
  await page.reload();
  await historyButton.click();
  await page.waitForFunction(() => document.querySelectorAll('article').length === 20);
  assert.equal(await rows.last().locator('.filename').textContent(), 'legacy-3.wav');
  const latest = await generateLoop();
  await rows.getByText(latest, {exact:true}).waitFor();
  assert.equal(await rows.count(), 20);
  assert.equal(await rows.first().locator('.filename').textContent(), latest);
  assert.equal(await rows.last().locator('.filename').textContent(), 'legacy-4.wav');
  await page.getByRole('button', {name:'Generated samples', exact:true}).click();
  assert.deepEqual((await rows.locator('.filename').allTextContents()).sort(), [newest, saveName].sort());
  console.log('Library regression passed: 80 WAVs, worker export, zero full reads, stable previews, one bulk-delete transaction, incremental upload loader, filtered counts, save/favorite feedback, and 20-loop history retention.');
} finally {await browser?.close();if(server) await new Promise(resolve=>{server.httpServer.closeAllConnections?.();server.httpServer.close(resolve);});}
