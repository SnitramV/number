importScripts('audio-analysis-core.js');

self.onmessage = (e) => {
    const { id, channelData, sampleRate, duration } = e.data;
    try {
        const result = AudioAnalysisCore.analyze(channelData, sampleRate, duration);
        self.postMessage({ id, ok: true, result });
    } catch (err) {
        self.postMessage({ id, ok: false, error: err.message });
    }
};
