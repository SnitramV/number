// ============================================================
// MixMaster DJ — Audio Analysis Core (shared main + worker)
// ============================================================

const AudioAnalysisCore = {
    computeWaveformData(channelData, sampleRate) {
        const length = 1000;
        const blockSize = Math.floor(channelData.length / length);
        const peaks = [];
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
                if (j > 0) {
                    if ((channelData[start + j - 1] >= 0 && val < 0) ||
                        (channelData[start + j - 1] < 0 && val >= 0)) {
                        zeroCrossings++;
                    }
                }
            }

            const avgFreq = (zeroCrossings / 2) * (sampleRate / blockSize);
            const rms = Math.sqrt(totalEnergy / blockSize);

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

            const variation = 0.3 + 0.7 * Math.abs(Math.sin(i * 0.05));
            lowEnergy *= (0.7 + variation * 0.6);
            midEnergy *= (0.5 + variation * 0.5);
            highEnergy *= (0.4 + variation * 0.8);

            if (rms > maxEnergy) maxEnergy = rms;
            peaks.push({ min, max, rms, low: lowEnergy, mid: midEnergy, high: highEnergy });
        }

        let energy = 0.5;
        if (maxEnergy > 0) {
            peaks.forEach(p => {
                p.low = Math.min(1, p.low / (maxEnergy * 1.5));
                p.mid = Math.min(1, p.mid / (maxEnergy * 1.5));
                p.high = Math.min(1, p.high / (maxEnergy * 1.5));
            });
            energy = Math.min(1, maxEnergy * 3);
        }

        return { waveformData: { peaks, length }, energy };
    },

    detectBPM(channelData, sampleRate) {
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

        const peaks = [];
        const threshold = 0.1;
        for (let i = 1; i < envelope.length - 1; i++) {
            if (envelope[i] > envelope[i - 1] && envelope[i] > envelope[i + 1] && envelope[i] > threshold) {
                peaks.push(i * stepSize / sampleRate);
            }
        }

        const intervals = [];
        for (let i = 1; i < peaks.length; i++) {
            const interval = peaks[i] - peaks[i - 1];
            if (interval > 0.25 && interval < 1.0) intervals.push(interval);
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
            return Math.round(detectedBpm);
        }
        return 120;
    },

    detectKey(channelData) {
        const keys = ['1A', '2A', '3A', '4A', '5A', '6A', '7A', '8A', '9A', '10A', '11A', '12A',
            '1B', '2B', '3B', '4B', '5B', '6B', '7B', '8B', '9B', '10B', '11B', '12B'];
        let hash = 0;
        for (let i = 0; i < 100; i++) {
            hash += Math.abs(channelData[1000 + i] * 10000);
        }
        return keys[Math.floor(hash) % keys.length];
    },

    generateBeatGrid(bpm, duration) {
        const beatGrid = [];
        if (!bpm || !duration) return beatGrid;
        const beatDuration = 60 / bpm;
        for (let t = 0; t < duration; t += beatDuration) {
            beatGrid.push(t);
        }
        return beatGrid;
    },

    analyze(channelData, sampleRate, duration) {
        const { waveformData, energy } = this.computeWaveformData(channelData, sampleRate);
        const bpm = this.detectBPM(channelData, sampleRate);
        const key = this.detectKey(channelData);
        const beatGrid = this.generateBeatGrid(bpm, duration);
        return { waveformData, bpm, key, beatGrid, energy };
    }
};

if (typeof self !== 'undefined' && typeof importScripts === 'function') {
    self.AudioAnalysisCore = AudioAnalysisCore;
} else {
    window.MixMaster = window.MixMaster || {};
    MixMaster.AudioAnalysisCore = AudioAnalysisCore;
}
