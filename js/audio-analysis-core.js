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

        return { waveformData: { peaks, length }, energy, rms: maxEnergy };
    },

    computeTrackRms(channelData) {
        if (!channelData?.length) return 0;
        let sum = 0;
        for (let i = 0; i < channelData.length; i++) {
            sum += channelData[i] * channelData[i];
        }
        return Math.sqrt(sum / channelData.length);
    },

    // ------------------------------------------------------------
    // DETECÇÃO DE BPM — autocorrelação do envelope de onset
    // ------------------------------------------------------------
    // O algoritmo antigo (pico-a-pico com threshold fixo de 0.1 sobre o
    // envelope de energia bruto) tinha dois problemas: o threshold absoluto
    // não se adapta a faixas mais quietas/altas ou masterizadas com
    // compressão dinâmica diferente, e picos de amplitude nem sempre
    // coincidem com o ataque real da batida (graves sustentados podem
    // "esconder" o próximo ataque). Autocorrelação evita picking de picos
    // por completo: mede o quanto o envelope se parece com ele mesmo
    // deslocado no tempo, pra cada período candidato — o período que
    // produz a maior auto-similaridade é o BPM.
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
        if (envelope.length < 4) return 120;

        // Onset strength: derivada meia-onda retificada do envelope — realça
        // ataques (começos de nota/batida) em vez de amplitude crua.
        const onset = new Array(envelope.length).fill(0);
        for (let i = 1; i < envelope.length; i++) {
            onset[i] = Math.max(0, envelope[i] - envelope[i - 1]);
        }

        const frameRate = sampleRate / stepSize; // frames de envelope/segundo
        const scoreAtLag = (lag) => {
            if (lag < 1 || lag >= onset.length) return -Infinity;
            let sum = 0;
            for (let i = 0; i + lag < onset.length; i++) sum += onset[i] * onset[i + lag];
            const n = onset.length - lag;
            return n > 0 ? sum / n : -Infinity;
        };

        // Restringe a busca a tempos musicalmente plausíveis (60-200 BPM) —
        // fora disso é ruído/harmônico espúrio, não a pulsação real.
        const minLag = Math.floor(frameRate * 60 / 200);
        const maxLag = Math.ceil(frameRate * 60 / 60);

        let globalBestScore = -Infinity;
        const scores = [];
        for (let lag = minLag; lag <= maxLag; lag++) {
            const score = scoreAtLag(lag);
            scores.push({ lag, score });
            if (score > globalBestScore) globalBestScore = score;
        }
        if (!scores.length || globalBestScore <= 0) return 120;

        // Sinais bem periódicos correlacionam fortemente em TODOS os
        // múltiplos do período verdadeiro (T, 2T, 3T...) — às vezes a
        // subharmônica (2T = metade do tempo real) sai com magnitude até
        // MAIOR que o período fundamental, dependendo da forma exata do
        // transiente. Mas o período verdadeiro SEMPRE forma um máximo local
        // genuíno na autocorrelação (score[T] ≥ score[T-1] e score[T] ≥
        // score[T+1]), mesmo quando não é o máximo global — é uma
        // propriedade matemática de sinais periódicos, não uma heurística.
        // Por isso buscamos o primeiro máximo local relevante da esquerda
        // pra direita (tempo mais rápido primeiro) acima de um piso de
        // ruído bem baixo, em vez de só o pico global.
        const noiseFloor = globalBestScore * 0.15;
        let bestLag = null;
        for (let i = 1; i < scores.length - 1; i++) {
            const { lag, score } = scores[i];
            if (score < noiseFloor) continue;
            if (score >= scores[i - 1].score && score >= scores[i + 1].score) {
                bestLag = lag;
                break;
            }
        }
        if (bestLag == null) {
            bestLag = scores.reduce((a, b) => (b.score > a.score ? b : a)).lag;
        }

        // Interpolação parabólica: refina o lag inteiro escolhido usando a
        // curvatura da autocorrelação nos vizinhos imediatos, dando uma
        // estimativa sub-frame em vez de travar em múltiplos de ~10ms —
        // isso importa principalmente em tempos altos, onde 1 frame de
        // diferença já representa vários BPM.
        const s = (lag) => scoreAtLag(lag);
        const y0 = s(bestLag - 1), y1 = s(bestLag), y2 = s(bestLag + 1);
        const denom = (y0 - 2 * y1 + y2);
        let refinedLag = bestLag;
        if (Number.isFinite(denom) && Math.abs(denom) > 1e-12) {
            const delta = 0.5 * (y0 - y2) / denom;
            if (Math.abs(delta) < 1) refinedLag = bestLag + delta;
        }

        let bpm = 60 * frameRate / refinedLag;

        // Mantém a convenção de exibição já usada no resto do app (90-180).
        // Compara o valor ARREDONDADO contra os limites — não o bruto: um
        // resultado genuinamente correto pode cair em algo como 89.55 só
        // por causa da quantização de lag inteiro (frames discretos de
        // ~10ms), e "89.55 < 90" antes de arredondar dobrava por engano uma
        // resposta que já estava certa (89.55 → 90, não deveria virar 179).
        while (Math.round(bpm) < 90) bpm *= 2;
        while (Math.round(bpm) > 180) bpm /= 2;
        return Math.round(bpm * 100) / 100;
    },

    // ------------------------------------------------------------
    // Fallback de ÚLTIMO RECURSO. Não é uma detecção de tom — é uma soma de
    // 100 samples (2,3ms) numa posição fixa do buffer usada como semente pra
    // escolher um dos 24 tons Camelot, sem nenhuma relação musical real com
    // a faixa. Só é chamado quando detectKeyReal() (chromagram, abaixo) não
    // consegue produzir um resultado confiável — ex.: faixa curta demais, ou
    // trecho de silêncio/ruído sem conteúdo tonal claro.
    // ------------------------------------------------------------
    detectKeyFallback(channelData) {
        const keys = ['1A', '2A', '3A', '4A', '5A', '6A', '7A', '8A', '9A', '10A', '11A', '12A',
            '1B', '2B', '3B', '4B', '5B', '6B', '7B', '8B', '9B', '10B', '11B', '12B'];
        let hash = 0;
        for (let i = 0; i < 100; i++) {
            hash += Math.abs(channelData[1000 + i] * 10000);
        }
        return keys[Math.floor(hash) % keys.length];
    },

    // Converte o tom (0-11, notação de pitch class) + modo (0 = menor,
    // 1 = maior) que a Spotify Audio Analysis/Audio Features API retorna
    // pra notação Camelot usada no resto do app. Isto é uma detecção de tom
    // REAL (vem de análise de áudio de verdade feita pela Spotify), bem mais
    // confiável que detectKey() acima — que é só um placeholder: soma 100
    // samples a partir de uma posição fixa do buffer e usa isso como hash,
    // sem nenhuma relação musical com o conteúdo real da faixa. Sempre que
    // houver key/mode válidos vindos da Spotify, o chamador deve preferir
    // este método a detectKey().
    // Fonte da tabela: mapeamento padrão pitch-class+mode -> Camelot Wheel.
    CAMELOT_FROM_PITCH_CLASS: {
        // índice = pitch class (0=C, 1=C#/Db, 2=D, ... 11=B)
        major: ['8B', '3B', '10B', '5B', '12B', '7B', '2B', '9B', '4B', '11B', '6B', '1B'],
        minor: ['5A', '12A', '7A', '2A', '9A', '4A', '11A', '6A', '1A', '8A', '3A', '10A']
    },

    keyFromSpotifyPitchClass(pitchClass, mode) {
        if (!Number.isInteger(pitchClass) || pitchClass < 0 || pitchClass > 11) return null;
        const table = mode === 1 ? this.CAMELOT_FROM_PITCH_CLASS.major : this.CAMELOT_FROM_PITCH_CLASS.minor;
        return table[pitchClass] || null;
    },

    // Extrai key/mode de um objeto spotifyAnalysis sem assumir uma forma
    // fixa: cobre tanto o endpoint de Audio Analysis (campos aninhados em
    // `.track.key`/`.track.mode`) quanto o de Audio Features (campos no
    // nível raiz). `key === -1` é o valor que a própria Spotify usa pra "não
    // detectado" — nesse caso não há dado real pra usar, retorna null e o
    // chamador deve cair pro fallback local.
    keyFromSpotifyAnalysis(spotifyAnalysis) {
        if (!spotifyAnalysis) return null;
        const data = spotifyAnalysis.track || spotifyAnalysis;
        if (!Number.isInteger(data.key) || data.key < 0) return null;
        return this.keyFromSpotifyPitchClass(data.key, data.mode);
    },

    // ------------------------------------------------------------
    // DETECÇÃO DE TOM REAL — chromagram + correlação de Krumhansl-Schmuckler
    // ------------------------------------------------------------
    // Usada pra faixas locais sem dado de tom vindo da Spotify. Substitui o
    // hash de detectKeyFallback() por uma análise que de fato olha pro
    // conteúdo tonal do áudio:
    //   1. FFT de janelas do sinal (_fft) → espectro de frequência
    //   2. Cada bin de frequência é dobrado nas 12 classes de altura (chroma),
    //      ignorando oitava — computeChroma()
    //   3. O vetor de 12 valores é correlacionado contra os perfis de
    //      Krumhansl-Schmuckler (força esperada de cada grau da escala,
    //      maior/menor) em todas as 12 rotações possíveis — a de maior
    //      correlação é o tom vencedor.
    // Roda uma vez por faixa na importação (não é caminho de tempo real),
    // então pode processar a faixa inteira com folga de desempenho.

    // FFT radix-2 iterativa (Cooley-Tukey), in-place. `re`/`im` precisam ter
    // comprimento potência de 2.
    _fft(re, im) {
        const n = re.length;
        for (let i = 1, j = 0; i < n; i++) {
            let bit = n >> 1;
            for (; j & bit; bit >>= 1) j ^= bit;
            j ^= bit;
            if (i < j) {
                let tmp = re[i]; re[i] = re[j]; re[j] = tmp;
                tmp = im[i]; im[i] = im[j]; im[j] = tmp;
            }
        }
        for (let len = 2; len <= n; len <<= 1) {
            const half = len >> 1;
            const ang = -2 * Math.PI / len;
            const wRe = Math.cos(ang), wIm = Math.sin(ang);
            for (let i = 0; i < n; i += len) {
                let curRe = 1, curIm = 0;
                for (let k = 0; k < half; k++) {
                    const aRe = re[i + k], aIm = im[i + k];
                    const bRe = re[i + k + half] * curRe - im[i + k + half] * curIm;
                    const bIm = re[i + k + half] * curIm + im[i + k + half] * curRe;
                    re[i + k] = aRe + bRe;
                    im[i + k] = aIm + bIm;
                    re[i + k + half] = aRe - bRe;
                    im[i + k + half] = aIm - bIm;
                    const nextRe = curRe * wRe - curIm * wIm;
                    const nextIm = curRe * wIm + curIm * wRe;
                    curRe = nextRe; curIm = nextIm;
                }
            }
        }
    },

    // Soma a energia espectral de janelas ao longo da faixa em 12 bins de
    // classe de altura (chroma), dobrando todas as oitavas juntas.
    computeChroma(channelData, sampleRate) {
        const frameSize = 4096;
        // Sub-amostra no tempo: só precisamos do tom médio da faixa, não da
        // evolução nota a nota, então pular janelas mantém o custo baixo
        // sem perder representatividade.
        const hop = frameSize * 4;
        const minFreq = 55;   // ~A1 — abaixo disso é sobretudo grave/kick, pouco tonal
        const maxFreq = 5000; // acima disso já são harmônicos, pouca info nova de tom

        const window = new Float64Array(frameSize);
        for (let i = 0; i < frameSize; i++) {
            window[i] = 0.5 * (1 - Math.cos(2 * Math.PI * i / (frameSize - 1)));
        }

        const chroma = new Array(12).fill(0);
        let framesProcessed = 0;
        const re = new Float64Array(frameSize);
        const im = new Float64Array(frameSize);

        for (let start = 0; start + frameSize <= channelData.length; start += hop) {
            im.fill(0);
            for (let i = 0; i < frameSize; i++) re[i] = channelData[start + i] * window[i];
            this._fft(re, im);

            const half = frameSize / 2;
            for (let k = 1; k < half; k++) {
                const freq = k * sampleRate / frameSize;
                if (freq < minFreq || freq > maxFreq) continue;
                const midi = 69 + 12 * Math.log2(freq / 440);
                const pitchClass = ((Math.round(midi) % 12) + 12) % 12;
                chroma[pitchClass] += Math.sqrt(re[k] * re[k] + im[k] * im[k]);
            }
            framesProcessed++;
        }

        return { chroma, framesProcessed };
    },

    // Perfis clássicos de Krumhansl-Kessler: força relativa esperada de cada
    // grau da escala (índice 0 = tônica), calibrados empiricamente com
    // ouvintes julgando o quão bem cada nota "encaixa" numa tonalidade.
    KEY_PROFILE_MAJOR: [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88],
    KEY_PROFILE_MINOR: [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17],

    // Alinha o perfil (definido com tônica no índice 0) pra que a posição
    // `p` do array resultante corresponda à classe de altura absoluta `p`,
    // assumindo tônica = `tonic`.
    _profileForTonic(profile, tonic) {
        const rotated = new Array(12);
        for (let p = 0; p < 12; p++) rotated[p] = profile[(p - tonic + 12) % 12];
        return rotated;
    },

    _pearsonCorrelation(x, y) {
        const n = x.length;
        let meanX = 0, meanY = 0;
        for (let i = 0; i < n; i++) { meanX += x[i]; meanY += y[i]; }
        meanX /= n; meanY /= n;
        let num = 0, denX = 0, denY = 0;
        for (let i = 0; i < n; i++) {
            const dx = x[i] - meanX, dy = y[i] - meanY;
            num += dx * dy;
            denX += dx * dx;
            denY += dy * dy;
        }
        const den = Math.sqrt(denX * denY);
        return den > 0 ? num / den : NaN;
    },

    // Retorna { pitchClass, mode, confidence } ou null se não houver
    // conteúdo tonal confiável o bastante (faixa curta demais, silêncio,
    // ruído sem tonalidade clara).
    detectKeyReal(channelData, sampleRate) {
        if (!channelData || channelData.length < 4096) return null;

        const { chroma, framesProcessed } = this.computeChroma(channelData, sampleRate);
        if (framesProcessed === 0) return null;

        let best = { confidence: -Infinity, pitchClass: 0, mode: 1 };
        for (let tonic = 0; tonic < 12; tonic++) {
            const corrMajor = this._pearsonCorrelation(chroma, this._profileForTonic(this.KEY_PROFILE_MAJOR, tonic));
            if (corrMajor > best.confidence) best = { confidence: corrMajor, pitchClass: tonic, mode: 1 };

            const corrMinor = this._pearsonCorrelation(chroma, this._profileForTonic(this.KEY_PROFILE_MINOR, tonic));
            if (corrMinor > best.confidence) best = { confidence: corrMinor, pitchClass: tonic, mode: 0 };
        }

        if (!Number.isFinite(best.confidence)) return null;
        return best;
    },

    // Reaproveita os blocos de energia (`peaks`) que o computeWaveformData já
    // calcula pra faixa inteira, extraindo só a média dos ~15s iniciais/finais.
    // Não reprocessa nada — só olha pro início e fim do array que já existe.
    computeEdgeEnergy(peaks, duration) {
        if (!peaks?.length || !duration) return { introEnergy: 0.5, outroEnergy: 0.5 };
        const blocksPerSecond = peaks.length / duration;
        const windowBlocks = Math.max(
            10,
            Math.min(Math.floor(peaks.length / 3), Math.round(15 * blocksPerSecond))
        );
        const avgRms = (arr) => arr.length ? arr.reduce((s, p) => s + p.rms, 0) / arr.length : 0;
        // Mesma escala usada pro `energy` geral (Math.min(1, maxEnergy*3)), pra
        // ficar comparável mesmo não sendo calibrado com o mesmo pico máximo.
        return {
            introEnergy: Math.min(1, avgRms(peaks.slice(0, windowBlocks)) * 3),
            outroEnergy: Math.min(1, avgRms(peaks.slice(-windowBlocks)) * 3)
        };
    },

    // BPM do início e do fim da faixa, separadamente — útil pra faixas com
    // build-up/breakdown onde o tempo real na transição difere da média geral.
    detectEdgeBPM(channelData, sampleRate, duration) {
        if (!duration || duration < 20) {
            const bpm = this.detectBPM(channelData, sampleRate);
            return { introBpm: bpm, outroBpm: bpm };
        }
        const windowSec = Math.min(20, duration / 3);
        const windowSamples = Math.floor(windowSec * sampleRate);
        const introSlice = channelData.subarray(0, windowSamples);
        const outroSlice = channelData.subarray(channelData.length - windowSamples);
        return {
            introBpm: this.detectBPM(introSlice, sampleRate) || this.detectBPM(channelData, sampleRate),
            outroBpm: this.detectBPM(outroSlice, sampleRate) || this.detectBPM(channelData, sampleRate)
        };
    },

    // Three short, decimated regions bound the extra work, even for long
    // recordings. Fit the phase AND period to real attacks, rather than
    // assuming the first beat occurs at sample zero. Confidence reflects
    // concentration and agreement across the regions, not just a BPM value.
    analyzeRhythm(channelData, sampleRate, duration, initialBpm, regions = null) {
        const empty = { version: 1, bpm: initialBpm, phase: 0, beatConfidence: 0,
            downbeatOffset: 0, downbeatConfidence: 0, tempoStable: false };
        if (!(initialBpm > 0) || duration < 4) return empty;
        const region = Math.min(20, duration);
        const starts = regions ? regions.map(value => value.start)
            : [...new Set([0, Math.max(0, (duration-region)/2), Math.max(0, duration-region)])];
        const points = [];
        const hop = Math.max(1, Math.round(sampleRate * 0.01));
        const stride = Math.max(1, Math.floor(sampleRate / 4000));
        for (let section = 0; section < starts.length; section++) {
            const data = regions ? regions[section].data : channelData;
            const offset = regions ? 0 : Math.round(starts[section] * sampleRate);
            const envelope = [];
            for (let frame = 0; frame < Math.floor(region * sampleRate / hop); frame++) {
                let energy = 0, count = 0;
                for (let j = offset + frame*hop; j < Math.min(data.length, offset+(frame+1)*hop); j += stride) {
                    energy += data[j] * data[j]; count++;
                }
                envelope.push(Math.sqrt(energy / Math.max(1, count)));
            }
            const flux = envelope.map((value, i) => Math.max(0, value - (envelope[i-1] || 0)));
            const mean = flux.reduce((sum, value) => sum+value, 0) / Math.max(1, flux.length);
            const threshold = Math.max(1e-5, mean * 2);
            for (let i = 1; i < flux.length-1; i++) {
                if (flux[i] > threshold && flux[i] >= flux[i-1] && flux[i] >= flux[i+1]) {
                    points.push({ time: starts[section]+i*hop/sampleRate, weight: flux[i], section });
                }
            }
        }
        if (points.length < 12) return empty;
        const total = points.reduce((sum, p) => sum+p.weight, 0);
        const bins = 80;
        let best = null;
        for (let delta = -120; delta <= 120; delta++) {
            const bpm = initialBpm + delta * 0.01;
            if (bpm <= 0) continue;
            const period = 60 / bpm, histogram = new Float64Array(bins);
            for (const point of points) histogram[Math.floor(((point.time/period)%1)*bins)] += point.weight;
            for (let bin = 0; bin < bins; bin++) {
                const score = histogram[bin] + histogram[(bin+1)%bins] + histogram[(bin+bins-1)%bins];
                if (!best || score > best.score) best = { bpm, period, phase: bin/bins*period, score };
            }
        }
        if (!best) return empty;
        // Weighted least squares removes histogram quantization while using
        // only attacks near the selected pulse train (ignore off-beats).
        let sw=0, sx=0, sy=0, sxx=0, sxy=0;
        for (const p of points) {
            const n = Math.round((p.time-best.phase)/best.period);
            if (Math.abs(p.time-(best.phase+n*best.period)) > best.period*0.06) continue;
            sw+=p.weight; sx+=p.weight*n; sy+=p.weight*p.time;
            sxx+=p.weight*n*n; sxy+=p.weight*n*p.time;
        }
        const denominator = sw*sxx-sx*sx;
        if (denominator > 1e-9) {
            const period = (sw*sxy-sx*sy)/denominator;
            if (Math.abs(period/best.period-1) < 0.01) {
                best.phase = (sy-period*sx)/sw;
                best.period = period; best.bpm = 60/period;
            }
        }
        best.phase = ((best.phase%best.period)+best.period)%best.period;
        const hits = starts.map(() => 0), totals = starts.map(() => 0);
        const accents = [0,0,0,0], counts = [0,0,0,0];
        for (const p of points) {
            totals[p.section] += p.weight;
            const n = Math.round((p.time-best.phase)/best.period);
            if (Math.abs(p.time-(best.phase+n*best.period)) > best.period*0.08) continue;
            hits[p.section] += p.weight;
            const beat = ((n%4)+4)%4; accents[beat]+=p.weight; counts[beat]++;
        }
        const coverage = hits.map((value, i) => value/Math.max(1e-9, totals[i]));
        const confidence = Math.max(0, Math.min(1, (sw/total-0.12)/0.65)) * Math.min(1, points.length/32);
        const stable = coverage.every(value => value >= 0.4);
        const strength = accents.map((value, i) => value/Math.max(1, counts[i]));
        const order = [0,1,2,3].sort((a,b)=>strength[b]-strength[a]);
        const downbeatConfidence = counts.every(n=>n>=4)
            ? Math.max(0, (strength[order[0]]-strength[order[1]]) / Math.max(1e-9, strength[order[0]])) : 0;
        return { version: 1, bpm: Math.round(best.bpm*1000)/1000, phase: best.phase,
            beatConfidence: confidence * (stable ? 1 : 0.5), tempoStable: stable,
            downbeatOffset: order[0], downbeatConfidence: downbeatConfidence * confidence };
    },

    generateBeatGrid(bpm, duration, phase = 0) {
        const beatGrid = [];
        if (!bpm || !duration) return beatGrid;
        const beatDuration = 60 / bpm;
        for (let t = Math.max(0, phase); t < duration; t += beatDuration) {
            beatGrid.push(t);
        }
        return beatGrid;
    },

    analyze(channelData, sampleRate, duration) {
        const { waveformData, energy, rms } = this.computeWaveformData(channelData, sampleRate);
        const trackRms = this.computeTrackRms(channelData);
        const rhythm = this.analyzeRhythm(channelData, sampleRate, duration, this.detectBPM(channelData, sampleRate));
        const bpm = rhythm.bpm;

        // Detecção de tom: chromagram real primeiro; hash só como último
        // recurso se a faixa for curta/silenciosa demais pra dar um
        // resultado confiável. keyConfidence é sempre um número aqui — 0
        // quando caímos no hash (pior caso, nenhuma confiança) até ~1
        // (correlação de Pearson forte). O valor `null` fica reservado pro
        // caller usar quando o tom vem de uma fonte real (Spotify), que não
        // precisa de score de confiança — ver library.js/deck.js.
        const keyReal = this.detectKeyReal(channelData, sampleRate);
        const key = keyReal
            ? this.keyFromSpotifyPitchClass(keyReal.pitchClass, keyReal.mode)
            : this.detectKeyFallback(channelData);
        const keyConfidence = keyReal ? Math.max(0, keyReal.confidence) : 0;

        const beatGrid = this.generateBeatGrid(bpm, duration, rhythm.phase);
        const { introEnergy, outroEnergy } = this.computeEdgeEnergy(waveformData.peaks, duration);
        const { introBpm, outroBpm } = this.detectEdgeBPM(channelData, sampleRate, duration);
        return {
            waveformData, bpm, key, keyConfidence, beatGrid, rhythm, energy, rms, trackRms,
            introEnergy, outroEnergy, introBpm, outroBpm
        };
    }
};

if (typeof self !== 'undefined' && typeof importScripts === 'function') {
    self.AudioAnalysisCore = AudioAnalysisCore;
} else {
    window.MixMaster = window.MixMaster || {};
    MixMaster.AudioAnalysisCore = AudioAnalysisCore;
}
