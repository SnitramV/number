const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const root = process.env.MIXMASTER_TEST_APP_PATH || path.join(__dirname, '..');
const profile = process.env.MIXMASTER_TEST_PROFILE;
if (!profile) throw new Error('Run through npm run test:electron');
app.setPath('userData', profile);
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.commandLine.appendSwitch('use-fake-ui-for-media-stream');
app.commandLine.appendSwitch('use-fake-device-for-media-stream');
BrowserWindow.prototype.show = function () {};
BrowserWindow.prototype.focus = function () {};
const errors = [];
app.on('web-contents-created', (_, wc) => {
    wc.on('console-message', details => { if (details.level === 'error') errors.push(details.message); });
    wc.on('render-process-gone', (_, details) => errors.push(`Renderer: ${details.reason}`));
});
require(path.join(root, 'electron', 'main.js'));
const timeout = setTimeout(() => { console.error('Electron smoke test timed out', errors); app.exit(1); }, 170000);

async function rendererTests(fixturePath) {
    const a = MixMaster.app;
    const checks = [];
    const check = (name, condition) => { if (!condition) throw new Error(name); checks.push(name); };
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    a.engine.setMasterVolume(0);
    check('startup', a.isInitialized && a.engine.ctx.state === 'running');
    check('key lock worklet registered', a.engine._soundTouchReady);
    check('default vibe weight', a.playlists.vibeWeight === 20);
    await WebAssembly.compile(new Uint8Array([0,97,115,109,1,0,0,0]));
    checks.push('CSP permits WebAssembly');
    await MixMaster.Storage.set(MixMaster.Storage.STORE_KV, 'audit_atomic', 'before');
    try { await MixMaster.Storage.setMany({ audit_atomic: 'after', audit_bad: () => {} }); }
    catch (_) { /* Expected structured-clone failure must roll back the entire transaction. */ }
    await wait(20);
    check('storage transaction rolls back all writes on failure', (await MixMaster.Storage.get(MixMaster.Storage.STORE_KV, 'audit_atomic')) === 'before');
    const embeddingEngine = MixMaster.embeddingEngine;
    MixMaster.embeddingEngine = null;
    const disk = await window.electronAPI.readAudioFile(fixturePath);
    const file = new File([disk.data], disk.name, { type: 'audio/wav' }); file._electronPath = fixturePath;
    const track = await a.library.addTrack(file);
    check('WAV import', !!track?.audioBuffer);
    await wait(250);
    check('import persists without embedding', (await MixMaster.Storage.getPlaylistsData()).tracks.some(t => t.id === track.id));
    const trackId = track.id;
    await a.playlists._reloadAudioFromDisk();
    check('reload preserves IDs without registry growth', a.playlists.trackRegistry.size === 1 && a.library.tracks.length === 1 && a.library.tracks[0].id === trackId);
    const d = a.deckA;
    await a.library._loadTrackToDeck(track, 'A'); await d.play(); await wait(150);
    const before = d.getCurrentTime(); d.setPitch(8);
    check('pitch keeps transport position', Math.abs(d.getCurrentTime() - before) < 0.02);
    check('pitch reschedules end', Math.abs(d.getScheduledStopTime() - (a.engine.currentTime + (d.playableDuration - before) / 1.08)) < 0.03);
    d.pause(); const paused = d.getCurrentTime(); await wait(50);
    check('pause', d.getCurrentTime() === paused); d.seek(0.5);
    check('seek', Math.abs(d.getCurrentTime() - d.playableDuration / 2) < 0.001);
    await d.setKeyLock(true); await d.play(); d.setPitch(-8);
    check('key lock matches source and processor rates', Math.abs(d.source.playbackRate.value - d.soundTouchNode.playbackRate.value) < 1e-6);
    d.stop(); await d.setKeyLock(false); d.setPitch(0); d.resetMarkers();
    d.trimStart = 0.25; d.playableDuration = d.duration - 0.25; d.loopIn = 0.2; d.loopOut = 0.4; d.loopActive = true;
    await d.play();
    check('loop accounts for trimmed silence', Math.abs(d.source.loopStart - 0.45) < 1e-8 && Math.abs(d.source.loopEnd - 0.65) < 1e-8);
    d.stop(); d.clear(); a.deckB.clear();
    const q1 = { ...track, id: 2001, name: 'Queue 1', fullName: 'queue1.wav' };
    const q2 = { ...track, id: 2002, name: 'Queue 2', fullName: 'queue2.wav' };
    a.automix.enabled = false; a.automix.gaplessEnabled = true; a.automix.autoplayEnabled = false;
    a.automix.setQueueFromPlaylist([q1, q2]); await a.automix.playQueueTrack(0);
    await wait(1250);
    check('gapless advances to second track', a.automix.queueIndex === 1 && a.deckB.isPlaying);
    a.automix.clearQueue(); a.deckA.clear(); a.deckB.clear();
    clearInterval(a.automix._monitorInterval);
    a.automix.enabled = true; a.automix.gaplessEnabled = false;
    a.automix.setQueueFromPlaylist([q1,q2]);
    await a.automix.playQueueTrack(0, { deckId: 'A' });
    await a.library._loadTrackToDeck(q2, 'B');
    await a.automix._scheduleAutomixIfReady();
    check('uncertain rhythm completes with a short transition instead of forced beatmatch',
        a.automix.queueIndex === 1 && a.deckB.isPlaying && !a.automix.lastPlan.policy.shouldSync && a.automix.lastPlan.duration <= 2.5);
    a.automix.clearQueue(); a.deckA.clear(); a.deckB.clear();
    a.automix.enabled = false; a.automix.gaplessEnabled = true;
    a.automix.setQueueFromPlaylist([q1,q2]);
    await a.automix.playQueueTrack(0, { deckId: 'A' });
    await a.library._loadTrackToDeck(q2, 'B');
    const scheduled = a.automix._scheduleAutomixIfReady();
    await wait(800); // Incoming source has been armed with a future start.
    a.deckA.seek(0.1);
    await Promise.race([scheduled, wait(500).then(() => { throw new Error('cancelled transition promise remained pending'); })]);
    check('seek cancels the armed incoming source', !a.deckB.isPlaying && !a.automix._automixScheduling);
    check('cancel restores outgoing crossfader', a.mixer.crossfaderPosition === 0);
    a.automix.clearQueue(); a.deckA.clear(); a.deckB.clear();
    const backup = await a.backup.buildBackupData();
    check('exported backup validates', a.backup.validateBackup(backup).ok);
    check('backup includes manual corrections', Object.hasOwn(backup, 'manualOverrides'));
    const empty = { version: 2, playlists: MixMaster.Storage.emptyPlaylistsData(), manualOverrides: { [fixturePath]: { bpm: 123, key: '8A' } } };
    const restored = await a.backup.importBackup({ text: async () => JSON.stringify(empty) });
    check('replace removes previous library and registry', restored && a.library.tracks.length === 0 && a.playlists.trackRegistry.size === 0);
    check('manual corrections restored', (await MixMaster.Storage.getManualTrackOverrides())[fixturePath].bpm === 123);
    await a.playlists.flushStorage();
    check('old tracks do not reappear after save', (await MixMaster.Storage.getPlaylistsData()).tracks.length === 0);
    check('restore original snapshot', await a.backup.importBackup({ text: async () => JSON.stringify(backup) }));
    check('restore reloads audio with stable IDs', a.library.tracks.length === 1 && a.library.tracks[0].id === trackId && a.playlists.trackRegistry.size === 1);
    // Verify the local model, with external requests blocked by the main test process.
    MixMaster.embeddingEngine = embeddingEngine;
    let preparedSamples = 0;
    let vocalScore;
    const inferWindow = embeddingEngine._inferWindow.bind(embeddingEngine);
    embeddingEngine._inferWindow = async (...args) => {
        const vector = await inferWindow(...args); vocalScore = vector.vocalScore; return vector;
    };
    const resampleWindow = embeddingEngine._resampleWindow.bind(embeddingEngine);
    embeddingEngine._resampleWindow = (...args) => {
        preparedSamples++;
        check('vibe renders only a short sample', args[2] <= 3);
        return resampleWindow(...args);
    };
    await d.loadTrack(track.audioBuffer, track.fullName, track.analysis);
    await d.play();
    const vibeQueuedDuringPlayback = embeddingEngine.computeEmbedding(track.audioBuffer);
    await wait(100);
    check('vibe does not prepare or run inference during playback', preparedSamples === 0 && embeddingEngine.pending.size === 0 && !embeddingEngine.worker);
    d.stop();
    const embedding = await vibeQueuedDuringPlayback;
    check('offline YAMNet inference', embedding?.length === 1024 && Array.from(embedding).every(Number.isFinite));
    check('YAMNet uses one WASM thread', embeddingEngine.workerThreads === 1);
    check('YAMNet reuses inference scores for bounded vocal evidence', Number.isFinite(vocalScore) && vocalScore >= 0 && vocalScore <= 1);
    const multipleSamples = a.engine.ctx.createBuffer(1, 44100 * 6, 44100);
    multipleSamples.getChannelData(0).fill(0.01);
    const preparedBefore = preparedSamples;
    const pooled = await embeddingEngine.computeEmbedding(multipleSamples);
    check('multi-sample vibe uses three separate bounded renders', pooled?.length === 1024 && preparedSamples - preparedBefore === 3);
    const vibeToggle = document.getElementById('setting-vibe-analysis');
    vibeToggle.checked = false; vibeToggle.dispatchEvent(new Event('change'));
    check('vibe control disables the worker and persists', !embeddingEngine.enabled && !embeddingEngine.worker && localStorage.getItem('mixmaster_vibe_analysis_enabled') === 'false');
    const quantize = document.getElementById('setting-quantize'); quantize.value = 'bar'; quantize.dispatchEvent(new Event('change'));
    check('quantization setting applies and persists', d.quantizeMode === 'bar' && a.deckB.quantizeMode === 'bar' && localStorage.getItem('mixmaster_quantize') === 'bar');
    await a.flushStorage();
    const workspace = a.workspaceWindows;
    workspace.popGroup('decks'); await wait(100);
    check('detached workspace', !!workspace.windows.decks && !!workspace.windows.decks.document.getElementById('decks-section'));
    workspace.mergeGroup('decks');
    check('workspace reunites', !!document.getElementById('decks-section'));
    return checks;
}

app.whenReady().then(async () => {
    try {
        const win = BrowserWindow.getAllWindows()[0];
        if (win.webContents.isLoading()) await new Promise(resolve => win.webContents.once('did-finish-load', resolve));
        for (let i = 0; i < 200; i++) {
            if (await win.webContents.executeJavaScript('!!(MixMaster.app?.spotify && MixMaster.app?.isInitialized)')) break;
            await new Promise(resolve => setTimeout(resolve, 100));
        }
        // Synthetic 1-second WAV. No user audio or user profile is read.
        const wav = Buffer.alloc(44 + 44100 * 2);
        wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVE', 8); wav.write('fmt ', 12);
        wav.writeUInt32LE(16,16); wav.writeUInt16LE(1,20); wav.writeUInt16LE(1,22); wav.writeUInt32LE(44100,24);
        wav.writeUInt32LE(88200,28); wav.writeUInt16LE(2,32); wav.writeUInt16LE(16,34); wav.write('data',36); wav.writeUInt32LE(wav.length-44,40);
        for (let i=0;i<44100;i++) wav.writeInt16LE(Math.round(Math.sin(i*440*2*Math.PI/44100)*5000),44+i*2);
        const fixture = path.join(profile, 'fixture.wav'); fs.writeFileSync(fixture,wav);
        win.webContents.session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_, callback) => callback({ cancel: true }));
        const customSuite = process.env.MIXMASTER_TEST_SUITE === 'automix';
        const runTests = customSuite ? require('../tests/automix-scenarios.cjs') : rendererTests;
        const checks = await win.webContents.executeJavaScript(`(${runTests.toString()})(${JSON.stringify(fixture)})`);
        if (!customSuite) {
        await win.webContents.executeJavaScript('MixMaster.app.flushStorage()');
        const reloaded = new Promise(resolve => win.webContents.once('did-finish-load', resolve));
        win.reload(); await reloaded;
        let persisted = false;
        for (let i=0;i<200;i++) {
            persisted = await win.webContents.executeJavaScript("!!(MixMaster.app?.spotify && MixMaster.app.library?.tracks.length === 1 && MixMaster.app.deckA.quantizeMode === 'bar' && MixMaster.app.library.history.length > 0 && MixMaster.embeddingEngine.enabled === false)");
            if (persisted) break;
            await new Promise(resolve=>setTimeout(resolve,100));
        }
        if (!persisted) throw new Error('Library, history or settings did not survive a reload');
        checks.push('library, history and settings survive restart');
        }
        if (errors.length) throw new Error(errors.join('\n'));
        console.log(`Electron: ${checks.length} checks passed\n${checks.map(c=>'ok '+c).join('\n')}`);
        clearTimeout(timeout); app.exit(0);
    } catch (error) { console.error(error.stack, errors); clearTimeout(timeout); app.exit(1); }
});
