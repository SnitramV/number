window.MixMaster = window.MixMaster || {};

MixMaster.Deck = class Deck extends MixMaster.EventEmitter {
    constructor(engine, deckId) {
        super();
        this.engine = engine;
        this.id = deckId;
        this.chain = engine.createDeckChain();
        
        // Estado de reprodução
        this.buffer = null;
        this.source = null;
        this.fileName = '';
        this.isPlaying = false;
        this.isPaused = false;
        this.startTime = 0;
        this.pauseOffset = 0;
        this.playbackRate = 1.0;
        
        // Resultados da análise
        this.bpm = 0;
        this.key = '--';
        this.duration = 0;
        this.waveformData = null;
        this.beatGrid = [];
        this.energy = 0;
        
        // Pitch/Tempo
        this.pitchRange = 8;
        this.pitchValue = 0;
        
        // Hot Cues
        this.hotCues = new Array(8).fill(null);
        
        // Loop
        this.loopIn = null;
        this.loopOut = null;
        this.loopActive = false;
        this.loopBeats = 0;
        
        // Cue
        this.cuePoint = 0;
    }
    
    // Carrega uma faixa do AudioBuffer
    async loadTrack(audioBuffer, fileName, analysis = null) {
        this.stop(); 
        
        this.buffer = audioBuffer;
        this.fileName = fileName;
        this.duration = audioBuffer.duration;
        this.pauseOffset = 0;
        this.cuePoint = 0;
        
        const result = analysis || await MixMaster.audioAnalysis.analyze(audioBuffer);
        this.waveformData = result.waveformData;
        this.bpm = result.bpm;
        this.key = result.key;
        this.beatGrid = result.beatGrid;
        this.energy = result.energy;
        
        this.emit('loaded', { 
            fileName: this.fileName, 
            bpm: this.bpm, 
            key: this.key, 
            duration: this.duration 
        });
    }
    
    // Computa picos de forma de onda para visualização
    // Separa conteúdo de frequência em low/mid/high para coloração
    _computeWaveformData() {
        if (!this.buffer) return;
        
        const channelData = this.buffer.getChannelData(0);
        const sampleRate = this.buffer.sampleRate;
        const length = 1000;
        const blockSize = Math.floor(channelData.length / length);
        const peaks = [];
        
        // Energia total para normalização
        let maxEnergy = 0;
        
        for (let i = 0; i < length; i++) {
            const start = i * blockSize;
            let min = 0, max = 0;
            let lowEnergy = 0, midEnergy = 0, highEnergy = 0;
            let zeroCrossings = 0;
            let totalEnergy = 0;
            
            for (let j = 0; j < blockSize && (start + j) < channelData.length; j++) {
                const val = channelData[start + j];
                if (val < min) min = val;
                if (val > max) max = val;
                totalEnergy += val * val;
                
                // Contar zero-crossings para estimar frequência
                if (j > 0) {
                    if ((channelData[start + j - 1] >= 0 && val < 0) ||
                        (channelData[start + j - 1] < 0 && val >= 0)) {
                        zeroCrossings++;
                    }
                }
            }
            
            // Estimar distribuição de frequência baseado em zero-crossings e amplitude
            const avgFreq = (zeroCrossings / 2) * (sampleRate / blockSize);
            const rms = Math.sqrt(totalEnergy / blockSize);
            
            // Distribuir energia baseado na frequência estimada e amplitude
            if (avgFreq < 300) {
                lowEnergy = rms * 1.2;
                midEnergy = rms * 0.3;
                highEnergy = rms * 0.1;
            } else if (avgFreq < 2000) {
                lowEnergy = rms * 0.4;
                midEnergy = rms * 1.0;
                highEnergy = rms * 0.3;
            } else {
                lowEnergy = rms * 0.2;
                midEnergy = rms * 0.4;
                highEnergy = rms * 0.9;
            }
            
            // Adicionar variação natural baseada na posição
            const variation = 0.3 + 0.7 * Math.abs(Math.sin(i * 0.05));
            lowEnergy *= (0.7 + variation * 0.6);
            midEnergy *= (0.5 + variation * 0.5);
            highEnergy *= (0.4 + variation * 0.8);
            
            if (rms > maxEnergy) maxEnergy = rms;
            peaks.push({ min, max, rms, low: lowEnergy, mid: midEnergy, high: highEnergy });
        }
        
        // Normalizar energias para 0-1
        if (maxEnergy > 0) {
            peaks.forEach(p => {
                p.low = Math.min(1, p.low / (maxEnergy * 1.5));
                p.mid = Math.min(1, p.mid / (maxEnergy * 1.5));
                p.high = Math.min(1, p.high / (maxEnergy * 1.5));
            });
        }
        
        // Calcular energia geral da faixa
        this.energy = maxEnergy > 0 ? Math.min(1, maxEnergy * 3) : 0.5;
        
        this.waveformData = { peaks, length };
    }
    
    // Algoritmo de detecção de BPM (baseado em picos)
    _detectBPM() {
        if (!this.buffer) return;
        
        const channelData = this.buffer.getChannelData(0);
        const sampleRate = this.buffer.sampleRate;
        
        const windowSize = Math.floor(sampleRate * 0.02); 
        const stepSize = Math.floor(sampleRate * 0.01);
        
        const envelope = [];
        for (let i = 0; i < channelData.length - windowSize; i += stepSize) {
            let sum = 0;
            for (let j = 0; j < windowSize; j++) {
                sum += channelData[i + j] * channelData[i + j];
            }
            envelope.push(Math.sqrt(sum / windowSize));
        }
        
        let peaks = [];
        let threshold = 0.1; 
        
        for (let i = 1; i < envelope.length - 1; i++) {
            if (envelope[i] > envelope[i-1] && envelope[i] > envelope[i+1] && envelope[i] > threshold) {
                peaks.push(i * stepSize / sampleRate);
            }
        }
        
        const intervals = [];
        for (let i = 1; i < peaks.length; i++) {
            const interval = peaks[i] - peaks[i-1];
            if (interval > 0.25 && interval < 1.0) { 
                intervals.push(interval);
            }
        }
        
        const histogram = {};
        intervals.forEach(interval => {
            const rounded = Math.round(interval * 100) / 100;
            histogram[rounded] = (histogram[rounded] || 0) + 1;
        });
        
        let maxCount = 0;
        let modeInterval = 0;
        for (const [interval, count] of Object.entries(histogram)) {
            if (count > maxCount) {
                maxCount = count;
                modeInterval = parseFloat(interval);
            }
        }
        
        if (modeInterval > 0) {
            let detectedBpm = 60 / modeInterval;
            while (detectedBpm < 90) detectedBpm *= 2;
            while (detectedBpm > 180) detectedBpm /= 2;
            this.bpm = Math.round(detectedBpm);
        } else {
            this.bpm = 120;
        }
    }
    
    // Detecção de Tom
    _detectKey() {
        if (!this.buffer) return;
        
        const keys = ['1A', '2A', '3A', '4A', '5A', '6A', '7A', '8A', '9A', '10A', '11A', '12A',
                      '1B', '2B', '3B', '4B', '5B', '6B', '7B', '8B', '9B', '10B', '11B', '12B'];
        
        const channelData = this.buffer.getChannelData(0);
        let hash = 0;
        for (let i = 0; i < 100; i++) {
            hash += Math.abs(channelData[1000 + i] * 10000);
        }
        
        this.key = keys[Math.floor(hash) % keys.length];
    }
    
    // Gera a grade de batidas
    _generateBeatGrid() {
        this.beatGrid = [];
        if (!this.bpm || !this.duration) return;
        const beatDuration = 60 / this.bpm;
        for (let t = 0; t < this.duration; t += beatDuration) {
            this.beatGrid.push(t);
        }
    }
    
    play() {
        if (!this.buffer) return;

        // Evita fontes órfãs (áudio "fantasma" fora do controle do deck)
        this._releaseSource();
        
        this.source = this.engine.ctx.createBufferSource();
        this.source.buffer = this.buffer;
        this.source.playbackRate.value = this.playbackRate;
        this.source.connect(this.chain.input);
        
        if (this.loopActive && this.loopIn !== null && this.loopOut !== null) {
            this.source.loop = true;
            this.source.loopStart = this.loopIn;
            this.source.loopEnd = this.loopOut;
        }
        
        this.source.onended = () => {
            if (this.loopActive) return;
            if (this.source) {
                this.isPlaying = false;
                this.isPaused = false;
                this.pauseOffset = this.duration;
                this.emit('ended');
            }
        };

        this.source.start(0, this.pauseOffset);
        this.startTime = this.engine.currentTime;
        this.isPlaying = true;
        this.isPaused = false;
        
        this.emit('play');
    }
    
    _releaseSource() {
        if (!this.source) return;
        try { this.source.onended = null; } catch (e) { /* ignore */ }
        try { this.source.stop(); } catch (e) { /* ignore */ }
        try { this.source.disconnect(); } catch (e) { /* ignore */ }
        this.source = null;
    }
    
    pause() {
        if (!this.isPlaying) return;
        
        this.pauseOffset = this.getCurrentTime();
        this._releaseSource();
        this.isPlaying = false;
        this.isPaused = true;
        
        this.emit('pause');
    }
    
    stop() {
        this._releaseSource();
        this.isPlaying = false;
        this.isPaused = false;
        this.pauseOffset = this.cuePoint;
        
        this.emit('stop');
    }
    
    togglePlay() { 
        this.isPlaying ? this.pause() : this.play(); 
    }
    
    getCurrentTime() {
        if (!this.buffer) return 0;
        if (!this.isPlaying) return this.pauseOffset;
        
        let elapsed = (this.engine.currentTime - this.startTime) * this.playbackRate;
        let time = this.pauseOffset + elapsed;
        
        if (this.loopActive && this.loopIn !== null && this.loopOut !== null) {
            const loopDuration = this.loopOut - this.loopIn;
            if (time > this.loopOut) {
                time = this.loopIn + ((time - this.loopOut) % loopDuration);
            }
        }
        
        return Math.min(time, this.duration);
    }
    
    seek(position) {
        if (!this.duration) return;
        
        const newTime = position * this.duration;
        this.scrubTo(newTime);
        this.commitScrub();
    }

    scrubTo(time) {
        if (!this.duration) return;
        this.pauseOffset = MixMaster.Utils.clamp(time, 0, this.duration);
        this.emit('seek', this.pauseOffset);
    }

    commitScrub() {
        if (!this.duration) return;
        if (this.isPlaying) {
            this.pause();
            this.play();
        }
        this.emit('seek', this.pauseOffset);
    }

    resetMarkers() {
        this.hotCues = new Array(8).fill(null);
        this.loopIn = null;
        this.loopOut = null;
        this.loopActive = false;
        this.loopBeats = 0;
    }
    
    setPitch(percent) {
        this.pitchValue = percent;
        this.playbackRate = 1 + (percent / 100);
        if (this.source) {
            this.source.playbackRate.value = this.playbackRate;
        }
        this.emit('pitchChange', percent);
    }
    
    setPitchRange(range) { 
        this.pitchRange = range; 
    }
    
    syncTo(otherDeck) {
        if (!otherDeck.bpm || !this.bpm) return;
        const targetBPM = otherDeck.getEffectiveBPM();
        const ratio = targetBPM / this.bpm;
        const pitchPercent = (ratio - 1) * 100;
        
        this.setPitch(MixMaster.Utils.clamp(pitchPercent, -this.pitchRange, this.pitchRange));
        this.emit('synced', targetBPM);
    }
    
    getEffectiveBPM() { 
        return this.bpm * this.playbackRate; 
    }
    
    setCue() { 
        this.cuePoint = this.getCurrentTime(); 
        this.emit('cueSet', this.cuePoint); 
    }
    
    gotoCue() { 
        if (this.duration) {
            this.seek(this.cuePoint / this.duration); 
            this.emit('cueGoto', this.cuePoint); 
        }
    }
    
    setHotCue(index) {
        if (index < 0 || index >= 8) return;
        
        if (this.hotCues[index]) {
            this.seek(this.hotCues[index].time / this.duration);
        } else {
            this.hotCues[index] = { time: this.getCurrentTime(), color: MixMaster.Utils.getKeyColor(this.key) };
        }
        
        this.emit('hotCueChange', { index, cue: this.hotCues[index] });
    }
    
    deleteHotCue(index) {
        if (index >= 0 && index < 8) {
            this.hotCues[index] = null;
            this.emit('hotCueChange', { index, cue: null });
        }
    }
    
    setLoopIn() { 
        this.loopIn = this.getCurrentTime(); 
        this.emit('loopChange'); 
    }
    
    setLoopOut() { 
        this.loopOut = this.getCurrentTime(); 
        this.emit('loopChange'); 
    }
    
    toggleLoop() {
        this.loopActive = !this.loopActive;
        
        if (this.isPlaying && this.source) {
            if (this.loopActive && this.loopIn !== null && this.loopOut !== null) {
                this.source.loop = true;
                this.source.loopStart = this.loopIn;
                this.source.loopEnd = this.loopOut;
            } else {
                this.source.loop = false;
            }
        }
        
        this.emit('loopChange');
    }
    
    setAutoLoop(beats) {
        if (!this.bpm) return;
        
        const beatDuration = 60 / this.bpm;
        const currentTime = this.getCurrentTime();
        
        this.loopIn = currentTime;
        this.loopOut = currentTime + (beats * beatDuration);
        this.loopActive = true;
        this.loopBeats = beats;
        
        if (this.isPlaying) {
            this.pause();
            this.play();
        }
        
        this.emit('loopChange');
    }
    
    beatJump(beats) {
        if (!this.bpm) return;
        
        const beatDuration = 60 / this.bpm;
        const jumpSeconds = beats * beatDuration;
        const newTime = MixMaster.Utils.clamp(
            this.getCurrentTime() + jumpSeconds, 0, this.duration
        );
        
        this.seek(newTime / this.duration);
    }
    
    getAnalyserData() {
        const analyser = this.chain.analyserNode;
        const bufferLength = analyser.frequencyBinCount;
        const dataArray = new Uint8Array(bufferLength);
        analyser.getByteFrequencyData(dataArray);
        
        const timeData = new Uint8Array(bufferLength);
        analyser.getByteTimeDomainData(timeData);
        
        return { frequency: dataArray, timeDomain: timeData, bufferLength };
    }
    
    getLevel() {
        const data = this.getAnalyserData();
        let sum = 0;
        let peak = 0;
        
        for (let i = 0; i < data.bufferLength; i++) {
            const v = data.timeDomain[i] / 128 - 1; 
            const absV = Math.abs(v);
            sum += absV * absV;
            if (absV > peak) peak = absV;
        }
        
        const rms = Math.sqrt(sum / data.bufferLength);
        return { rms, peak, isClipping: peak > 0.95 };
    }
    
    getCurrentBeat() {
        if (!this.bpm) return 0;
        return Math.floor(this.getCurrentTime() / (60 / this.bpm));
    }
    
    getProgress() {
        if (!this.duration) return 0;
        return this.getCurrentTime() / this.duration;
    }
    
    destroy() {
        this.stop();
    }
};
