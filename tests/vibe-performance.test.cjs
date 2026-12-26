const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

function setup() {
    const workers = [];
    const config = { delay: 2 };
    class Worker {
        constructor() { workers.push(this); }
        postMessage(message) {
            this.message = message;
            setTimeout(() => {
                if (!this.terminated) this.onmessage({ data: { type: 'result', id: message.id, ok: true,
                    embeddings: [Array(1024).fill(0.25)] } });
            }, config.delay);
        }
        terminate() { this.terminated = true; }
    }
    const values = new Map();
    const c = { console, setTimeout, clearTimeout, Date, Float32Array, Map, WeakMap, Set, Worker,
        document: { getElementById: () => null },
        localStorage: { getItem: k => values.get(k) ?? null, setItem: (k,v) => values.set(k,v) } };
    c.window = c; c.MixMaster = {};
    vm.createContext(c);
    for (const file of ['utils.js', 'embedding-engine.js']) {
        vm.runInContext(fs.readFileSync(path.join(__dirname, '../js', file), 'utf8'), c);
    }
    const engine = c.MixMaster.embeddingEngine;
    engine._setProgressText = () => {};
    c.MixMaster.EmbeddingEngine.PLAYBACK_GRACE_MS = 0;
    c.MixMaster.EmbeddingEngine.MIN_COOLDOWN_MS = 0;
    c.MixMaster.app = { deckA: { isPlaying: false }, deckB: { isPlaying: false } };
    engine._resampleWindow = async () => new Float32Array(16000);
    return { c, engine, workers, config };
}

test('vibe worker is lazy; no preparation or inference runs while a deck plays', async () => {
    const { c, engine, workers } = setup();
    assert.equal(workers.length, 0);
    let prepared = 0;
    engine._resampleWindow = async () => { prepared++; return new Float32Array(16000); };
    c.MixMaster.app.deckA.isPlaying = true;
    const pending = engine.computeEmbedding({ duration: 300 });
    await wait(30);
    assert.equal(prepared, 0); assert.equal(workers.length, 0); assert.equal(engine.pending.size, 0);
    engine.setEnabled(false);
    assert.equal(await pending, null);
});

test('the whole preparation pipeline is serialized and duplicate jobs share the same promise', async () => {
    const { engine } = setup();
    let active = 0, peak = 0, prepared = 0;
    engine._resampleWindow = async () => {
        active++; peak=Math.max(peak,active);prepared++;
        await wait(3);active--;return new Float32Array(16000);
    };
    const first = { duration: 300 };
    const result = engine.computeEmbedding(first);
    assert.equal(engine.computeEmbedding(first),result);
    const all=await Promise.all([result,engine.computeEmbedding({duration:300}),engine.computeEmbedding({duration:300})]);
    assert.equal(peak,1); assert.equal(prepared,9);
    assert.ok(all.every(vector=>vector.length===1024));
    engine.setEnabled(false);
});

test('play immediately terminates an active inference; the queued analysis resumes after playback', async () => {
    const { c,engine,workers,config }=setup();config.delay=500;
    const result=engine.computeEmbedding({duration:300});
    while (!workers[0]?.message) await wait(2);
    c.MixMaster.app.deckA.isPlaying=true;engine.notifyPlaybackStarting();
    assert.equal(workers[0].terminated,true);assert.equal(engine.pending.size,0);
    const count=workers.length;await wait(20);assert.equal(workers.length,count);
    config.delay=1;c.MixMaster.app.deckA.isPlaying=false;
    assert.equal((await result).length,1024);assert.equal(workers.length,2);
    engine.setEnabled(false);
});

test('disabling analysis cancels an active job and the queued backlog', async () => {
    const {engine,workers,config}=setup();config.delay=500;
    const jobs=Array.from({length:5},()=>engine.computeEmbedding({duration:300}));
    while (!workers[0]?.message) await wait(2);
    engine.setEnabled(false);
    assert.ok((await Promise.all(jobs)).every(value=>value===null));
    assert.equal(workers.length,1);assert.equal(engine._queuedCount,0);assert.equal(engine.pending.size,0);
});

test('a five-minute stereo track only renders three short samples, never the entire buffer', async () => {
    const {c,engine}=setup();const lengths=[],offsets=[];
    c.OfflineAudioContext=class {
        constructor(channels,length,rate) { lengths.push(length);this.length=length;assert.equal(channels,1);assert.equal(rate,16000); }
        createBufferSource() { return { connect(){},start:(_when,offset,duration)=>{offsets.push(offset);assert.equal(duration,3);} }; }
        async startRendering() { return {getChannelData:()=>new Float32Array(this.length)}; }
    };
    // Restore the real short-window renderer instead of the stub from setup.
    delete engine._resampleWindow;
    const buffer={duration:300,sampleRate:44100,numberOfChannels:2,getChannelData(){throw new Error('Full-track copy');}};
    assert.equal((await engine.computeEmbedding(buffer)).length,1024);
    assert.deepEqual(lengths,[48000,48000,48000]);
    assert.deepEqual(offsets,[0,148.5,297]);
    engine.setEnabled(false);
});

test('structure samples cover both ends of a long track with a bounded inference count', async () => {
    const {engine}=setup();const samples=[];
    engine._inferWindow=async (_buffer,start,duration)=>{samples.push({start,duration});const vector=Array(1024).fill(0.25);vector.vocalScore=.7;return vector;};
    const result=await engine.computeStructureBoundaries({duration:300});
    assert.equal(result.confidence,0); // Cache a completed analysis even when no boundary is detected.
    assert.equal(samples.length,12);
    assert.ok(samples.every(s=>s.duration===1.5));
    assert.equal(samples[0].start,0);assert.equal(samples[5].start,43.5);
    assert.equal(samples[6].start,255);assert.equal(samples[11].start,298.5);
    assert.equal(result.vocalWindows.length,12);
    assert.ok(result.vocalWindows.every(window=>window.score===.7&&window.end-window.start===1.5));
});

test('background Python analysis is not launched during playback', async () => {
    const { c }=setup();let calls=0;
    vm.runInContext(fs.readFileSync(path.join(__dirname,'../js/automix.js'),'utf8'),c);
    c.electronAPI={analyzeAudioAI:async()=>{calls++;return {ok:true,data:{ok:true}};}};
    const app=c.MixMaster.app;app.deckA.isPlaying=true;
    const automix=new c.MixMaster.AutomixEngine(app);
    const fallback=await automix._fetchAIAnalysis({filePath:'test.wav',duration:180,bpm:120},null);
    assert.equal(calls,0);assert.equal(fallback.bpm,120);
});

test('cached vibe and a completed no-boundary result are not analyzed again', () => {
    const { c,engine,workers }=setup();let requested=0;
    vm.runInContext(fs.readFileSync(path.join(__dirname,'../js/library.js'),'utf8'),c);
    engine.computeEmbedding=()=>{requested++;return Promise.resolve(null);};
    engine.computeStructureBoundaries=()=>{requested++;return Promise.resolve(null);};
    const library=new c.MixMaster.Library({});
    library.tracks=[{audioBuffer:{duration:300},embedding:new Float32Array(1024),embeddingModel:c.MixMaster.EmbeddingEngine.MODEL_VERSION,
        aiBoundaries:{confidence:0,intro_start:null,outro_start:null},aiBoundariesModel:c.MixMaster.EmbeddingEngine.BOUNDARY_MODEL_VERSION}];
    library.analyzePendingVibes();
    assert.equal(requested,0);assert.equal(workers.length,0);
});
