const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function setup() {
    const c={console,setTimeout,clearTimeout,setInterval,clearInterval,Float32Array,Float64Array,Map,Set,
        localStorage:{getItem:()=>null},document:{getElementById:()=>null,addEventListener(){}}};c.window=c;c.MixMaster={};vm.createContext(c);
    for(const file of ['utils.js','transition-planner.js','automix.js'])vm.runInContext(fs.readFileSync(path.join(__dirname,'../js',file),'utf8'),c);
    const app={engine:{currentTime:0},deckA:{id:'A',isPlaying:true},deckB:{id:'B',isPlaying:false}};
    return {c,app,engine:new c.MixMaster.AutomixEngine(app),planner:c.MixMaster.TransitionPlanner};
}
function trackDeck(length=180,rate=1,trim=0) {
    return {buffer:{},duration:length+trim,playableDuration:length,trimStart:trim,bpm:120,playbackRate:rate,
        beatGrid:Array.from({length:Math.ceil((length+trim)*2)},(_,i)=>i*.5),
        getCurrentTime:()=>0,getRemainingTime:()=>length,getEffectiveBPM:()=>120*rate,
        waveformData:{peaks:Array.from({length:Math.round((length+trim)*10)},()=>({low:.5,rms:.5}))}};
}

test('flat energy keeps the closest safe beat instead of moving to the earliest beat',()=>{
    const {planner}=setup(),out=trackDeck(),incoming=trackDeck();
    const plan=planner.create(out,incoming,8);
    assert.equal(plan.outroStart,171.5);assert.equal(plan.source,'grade de batidas');
    assert.equal(planner.refine(out,170,100,172,8).position,170);
});
test('pitch and trim use consistent coordinates and both tracks cover the full fade',()=>{
    const {planner}=setup(),out=trackDeck(100,1.08,2),incoming=trackDeck(20,.94,1.2);
    const plan=planner.create(out,incoming,12);
    assert.ok(plan.outroStart+plan.duration*1.08<=100);
    assert.ok(plan.introStart+plan.duration*.94<=20);
    assert.ok(plan.introStart>=0&&plan.introStart<.5);
    assert.ok(out.beatGrid.includes(plan.outroStart+out.trimStart));
});
test('short tracks and late loading cannot create a fade longer than available audio',()=>{
    const {planner}=setup(),out=trackDeck(6),incoming=trackDeck(4);
    out.getCurrentTime=()=>5.2;
    const plan=planner.create(out,incoming,24);
    assert.ok(plan.duration>0&&plan.duration<.8);
    assert.ok(plan.outroStart>=5.2&&plan.outroStart+plan.duration<=6);
});
test('cached structural boundaries are used only in the late safe region',()=>{
    const {planner}=setup(),out=trackDeck(),incoming=trackDeck();
    const good=planner.create(out,incoming,8,{outTrack:{aiBoundaries:{confidence:2,outro_start:160}}});
    assert.equal(good.outroStart,160);assert.equal(good.source,'estrutura de áudio em cache');
    const bad=planner.create(out,incoming,8,{outTrack:{aiBoundaries:{confidence:2,outro_start:60}}});
    assert.ok(bad.outroStart>140);
});
test('an actual energy change can refine the fallback but remains beat-aligned and safe',()=>{
    const {planner}=setup(),out=trackDeck(),incoming=trackDeck();
    out.waveformData.peaks=out.waveformData.peaks.map((_,i)=>({low:i<1690?1:.1,rms:i<1690?1:.1}));
    const plan=planner.create(out,incoming,8);
    assert.equal(plan.outroStart,169);assert.equal(plan.source,'mudança de energia e batidas');
});
test('internal synchronous and asynchronous deck starts do not advance the queue',async()=>{
    const {engine,app}=setup();engine.queue=[{id:1,fullName:'one.wav'},{id:2,fullName:'two.wav'}];engine.queueIndex=0;
    const deck=app.deckB;deck.fileName='two.wav';deck.buffer={};deck.trackId=2;
    deck.play=()=>{deck.isPlaying=true;engine.onDeckPlay('B');};
    await engine._playDeckWithoutCancel(deck);assert.equal(engine.queueIndex,0);assert.equal(engine.activeDeck,'A');
    deck.play=async()=>{await wait(5);engine.onDeckPlay('B');};
    await engine._playDeckWithoutCancel(deck);assert.equal(engine.queueIndex,0);assert.equal(engine.activeDeck,'A');
});
test('when both decks play, the outgoing B deck remains active until handoff',()=>{
    const {engine,app}=setup();engine.activeDeck='B';engine.incomingDeck='A';app.deckA.isPlaying=app.deckB.isPlaying=true;
    engine._detectActiveDeckFromPlayback();assert.equal(engine.activeDeck,'B');assert.equal(engine.incomingDeck,'A');
});
test('preloading is deduplicated while asynchronous loading is in progress',async()=>{
    const {engine,app}=setup();let loads=0;engine.gaplessEnabled=false;
    engine.queue=[{id:1,fullName:'one.wav'},{id:2,fullName:'two.wav'}];engine.queueIndex=0;
    app.waveform={renderOverview(){}};
    app.library={async _loadTrackToDeck(track,id){loads++;await wait(20);Object.assign(app.deckB,{buffer:{},trackId:track.id,fileName:track.fullName});return true;}};
    await Promise.all(Array.from({length:8},()=>engine._preloadNextTrack()));
    assert.equal(loads,1);assert.equal(engine._preloadedIndex,1);
});
test('a stale preload cannot mark a different deck pair as ready',async()=>{
    const {engine,app}=setup();engine.gaplessEnabled=false;
    engine.queue=[{id:1,fullName:'one.wav'},{id:2,fullName:'two.wav'}];engine.queueIndex=0;
    app.waveform={renderOverview(){}};app.library={async _loadTrackToDeck(){await wait(10);return true;}};
    const pending=engine._preloadNextTrack();engine.activeDeck='B';engine.incomingDeck='A';await pending;
    assert.equal(engine._preloadedIndex,-1);
});
test('live planning never waits for remote audio analysis',async()=>{
    const {engine}=setup();engine.crossfadeDuration=8;
    engine._loadSpotifyAnalysis=()=>{throw new Error('Network must not block playback');};
    engine._fetchAIAnalysis=()=>{throw new Error('Models must not block playback');};
    const plan=await engine._buildAutomixPlan(trackDeck(),trackDeck(),null,null);
    assert.ok(plan.duration>0);assert.ok(plan.outroStart>=0);
});
test('track identity disambiguates equal filenames from different files',()=>{
    const {engine}=setup();const deck={buffer:{},trackId:10,fileName:'same.mp3'};
    assert.equal(engine._deckHasTrack(deck,{id:11,fullName:'same.mp3'}),false);
    assert.equal(engine._deckHasTrack(deck,{id:10,fullName:'same.mp3'}),true);
});

test('an interrupted asynchronous deck start cancels its transition',async()=>{
    const {engine,app}=setup();app.deckB.play=async()=>false;
    const token=engine._scheduleToken;
    await engine._playDeckWithoutCancel(app.deckB);
    assert.ok(engine._scheduleToken>token);assert.equal(engine.isTransitioning,false);
});

test('the fader display follows the audio clock instead of jumping when a future mix is armed',()=>{
    const {engine,app}=setup();let audioChanges=0;
    app.mixer={crossfaderPosition:0,setCrossfader(){audioChanges++;}};
    engine._pendingJoin={inId:'B',startAt:10,duration:4,previousCrossfader:0};
    engine._updateScheduledFaderState();assert.equal(app.mixer.crossfaderPosition,0);
    app.engine.currentTime=12;engine._updateScheduledFaderState();assert.equal(app.mixer.crossfaderPosition,50);
    app.engine.currentTime=14;engine._updateScheduledFaderState();assert.equal(app.mixer.crossfaderPosition,100);
    assert.equal(audioChanges,0);
});

test('editing the current pair invalidates its scheduled plan without affecting other pairs',()=>{
    const {c,app}=setup();let invalidations=0;
    vm.runInContext(fs.readFileSync(path.join(__dirname,'../js/playlists.js'),'utf8'),c);
    app.automix={queue:[{id:1},{id:2},{id:3}],queueIndex:0,_getNextQueueIndex:()=>1,invalidatePlan:()=>invalidations++};
    const playlists=new c.MixMaster.PlaylistManager(app);playlists.activePlaylistId=7;
    playlists.playlists=[{id:7,transitions:{}}];playlists._saveToStorage=()=>{};
    playlists.setTransitionPreset(7,1,2,'crossfade');playlists.updateTransitionParam(7,1,2,'durationBars',4);
    assert.equal(invalidations,2);
    playlists.setTransitionPreset(7,2,3,'crossfade');assert.equal(invalidations,2);
});
