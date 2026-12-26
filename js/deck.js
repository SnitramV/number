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
        this._trimStopScheduled = false;
        // Horário exato (relógio do AudioContext) em que o source atual vai
        // parar sozinho — só válido enquanto _trimStopScheduled for true. Ver
        // getScheduledStopTime()/_scheduleTrimEndStop().
        this._scheduledStopAt = null;

        // Resultados da análise
        this.bpm = 0;
        this.key = '--';
        // Confiança (correlação de Pearson, -1..1) da detecção de tom local
        // via chromagram. null quando o tom veio da Spotify (dado real, não
        // precisa de confiança) ou quando a faixa ainda não foi carregada.
        this.keyConfidence = null;
        this.duration = 0;
        this.playableDuration = 0;
        this.trimStart = 0;
        this.trimEnd = 0;
        this.trackRms = 0;
        this.normalizationTrim = 100;
        this.waveformData = null;
        this.analysis = null;
        this.beatGrid = [];
        this.energy = 0;
        // Início/fim específicos da faixa (últimos/primeiros ~15-20s) — usados
        // pra Ordenação Inteligente e sugestões casarem fim-da-atual com
        // início-da-próxima, em vez da média da faixa inteira.
        this.introEnergy = 0;
        this.outroEnergy = 0;
        this.introBpm = 0;
        this.outroBpm = 0;
        this.filePath = null;
        this.trackId = null;
        this._loadGeneration = 0;
        this._playGeneration = 0;
        
        // Pitch/Tempo
        this.pitchRange = 8;
        this.pitchValue = 0;
        this.keyLock = false;
        this.quantizeMode = localStorage.getItem('mixmaster_quantize') || 'beat';
        this.soundTouchNode = null;
        this.spotifyId = null;
        this.spotifyAnalysis = null;
        
        // Hot Cues
        this.hotCues = new Array(8).fill(null);
        
        // Loop
        this.loopIn = null;
        this.loopOut = null;
        this.loopActive = false;
        this.loopBeats = 0;
        this._preAutoLoopState = null;
        
        // Cue
        this.cuePoint = 0;
    }
    
    // Analisa silêncio absoluto no início/fim do buffer (RMS por janela)
    static trimSilence(audioBuffer, threshold = 0.01, windowSize = 2048) {
        if (!audioBuffer) return { trimStart: 0, trimEnd: 0 };
        const channelData = audioBuffer.getChannelData(0);
        const sampleRate = audioBuffer.sampleRate;
        const len = channelData.length;
        const win = Math.min(windowSize, len);

        const windowRms = (start) => {
            let sum = 0;
            for (let j = 0; j < win; j++) {
                const v = channelData[start + j];
                sum += v * v;
            }
            return Math.sqrt(sum / win);
        };

        let trimStartSample = 0;
        for (let i = 0; i <= len - win; i += win) {
            if (windowRms(i) > threshold) {
                trimStartSample = i;
                break;
            }
        }

        let trimEndSample = len;
        for (let i = len - win; i >= 0; i -= win) {
            if (windowRms(i) > threshold) {
                trimEndSample = Math.min(len, i + win);
                break;
            }
        }

        if (trimEndSample <= trimStartSample) {
            return { trimStart: 0, trimEnd: audioBuffer.duration };
        }

        return {
            trimStart: trimStartSample / sampleRate,
            trimEnd: trimEndSample / sampleRate
        };
    }

    _applyTrimBounds() {
        if (!this.buffer) {
            this.trimStart = 0;
            this.trimEnd = 0;
            this.playableDuration = 0;
            return;
        }
        const trim = MixMaster.Deck.trimSilence(this.buffer);
        this.trimStart = trim.trimStart;
        this.trimEnd = trim.trimEnd;
        this.playableDuration = Math.max(0, this.trimEnd - this.trimStart);
        MixMaster.Deck.warmBufferMemory(this.buffer);
    }

    // trimSilence() acima sai assim que acha som em cada ponta — nunca chega
    // a ler o MEIO do buffer. Isso deixa as páginas de memória do meio da
    // faixa (a maior parte dela) sem terem sido tocadas ainda quando o play()
    // começa. Se o SO já desalocou/paginou essa memória pra fora (comum no
    // Windows com processos ociosos/minimizados, ou logo após decodeAudioData
    // alocar um buffer grande), quem acaba lendo cada página PELA PRIMEIRA
    // VEZ é a própria thread de áudio, em tempo real, durante a reprodução —
    // uma falha de página ali é lenta o bastante pra causar o engasgo/pulo
    // perceptível. É exatamente por isso que o problema some depois de tocar
    // a faixa INTEIRA uma vez (só aí cada página é lida pela primeira vez).
    // Aqui forçamos essa primeira leitura ANTES do play(), numa varredura
    // barata (1 amostra a cada 4KB — tamanho típico de página — não a
    // faixa inteira amostra por amostra), pra pagar esse custo enquanto
    // ainda não há áudio tocando, e não durante.
    static warmBufferMemory(audioBuffer) {
        const PAGE_SAMPLES = 1024; // 4096 bytes / 4 bytes por float32
        let acc = 0; // impede o engine JS de "otimizar" a leitura como no-op
        for (let ch = 0; ch < audioBuffer.numberOfChannels; ch++) {
            const data = audioBuffer.getChannelData(ch);
            for (let i = 0; i < data.length; i += PAGE_SAMPLES) {
                acc += data[i];
            }
        }
        return acc;
    }

    _bufferOffsetFromPlayable(playableTime) {
        return this.trimStart + MixMaster.Utils.clamp(playableTime, 0, this.playableDuration);
    }

    /**
     * Micro fade-in (12 ms) para eliminar clicks nas pontas do buffer trimado.
     * `atTime`: quando informado (play() agendado com `when` no futuro — ver
     * automix.js), o fade acontece NO INSTANTE em que o áudio de fato começa
     * a soar, não no instante em que esta função é chamada — senão o ganho já
     * estaria em 1 bem antes do primeiro sample real tocar, e o fade não
     * cobriria nada.
     */
    _applyAntiClickFadeIn(atTime = null) {
        const now = this.engine.currentTime;
        const startAt = atTime != null ? Math.max(atTime, now) : now;
        const fadeSec = 0.012;
        const gain = this.chain.gainNode.gain;
        gain.cancelScheduledValues(now);
        gain.setValueAtTime(0, startAt);
        gain.setTargetAtTime(1, startAt, fadeSec / 3);
    }

    /** Micro fade-out (12 ms) antes do stop no fim do trim */
    _applyAntiClickFadeOut(stopAt) {
        const fadeSec = 0.012;
        const fadeStart = Math.max(this.engine.currentTime, stopAt - fadeSec);
        const gain = this.chain.gainNode.gain;
        gain.setValueAtTime(gain.value, fadeStart);
        gain.setTargetAtTime(0.0001, fadeStart, fadeSec / 3);
    }

    // Carrega uma faixa do AudioBuffer
    async loadTrack(audioBuffer, fileName, analysis = null, meta = {}) {
        const generation = ++this._loadGeneration;
        this.stop();
        if (this._automixOwnsPitch) {
            this.setPitch(0, { internal: true });
            this._automixOwnsPitch = false;
        }
        this._cachedAutomixPlan = null;
        this._automixTransitionStart = this._automixIntroStart = undefined;

        this.buffer = audioBuffer;
        this.fileName = fileName;
        this.duration = audioBuffer.duration;
        this.pauseOffset = 0;
        this.cuePoint = 0;
        this.spotifyId = meta.spotifyId || null;
        this.spotifyAnalysis = meta.spotifyAnalysis || null;
        this.filePath = meta.filePath || null;
        this.trackId = meta.trackId ?? null;

        let result = analysis || await MixMaster.audioAnalysis.analyze(audioBuffer);
        if (analysis && !analysis.rhythm && MixMaster.audioAnalysis.analyzeRhythm) {
            try {
                const rhythm = await MixMaster.audioAnalysis.analyzeRhythm(audioBuffer, result.bpm);
                if (rhythm) result = { ...result, rhythm,
                    beatGrid: MixMaster.AudioAnalysisCore.generateBeatGrid(result.bpm, this.duration, rhythm.phase) };
            } catch (error) { console.warn('Análise rítmica indisponível; usando transição conservadora.', error); }
        }
        if (generation !== this._loadGeneration) return false;
        this.analysis = result;
        this.waveformData = result.waveformData;
        this.bpm = result.bpm;
        this.key = result.key;
        // Se a Spotify já nos deu key/mode reais (Audio Analysis/Audio
        // Features API), preferimos isso ao hash local de detectKey() — ver
        // auditoria: detectKey() não tem relação musical de verdade com o
        // áudio, é só um placeholder. Faixas sem dado do Spotify (import de
        // arquivo local avulso) continuam usando result.key como fallback.
        const spotifyKey = MixMaster.AudioAnalysisCore?.keyFromSpotifyAnalysis?.(this.spotifyAnalysis);
        if (spotifyKey) {
            this.key = spotifyKey;
            this.keyConfidence = null; // dado real, não precisa de score de confiança
        } else {
            // 0 (não null) como fallback: cobre tanto o caso normal quanto
            // análise antiga em cache (IndexedDB) salva antes deste campo
            // existir — nesses casos não sabemos a confiança, então tratamos
            // como a pior hipótese em vez de "confiar plenamente" por engano.
            this.keyConfidence = result.keyConfidence ?? 0;
        }
        this.beatGrid = result.beatGrid;
        // A manually corrected BPM takes priority over the detected period.
        // Its phase is retained; confidence is reduced when the tempos differ.
        if (result.rhythm && Math.abs(result.rhythm.bpm / this.bpm - 1) > 0.002) {
            this.beatGrid = MixMaster.AudioAnalysisCore.generateBeatGrid(this.bpm, this.duration, result.rhythm.phase);
            this.analysis = { ...result, rhythm: { ...result.rhythm, beatConfidence: 0, downbeatConfidence: 0 } };
        }
        this.energy = result.energy;
        this.trackRms = result.trackRms || result.rms || 0;
        // Se a análise for antiga (sem esses campos), cai de volta pro
        // valor da faixa inteira — mesmo padrão usado em library.js/playlists.js.
        this.introEnergy = result.introEnergy ?? result.energy ?? 0.5;
        this.outroEnergy = result.outroEnergy ?? result.energy ?? 0.5;
        this.introBpm = result.introBpm || result.bpm;
        this.outroBpm = result.outroBpm || result.bpm;

        this._applyTrimBounds();

        this.emit('loaded', {
            fileName: this.fileName,
            bpm: this.bpm,
            key: this.key,
            duration: this.duration,
            playableDuration: this.playableDuration,
            trackRms: this.trackRms
        });
        return true;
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
    
    async _ensureSoundTouchNode() {
        if (this.soundTouchNode || !this.engine._soundTouchReady || !window.SoundTouchNode) {
            return this.soundTouchNode;
        }
        try {
            this.soundTouchNode = new window.SoundTouchNode({ context: this.engine.ctx });
            return this.soundTouchNode;
        } catch (err) {
            console.warn(`SoundTouch deck ${this.id}:`, err);
            return null;
        }
    }

    _connectSourceToChain(source) {
        if (this.soundTouchNode) {
            try { this.soundTouchNode.disconnect(); } catch (_) { /* ignore */ }
        }

        if (this.keyLock && this.soundTouchNode) {
            source.connect(this.soundTouchNode);
            this.soundTouchNode.connect(this.chain.input);
            this.soundTouchNode.playbackRate.value = this.playbackRate;
            return;
        }
        source.connect(this.chain.input);
    }

    _applyPlaybackRate() {
        if (this.keyLock && this.soundTouchNode) {
            // The worklet compensates the source's pitch change; it does not
            // change source transport speed itself (SoundTouchNode API).
            if (this.source) this.source.playbackRate.value = this.playbackRate;
            this.soundTouchNode.playbackRate.value = this.playbackRate;
        } else if (this.source) {
            this.source.playbackRate.value = this.playbackRate;
        }
    }

    /**
     * `when`: horário absoluto no relógio do AudioContext em que o áudio deve
     * de fato começar a soar. Permite ao chamador (ver automix.js) agendar o
     * início com antecedência sem depender de um setTimeout disparar
     * exatamente na hora certa — uma vez que source.start(when) é chamado, o
     * thread de áudio garante a precisão de sample independente de QUANDO
     * esta função roda no JS, contanto que rode antes de `when`. Sem
     * argumento (ou null), mantém o comportamento de sempre: toca imediato.
     */
    async play({ when = null } = {}) {
        if (!this.buffer) return;
        const generation = ++this._playGeneration;
        // Interrupt an in-flight inference before preparing or starting audio.
        MixMaster.embeddingEngine?.notifyPlaybackStarting?.();

        this._releaseSource();
        if (this.keyLock) await this._ensureSoundTouchNode();
        if (generation !== this._playGeneration || !this.buffer) return false;

        this.source = this.engine.ctx.createBufferSource();
        this.source.buffer = this.buffer;
        this._applyPlaybackRate();
        this._connectSourceToChain(this.source);

        if (this.loopActive && this.loopIn !== null && this.loopOut !== null) {
            this.source.loop = true;
            this.source.loopStart = this.trimStart + this.loopIn;
            this.source.loopEnd = this.trimStart + this.loopOut;
        }

        this.source.onended = () => {
            if (this.loopActive) return;
            if (this.source) {
                this.isPlaying = false;
                this.isPaused = false;
                this.pauseOffset = this.playableDuration;
                this.emit('ended');
            }
        };

        const startAt = when != null ? Math.max(when, this.engine.currentTime) : this.engine.currentTime;
        const bufferOffset = this._bufferOffsetFromPlayable(this.pauseOffset);
        this.source.start(startAt, bufferOffset);
        this.startTime = startAt;
        this.isPlaying = true;
        this.isPaused = false;

        this._applyAntiClickFadeIn(startAt);
        this._scheduleTrimEndStop();

        this.emit('play');
        return true;
    }

    _scheduleTrimEndStop() {
        if (!this.source || !this.playableDuration) return;
        // Com loop ativo, quem decide quando parar é disableAutoLoop()/uma
        // pausa manual — não o fim natural (pré-trim) da faixa. Sem este
        // guard, todo play()/commitScrub() agendava um source.stop() nativo
        // pro instante em que a faixa "acabaria" sem loop, e esse agendamento
        // nunca era cancelado só por ligar o loop depois (toggleLoop() troca
        // .loop no source já tocando, sem recriar a fonte). Resultado: um
        // loop manual perto do fim da faixa, ou o loop automático do
        // automix na janela de transição (ver automix.js _scheduleManualLoop,
        // chamado propositalmente perto do fim tocável), corria contra esse
        // stop nativo — que é sample-accurate e sempre vencia o setTimeout
        // (impreciso) de disableAutoLoop(), cortando o áudio no meio do loop.
        if (this.loopActive) return;
        const remaining = this.playableDuration - this.pauseOffset;
        if (remaining <= 0) return;
        // Base no horário de início JÁ AGENDADO (this.startTime), não em
        // engine.currentTime lido de novo agora — quando play() recebe um
        // `when` futuro, startTime também é futuro; recalcular a partir de
        // "agora" aqui daria um stopAt cedo demais, porque o tempo decorrido
        // "de verdade" só começa a contar em startTime, não antes.
        const stopAt = this.startTime + remaining / this._getEffectivePlaybackRate();
        this._scheduledStopAt = stopAt;
        this._applyAntiClickFadeOut(stopAt);
        try {
            this.source.stop(stopAt);
            this._trimStopScheduled = true;
        } catch (e) { /* ignore */ }
    }

    /**
     * Horário exato (relógio do AudioContext) em que este deck vai parar
     * sozinho no fim tocável da faixa — null se não há parada agendada (ex:
     * loop ativo, ou deck parado/sem fonte). Usado pelo automix pra agendar a
     * ENTRADA da próxima faixa no MESMO instante — em vez de cada lado ler
     * `engine.currentTime` num instante ligeiramente diferente (ver
     * automix.js#_runGaplessTransition), os dois lados da junção
     * compartilham exatamente este número.
     */
    getScheduledStopTime() {
        return this._trimStopScheduled ? this._scheduledStopAt : null;
    }

    // Contraparte do guard acima em _scheduleTrimEndStop: cobre o caso em
    // que o loop é ligado DEPOIS que a faixa já está tocando, via toggleLoop()
    // (que só troca .loop/.loopStart/.loopEnd no source atual, sem chamar
    // play() de novo) — nesse caminho o stop nativo já foi agendado lá atrás,
    // com loopActive ainda false, e continuava armado. Não existe "desagendar"
    // um stop() do Web Audio; a forma suportada de adiar é chamar stop() de
    // novo com um horário bem no futuro, antes que o agendamento original
    // dispare.
    _cancelTrimEndStop() {
        if (!this._trimStopScheduled || !this.source) return;
        try { this.source.stop(this.engine.currentTime + 24 * 60 * 60); } catch (e) { /* já disparou ou fonte inválida */ }
        this._trimStopScheduled = false;
        this._scheduledStopAt = null;
        const gain = this.chain.gainNode.gain;
        gain.cancelScheduledValues(this.engine.currentTime);
        gain.setValueAtTime(1, this.engine.currentTime);
    }

    _releaseSource() {
        if (!this.source) return;
        try { this.source.onended = null; } catch (e) { /* ignore */ }
        try { this.source.stop(); } catch (e) { /* ignore */ }
        try { this.source.disconnect(); } catch (e) { /* ignore */ }
        this.source = null;
        this._trimStopScheduled = false;
        this._scheduledStopAt = null;
    }

    _getEffectivePlaybackRate() {
        if (this.keyLock && this.soundTouchNode) {
            return this.soundTouchNode.playbackRate?.value ?? this.playbackRate;
        }
        return this.playbackRate;
    }
    
    pause() {
        this._playGeneration++;
        if (!this.isPlaying) return;
        
        this.pauseOffset = this.getCurrentTime();
        this._releaseSource();
        this.isPlaying = false;
        this.isPaused = true;
        
        this.emit('pause');
    }
    
    stop(options = {}) {
        this._playGeneration++;
        const app = window.MixMaster?.app;
        if (options.fxTail && this.isPlaying && this.buffer && app?.effects) {
            app.effects.playFxTail(this.id, this);
        }
        this._releaseSource();
        this.isPlaying = false;
        this.isPaused = false;
        this.pauseOffset = this.cuePoint;

        this.emit('stop');
    }

    /** Remove a faixa do deck (eject) — libera o deck para nova carga */
    clear() {
        this._playGeneration++;
        this._loadGeneration++;
        this.trackId = null;
        this._cachedAutomixPlan = null;
        this._releaseSource();
        this.buffer = null;
        this.analysis = null;
        this.fileName = '';
        this.filePath = null;
        this.isPlaying = false;
        this.isPaused = false;
        this.pauseOffset = 0;
        this.cuePoint = 0;
        this.duration = 0;
        this.playableDuration = 0;
        this.trimStart = 0;
        this.trimEnd = 0;
        this.waveformData = null;
        this.bpm = 0;
        this.key = '--';
        this.keyConfidence = null;
        this.beatGrid = [];
        this.energy = 0;
        this.introEnergy = 0;
        this.outroEnergy = 0;
        this.introBpm = 0;
        this.outroBpm = 0;
        this.spotifyId = null;
        this.spotifyAnalysis = null;
        this._automixTransitionStart = undefined;
        this._automixIntroStart = undefined;
        this.resetMarkers();
        this.emit('cleared');
    }
    
    togglePlay() { 
        this.isPlaying ? this.pause() : this.play(); 
    }
    
    getCurrentTime() {
        if (!this.buffer) return 0;
        if (!this.isPlaying) return this.pauseOffset;

        // startTime pode estar no FUTURO (play() agendado com `when` — ver
        // automix.js): isPlaying já é true antes do áudio de fato começar a
        // soar, pra permitir o agendamento com antecedência. Sem este clamp,
        // elapsed ficaria negativo nessa janela e a UI mostraria a posição
        // "andando pra trás" até `when` chegar.
        let elapsed = Math.max(0, (this.engine.currentTime - this.startTime) * this._getEffectivePlaybackRate());
        let time = this.pauseOffset + elapsed;

        if (this.loopActive && this.loopIn !== null && this.loopOut !== null) {
            const loopDuration = this.loopOut - this.loopIn;
            if (time > this.loopOut) {
                time = this.loopIn + ((time - this.loopOut) % loopDuration);
            }
        }

        return Math.min(time, this.playableDuration);
    }

    getRemainingTime() {
        if (!this.playableDuration) return 0;
        return Math.max(0, this.playableDuration - this.getCurrentTime());
    }
    
    seek(position) {
        if (!this.playableDuration) return;

        const newTime = position * this.playableDuration;
        this.scrubTo(newTime);
        this.commitScrub();
    }

    scrubTo(time) {
        if (!this.playableDuration) return;
        this.pauseOffset = MixMaster.Utils.clamp(time, 0, this.playableDuration);
        this.emit('seek', this.pauseOffset);
    }

    async commitScrub() {
        if (!this.playableDuration) return;
        const generation = ++this._playGeneration;
        const offset = this.pauseOffset;
        const wasPlaying = this.isPlaying;

        if (wasPlaying) {
            this._releaseSource();
            this.pauseOffset = offset;
            if (this.keyLock) await this._ensureSoundTouchNode();
            if (generation !== this._playGeneration || !this.buffer) return;
            this.source = this.engine.ctx.createBufferSource();
            this.source.buffer = this.buffer;
            this._applyPlaybackRate();
            this._connectSourceToChain(this.source);

            if (this.loopActive && this.loopIn !== null && this.loopOut !== null) {
                this.source.loop = true;
                this.source.loopStart = this.trimStart + this.loopIn;
                this.source.loopEnd = this.trimStart + this.loopOut;
            }

            this.source.onended = () => {
                if (this.loopActive) return;
                if (this.source) {
                    this.isPlaying = false;
                    this.isPaused = false;
                    this.pauseOffset = this.playableDuration;
                    this.emit('ended');
                }
            };

            const bufferOffset = this._bufferOffsetFromPlayable(this.pauseOffset);
            this.source.start(0, bufferOffset);
            this.startTime = this.engine.currentTime;
            this.isPlaying = true;
            this.isPaused = false;
            this._applyAntiClickFadeIn();
            this._scheduleTrimEndStop();
        }

        this.emit('seek', this.pauseOffset);
    }

    resetMarkers() {
        this.hotCues = new Array(8).fill(null);
        this.loopIn = null;
        this.loopOut = null;
        this.loopActive = false;
        this.loopBeats = 0;
        // Evita que um loop manual salvo pra RESTAURAR (ver setAutoLoop
        // {auto:true}/disableAutoLoop) vaze pra uma faixa diferente, se o
        // deck for trocado no meio de um loop automático do Automix.
        this._preAutoLoopState = null;
    }
    
    setPitch(percent, { internal = false } = {}) {
        if (!Number.isFinite(percent)) return;
        const position = this.isPlaying ? this.getCurrentTime() : this.pauseOffset;
        // Preserve a future scheduled start while rebasing elapsed time.
        const now = this.engine.currentTime;
        const startAt = this.isPlaying ? Math.max(now, this.startTime) : now;
        percent = MixMaster.Utils.clamp(percent, -this.pitchRange, this.pitchRange);
        this.pitchValue = percent;
        this._automixOwnsPitch = internal;
        this.playbackRate = 1 + (percent / 100);
        if (this.isPlaying) {
            this.pauseOffset = position;
            this.startTime = startAt;
        }
        this._applyPlaybackRate();
        if (this.isPlaying && !this.loopActive) {
            this.chain.gainNode.gain.cancelScheduledValues(now);
            this.chain.gainNode.gain.setValueAtTime(1, now);
            this._scheduleTrimEndStop();
        }
        this.emit('pitchChange', percent, { internal });
    }

    async setKeyLock(enabled) {
        const position = this.getCurrentTime();
        this.keyLock = !!enabled;
        if (this.keyLock) {
            await this._ensureSoundTouchNode();
        }
        if (this.isPlaying) {
            this.pause();
            this.pauseOffset = position;
            await this.play();
        }
        this.emit('keyLockChange', this.keyLock);
    }

    toggleKeyLock() {
        return this.setKeyLock(!this.keyLock);
    }
    
    setPitchRange(range) { 
        this.pitchRange = range; 
    }
    
    // ANTES "Match de beats" só ajustava o BPM (setPitch) — se isso ia
    // preservar o tom ou não dependia inteiramente de um controle separado
    // e independente (o Key Lock/keyLock deste deck, ligado só por fora,
    // ex. botão MT — nunca pelo próprio sync). Ligar "Match de beats" numa
    // transição não garantia o comportamento "sem alterar o pitch musical"
    // que a doc descreve como parte da MESMA funcionalidade (SoundTouchJS/
    // WSOLA) — na prática, a sincronização de BPM quase sempre caía no
    // playbackRate cru (que muda o tom), porque nada ligava o keyLock
    // automaticamente. Agora, quando o chamador pede preservePitch (é o
    // caso da transição automática/manual — ver automix.js), o sync liga o
    // Key Lock deste deck primeiro (mesmo mecanismo do botão MT), forçando
    // o time-stretch via SoundTouch em vez do playbackRate simples. Se o
    // SoundTouch não estiver disponível (falha de CDN), _ensureSoundTouchNode
    // falha em silêncio e o comportamento cai pro fallback de sempre —
    // exatamente como a doc já descrevia pra esse caso específico.
    async syncTo(otherDeck, { preservePitch = false, tempoMultiplier = 1 } = {}) {
        if (!otherDeck.bpm || !this.bpm) return;

        if (preservePitch && !this.keyLock) {
            await this.setKeyLock(true);
        }

        const targetBPM = otherDeck.getEffectiveBPM() * tempoMultiplier;
        const ratio = targetBPM / this.bpm;
        const pitchPercent = (ratio - 1) * 100;

        this.setPitch(MixMaster.Utils.clamp(pitchPercent, -this.pitchRange, this.pitchRange), { internal: preservePitch });
        this.emit('synced', targetBPM);
    }
    
    getEffectiveBPM() {
        return this.bpm * this._getEffectivePlaybackRate();
    }
    
    setCue() { 
        this.cuePoint = this._quantizeTime(this.getCurrentTime()); 
        this.emit('cueSet', this.cuePoint); 
    }
    
    gotoCue() {
        if (this.playableDuration) {
            this.seek(this.cuePoint / this.playableDuration);
            this.emit('cueGoto', this.cuePoint);
        }
    }
    
    setHotCue(index) {
        if (index < 0 || index >= 8) return;
        
        if (this.hotCues[index]) {
            this.seek(this.hotCues[index].time / this.playableDuration);
        } else {
            this.hotCues[index] = { time: this._quantizeTime(this.getCurrentTime()), color: MixMaster.Utils.getKeyColor(this.key) };
        }
        
        this.emit('hotCueChange', { index, cue: this.hotCues[index] });
    }
    
    deleteHotCue(index) {
        if (index >= 0 && index < 8) {
            this.hotCues[index] = null;
            this.emit('hotCueChange', { index, cue: null });
        }
    }
    
    _quantizeTime(time, mode = this.quantizeMode) {
        if (mode === 'off' || !this.bpm) return time;
        const step = (60 / this.bpm) * (mode === 'bar' ? 4 : 1);
        const origin = this.beatGrid?.[0] || 0;
        const absolute = this.trimStart + time;
        return MixMaster.Utils.clamp(origin + Math.round((absolute - origin) / step) * step - this.trimStart, 0, this.playableDuration);
    }

    setLoopIn() { 
        this.loopIn = this._quantizeTime(this.getCurrentTime()); 
        this.emit('loopChange'); 
    }
    
    setLoopOut() { 
        const time = this._quantizeTime(this.getCurrentTime());
        if (this.loopIn != null && time <= this.loopIn) return;
        this.loopOut = time;
        this.emit('loopChange'); 
    }
    
    toggleLoop() {
        if (!this.loopActive && (this.loopIn == null || this.loopOut == null || this.loopOut <= this.loopIn)) return;
        // Captura a posição real ANTES de mexer em loopActive: getCurrentTime()
        // só faz o "unwrap" correto de uma posição dentro de [loopIn, loopOut)
        // enquanto loopActive ainda é true (ver getCurrentTime). Se o loop
        // tiver repetido várias vezes, ler a posição DEPOIS de desligar
        // loopActive devolveria o tempo bruto decorrido (sem unwrap) em vez
        // da posição real dentro do trecho.
        const wasPlayingLooped = this.isPlaying && this.loopActive;
        const positionAtToggle = wasPlayingLooped ? this.getCurrentTime() : null;
        this.loopActive = !this.loopActive;

        if (this.isPlaying && this.source) {
            if (this.loopActive && this.loopIn !== null && this.loopOut !== null) {
                this.source.loop = true;
                this.source.loopStart = this.trimStart + this.loopIn;
                this.source.loopEnd = this.trimStart + this.loopOut;
                // O loop pode ter sido ligado bem depois do play() original —
                // que já tinha agendado um source.stop() nativo pro fim
                // tocável da faixa (ver _scheduleTrimEndStop). Sem cancelar
                // esse agendamento aqui, um loop manual ativado perto do fim
                // da faixa cortava sozinho quando esse stop antigo disparava.
                this._cancelTrimEndStop();
            } else {
                this.source.loop = false;
                // Ao desligar o loop, o corte automático no fim tocável da
                // faixa (_scheduleTrimEndStop) tinha sido pulado ou cancelado
                // enquanto o loop estava ativo — sem reagendar aqui, a faixa
                // seguiria tocando reto até o fim CRU do buffer (incluindo o
                // silêncio trimado) em vez de parar sozinha no ponto certo.
                this._rearmTrimEndStop(positionAtToggle);
            }
        }

        this.emit('loopChange');
    }
    
    // `auto: true` é usado exclusivamente pelo Automix (ver automix.js
    // #_scheduleManualLoop) pra travar a faixa que está saindo durante a
    // janela de transição — diferente das teclas de loop manual (1-8), que
    // chamam isto sem essa flag porque ali É o usuário escolhendo um loop
    // novo de propósito (não faz sentido "restaurar" nada depois).
    setAutoLoop(beats, { auto = false } = {}) {
        if (!this.bpm) return;

        if (auto) {
            // Guarda o loop que o usuário já tinha configurado (se algum)
            // antes do Automix assumir o controle — sem isto, um loop
            // manual (R/T) virava os pontos calculados pelo Automix pra
            // sempre, porque disableAutoLoop() só desligava loopActive,
            // nunca devolvia loopIn/loopOut ao que o usuário tinha marcado.
            this._preAutoLoopState = {
                loopIn: this.loopIn, loopOut: this.loopOut,
                loopActive: this.loopActive, loopBeats: this.loopBeats
            };
        }

        const beatDuration = 60 / this.bpm;
        const rawTime = this.getCurrentTime();

        // Encaixa o INÍCIO do loop no beat grid real da faixa. ANTES loopIn
        // usava o instante bruto em que a função era chamada — o automix
        // chama isto `leadSec` segundos antes da transição, um instante
        // arbitrário dentro do compasso, não necessariamente sobre uma
        // batida. Só a DURAÇÃO do loop (beats * beatDuration) já era
        // beat-accurate; o PONTO DE INÍCIO não — então o loop automático
        // podia repetir fora de fase com a música, o oposto do que a doc
        // descreve ("usa os timestamps do beat grid pra loopStart e
        // loopEnd, garantindo frases musicais coerentes"). Mesma técnica de
        // snap já usada em automix.js#_snapOutroStart, adaptada pro
        // referencial "tocável" (getCurrentTime, pós-trim) em vez do buffer
        // bruto — beatGrid guarda tempos absolutos do buffer, por isso o
        // vai-e-volta somando/subtraindo trimStart.
        let currentTime = rawTime;
        if (this.beatGrid?.length) {
            const gridOrigin = this.beatGrid[0] || 0;
            const absTime = this.trimStart + rawTime;
            const beatIndex = Math.round((absTime - gridOrigin) / beatDuration);
            const snappedAbs = gridOrigin + beatIndex * beatDuration;
            currentTime = MixMaster.Utils.clamp(snappedAbs - this.trimStart, 0, this.playableDuration);
        }
        
        this.loopIn = currentTime;
        this.loopOut = Math.min(this.playableDuration, currentTime + (beats * beatDuration));
        if (this.loopOut <= this.loopIn) return;
        this.loopActive = true;
        this.loopBeats = beats;
        
        if (this.isPlaying) {
            this.pause();
            if (auto && MixMaster.app?.automix) MixMaster.app.automix._playDeckWithoutCancel(this);
            else this.play();
        }
        
        this.emit('loopChange');
    }

    // Desliga um loop automático (setAutoLoop) sem precisar tocar/pausar de
    // novo — usado pelo automix pra soltar a faixa do loop assim que a janela
    // de transição termina, evitando que o deck fique preso repetindo o
    // trecho depois que o crossfade/efeito já concluiu.
    disableAutoLoop() {
        if (!this.loopActive) return;
        // Mesma ordem de captura que toggleLoop(): pega a posição real
        // (com unwrap do loop) ANTES de zerar loopActive.
        const positionAtDisable = this.isPlaying ? this.getCurrentTime() : null;

        // Devolve os PONTOS de loop que o usuário já tinha configurado antes
        // do Automix assumir (ver setAutoLoop({auto:true})) — não reativa o
        // loop sozinho (loopActive fica false de qualquer forma), só evita
        // que loopIn/loopOut fiquem travados nos valores calculados pelo
        // Automix pra sempre; um novo toggle do usuário acha o loop dele de
        // onde parou, em vez de um loop que nunca pediu.
        const saved = this._preAutoLoopState;
        this._preAutoLoopState = null;
        if (saved) {
            this.loopIn = saved.loopIn;
            this.loopOut = saved.loopOut;
            this.loopBeats = saved.loopBeats;
        } else {
            this.loopBeats = 0;
        }

        this.loopActive = false;
        if (this.source) this.source.loop = false;
        this._rearmTrimEndStop(positionAtDisable);
        this.emit('loopChange');
    }

    // Recoloca o corte automático no fim tocável da faixa depois que um loop
    // termina (toggleLoop desligando, ou disableAutoLoop) — sem isto o resto
    // da reprodução ficava sem essa proteção pro resto da sessão de play()
    // atual, já que _scheduleTrimEndStop só roda de novo num play()/
    // commitScrub() novo. Recebe a posição já capturada (com o unwrap do
    // loop feito ANTES de loopActive virar false) em vez de chamar
    // getCurrentTime() aqui dentro — nesse ponto loopActive já é false, e
    // getCurrentTime() sem loopActive devolve o tempo bruto decorrido desde
    // startTime, não a posição real dentro de [loopIn, loopOut) depois de
    // várias repetições nativas do loop.
    _rearmTrimEndStop(knownPosition = null) {
        if (!this.isPlaying || !this.source) return;
        this.pauseOffset = MixMaster.Utils.clamp(
            knownPosition != null ? knownPosition : this.getCurrentTime(),
            0, this.playableDuration
        );
        this.startTime = this.engine.currentTime;
        this._scheduleTrimEndStop();
    }
    
    beatJump(beats) {
        if (!this.bpm) return;
        
        const beatDuration = 60 / this.bpm;
        const jumpSeconds = beats * beatDuration;
        const newTime = MixMaster.Utils.clamp(
            this.getCurrentTime() + jumpSeconds, 0, this.duration
        );
        
        this.seek(newTime / this.playableDuration);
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
        if (!this.playableDuration) return 0;
        return this.getCurrentTime() / this.playableDuration;
    }
    
    destroy() {
        this.stop();
    }
};
