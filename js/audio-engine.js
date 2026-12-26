window.MixMaster = window.MixMaster || {};

// Motor de áudio principal gerenciando o AudioContext, barramentos Master/CUE e Tone.js
MixMaster.AudioEngine = class AudioEngine extends MixMaster.EventEmitter {
    constructor() {
        super();
        this.ctx = null;
        this.masterBus = null;
        this.cueBus = null;
        this.masterGain = null;
        this.masterMakeupGain = null;
        this.masterAnalyser = null;
        this.masterLimiter = null;
        this.cueStreamDest = null;
        this.cueAudioElement = null;
        this.isReady = false;
        this.audioDevices = [];
        this.cueSinkId = 'default';
        this._soundTouchReady = false;

        this.volumeNormalizationEnabled = true;
        this.volumeLevel = 'normal';
        this.TARGET_RMS_DB = -14;
        this._masterVolumeValue = 80;
    }

    async init() {
        if (this.isReady) return;

        const savedLatency = localStorage.getItem('mixmaster_latency_hint') || 'interactive';
        this.ctx = new (window.AudioContext || window.webkitAudioContext)({
            latencyHint: savedLatency,
            sampleRate: 44100
        });

        if (typeof Tone !== 'undefined') {
            await Tone.start();
            Tone.setContext(new Tone.Context({ context: this.ctx }));
        }

        this.masterBus = this.ctx.createGain();
        this.cueBus = this.ctx.createGain();
        this.masterGain = this.ctx.createGain();
        this.masterMakeupGain = this.ctx.createGain();
        this.masterAnalyser = this.ctx.createAnalyser();
        this.masterAnalyser.fftSize = 2048;
        this.masterAnalyser.smoothingTimeConstant = 0.8;

        if (typeof Tone !== 'undefined') {
            this.masterLimiter = new Tone.Limiter(-0.5);
            this.masterBus.connect(this.masterGain);
            this.masterGain.connect(this.masterMakeupGain);
            Tone.connect(this.masterMakeupGain, this.masterLimiter);
            Tone.connect(this.masterLimiter, this.masterAnalyser);
            this.masterAnalyser.connect(this.ctx.destination);
        } else {
            this.masterLimiter = this.ctx.createDynamicsCompressor();
            this.masterBus.connect(this.masterGain);
            this.masterGain.connect(this.masterMakeupGain);
            this.masterMakeupGain.connect(this.masterLimiter);
            this.masterLimiter.connect(this.masterAnalyser);
            this.masterAnalyser.connect(this.ctx.destination);
        }

        this._initCueOutput();
        await this.initSoundTouch();
        await this.setupAudioRouting();
        this._startKeepAliveSignal();

        this.setMasterVolume(80);
        this.setVolumeLevel('normal');

        this.isReady = true;
        this.emit('ready');
    }

    // Alguns drivers de áudio (comum no Windows/WASAPI) suspendem ou
    // reduzem de "modo" o stream de saída depois de um período tocando
    // puro silêncio digital — o próprio buffer entre uma faixa e outra já
    // basta. Retomar do zero nesse estado costuma ter um pequeno engasgo/
    // salto audível logo nos primeiros instantes do próximo play(), porque
    // o driver precisa "acordar" o dispositivo antes de conseguir entregar
    // áudio sem underrun. Mantemos um tom oscilando bem abaixo do limiar de
    // audição (-100dB, ~30x mais baixo que dither de 16 bits) tocando
    // direto pro destination o tempo todo — não é silêncio digital de
    // verdade (é isso que importa pro driver não suspender o stream), mas
    // também não é audível em nenhum sistema de som razoável. Conectado
    // direto no destination, não na cadeia do mixer, pra não reagir a
    // volume/mute/pausa de nada.
    _startKeepAliveSignal() {
        if (this._keepAliveOsc) return;
        try {
            const osc = this.ctx.createOscillator();
            const gain = this.ctx.createGain();
            osc.frequency.value = 1000;
            gain.gain.value = 0.00001; // -100dB
            osc.connect(gain);
            gain.connect(this.ctx.destination);
            osc.start();
            this._keepAliveOsc = osc;
            this._keepAliveGain = gain;
        } catch (err) {
            MixMaster.Logger?.warn('audio-engine', 'Falha ao iniciar sinal de keep-alive do áudio', err);
        }
    }

    _initCueOutput() {
        this.cueStreamDest = this.ctx.createMediaStreamDestination();
        this.cueBus.connect(this.cueStreamDest);

        this.cueAudioElement = new Audio();
        this.cueAudioElement.srcObject = this.cueStreamDest.stream;
        this.cueAudioElement.autoplay = true;
        this.cueAudioElement.play().catch(() => {});
    }

    async initSoundTouch() {
        if (this._soundTouchReady) return;

        const waitForSoundTouch = () => new Promise(resolve => {
            if (window.SoundTouchNode) {
                resolve();
                return;
            }
            window.addEventListener('soundtouch-ready', resolve, { once: true });
            setTimeout(resolve, 3000);
        });

        await waitForSoundTouch();
        if (!window.SoundTouchNode) return;

        const processorUrl = window.__soundTouchProcessorUrl
            || 'node_modules/@soundtouchjs/audio-worklet/.dist/soundtouch-processor.js';

        try {
            let registerUrl = processorUrl;

            // AudioWorklet via URL externa é bloqueado por CORS — carregar como Blob local
            if (/^https?:\/\//i.test(processorUrl)) {
                const res = await fetch(processorUrl);
                if (!res.ok) throw new Error(`fetch processor HTTP ${res.status}`);
                const text = await res.text();
                const blob = new Blob([text], { type: 'application/javascript' });
                registerUrl = URL.createObjectURL(blob);
                this._soundTouchBlobUrl = registerUrl;
            }

            await window.SoundTouchNode.register(this.ctx, registerUrl);
            this._soundTouchReady = true;
        } catch (err) {
            console.warn('SoundTouchJS register falhou:', err);
        }
    }

    async setupAudioRouting() {
        try {
            await navigator.mediaDevices.getUserMedia({ audio: true })
                .then(stream => stream.getTracks().forEach(t => t.stop()))
                .catch(() => {});
        } catch (_) { /* ignore */ }

        await this._refreshAudioDevices();

        const savedCueSink = localStorage.getItem('mixmaster_cue_sink_id') || 'default';
        await this.setCueSinkId(savedCueSink);

        if (navigator.mediaDevices?.addEventListener) {
            navigator.mediaDevices.addEventListener('devicechange', () => {
                this._refreshAudioDevices();
            });
        }
    }

    async _refreshAudioDevices() {
        if (!navigator.mediaDevices?.enumerateDevices) return [];

        const devices = await navigator.mediaDevices.enumerateDevices();
        this.audioDevices = devices.filter(d => d.kind === 'audiooutput');
        this._populateCueOutputSelect();
        this.emit('audioDevicesChanged', this.audioDevices);
        return this.audioDevices;
    }

    _populateCueOutputSelect() {
        const select = document.getElementById('setting-cue-output');
        if (!select) return;

        const current = this.cueSinkId || select.value || 'default';
        select.innerHTML = '';

        const defaultOpt = document.createElement('option');
        defaultOpt.value = 'default';
        defaultOpt.textContent = 'Padrão do sistema';
        select.appendChild(defaultOpt);

        this.audioDevices.forEach(device => {
            const opt = document.createElement('option');
            opt.value = device.deviceId;
            opt.textContent = device.label || `Saída ${device.deviceId.slice(0, 8)}…`;
            select.appendChild(opt);
        });

        if ([...select.options].some(o => o.value === current)) {
            select.value = current;
        }
    }

    async setCueSinkId(sinkId) {
        this.cueSinkId = sinkId || 'default';
        localStorage.setItem('mixmaster_cue_sink_id', this.cueSinkId);

        if (!this.cueAudioElement?.setSinkId) {
            console.warn('setSinkId não suportado neste navegador');
            return false;
        }

        try {
            await this.cueAudioElement.setSinkId(this.cueSinkId);
            await this.cueAudioElement.play();
            this.emit('cueSinkChange', this.cueSinkId);
            return true;
        } catch (err) {
            console.warn('Falha ao rotear CUE:', err);
            return false;
        }
    }

    bindVolumeControls(app) {
        this.app = app;
        const normToggle = document.getElementById('volume-normalization-toggle');

        this._bindLatencySetting();

        if (normToggle) {
            normToggle.checked = this.volumeNormalizationEnabled;
            normToggle.addEventListener('change', () => {
                this.setVolumeNormalization(normToggle.checked);
                this._reapplyNormalizationForLoadedDecks();
                const setting = document.getElementById('setting-volume-normalization');
                if (setting) setting.checked = normToggle.checked;
                MixMaster.Utils.showNotification(
                    normToggle.checked
                        ? 'Normalização de volume ativada'
                        : 'Normalização de volume desativada',
                    'info'
                );
            });
        }

        document.querySelectorAll('input[name="volume-level"]').forEach(radio => {
            radio.checked = radio.value === this.volumeLevel;
            radio.addEventListener('change', () => {
                if (!radio.checked) return;
                this.setVolumeLevel(radio.value);
                document.querySelectorAll('input[name="setting-volume-level"]').forEach(r => {
                    r.checked = r.value === radio.value;
                });
            });
        });

        const cueSelect = document.getElementById('setting-cue-output');
        if (cueSelect) {
            cueSelect.addEventListener('change', async () => {
                const ok = await this.setCueSinkId(cueSelect.value);
                if (ok) {
                    MixMaster.Utils.showNotification('Saída de pré-escuta atualizada', 'info');
                }
            });
        }
    }

    /**
     * Liga o select "Latência do Áudio" (Configurações → Áudio). O AudioContext
     * já foi criado no init(), então mudar o latencyHint não tem efeito em tempo
     * real (a Web Audio API não permite recriar o hint de um contexto existente)
     * — por isso salvamos a preferência e ela passa a valer na próxima vez que o
     * app abrir (ver uso de `savedLatency` no início do init()).
     */
    _bindLatencySetting() {
        const select = document.getElementById('setting-latency');
        if (!select) return;

        const saved = localStorage.getItem('mixmaster_latency_hint') || 'interactive';
        select.value = saved;

        select.addEventListener('change', () => {
            localStorage.setItem('mixmaster_latency_hint', select.value);
            MixMaster.Utils.showNotification(
                'Latência atualizada — será aplicada na próxima vez que o app abrir',
                'info',
                4500
            );
        });
    }

    _syncVolumeLevelRadios(level) {
        document.querySelectorAll('input[name="volume-level"], input[name="setting-volume-level"]').forEach(radio => {
            radio.checked = radio.value === level;
        });
    }

    async resume() {
        if (this.ctx && this.ctx.state === 'suspended') {
            await this.ctx.resume();
        }
    }

    createDeckChain() {
        if (!this.ctx) throw new Error('AudioContext não inicializado');

        const gainNode = this.ctx.createGain();
        const filterNode = this.ctx.createBiquadFilter();
        const volumeNode = this.ctx.createGain();
        const analyserNode = this.ctx.createAnalyser();
        const crossfaderGain = this.ctx.createGain();
        const pflSend = this.ctx.createGain();
        pflSend.gain.value = 0;

        filterNode.type = 'lowpass';
        filterNode.frequency.value = 20000;
        analyserNode.fftSize = 2048;

        let eq3 = null;
        let eqHigh = null;
        let eqMid = null;
        let eqLow = null;

        if (typeof Tone !== 'undefined') {
            eq3 = new Tone.EQ3({ low: 0, mid: 0, high: 0, lowFrequency: 250, highFrequency: 3000 });
            Tone.connect(gainNode, eq3);
            eq3.connect(filterNode);
        } else {
            eqHigh = this.ctx.createBiquadFilter();
            eqMid = this.ctx.createBiquadFilter();
            eqLow = this.ctx.createBiquadFilter();
            eqHigh.type = 'highshelf';
            eqHigh.frequency.value = 3000;
            eqMid.type = 'peaking';
            eqMid.frequency.value = 1000;
            eqMid.Q.value = 1;
            eqLow.type = 'lowshelf';
            eqLow.frequency.value = 250;
            gainNode.connect(eqHigh);
            eqHigh.connect(eqMid);
            eqMid.connect(eqLow);
            eqLow.connect(filterNode);
        }

        filterNode.connect(volumeNode);
        filterNode.connect(pflSend);
        volumeNode.connect(analyserNode);
        analyserNode.connect(crossfaderGain);
        pflSend.connect(this.cueBus);

        return {
            gainNode,
            eq3,
            eqHigh,
            eqMid,
            eqLow,
            filterNode,
            volumeNode,
            analyserNode,
            crossfaderGain,
            pflSend,
            input: gainNode,
            output: crossfaderGain
        };
    }

    async decodeAudio(arrayBuffer) {
        if (!this.ctx) throw new Error('AudioContext não inicializado');
        return await this.ctx.decodeAudioData(arrayBuffer);
    }

    get currentTime() {
        return this.ctx ? this.ctx.currentTime : 0;
    }

    setMasterVolume(value) {
        if (!this.masterGain) return;
        this._masterVolumeValue = value;
        const gain = value / 100;
        this.masterGain.gain.setTargetAtTime(gain, this.currentTime, 0.01);
    }

    setVolumeNormalization(enabled) {
        this.volumeNormalizationEnabled = enabled;
        this.emit('normalizationChange', enabled);
    }

    setVolumeLevel(level) {
        this.volumeLevel = level;
        const t = this.currentTime;

        const profiles = {
            quiet: { threshold: -6, makeupDb: -6 },
            normal: { threshold: -1, makeupDb: 0 },
            loud: { threshold: -0.3, makeupDb: 6 }
        };

        const profile = profiles[level] || profiles.normal;

        if (this.masterLimiter?.threshold?.setTargetAtTime) {
            this.masterLimiter.threshold.setTargetAtTime(profile.threshold, t, 0.01);
        } else if (this.masterLimiter?.threshold?.value !== undefined) {
            this.masterLimiter.threshold.value = profile.threshold;
        } else if (this.masterLimiter?.ratio) {
            const legacy = {
                quiet: { threshold: -6, ratio: 4, knee: 6, attack: 0.005, release: 0.1, makeupDb: -6 },
                normal: { threshold: -1, ratio: 20, knee: 0, attack: 0.005, release: 0.05, makeupDb: 0 },
                loud: { threshold: -3, ratio: 12, knee: 2, attack: 0.003, release: 0.08, makeupDb: 6 }
            };
            const lp = legacy[level] || legacy.normal;
            this.masterLimiter.threshold.setTargetAtTime(lp.threshold, t, 0.01);
            this.masterLimiter.ratio.setTargetAtTime(lp.ratio, t, 0.01);
            this.masterLimiter.knee.setTargetAtTime(lp.knee, t, 0.01);
            this.masterLimiter.attack.setTargetAtTime(lp.attack, t, 0.01);
            this.masterLimiter.release.setTargetAtTime(lp.release, t, 0.01);
            profile.makeupDb = lp.makeupDb;
        }

        this.masterMakeupGain.gain.setTargetAtTime(
            MixMaster.Utils.dbToGain(profile.makeupDb),
            t,
            0.01
        );

        if (level === 'loud') {
            MixMaster.Utils.showNotification(
                'Nível Alto — pode haver perda de qualidade dinâmica',
                'warning',
                4500
            );
        }

        this.emit('volumeLevelChange', level);
        if (typeof this._syncVolumeLevelRadios === 'function') {
            this._syncVolumeLevelRadios(level);
        }
    }

    computeNormalizationTrim(trackRms) {
        if (!this.volumeNormalizationEnabled || !trackRms || trackRms <= 0) {
            return 100;
        }
        const targetLinear = MixMaster.Utils.dbToGain(this.TARGET_RMS_DB);
        const gainLinear = targetLinear / trackRms;
        const gainDb = MixMaster.Utils.gainToDb(gainLinear);
        return MixMaster.Utils.clamp(100 + (gainDb / 12) * 100, 0, 200);
    }

    applyNormalizationToDeck(deckId, deck, mixer) {
        if (!mixer) return;
        const trim = this.computeNormalizationTrim(deck.trackRms);
        mixer.setGain(deckId, trim);
        deck.normalizationTrim = trim;
    }

    _reapplyNormalizationForLoadedDecks() {
        const app = this.app;
        if (!app?.mixer) return;
        ['A', 'B'].forEach(id => {
            const deck = id === 'A' ? app.deckA : app.deckB;
            if (deck?.buffer) {
                this.applyNormalizationToDeck(id, deck, app.mixer);
            }
        });
    }

    getMasterLevel() {
        if (!this.masterAnalyser) return { rms: 0, peak: 0, isClipping: false };

        const dataArray = new Uint8Array(this.masterAnalyser.frequencyBinCount);
        this.masterAnalyser.getByteTimeDomainData(dataArray);

        let sum = 0;
        let peak = 0;
        for (let i = 0; i < dataArray.length; i++) {
            const val = (dataArray[i] - 128) / 128;
            const absVal = Math.abs(val);
            sum += absVal * absVal;
            if (absVal > peak) peak = absVal;
        }

        const rms = Math.sqrt(sum / dataArray.length);
        return { rms, peak, isClipping: peak > 0.99 };
    }
};
