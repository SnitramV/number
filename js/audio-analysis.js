// ============================================================
// MixMaster DJ — Audio Analysis (Web Worker wrapper)
// ============================================================
window.MixMaster = window.MixMaster || {};

MixMaster.AudioAnalysis = class AudioAnalysis {
    constructor() {
        this.worker = null;
        this.nextId = 0;
        this.pending = new Map();
        this.timeoutMs = 60000;
        this._initWorker();
    }

    _initWorker() {
        if (typeof Worker === 'undefined') return;
        try {
            this.worker = new Worker('js/audio-analysis-worker.js');
            this.worker.onmessage = (e) => {
                const { id, ok, result, error } = e.data;
                const entry = this.pending.get(id);
                if (!entry) return;
                this.pending.delete(id);
                clearTimeout(entry.timeout);
                if (ok) entry.resolve(result);
                else entry.reject(new Error(error || 'Worker analysis failed'));
            };
            this.worker.onerror = () => this._failWorker(new Error('Falha no worker de análise. Tente carregar a faixa novamente.'));
            this.worker.onmessageerror = () => this._failWorker(new Error('Resposta inválida do worker de análise.'));
        } catch (err) {
            console.warn('Web Worker indisponível, usando análise síncrona:', err);
            this.worker = null;
        }
    }

    _failWorker(error) {
        this.worker?.terminate();
        this.worker = null;
        for (const entry of this.pending.values()) {
            clearTimeout(entry.timeout);
            entry.reject(error);
        }
        this.pending.clear();
    }

    analyze(buffer) {
        const channelData = buffer.getChannelData(0);
        const sampleRate = buffer.sampleRate;
        const duration = buffer.duration;

        if (!this.worker) {
            return Promise.resolve().then(() => MixMaster.AudioAnalysisCore.analyze(channelData, sampleRate, duration));
        }

        const copy = new Float32Array(channelData);
        return this._request({ channelData: copy, sampleRate, duration }, [copy.buffer]);
    }

    // Upgrade cached analyses without copying or reanalyzing a whole song.
    // At most 60 seconds, decimated to ~4 kHz, are transferred to the worker.
    analyzeRhythm(buffer, bpm) {
        if (!this.worker) return Promise.resolve(null);
        const duration = buffer.duration, length = Math.min(20, duration);
        const source = buffer.getChannelData(0);
        const stride = Math.max(1, Math.floor(buffer.sampleRate / 4000));
        const sampleRate = buffer.sampleRate / stride;
        const starts = [...new Set([0, Math.max(0, (duration-length)/2), Math.max(0, duration-length)])];
        const regions = starts.map(start => {
            const data = new Float32Array(Math.floor(length*sampleRate));
            const offset = Math.round(start*buffer.sampleRate);
            for (let i=0; i<data.length; i++) data[i] = source[offset+i*stride] || 0;
            return { start, data };
        });
        return this._request({ mode: 'rhythm', regions, sampleRate, duration, bpm }, regions.map(value=>value.data.buffer));
    }

    _request(payload, transfers) {
        return new Promise((resolve, reject) => {
            const id = this.nextId++;
            const timeout = setTimeout(() => this._failWorker(new Error('A análise de áudio excedeu 60 segundos.')), this.timeoutMs);
            this.pending.set(id, { resolve, reject, timeout });
            try {
                this.worker.postMessage({ id, ...payload }, transfers);
            } catch (error) {
                this._failWorker(error);
            }
        });
    }

    destroy() {
        this._failWorker(new Error('Análise de áudio encerrada.'));
    }
};

MixMaster.audioAnalysis = new MixMaster.AudioAnalysis();
