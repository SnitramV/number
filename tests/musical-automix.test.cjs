const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
function setup(files=[]) {
    const c={console,Float32Array,Float64Array,setTimeout,clearTimeout,setInterval,clearInterval,
        localStorage:{getItem:()=>null},document:{getElementById:()=>null,addEventListener(){}}};
    c.window=c;c.MixMaster={};vm.createContext(c);
    for(const file of ['utils.js','audio-analysis-core.js','transition-planner.js',...files])
        vm.runInContext(fs.readFileSync(path.join(__dirname,'../js',file),'utf8'),c);
    return c;
}
function audio(bpm=123.45,phase=.137,duration=120,variable=false) {
    const sampleRate=4000,data=new Float32Array(sampleRate*duration);
    let time=phase,n=0;
    while(time<duration) {
        const start=Math.round(time*sampleRate),amplitude=n%4===0?1:.4;
        for(let j=0;j<160&&start+j<data.length;j++) data[start+j]=amplitude*Math.sin(j*2*Math.PI*90/sampleRate)*Math.exp(-j/25);
        time+=60/(variable?bpm*(1+Math.sin(time*.09)*.09):bpm);n++;
    }
    return {data,sampleRate,duration};
}
function deck(bpm=120,key='8A',confidence=.9) {
    const phase=.137,duration=180;
    return {bpm,key,keyConfidence:.9,pitchRange:8,duration,playableDuration:duration,trimStart:0,playbackRate:1,
        getCurrentTime:()=>0,analysis:{rhythm:{beatConfidence:confidence,tempoStable:true,downbeatConfidence:.8,downbeatOffset:0}},
        beatGrid:Array.from({length:Math.floor(duration*bpm/60)},(_,i)=>phase+i*60/bpm),
        waveformData:{peaks:Array.from({length:1000},()=>({rms:.2,low:.2}))}};
}

test('real attacks determine beat phase and fractional tempo without drift across two minutes',()=>{
    const core=setup().MixMaster.AudioAnalysisCore,{data,sampleRate,duration}=audio();
    const r=core.analyzeRhythm(data,sampleRate,duration,123.4);
    assert.ok(Math.abs(r.bpm-123.45)<.02,JSON.stringify(r));
    assert.ok(Math.abs(r.phase-.137)<.015);
    assert.ok(r.beatConfidence>.8&&r.tempoStable);
    assert.ok(r.downbeatConfidence>.3&&r.downbeatOffset===0);
    const grid=core.generateBeatGrid(r.bpm,duration,r.phase),last=grid.at(-1);
    const index=Math.round((last-.137)/(60/123.45));
    assert.ok(Math.abs(last-(.137+index*60/123.45))<.025);
});
test('silence and variable tempo do not receive reliable fixed-grid confidence',()=>{
    const core=setup().MixMaster.AudioAnalysisCore;
    const silence=core.analyzeRhythm(new Float32Array(4000*20),4000,20,120);
    assert.equal(silence.beatConfidence,0);assert.equal(silence.tempoStable,false);
    const a=audio(120,.13,120,true),r=core.analyzeRhythm(a.data,a.sampleRate,a.duration,120);
    assert.ok(r.beatConfidence<.55||!r.tempoStable,JSON.stringify(r));
});
test('a metronome with equal beat accents does not claim a downbeat',()=>{
    const core=setup().MixMaster.AudioAnalysisCore,a=audio(120,.13,60);
    // Normalize all attacks to identical amplitudes.
    for(let n=0;.13+n*.5<60;n++)if(n%4!==0){const s=Math.round((.13+n*.5)*4000);for(let j=0;j<160&&s+j<a.data.length;j++)a.data[s+j]*=2.5;}
    const r=core.analyzeRhythm(a.data,4000,60,120);
    assert.ok(r.beatConfidence>.8);assert.ok(r.downbeatConfidence<.3,JSON.stringify(r));
});
test('compatible tracks align bars with trim-aware coordinates and complete bar durations',()=>{
    const p=setup().MixMaster.TransitionPlanner,out=deck(),incoming=deck();
    out.trimStart=.06;out.playableDuration-=.06;incoming.trimStart=.1;incoming.playableDuration-=.1;
    const plan=p.create(out,incoming,9,{adaptive:true});
    assert.equal(plan.duration,8);assert.equal(plan.phraseAligned,true);
    assert.ok(p.bars(out).some(b=>Math.abs(b.position-plan.outroStart)<1e-8));
    assert.ok(p.bars(incoming).some(b=>Math.abs(b.position-plan.introStart)<1e-8));
    assert.ok(plan.outroStart+plan.duration<=out.playableDuration);
});
test('half/double time matching avoids extreme pitch changes',()=>{
    const p=setup().MixMaster.TransitionPlanner;
    const half=p.assessPair(deck(140),deck(70));assert.equal(half.shouldSync,true);
    assert.equal(half.tempoMultiplier,.5);assert.equal(half.targetRate,1);
    const double=p.assessPair(deck(70),deck(140));assert.equal(double.tempoMultiplier,2);assert.equal(double.targetRate,1);
});
test('distant tempos, uncertain rhythm, harmonic clashes and pitch limits restrict overlap',()=>{
    const p=setup().MixMaster.TransitionPlanner,out=deck();
    for(const incoming of [deck(95),deck(120,'8A',.2)]) {
        const policy=p.assessPair(out,incoming);assert.equal(policy.shouldSync,false);
        assert.ok(p.create(out,incoming,16,{adaptive:true}).duration<=2.5);
    }
    assert.ok(p.create(out,deck(120,'2B'),16,{adaptive:true}).duration<=4);
    const limited=deck(126);limited.pitchRange=2;assert.equal(p.assessPair(out,limited).shouldSync,false);
});
test('missing keys are uncertain rather than harmonic; explicit manual timing is preserved',()=>{
    const p=setup().MixMaster.TransitionPlanner,out=deck(),incoming=deck();incoming.keyConfidence=undefined;
    assert.equal(p.assessPair(out,incoming).harmonic,false);
    assert.ok(p.create(out,incoming,16,{adaptive:true}).duration<=8);
    incoming.analysis.rhythm.beatConfidence=0;
    const manual=p.create(out,incoming,12,{adaptive:true,manual:true});assert.equal(manual.duration,12);assert.equal(manual.policy,undefined);
});
test('vocal evidence is local, penalizes overlapping voices, and shortens unavoidable collisions',()=>{
    const p=setup().MixMaster.TransitionPlanner,out=deck(),incoming=deck();
    const metadata={aiBoundaries:{vocalWindows:[{start:0,end:180,score:.9}]}};
    const sparse={aiBoundaries:{vocalWindows:[{start:0,end:1.5,score:.9}]}};
    assert.equal(p.vocalAt(sparse,1),.9);assert.equal(p.vocalAt(sparse,4),null);
    const plan=p.create(out,incoming,12,{adaptive:true,outTrack:metadata,inTrack:metadata});
    assert.ok(plan.duration<=3);assert.match(plan.policy.reason,/vocais/);
    assert.ok(plan.outroStart+plan.duration<=180);
});
test('a valid outro cannot turn a missing intro into a structural boundary',()=>{
    const p=setup().MixMaster.TransitionPlanner,incoming=deck();incoming.trimStart=0;
    const track={aiBoundaries:{confidence:2,intro_start:null,outro_start:160}};
    assert.equal(p.intro(incoming,track),.137);
});
test('late musical planning never selects a bar already in the past',()=>{
    const p=setup().MixMaster.TransitionPlanner,out=deck(),incoming=deck();out.getCurrentTime=()=>179.2;
    const plan=p.create(out,incoming,16,{adaptive:true});
    assert.ok(plan.outroStart>=179.2);assert.ok(plan.outroStart+plan.duration<=180);
});
test('automatic execution and its preview suppress unsolicited loops and effects',()=>{
    const c=setup(['automix.js']),engine=new c.MixMaster.AutomixEngine({});
    const exec=engine._applyMusicalPolicy({volumeStyle:'sobrepor',effectVariant:'eco',loopBeats:8,filterStyle:'rise'},{mode:'short'});
    assert.equal(exec.volumeStyle,'gradual');assert.equal(exec.effectVariant,null);assert.equal(exec.loopBeats,0);
    assert.equal(exec.filterStyle,'nenhum');assert.equal(exec.skipEq,true);
    const preview=engine.getPreviewExecutionPlan(deck(),deck(95));assert.equal(preview.exec.skipEq,true);assert.equal(preview.policy.shouldSync,false);
});
test('cached rhythm upgrades transfer a bounded payload for a long recording',async()=>{
    const c=setup(['audio-analysis.js']);let payload,transfers;
    c.MixMaster.audioAnalysis.worker={terminate(){},postMessage(message,arrays){payload=message;transfers=arrays;
        c.MixMaster.audioAnalysis.worker.onmessage?.({data:{id:message.id,ok:true,result:{}}});}};
    // Avoid allocating a one-hour PCM buffer. Only the requested samples are read.
    const sample={getChannelData:()=>({}),sampleRate:48000,duration:3600};
    const pending=c.MixMaster.audioAnalysis.analyzeRhythm(sample,120);
    assert.equal(payload.mode,'rhythm');assert.equal(payload.regions.length,3);
    assert.ok(transfers.reduce((sum,b)=>sum+b.byteLength,0)<=60*4000*4);
    c.MixMaster.audioAnalysis._failWorker(new Error('test complete'));
    await assert.rejects(pending,/test complete/);
});

test('automatic bass handoff holds the outgoing bass down until silence and preserves manual EQ values',()=>{
    const c=setup(['automix.js']);const calls={A:[],B:[]};
    const param=id=>({cancelScheduledValues(t){calls[id].push(['cancel',t]);},
        setValueAtTime(v,t){calls[id].push(['set',v,t]);},linearRampToValueAtTime(v,t){calls[id].push(['ramp',v,t]);}});
    const app={engine:{currentTime:0},deckA:{id:'A',chain:{eq3:{low:param('A')}}},deckB:{id:'B',chain:{eq3:{low:param('B')}}}};
    const engine=new c.MixMaster.AutomixEngine(app);
    const mixer={eqValues:{A:{lo:2},B:{lo:-1}},setEQ(){}};
    engine._scheduleBassSwapEQ('A','B',8,mixer,10,'troca_grave_suave');
    assert.deepEqual(calls.A.at(-2),['set',-10,18]);
    assert.deepEqual(calls.A.at(-1),['set',2,18.01]);
    assert.deepEqual(calls.B[1],['set',-13,10]);
    assert.deepEqual(calls.B.at(-1),['set',-1,18.01]);
    assert.equal(mixer.eqValues.A.lo,2);assert.equal(mixer.eqValues.B.lo,-1);
});
