// ============================================================
// MixMaster DJ — Transições Aprendidas (learned-transitions.js)
//
// Banco local de exemplos de transição que o usuário ensina ao app —
// tipicamente um print do editor de crossfade (ex: Spotify, mostrando as
// curvas de Volume/EQ) e/ou um trecho de áudio da transição em si. Cada
// instalação começa vazia; o usuário treina o Automix com o próprio jeito de
// misturar, e essa "cara" viaja entre computadores pelo backup
// (js/backup.js), como qualquer outro dado do app.
//
// O Automix usa isso de duas formas:
//   1. Match EXATO — as duas faixas da transição ao vivo são exatamente as
//      mesmas de um exemplo já aprendido: reproduz a curva real capturada,
//      com fidelidade total.
//   2. Match GENERALIZADO — nenhum exemplo exato existe pro par atual, mas
//      existe um exemplo aprendido pra um par PARECIDO (mesmo critério de
//      compatibilidade — BPM/tom/energia/vibe — que playlists.js já usa nas
//      Sugestões da IA e na Ordenação Umbra): a curva desse exemplo é
//      misturada com o crossfade automático padrão, proporcional à
//      semelhança. Sem exemplo parecido o bastante, o automix cai de volta
//      no comportamento de sempre (_chooseAutomaticPreset) — nunca regride.
//
// Fase 1 (este arquivo): armazenamento + busca por semelhança + o automix já
// sabendo tocar uma curva de Volume aprendida, usando entries criadas à mão
// via saveEntry(). A extração automática a partir de print/áudio
// (js/transition-image-extractor.js + Python) e a tela de upload vêm depois,
// já sobre esta base.
// ============================================================
window.MixMaster = window.MixMaster || {};

MixMaster.LearnedTransitions = {
    // id -> entry, hidratado 1x no init() e mantido em memória daí pra
    // frente (mesmo padrão do trackRegistry em playlists.js) — os lookups
    // do Automix acontecem no meio de uma transição em andamento, sem tempo
    // pra esperar uma leitura assíncrona do IndexedDB toda vez.
    _entries: new Map(),
    _ready: false,

    // Comprimento padrão dos arrays de curva salvos (0..1). Qualquer
    // comprimento funciona na leitura — resampleCurve() reamostra pro
    // tamanho que a duração real da transição pedir na hora de tocar.
    DEFAULT_CURVE_POINTS: 129,

    // Abaixo deste score, a transição do par ao vivo não se parece o
    // bastante com nenhum exemplo aprendido — o automix ignora o banco e
    // usa o comportamento automático de sempre. Mesma escala de
    // _scoreTrackCompatibility('umbra'): BPM até ~69, tom até 35, energia
    // até 22, vibe até vibeWeight (20 por padrão). Exige essa pontuação nos
    // DOIS lados do par (saída e entrada) em média — não bastam um lado
    // muito parecido e o outro completamente diferente.
    MIN_GENERALIZED_SIMILARITY: 55,

    async init() {
        if (this._ready) return;
        await this.reload();
        this._ready = true;
    },

    // Recarrega a cópia em memória a partir do IndexedDB — usado no init() e
    // depois de uma importação de backup (ver backup.js#_applyBackup), já
    // que o app não reinicia sozinho após importar.
    async reload() {
        let data = null;
        try {
            data = await MixMaster.Storage.getLearnedTransitions();
        } catch (err) {
            MixMaster.Logger?.warn?.('learned-transitions', 'Falha ao ler transições aprendidas', err);
        }
        this._entries = new Map(Object.entries((data && data.entries) || {}));
    },

    // Mesma chave usada pras correções manuais de BPM/tom
    // (library.js#_trackOverrideKey) — caminho/nome de arquivo, não
    // track.id, que é reatribuído a cada sessão.
    overrideKey(track) {
        return track?.filePath || track?.fullName || null;
    },

    // Retrato das características dos dois lados de uma transição (fim da
    // faixa que sai, início da que entra) — mesmos campos que
    // playlists.js#_getSortMeta usa, capturados juntos pra poder comparar
    // depois mesmo que as faixas originais saiam da biblioteca.
    toPairFeatures(outTrack, inTrack) {
        return {
            outroBpm: outTrack?.outroBpm || outTrack?.bpm || 0,
            outroKey: (outTrack?.key && outTrack.key !== '--') ? outTrack.key : null,
            outroKeyConfidence: outTrack?.keyConfidence ?? null,
            outroEnergy: outTrack?.outroEnergy ?? outTrack?.energy ?? 0.5,
            outroEmbedding: outTrack?.embedding ? Array.from(outTrack.embedding) : null,
            introBpm: inTrack?.introBpm || inTrack?.bpm || 0,
            introKey: (inTrack?.key && inTrack.key !== '--') ? inTrack.key : null,
            introKeyConfidence: inTrack?.keyConfidence ?? null,
            introEnergy: inTrack?.introEnergy ?? inTrack?.energy ?? 0.5,
            introEmbedding: inTrack?.embedding ? Array.from(inTrack.embedding) : null
        };
    },

    // "Meia-faixa" sintética pra reaproveitar _scoreTrackCompatibility como
    // métrica de SIMILARIDADE entre dois PARES, em vez de compatibilidade de
    // sequenciamento (fim de uma faixa com começo de outra). Compara o mesmo
    // lado dos dois pares entre si (saída-com-saída, entrada-com-entrada) —
    // por isso o valor de cada lado é replicado em bpm/outroBpm/introBpm e
    // em energy/outroEnergy/introEnergy: não importa qual desses campos
    // _scoreTrackCompatibility decidir ler internamente, o resultado é o
    // mesmo valor de qualquer forma.
    _sideMeta(features, side) {
        const bpm = features[`${side}Bpm`] || 0;
        const energy = features[`${side}Energy`] ?? 0.5;
        return {
            bpm, outroBpm: bpm, introBpm: bpm,
            key: features[`${side}Key`] || null,
            keyConfidence: features[`${side}KeyConfidence`] ?? null,
            energy, outroEnergy: energy, introEnergy: energy,
            embedding: features[`${side}Embedding`] || null
        };
    },

    _pairSimilarity(app, featuresA, featuresB) {
        const pm = app?.playlists;
        if (!pm || typeof pm._scoreTrackCompatibility !== 'function') return 0;
        const simOut = pm._scoreTrackCompatibility(this._sideMeta(featuresA, 'outro'), this._sideMeta(featuresB, 'outro'), 'umbra');
        const simIn = pm._scoreTrackCompatibility(this._sideMeta(featuresA, 'intro'), this._sideMeta(featuresB, 'intro'), 'umbra');
        return (simOut + simIn) / 2;
    },

    // Reamostra um array de N pontos (0..1) pra M pontos por interpolação
    // linear — usado ao tocar, pra adaptar a curva salva (comprimento fixo,
    // ver DEFAULT_CURVE_POINTS) pro número de steps que a duração REAL da
    // transição ao vivo pede (ver automix.js#_scheduleShapedCrossfade, que
    // usa Math.ceil(durationSec * 128) steps).
    resampleCurve(points, targetLength) {
        if (!points || points.length === 0) return new Float32Array(targetLength).fill(0.5);
        if (points.length === targetLength) return Float32Array.from(points);
        const out = new Float32Array(targetLength);
        const lastIdx = points.length - 1;
        for (let i = 0; i < targetLength; i++) {
            const pos = (i / Math.max(1, targetLength - 1)) * lastIdx;
            const i0 = Math.floor(pos);
            const i1 = Math.min(lastIdx, i0 + 1);
            const frac = pos - i0;
            out[i] = points[i0] * (1 - frac) + points[i1] * frac;
        }
        return out;
    },

    // Não precisa de `app` — comparação por chave de arquivo, não usa score
    // de semelhança nenhum.
    findExactMatch(outTrack, inTrack) {
        const outKey = this.overrideKey(outTrack);
        const inKey = this.overrideKey(inTrack);
        if (!outKey || !inKey) return null;
        for (const entry of this._entries.values()) {
            if (entry.fromTrack?.overrideKey === outKey && entry.toTrack?.overrideKey === inKey) {
                return { entry, kind: 'exact', confidence: 1 };
            }
        }
        return null;
    },

    // Ponto de entrada principal do Automix. `app` só é necessário pro passo
    // de generalização (precisa de app.playlists pra reaproveitar
    // _scoreTrackCompatibility) — o match exato não usa.
    findBestMatch(app, outTrack, inTrack, { minSimilarity = this.MIN_GENERALIZED_SIMILARITY } = {}) {
        if (!this._ready || this._entries.size === 0) return null;

        const exact = this.findExactMatch(outTrack, inTrack);
        if (exact) return exact;

        const liveFeatures = this.toPairFeatures(outTrack, inTrack);
        let best = null;
        let bestScore = -Infinity;
        for (const entry of this._entries.values()) {
            if (!entry.pairFeatures) continue;
            const score = this._pairSimilarity(app, entry.pairFeatures, liveFeatures);
            if (score > bestScore) {
                bestScore = score;
                best = entry;
            }
        }

        if (!best || bestScore < minSimilarity) return null;

        // Confiança da generalização escala com o quanto passou do mínimo,
        // até um teto de 0.85 — nunca tão confiável quanto um match exato
        // (1.0), mesmo com um score de semelhança muito alto.
        const confidence = MixMaster.Utils.clamp(0.3 + (bestScore - minSimilarity) / 100, 0.3, 0.85);
        return { entry: best, kind: 'generalized', confidence, score: bestScore };
    },

    // Converte uma entry aprendida num objeto no mesmo formato que
    // automix.js#_mapManualConfigToExecution produz — volumeStyle vira o
    // sentinel 'learned' carregando a curva real (learnedCurve) em vez do
    // nome de um estilo pronto. Fase 1: só a curva de Volume é aprendida de
    // verdade — EQ/Filtro/Efeitos usam o preset mais parecido já detectado
    // na captura (matchedPreset), ou o fallback de sempre, até a extração
    // conseguir harvestar curvas de EQ/Filtro também.
    buildExecFromLearnedEntry(entry, kind, confidence) {
        const fallbackPreset = entry.matchedPreset
            ? MixMaster.PlaylistManager.TRANSITION_PRESETS[entry.matchedPreset]
            : null;
        const hasVolumeCurve = !!(entry.curves?.volume?.out?.length && entry.curves?.volume?.in?.length);

        return {
            hardCut: false,
            overlap: false,
            volumeStyle: hasVolumeCurve ? 'learned' : (fallbackPreset?.volume || 'gradual'),
            learnedCurve: hasVolumeCurve ? entry.curves.volume : null,
            learnedBlend: kind === 'generalized' ? confidence : 1,
            skipEq: false,
            eqStyle: fallbackPreset?.eq || 'troca_grave_central',
            filterStyle: fallbackPreset?.filter || 'nenhum',
            effectVariant: (fallbackPreset?.effects && fallbackPreset.effects !== 'nenhum') ? fallbackPreset.effects : null,
            loopBeats: fallbackPreset?.loop || 0,
            learnedSource: { entryId: entry.id, kind, confidence, label: entry.label || null }
        };
    },

    listEntries() {
        return Array.from(this._entries.values()).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    },

    async saveEntry(entry) {
        const id = entry.id || `lt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
        const full = { ...entry, id, createdAt: entry.createdAt || Date.now() };
        this._entries.set(id, full);
        await this._persist();
        return full;
    },

    async deleteEntry(id) {
        const existed = this._entries.delete(id);
        if (existed) await this._persist();
        return existed;
    },

    async _persist() {
        const data = { version: 1, entries: Object.fromEntries(this._entries) };
        await MixMaster.Storage.saveLearnedTransitions(data);
    }
};
