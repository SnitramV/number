window.MixMaster = window.MixMaster || {};

// Mixer gerencia crossfader, volumes, EQ isolator, filtros, PFL e roteamento Master/CUE
MixMaster.Mixer = class Mixer extends MixMaster.EventEmitter {
    constructor(engine) {
        super();
        this.engine = engine;
        this.crossfaderPosition = 50;
        this.volumes = { A: 100, B: 100 };
        this.gains = { A: 100, B: 100 };
        this.eqValues = {
            A: { hi: 0, mid: 0, lo: 0 },
            B: { hi: 0, mid: 0, lo: 0 }
        };
        this.filterValues = { A: 0, B: 0 };
        this.pflActive = { A: false, B: false };
        this.masterVolume = 80;
        this.decks = {};
        // Marca uma animação de crossfade (automix, ver animateCrossfade) em
        // andamento. Invalidado por um setCrossfader({manual:true}) — ver os
        // dois métodos abaixo.
        this._activeCrossfadeToken = null;
    }

    registerDeck(deckId, chain) {
        this.decks[deckId] = chain;
        chain.output.connect(this.engine.masterBus);

        this.setCrossfader(this.crossfaderPosition);
        this.setVolume(deckId, this.volumes[deckId]);
        this.setGain(deckId, this.gains[deckId]);
        this.setEQ(deckId, 'hi', this.eqValues[deckId].hi);
        this.setEQ(deckId, 'mid', this.eqValues[deckId].mid);
        this.setEQ(deckId, 'lo', this.eqValues[deckId].lo);
        this.setFilter(deckId, this.filterValues[deckId]);
        this.setPFL(deckId, this.pflActive[deckId]);
    }

    setCrossfader(position, { manual = false } = {}) {
        this.crossfaderPosition = position;
        const x = position / 100;
        const angle = x * Math.PI / 2;
        const gainA = Math.cos(angle);
        const gainB = Math.sin(angle);
        const now = this.engine.currentTime;

        // Um ajuste MANUAL (arrastar o crossfader / atalho de teclado, não o
        // automix reaplicando a própria posição) invalida qualquer
        // animateCrossfade em andamento — ver o comentário lá sobre por que
        // isso importa (senão o usuário assume o crossfader no meio de uma
        // transição e alguns segundos depois o automix desfaz isso sozinho).
        if (manual) this._activeCrossfadeToken = null;

        // O automix agenda curvas de crossfade no futuro (setValueCurveAtTime)
        // quando prepara uma transição com antecedência. Sem cancelar essa
        // automação pendente aqui, um ajuste manual do crossfader é sobrescrito
        // assim que a curva agendada "chega a sua vez" — a faixa muta sozinha
        // perto da transição e os controles parecem não responder.
        if (this.decks.A) {
            this.decks.A.crossfaderGain.gain.cancelScheduledValues(now);
            this.decks.A.crossfaderGain.gain.setTargetAtTime(gainA, now, 0.01);
        }
        if (this.decks.B) {
            this.decks.B.crossfaderGain.gain.cancelScheduledValues(now);
            this.decks.B.crossfaderGain.gain.setTargetAtTime(gainB, now, 0.01);
        }
        this.emit('crossfaderChange', position);
    }

    setVolume(deckId, value) {
        this.volumes[deckId] = value;
        const gain = value / 127;
        if (this.decks[deckId]) {
            const now = this.engine.currentTime;
            this.decks[deckId].volumeNode.gain.cancelScheduledValues(now);
            this.decks[deckId].volumeNode.gain.setTargetAtTime(gain, now, 0.01);
        }
    }

    setGain(deckId, value) {
        this.gains[deckId] = value;
        const db = (value - 100) / 100 * 12;
        const gain = MixMaster.Utils.dbToGain(db);
        if (this.decks[deckId]) {
            const now = this.engine.currentTime;
            this.decks[deckId].gainNode.gain.cancelScheduledValues(now);
            this.decks[deckId].gainNode.gain.setTargetAtTime(gain, now, 0.01);
        }
    }

    _eqDbValue(value) {
        // Isolator: mínimo do slider (-26) = mute quase total da banda
        if (value <= -25) return -60;
        return value;
    }

    setEQ(deckId, band, value) {
        this.eqValues[deckId][band] = value;
        const chain = this.decks[deckId];
        if (!chain) return;

        const t = this.engine.currentTime;
        const db = this._eqDbValue(value);

        if (chain.eq3) {
            const param = band === 'hi' ? chain.eq3.high
                : band === 'mid' ? chain.eq3.mid
                : chain.eq3.low;
            // Cancela rampas agendadas pelo bass-swap do automix (linearRampToValueAtTime)
            // antes de fixar o valor manual — senão a rampa pendente reassume
            // o controle quando chega no horário dela, ignorando o ajuste do usuário.
            param.cancelScheduledValues(t);
            param.setValueAtTime(db, t);
            return;
        }

        const node = band === 'hi' ? chain.eqHigh
            : band === 'mid' ? chain.eqMid
            : chain.eqLow;
        if (node) {
            node.gain.cancelScheduledValues(t);
            node.gain.setTargetAtTime(value, t, 0.01);
        }
    }

    setFilter(deckId, value) {
        this.filterValues[deckId] = value;
        if (!this.decks[deckId]) return;

        const filter = this.decks[deckId].filterNode;
        const now = this.engine.currentTime;
        // Idem: o filter sweep do automix agenda exponentialRampToValueAtTime
        // no futuro; cancelamos antes de aplicar o valor manual.
        filter.frequency.cancelScheduledValues(now);
        filter.Q.cancelScheduledValues(now);

        if (value === 0) {
            filter.type = 'lowpass';
            filter.frequency.setTargetAtTime(20000, now, 0.02);
            filter.Q.setTargetAtTime(0.7, now, 0.02);
        } else if (value < 0) {
            filter.type = 'lowpass';
            const freq = MixMaster.Utils.mapRange(value, -100, 0, 100, 20000);
            filter.frequency.setTargetAtTime(freq, now, 0.02);
            filter.Q.setTargetAtTime(1 + Math.abs(value) / 20, now, 0.02);
        } else {
            filter.type = 'highpass';
            const freq = MixMaster.Utils.mapRange(value, 0, 100, 20, 10000);
            filter.frequency.setTargetAtTime(freq, now, 0.02);
            filter.Q.setTargetAtTime(1 + value / 20, now, 0.02);
        }
    }

    setPFL(deckId, active) {
        this.pflActive[deckId] = !!active;
        const chain = this.decks[deckId];
        if (!chain?.pflSend) return;
        chain.pflSend.gain.setTargetAtTime(
            active ? 1 : 0,
            this.engine.currentTime,
            0.01
        );
        this.emit('pflChange', { deckId, active: !!active });
    }

    togglePFL(deckId) {
        this.setPFL(deckId, !this.pflActive[deckId]);
        return this.pflActive[deckId];
    }

    setMasterVolume(value) {
        this.masterVolume = value;
        this.engine.setMasterVolume(value);
    }

    static _buildEqualPowerCurves(steps) {
        const fadeOut = new Float32Array(steps);
        const fadeIn = new Float32Array(steps);
        for (let i = 0; i < steps; i++) {
            const angle = (i / (steps - 1)) * Math.PI / 2;
            fadeOut[i] = Math.cos(angle);
            fadeIn[i] = Math.sin(angle);
        }
        return { fadeOut, fadeIn };
    }

    _getEqualPowerCurves(durationSec) {
        const steps = Math.min(4096, Math.max(2, Math.ceil(durationSec * 128)));
        if (!this._curveCache) this._curveCache = new Map();
        if (!this._curveCache.has(steps)) {
            this._curveCache.set(steps, MixMaster.Mixer._buildEqualPowerCurves(steps));
        }
        return this._curveCache.get(steps);
    }

    animateCrossfade(fromDeckId, toDeckId, durationSec, onComplete) {
        if (durationSec <= 0) {
            this.setCrossfader(toDeckId === 'A' ? 0 : 100);
            if (onComplete) onComplete();
            return;
        }

        const now = this.engine.currentTime;
        const outChain = this.decks[fromDeckId];
        const inChain = this.decks[toDeckId];
        if (!outChain || !inChain) {
            if (onComplete) onComplete();
            return;
        }

        this.setVolume(toDeckId, this.volumes[toDeckId] || 100);

        const { fadeOut, fadeIn } = this._getEqualPowerCurves(durationSec);

        outChain.crossfaderGain.gain.cancelScheduledValues(now);
        inChain.crossfaderGain.gain.cancelScheduledValues(now);

        outChain.crossfaderGain.gain.setValueCurveAtTime(fadeOut, now, durationSec);
        inChain.crossfaderGain.gain.setValueCurveAtTime(fadeIn, now, durationSec);

        // Token desta animação — se um setCrossfader({manual:true}) rodar
        // antes do setTimeout abaixo disparar, ele zera _activeCrossfadeToken
        // e sabemos que o usuário assumiu o controle no meio da transição.
        const token = {};
        this._activeCrossfadeToken = token;

        // ANTES crossfaderPosition (e o slider visual) eram atualizados AQUI,
        // na hora de AGENDAR a curva — então o crossfader na tela pulava pro
        // lado final instantaneamente enquanto o ÁUDIO ainda estava no meio
        // de uma curva suave de alguns segundos (setValueCurveAtTime). Quem
        // olhasse pra tela via a transição "já ter acontecido" bem antes de
        // ouvi-la terminar. Agora o estado só é atualizado quando a curva
        // termina de fato, junto com onComplete — não é uma animação ao
        // vivo do slider (isso precisaria de um loop de UI, fora daqui),
        // mas ao menos a posição mostrada não mente sobre o que já tocou.
        const finalPosition = toDeckId === 'A' ? 0 : 100;
        setTimeout(() => {
            // Se o usuário mexeu manualmente no crossfader durante a janela
            // da transição, o áudio já está seguindo a escolha dele (o
            // cancelScheduledValues do setCrossfader cuida disso) — mas sem
            // este check, esta callback ainda assim empurrava a posição
            // mostrada de volta pro lado "certo" da transição automática e
            // avisava onComplete como se nada tivesse mudado, inclusive
            // pausando o deck de saída por trás (ver _transitionCrossfade em
            // automix.js) mesmo que o usuário tenha acabado de trazê-lo de
            // volta ao mix de propósito.
            const overridden = this._activeCrossfadeToken !== token;
            if (!overridden) {
                this.crossfaderPosition = finalPosition;
                const crossfaderEl = document.getElementById('crossfader');
                if (crossfaderEl) crossfaderEl.value = finalPosition;
            }
            if (onComplete) onComplete(overridden);
        }, durationSec * 1000 + 20);
    }

    fadeVolume(deckId, fromVol, toVol, durationSec) {
        const steps = Math.max(10, Math.floor(durationSec * 20));
        const stepMs = (durationSec * 1000) / steps;
        let step = 0;
        const interval = setInterval(() => {
            step++;
            const t = step / steps;
            const vol = fromVol + (toVol - fromVol) * t;
            this.setVolume(deckId, vol);
            if (step >= steps) clearInterval(interval);
        }, stepMs);
    }
};
