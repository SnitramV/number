// Background audio analysis: serialize preparation AND inference, and give
// playback exclusive priority. Never resample a complete track for YAMNet.
window.MixMaster = window.MixMaster || {};

MixMaster.EmbeddingEngine = class EmbeddingEngine extends MixMaster.EventEmitter {
    // Vibe vectors remain valid. New structure records also retain sparse
    // vocal observations from the same twelve inference windows.
    static MODEL_VERSION = 'yamnet-1024-v1';
    static BOUNDARY_MODEL_VERSION = 'yamnet-novelty-v2-vocals';
    static TARGET_SAMPLE_RATE = 16000;
    static WINDOW_SECONDS = 3;
    static MAX_WINDOWS = 3;
    static BOUNDARY_REGION_SECONDS = 45;
    static BOUNDARY_WINDOW_SECONDS = 1.5;
    static BOUNDARY_MAX_WINDOWS = 6;
    static BOUNDARY_MIN_CONFIDENCE = 1.15;
    static PLAYBACK_GRACE_MS = 2000;
    static MIN_COOLDOWN_MS = 250;

    constructor() {
        super();
        this.enabled = localStorage.getItem('mixmaster_vibe_analysis_enabled') !== 'false';
        this.worker = null;
        this.nextId = 0;
        this.pending = new Map();
        this.status = { state: 'idle', message: this.enabled ? 'Vibe: análise somente com os decks parados' : 'Análise de vibe desativada' };
        this.totalInBatch = 0;
        this.completedInBatch = 0;
        this._queuedCount = 0;
        this._generation = 0;
        this._holdUntil = 0;
        this._failed = false;
        this._queue = Promise.resolve();
        this._jobs = new WeakMap();
        this._progressEl = null;
        // Lazy worker creation also defers TF.js loading/model warm-up.
    }

    isPlaybackActive() {
        const app = window.MixMaster?.app;
        return !!(app?.deckA?.isPlaying || app?.deckB?.isPlaying);
    }

    notifyPlaybackStarting() {
        this._holdUntil = Date.now() + EmbeddingEngine.PLAYBACK_GRACE_MS;
        if (this.pending.size) this._abortWorker('VIBE_PAUSED');
        if (this._queuedCount && this.enabled) this._showPaused();
    }

    setEnabled(enabled) {
        enabled = !!enabled;
        if (enabled === this.enabled && !this._failed) return;
        this.enabled = enabled;
        localStorage.setItem('mixmaster_vibe_analysis_enabled', String(enabled));
        this.cancelPending();
        this._failed = false;
        this._setStatus(enabled ? 'idle' : 'disabled', enabled
            ? 'Vibe: análise somente com os decks parados' : 'Análise de vibe desativada');
    }

    cancelPending() {
        this._generation++;
        this._jobs = new WeakMap();
        this._abortWorker('VIBE_CANCELLED');
        this._setProgressText(null);
    }

    _interruption(code) {
        const error = new Error(code === 'VIBE_PAUSED' ? 'Análise suspensa para priorizar reprodução' : 'Análise cancelada');
        error.code = code;
        return error;
    }

    _abortWorker(code, error = this._interruption(code)) {
        this.worker?.terminate();
        this.worker = null;
        for (const entry of this.pending.values()) {
            clearTimeout(entry.timeout);
            entry.reject(error);
        }
        this.pending.clear();
    }

    _failWorker(error) {
        this._failed = true;
        this._abortWorker('VIBE_FAILED', error);
        this._setProgressText(null);
        this._setStatus('unavailable', `Vibe indisponível: ${error.message}. A ordenação usa BPM, tom e energia.`);
    }

    _initWorker() {
        if (this.worker) return;
        if (typeof Worker === 'undefined') throw new Error('Web Worker indisponível');
        const worker = new Worker('js/embedding-worker.js');
        this.worker = worker;
        worker.onmessage = e => { if (this.worker === worker) this._onWorkerMessage(e.data); };
        worker.onerror = e => {
            if (this.worker === worker) this._failWorker(new Error(e.message || 'Falha no modelo de vibe'));
        };
        worker.onmessageerror = () => {
            if (this.worker === worker) this._failWorker(new Error('Resposta inválida do modelo de vibe'));
        };
    }

    _onWorkerMessage(data) {
        if (data.type === 'model-loading') {
            this._setStatus('loading', 'Carregando modelo de vibe com os decks parados…');
            return;
        }
        if (data.type === 'model-ready') {
            this.workerThreads = data.threads;
            this._setStatus('ready', 'Modelo de vibe disponível; análise com os decks parados');
            return;
        }
        if (data.type !== 'result') return;
        const entry = this.pending.get(data.id);
        if (!entry) return;
        clearTimeout(entry.timeout);
        this.pending.delete(data.id);
        if (data.ok) {
            const vectors = data.embeddings || [data.embedding];
            vectors.forEach((vector, i) => {
                if (Number.isFinite(data.vocalScores?.[i])) vector.vocalScore = data.vocalScores[i];
            });
            entry.resolve(vectors);
        }
        else entry.reject(new Error(data.error || 'Falha no modelo de vibe'));
    }

    _guard(generation) {
        if (!this.enabled || generation !== this._generation || this._failed) throw this._interruption('VIBE_CANCELLED');
        if (this.isPlaybackActive() || Date.now() < this._holdUntil) throw this._interruption('VIBE_PAUSED');
    }

    _showPaused() {
        this._setStatus('paused', 'Vibe aguardando os decks pararem. Reprodução tem prioridade.');
        this._setProgressText('Vibe pausada durante a reprodução');
    }

    async _waitForIdle(generation) {
        for (;;) {
            if (!this.enabled || generation !== this._generation || this._failed) throw this._interruption('VIBE_CANCELLED');
            if (this.isPlaybackActive()) this._holdUntil = Date.now() + EmbeddingEngine.PLAYBACK_GRACE_MS;
            if (!this.isPlaybackActive() && Date.now() >= this._holdUntil) return;
            this._showPaused();
            await new Promise(resolve => setTimeout(resolve, 250));
        }
    }

    _enqueue(audioBuffer, kind, task) {
        if (!this.enabled || this._failed || !audioBuffer?.duration) return Promise.resolve(null);
        const jobs = this._jobs.get(audioBuffer) || {};
        if (jobs[kind]) return jobs[kind];
        this._jobs.set(audioBuffer, jobs);
        const generation = this._generation;
        this._queuedCount++;
        this.totalInBatch++;
        const run = async () => {
            while (this.enabled && generation === this._generation && !this._failed) {
                try {
                    await this._waitForIdle(generation);
                    this._setStatus('analyzing', 'Analisando vibe com os decks parados');
                    this._renderProgress();
                    return await task(generation);
                } catch (error) {
                    if (error.code === 'VIBE_PAUSED') continue;
                    if (error.code !== 'VIBE_CANCELLED') {
                        MixMaster.Logger?.warn('embedding', 'Análise de vibe interrompida', error);
                        this._failWorker(error);
                    }
                    return null;
                }
            }
            return null;
        };
        const result = this._queue.then(run, run).finally(() => {
            delete jobs[kind];
            this._queuedCount--;
            this.completedInBatch++;
            if (!this._queuedCount) {
                this.totalInBatch = this.completedInBatch = 0;
                this._setProgressText(null);
                if (this.enabled && !this._failed) this._setStatus('idle', 'Vibe: análises concluídas; reprodução tem prioridade');
            }
        });
        jobs[kind] = result;
        this._queue = result.catch(() => {});
        return result;
    }

    computeEmbedding(audioBuffer) {
        return this._enqueue(audioBuffer, 'embedding', async generation => {
            const duration = Math.min(audioBuffer.duration, EmbeddingEngine.WINDOW_SECONDS);
            const lastStart = Math.max(0, audioBuffer.duration - duration);
            const starts = [...new Set([0, lastStart / 2, lastStart])];
            let average = null;
            for (const start of starts) {
                const vector = await this._inferWindow(audioBuffer, start, duration, generation);
                average ||= new Float32Array(vector.length);
                for (let i = 0; i < vector.length; i++) average[i] += vector[i] / starts.length;
            }
            return average;
        });
    }

    computeStructureBoundaries(audioBuffer) {
        if (!this.enabled || this._failed || !audioBuffer) return Promise.resolve(null);
        const noBoundary = { intro_start: null, outro_start: null, confidence: 0, source: 'yamnet-novelty' };
        if (audioBuffer.duration < EmbeddingEngine.BOUNDARY_REGION_SECONDS) return Promise.resolve(noBoundary);
        return this._enqueue(audioBuffer, 'structure', async generation => {
            const duration = audioBuffer.duration;
            const regionLength = Math.min(EmbeddingEngine.BOUNDARY_REGION_SECONDS, duration / 2);
            const intro = await this._analyzeRegion(audioBuffer, 0, regionLength, generation);
            const outro = await this._analyzeRegion(audioBuffer, duration - regionLength, duration, generation);
            if (!intro && !outro) return noBoundary;
            return { intro_start: intro?.boundaryTime ?? null, outro_start: outro?.boundaryTime ?? null,
                confidence: Math.max(intro?.confidence ?? 0, outro?.confidence ?? 0),
                intro_confidence: intro?.confidence ?? 0, outro_confidence: outro?.confidence ?? 0,
                vocalWindows: [...(intro?.vocalWindows || []), ...(outro?.vocalWindows || [])], source: 'yamnet-novelty' };
        });
    }

    async _analyzeRegion(audioBuffer, start, end, generation) {
        const length = EmbeddingEngine.BOUNDARY_WINDOW_SECONDS;
        const count = Math.min(EmbeddingEngine.BOUNDARY_MAX_WINDOWS, Math.floor((end - start) / length));
        if (count < 3) return null;
        const vectors = [];
        const starts = [];
        for (let i = 0; i < count; i++) {
            const time = start + i * (end - start - length) / (count - 1);
            starts.push(time);
            vectors.push(await this._inferWindow(audioBuffer, time, length, generation));
        }
        const novelty = vectors.slice(1).map((vector, i) => {
            const sim = MixMaster.Utils.cosineSimilarity(vectors[i], vector);
            return sim == null ? 0 : 1 - sim;
        });
        const mean = novelty.reduce((sum, value) => sum + value, 0) / novelty.length;
        let peak = 0;
        for (let i = 1; i < novelty.length; i++) if (novelty[i] > novelty[peak]) peak = i;
        const confidence = mean > 0 ? novelty[peak] / mean : 0;
        const vocalWindows = vectors.flatMap((vector, i) => Number.isFinite(vector.vocalScore)
            ? [{ start: starts[i], end: starts[i]+length, score: vector.vocalScore }] : []);
        return { boundaryTime: confidence >= EmbeddingEngine.BOUNDARY_MIN_CONFIDENCE ? starts[peak + 1] : null,
            confidence, vocalWindows };
    }

    async _inferWindow(audioBuffer, start, duration, generation) {
        await this._waitForIdle(generation);
        const pcm = await this._resampleWindow(audioBuffer, start, duration, generation);
        this._guard(generation);
        const began = Date.now();
        const [vector] = await this._sendToWorker(pcm, generation);
        this._guard(generation);
        // Give other applications a break as well: approximately 20% duty
        // after each short inference, on a single WASM thread.
        const cooldown = Math.max(EmbeddingEngine.MIN_COOLDOWN_MS, Math.min(2000, (Date.now() - began) * 4));
        await new Promise(resolve => setTimeout(resolve, cooldown));
        this._guard(generation);
        return vector;
    }

    async _resampleWindow(audioBuffer, start, duration, generation) {
        this._guard(generation);
        const rate = EmbeddingEngine.TARGET_SAMPLE_RATE;
        const length = Math.max(1, Math.ceil(duration * rate));
        if (audioBuffer.sampleRate === rate && audioBuffer.numberOfChannels === 1) {
            const offset = Math.round(start * rate);
            return audioBuffer.getChannelData(0).slice(offset, offset + length);
        }
        const OfflineCtx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
        const offline = new OfflineCtx(1, length, rate);
        const source = offline.createBufferSource();
        source.buffer = audioBuffer;
        source.connect(offline.destination);
        source.start(0, start, duration);
        const rendered = await offline.startRendering();
        this._guard(generation);
        return rendered.getChannelData(0).slice();
    }

    _sendToWorker(pcm, generation) {
        this._guard(generation);
        this._initWorker();
        const id = this.nextId++;
        return new Promise((resolve, reject) => {
            const timeout = setTimeout(() => this._failWorker(new Error('O modelo de vibe excedeu o tempo limite')), 120000);
            this.pending.set(id, { resolve, reject, timeout });
            try { this.worker.postMessage({ id, windows: [pcm], mode: 'sequence' }, [pcm.buffer]); }
            catch (error) { this._failWorker(error); }
        });
    }

    _setStatus(state, message) {
        if (this.status.state === state && this.status.message === message) return;
        this.status = { state, message };
        const el = document.getElementById('analysis-vibe-status');
        if (el) el.textContent = message;
    }

    _setProgressText(text) {
        if (!this._progressEl || !document.body.contains(this._progressEl)) {
            if (text == null) return;
            const el = document.createElement('div');
            el.id = 'embedding-progress';
            Object.assign(el.style, { position: 'fixed', right: '16px', bottom: '16px', zIndex: '9999',
                padding: '6px 12px', borderRadius: '999px', background: 'rgba(20,20,24,0.85)', color: '#00d4ff',
                font: '12px/1.4 system-ui, sans-serif', pointerEvents: 'none' });
            document.body.appendChild(el);
            this._progressEl = el;
        }
        this._progressEl.style.display = text == null ? 'none' : '';
        if (text != null) this._progressEl.textContent = text;
    }

    _renderProgress() {
        this._setProgressText(`Analisando áudio: ${this.completedInBatch}/${this.totalInBatch} — decks parados`);
    }
};

MixMaster.embeddingEngine = new MixMaster.EmbeddingEngine();
