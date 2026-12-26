module.exports = async function automixScenarios() {
    const app = MixMaster.app, auto = app.automix;
    const checks = [], wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    const check = (name, condition) => { if (!condition) throw new Error(name); checks.push(name); };
    app.engine.setMasterVolume(0); MixMaster.embeddingEngine.setEnabled(false);
    const loadTrack = app.library._loadTrackToDeck.bind(app.library);
    function track(id, duration) {
        const buffer = app.engine.ctx.createBuffer(1, 44100*duration, 44100);
        const data = buffer.getChannelData(0);
        for (let i=0;i<data.length;i++) data[i]=Math.sin(i*440*2*Math.PI/44100)*.15;
        const beatGrid=Array.from({length:Math.ceil(duration*2)},(_,i)=>i/2);
        const waveformData={peaks:Array.from({length:120},()=>({min:-.15,max:.15,rms:.1,low:.1,mid:.1,high:.1})),length:120};
        return {id,name:`Scenario ${id}`,fullName:`scenario-${id}.wav`,duration,bpm:120,key:'8A',keyConfidence:1,energy:.5,
            introBpm:120,outroBpm:120,audioBuffer:buffer,analysis:{bpm:120,key:'8A',keyConfidence:1,energy:.5,waveformData,beatGrid,trackRms:.1}};
    }
    async function reset() {
        clearInterval(auto._monitorInterval);auto.clearQueue();app.deckA.clear();app.deckB.clear();
        await app.deckA.setKeyLock(false);await app.deckB.setKeyLock(false);app.deckA.setPitch(0);app.deckB.setPitch(0);
        auto.repeatMode='off';auto.autoplayEnabled=false;auto.enabled=true;auto.gaplessEnabled=false;auto.crossfadeDuration=2;
        app.playlists.playlists=[];app.playlists.activePlaylistId=null;app.trackMarkers._cache={};
        app.library._loadTrackToDeck=loadTrack;
    }
    let sequence=10000;
    async function run(name,{gapless=false,start='A',delay=0,manual=false,loop=false,plain=false,pitch=0}={}) {
        await reset();
        const tracks=Array.from({length:3},()=>track(sequence++,gapless?2:plain?3:6));
        app.library.tracks=tracks;
        auto.enabled=!gapless&&!manual&&!plain;auto.gaplessEnabled=gapless;auto.crossfadeDuration=gapless||manual?0:plain?1:2;
        if(manual) {
            const config={preset:'personalizado',durationBars:1,volume:'gradual',eq:'nenhum',filter:'nenhum',effects:'nenhum',loop:loop?4:0,beatMatch:false};
            app.playlists.playlists=[{id:999,name:'Manual',trackIds:tracks.map(t=>t.id),transitions:{
                [`${tracks[0].id}::${tracks[1].id}`]:config,
                [`${tracks[1].id}::${tracks[2].id}`]:{...config,preset:'sem_transicao'}
            }}];app.playlists.activePlaylistId=999;
        }
        const loads=new Map();
        app.library._loadTrackToDeck=async(t,id,options)=>{
            loads.set(t.id,(loads.get(t.id)||0)+1);
            if(delay)await wait(delay);
            return loadTrack(t,id,options);
        };
        const completed=[];
        const listener=event=>completed.push({id:event.track.id,deck:event.deck});
        auto.on('transitionComplete',listener);
        auto.setQueueFromPlaylist(tracks);await auto.playQueueTrack(0,{deckId:start});
        (start==='A'?app.deckA:app.deckB).setPitch(pitch);auto._startMonitor();
        const deadline=Date.now()+22000;
        try {
            while(completed.length<2&&Date.now()<deadline) {
                if(auto.queueIndex!==completed.length)throw new Error(`${name}: queue advanced before handoff (${auto.queueIndex}/${completed.length})`);
                await wait(40);
            }
            check(`${name}: two consecutive automatic handoffs`,completed.length===2&&completed[0].id===tracks[1].id&&completed[1].id===tracks[2].id);
            check(`${name}: alternating decks stay consistent`,completed[0].deck!==undefined&&completed[0].deck!==start&&completed[1].deck===start&&auto.activeDeck===start);
            check(`${name}: preload runs only once per track`,Array.from(loads.values()).every(count=>count===1));
            if(!gapless&&!manual&&!plain)check(`${name}: planned fade fits within outgoing audio`,auto.lastPlan.outroStart+auto.lastPlan.duration*auto.lastPlan.outRate<=6);
        }finally{auto.off('transitionComplete',listener);clearInterval(auto._monitorInterval);auto.clearQueue();app.deckA.clear();app.deckB.clear();}
    }
    await run('gapless A-B-A',{gapless:true});
    await run('automix B-A-B with pitch',{start:'B',pitch:8});
    await run('automix with slow preload',{delay:450});
    await run('manual override and zero-duration transition',{manual:true});
    await run('manual loop during scheduled transition',{manual:true,loop:true});
    await run('plain crossfade without automix',{plain:true});
    async function rhythmicTrack(id,bpm,phase) {
        const result=track(id,32),buffer=app.engine.ctx.createBuffer(1,16000*32,16000),data=buffer.getChannelData(0);
        for(let beat=0;phase+beat*60/bpm<32;beat++) {
            const start=Math.round((phase+beat*60/bpm)*16000),amplitude=beat%4===0?.7:.28;
            for(let i=0;i<640&&start+i<data.length;i++) data[start+i]=amplitude*Math.sin(i*2*Math.PI*90/16000)*Math.exp(-i/100);
        }
        const rhythm=await MixMaster.audioAnalysis.analyzeRhythm(buffer,bpm);
        const waveform=MixMaster.AudioAnalysisCore.computeWaveformData(data,16000);
        result.bpm=result.introBpm=result.outroBpm=rhythm.bpm;
        result.audioBuffer=buffer;
        result.analysis={...result.analysis,bpm:rhythm.bpm,rhythm,waveformData:waveform.waveformData,
            beatGrid:MixMaster.AudioAnalysisCore.generateBeatGrid(rhythm.bpm,32,rhythm.phase)};
        return result;
    }
    await reset();
    const musical=[await rhythmicTrack(sequence++,120,.137),await rhythmicTrack(sequence++,124,.283)];
    app.library.tracks=musical;
    auto.setQueueFromPlaylist(musical);await auto.playQueueTrack(0,{deckId:'A'});
    app.deckA.seek(.7);await loadTrack(musical[1],'B');
    const musicalMix=auto._scheduleAutomixIfReady();await wait(150);
    const musicalPlan=auto.lastPlan;
    check('measured attacks enable conservative pitch-preserving beatmatch',musicalPlan.policy.shouldSync&&app.deckB.keyLock);
    check('fractional BPM synchronization is accurate',Math.abs(app.deckB.getEffectiveBPM()-app.deckA.getEffectiveBPM())<.01);
    check('musical join uses downbeats on both tracks',musicalPlan.phraseAligned &&
        MixMaster.TransitionPlanner.bars(app.deckA).some(b=>Math.abs(b.position-musicalPlan.outroStart)<.001) &&
        MixMaster.TransitionPlanner.bars(app.deckB).some(b=>Math.abs(b.position-musicalPlan.introStart)<.001));
    await musicalMix;
    check('musical transition advances to the correct incoming deck',auto.queueIndex===1&&auto.activeDeck==='B'&&app.deckB.isPlaying);
    auto.clearQueue();
    await loadTrack(track(sequence++,6),'B');
    check('loading another track clears pitch inherited from automatic synchronization',app.deckB.pitchValue===0);
    app.deckB.setPitch(3);await loadTrack(track(sequence++,6),'B');
    check('loading another track preserves an explicit manual pitch adjustment',app.deckB.pitchValue===3);
    await reset();
    // Render the actual AudioParam automation, not just its drawn preview.
    const offline=new OfflineAudioContext(1,44100*8,44100),gains=[offline.createGain(),offline.createGain()];
    gains[0].gain.value=1;gains[1].gain.value=0;
    for(let i=0;i<2;i++) {
        const oscillator=offline.createOscillator(),level=offline.createGain();oscillator.frequency.value=i?330:220;level.gain.value=.15;
        oscillator.connect(level);level.connect(gains[i]);gains[i].connect(offline.destination);oscillator.start();
    }
    const renderEngine=new MixMaster.AutomixEngine({engine:{currentTime:0}});
    const renderMixer={decks:{A:{crossfaderGain:gains[0]},B:{crossfaderGain:gains[1]}},volumes:{A:100,B:100},
        setVolume(){},_getEqualPowerCurves:seconds=>app.mixer._getEqualPowerCurves(seconds)};
    renderEngine._scheduleVolumeEnvelope('A','B',renderMixer,2,4,'gradual',120);
    const rendered=(await offline.startRendering()).getChannelData(0);
    const rmsAt=time=>{let sum=0;for(let i=Math.round(time*44100);i<Math.round((time+.2)*44100);i++)sum+=rendered[i]*rendered[i];return Math.sqrt(sum/(44100*.2));};
    const levels=[rmsAt(1),rmsAt(3.8),rmsAt(6.5)];
    check('rendered crossfade retains power without a central volume hole',Math.max(...levels)/Math.min(...levels)<1.03);
    let peak=0,jump=0;for(let i=1;i<rendered.length;i++){peak=Math.max(peak,Math.abs(rendered[i]));jump=Math.max(jump,Math.abs(rendered[i]-rendered[i-1]));}
    check('rendered crossfade has finite audio without clipping or discontinuities',rendered.every(Number.isFinite)&&peak<1&&jump<.03);
    const skipTracks=[track(sequence++,6),track(sequence++,6)];app.library.tracks=skipTracks;
    auto.setQueueFromPlaylist(skipTracks);await auto.playQueueTrack(0,{deckId:'A'});
    auto.skipToNext();
    const skipDeadline=Date.now()+500;
    while(!app.deckB.isPlaying&&Date.now()<skipDeadline)await wait(10);
    check('manual next starts the incoming deck immediately',app.deckB.isPlaying);
    while(auto.isTransitioning&&Date.now()<skipDeadline+5000)await wait(20);
    check('manual next finalizes the correct queue item',auto.queueIndex===1&&auto.activeDeck==='B');
    await reset();
    const cancelTracks=[track(sequence++,6),track(sequence++,6)];app.library.tracks=cancelTracks;
    auto.setQueueFromPlaylist(cancelTracks);await auto.playQueueTrack(0,{deckId:'A'});await loadTrack(cancelTracks[1],'B');
    const pending=auto._scheduleAutomixIfReady();
    await wait(50);
    const toggle=document.getElementById('automix-toggle');toggle.checked=false;toggle.dispatchEvent(new Event('change'));
    await pending;
    check('turning automix off cancels a scheduled transition',auto._automixScheduledForIndex===-1&&!auto._pendingJoin&&!app.deckB.isPlaying);
    await reset();
    const repeated=track(sequence++,2);app.library.tracks=[repeated];auto.repeatMode='one';
    auto.setQueueFromPlaylist([repeated,track(sequence++,2)]);await auto.playQueueTrack(0,{deckId:'A'});auto._startMonitor();
    await wait(4300);
    check('repeat-one does not arm or play the next track',auto.queueIndex===0&&app.deckA.isPlaying&&!app.deckB.isPlaying&&auto._automixScheduledForIndex===-1);
    await reset();
    return checks;
};
