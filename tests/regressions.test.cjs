const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function context(files, overrides = {}) {
    const values = new Map();
    const c = { console, setTimeout, clearTimeout, Float32Array, Map, Set,
        localStorage: { getItem: k => values.get(k) ?? null, setItem: (k,v) => values.set(k,v), removeItem: k => values.delete(k) },
        document: { getElementById: () => null, addEventListener() {} }, ...overrides };
    c.window = c; c.MixMaster = {};
    vm.createContext(c);
    for (const file of ['utils.js', 'transition-planner.js', ...files]) vm.runInContext(fs.readFileSync(path.join(__dirname, '../js', file), 'utf8'), c, { filename: file });
    return c;
}

function deckContext() {
    const c = context(['deck.js']);
    const gain = { value: 1, cancelScheduledValues() {}, setValueAtTime(v) { this.value = v; }, setTargetAtTime() {} };
    const engine = { currentTime: 10, createDeckChain: () => ({ gainNode: { gain }, input: {} }),
        ctx: { createBufferSource: () => ({ playbackRate: { value: 1 }, connect() {}, disconnect() {}, start() {}, stop(t) { this.stopAt = t; } }) } };
    const deck = new c.MixMaster.Deck(engine, 'A');
    deck.buffer = {}; deck.playableDuration = 120; deck.duration = 120;
    return { c, deck, engine };
}

test('pitch preserves position and reschedules both faster and slower playback', () => {
    const { deck, engine } = deckContext();
    deck.source = engine.ctx.createBufferSource(); deck.isPlaying = true; deck.startTime = 0;
    deck.setPitch(8);
    assert.equal(deck.getCurrentTime(), 10);
    assert.ok(Math.abs(deck.source.stopAt - (10 + 110 / 1.08)) < 1e-8);
    engine.currentTime = 20;
    const before = deck.getCurrentTime(); deck.setPitch(-8);
    assert.equal(deck.getCurrentTime(), before);
    assert.ok(Math.abs(deck.source.stopAt - (20 + (120 - before) / 0.92)) < 1e-8);
});

test('pitch preserves a source scheduled to start in the future', () => {
    const { deck, engine } = deckContext();
    deck.isPlaying = true; deck.startTime = 20; deck.pauseOffset = 5;
    deck.source = engine.ctx.createBufferSource(); deck.setPitch(8);
    assert.equal(deck.startTime, 20); assert.equal(deck.getCurrentTime(), 5);
});

test('concurrent Key Lock play calls create one source and a stop cancels pending play', async () => {
    const {deck,engine}=deckContext();let created=0;
    const create=engine.ctx.createBufferSource;
    engine.ctx.createBufferSource=()=>{created++;return create();};
    deck.keyLock=true;deck._ensureSoundTouchNode=()=>new Promise(resolve=>setTimeout(resolve,5));
    await Promise.all([deck.play(),deck.play()]);
    assert.equal(created,1);deck.stop();
    const pending=deck.play();deck.stop();await pending;
    assert.equal(created,1);assert.equal(deck.isPlaying,false);
});

test('loop coordinates include trimmed silence during play and scrub', async () => {
    const { deck } = deckContext();
    deck.trimStart = 2; deck.loopIn = 3; deck.loopOut = 4; deck.loopActive = true;
    await deck.play();
    assert.equal(deck.source.loopStart, 5); assert.equal(deck.source.loopEnd, 6);
    deck.scrubTo(3.5); await deck.commitScrub();
    assert.equal(deck.source.loopStart, 5); assert.equal(deck.source.loopEnd, 6);
});

test('quantization respects off, beat, bar and the buffer trim origin', () => {
    const { deck } = deckContext(); deck.bpm = 120; deck.beatGrid = [0.1]; deck.trimStart = 0.6;
    assert.equal(deck._quantizeTime(1.1, 'off'), 1.1);
    assert.ok(Math.abs(deck._quantizeTime(1.1, 'beat') - 1) < 1e-8);
    assert.ok(Math.abs(deck._quantizeTime(1.1, 'bar') - 1.5) < 1e-8);
});

test('backup merge remaps tracks, active playlist, ordering and transition references', () => {
    const c = context(['backup.js']); const b = new c.MixMaster.Backup({});
    const current = { tracks: [{ id: 1, fullName: 'A.wav' }], playlists: [], nextId: 2, activePlaylistId: null };
    const incoming = { tracks: [{ id: 1, fullName: 'B.wav' }, { id: 2, fullName: 'C.wav', source: 'spotify', localTrackId: 1 }],
        playlists: [{ id: 1, name: 'Importada', trackIds: [1,2], defaultOrder: [2,1], addedAt: {1: 100}, transitions: {'1::2': { preset: 'crossfade' }} }], activePlaylistId: 1 };
    const result = b._mergePlaylists(current, incoming);
    const pl = result.playlists[0]; const bt = result.tracks.find(t => t.fullName === 'B.wav'); const ct = result.tracks.find(t => t.fullName === 'C.wav');
    assert.equal(new Set(result.tracks.map(t => t.id)).size, 3);
    assert.equal(result.activePlaylistId, pl.id); assert.equal(pl.trackIds[0], bt.id);
    assert.equal(ct.localTrackId, bt.id); assert.equal(pl.defaultOrder[0], ct.id);
    assert.ok(pl.transitions[`${bt.id}::${ct.id}`]); assert.equal(pl.addedAt[bt.id], 100);
    assert.equal(b.validateBackup({ version: 2, playlists: result }).ok, true);
});

test('backup merge distinguishes same names at different paths and deduplicates same paths', () => {
    const c = context(['backup.js']); const b = new c.MixMaster.Backup({});
    const current = { tracks: [{id: 1, fullName:'A.wav', filePath:'C:\\music\\A.wav'}], playlists:[],nextId:2 };
    const incoming = { tracks: [{id:1,fullName:'A.wav',filePath:'D:/music/A.wav'}, {id:2,fullName:'A.wav',filePath:'c:/music/a.wav'}],playlists:[] };
    assert.equal(b._mergePlaylists(current,incoming).tracks.length,2);
});

test('backup rejects malformed structures, missing references and prototype pollution before writing', async () => {
    const c = context(['backup.js']); let writes = 0;
    c.MixMaster.Storage = { savePlaylistsData() { writes++; } };
    c.MixMaster.Utils.showNotification = () => {};
    const b = new c.MixMaster.Backup({});
    const invalid = {version:2,playlists:{playlists:'invalid'}};
    assert.equal(await b.importBackup({text:async()=>JSON.stringify(invalid)}),false); assert.equal(writes,0);
    assert.equal(b.validateBackup({version:2,playlists:{tracks:[],playlists:[{id:1,name:'Bad',trackIds:[55]}]}}).ok,false);
    assert.equal(b.validateBackup(JSON.parse('{"version":2,"__proto__":{},"playlists":{"tracks":[],"playlists":[]}}')).ok,false);
    assert.equal(b.validateBackup({version:2,playlists:{tracks:[],playlists:[],nextId:'invalid'}}).ok,false);
    assert.equal(b.validateBackup({version:2,playlists:{tracks:[],playlists:[]},learning:{lessons:'invalid'}}).ok,false);
});

test('worker failure, timeout and destroy settle outstanding analysis promises', async () => {
    const c = context(['audio-analysis.js'], { Worker: class { postMessage() {} terminate() {} } });
    const a = c.MixMaster.audioAnalysis;
    const buffer = {getChannelData:()=>new Float32Array(16),sampleRate:44100,duration:1};
    const p = a.analyze(buffer); const rejected = assert.rejects(p,/worker/); a.worker.onerror(); await rejected;
    assert.equal(a.pending.size,0);
    a._initWorker(); a.timeoutMs=5; await assert.rejects(a.analyze(buffer),/segundos/); assert.equal(a.pending.size,0);
    a._initWorker(); const p2=a.analyze(buffer); const rejected2=assert.rejects(p2,/encerrada/); a.destroy(); await rejected2;
});

test('storage migration preserves the legacy copy and retry marker on write failure', async () => {
    const c = context(['storage.js']); const s=c.MixMaster.Storage;
    c.localStorage.setItem('legacy','{"tracks":[]}'); let marked=false;
    s.get=async()=>null; s.set=async(store)=>{ if(store==='kv')throw new Error('QuotaExceeded'); marked=true; };
    await assert.rejects(s._migrateJsonFromLocalStorage('migrated','legacy','target','test'),/QuotaExceeded/);
    assert.equal(c.localStorage.getItem('legacy'),'{"tracks":[]}'); assert.equal(marked,false);
});

test('storage migration does not replace existing IDB data and preserves corrupt legacy JSON', async () => {
    const c=context(['storage.js']); const s=c.MixMaster.Storage; const writes=[];
    s.get=async(store)=>store==='kv'?{already:'saved'}:null; s.set=async(...args)=>writes.push(args);
    c.localStorage.setItem('legacy','{"old":true}');
    await s._migrateJsonFromLocalStorage('m','legacy','t','test');
    assert.equal(writes.some(([store])=>store==='kv'),false); assert.equal(c.localStorage.getItem('legacy'),null);
    c.localStorage.setItem('bad','{broken'); await s._migrateJsonFromLocalStorage('m2','bad','t','test');
    assert.equal(c.localStorage.getItem('bad'),'{broken');
});

test('markers for both decks survive rapid consecutive updates and export', async () => {
    const c=context(['track-markers.js']);let saved;
    c.MixMaster.Storage={getTrackMarkers:async()=>({}),saveTrackMarkers:async v=>{saved=v;}};
    const markers=new c.MixMaster.TrackMarkers({});await markers.init();
    markers.saveMarkersDebounced('A',{cuePoint:1});markers.saveMarkersDebounced('B',{cuePoint:2});
    await markers.exportAll(); assert.equal(saved.A.cuePoint,1);assert.equal(saved.B.cuePoint,2);
});

test('vibe uses its declared default in a fresh profile, while preserving an explicit zero', () => {
    const c=context(['playlists.js']);
    assert.equal(new c.MixMaster.PlaylistManager({}).vibeWeight,20);
    c.localStorage.setItem('mixmaster_vibe_weight','0');
    assert.equal(new c.MixMaster.PlaylistManager({}).vibeWeight,0);
});

test('cancelling a transition settles its promise and cancels delayed effects', async () => {
    const c=context(['automix.js']); const a=new c.MixMaster.AutomixEngine({engine:{currentTime:10}});
    let effect=false;const pending=a._scheduledPromise(()=>{});
    a._transitionTimer(()=>{effect=true;},5); a._automixScheduling=true;
    a._cancelScheduledTransition(); await pending;
    await new Promise(resolve=>setTimeout(resolve,15));
    assert.equal(effect,false);assert.equal(a._scheduleResolvers.size,0);assert.equal(a._automixScheduling,false);
});

test('Spotify network/authentication failures return structured errors', async () => {
    const {SpotifyApi}=require('../electron/spotify-api.js');
    const api=new SpotifyApi({getAccessToken:async()=>{throw new Error('Disconnected');}});
    assert.equal((await api.request('/me')).ok,false);
    assert.equal((await api.request(null)).ok,false);
    const safe=new SpotifyApi({getAccessToken:async()=> 'test-token'});
    assert.equal((await safe.request('https://example.invalid')).ok,false);
});

test('Spotify stops repeating a restricted audio endpoint during the session', async () => {
    const c=context(['spotify.js'],{navigator:{onLine:true}});let calls=0;
    c.electronAPI={spotify:{getAudioAnalysis:async()=>{calls++;return {ok:false,status:403,error:'Restricted'};}}};
    const spotify=new c.MixMaster.SpotifyManager({});spotify.connected=true;
    await spotify.fetchAudioAnalysis('track1');await spotify.fetchAudioAnalysis('track2');
    assert.equal(calls,1);assert.equal(spotify._restrictedAudio.has('analysis'),true);
});
