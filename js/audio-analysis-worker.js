importScripts('audio-analysis-core.js');

self.onmessage = (e) => {
    const { id, channelData, sampleRate, duration, mode, regions, bpm } = e.data;
    try {
        const result = mode === 'rhythm'
            ? AudioAnalysisCore.analyzeRhythm(null, sampleRate, duration, bpm, regions)
            : AudioAnalysisCore.analyze(channelData, sampleRate, duration);
        self.postMessage({ id, ok: true, result });
    } catch (err) {
        self.postMessage({ id, ok: false, error: err.message });
    }
};
