// ============================================================
// MixMaster DJ — Audio Analysis (Web Worker wrapper)
// ============================================================
window.MixMaster = window.MixMaster || {};

MixMaster.AudioAnalysis = class AudioAnalysis {
    constructor() {
        this.worker = null;
        this.nextId = 0;
        this.pending = new Map();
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
                if (ok) entry.resolve(result);
                else entry.reject(new Error(error || 'Worker analysis failed'));
            };
            this.worker.onerror = () => {
                this.worker = null;
            };
        } catch (err) {
            console.warn('Web Worker indisponível, usando análise síncrona:', err);
            this.worker = null;
        }
    }

    analyze(buffer) {
        const channelData = buffer.getChannelData(0);
        const sampleRate = buffer.sampleRate;
        const duration = buffer.duration;

        if (!this.worker) {
            return Promise.resolve(
                MixMaster.AudioAnalysisCore.analyze(channelData, sampleRate, duration)
            );
        }

        return new Promise((resolve, reject) => {
            const id = this.nextId++;
            this.pending.set(id, { resolve, reject });
            const copy = new Float32Array(channelData);
            this.worker.postMessage(
                { id, channelData: copy, sampleRate, duration },
                [copy.buffer]
            );
        });
    }

    destroy() {
        if (this.worker) {
            this.worker.terminate();
            this.worker = null;
        }
        this.pending.clear();
    }
};

MixMaster.audioAnalysis = new MixMaster.AudioAnalysis();
