window.MixMaster = window.MixMaster || {};

// Mixer gerencia crossfader, volumes, EQ, filtros e roteamento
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
        this.masterVolume = 80; 
        this.decks = {};        
    }
    
    // Registra a cadeia de áudio de um deck
    registerDeck(deckId, chain) {
        this.decks[deckId] = chain;
        // Conecta a saída da cadeia ao master do motor de áudio
        chain.output.connect(this.engine.masterGain);
        
        // Aplica os valores iniciais
        this.setCrossfader(this.crossfaderPosition);
        this.setVolume(deckId, this.volumes[deckId]);
        this.setGain(deckId, this.gains[deckId]);
        this.setEQ(deckId, 'hi', this.eqValues[deckId].hi);
        this.setEQ(deckId, 'mid', this.eqValues[deckId].mid);
        this.setEQ(deckId, 'lo', this.eqValues[deckId].lo);
        this.setFilter(deckId, this.filterValues[deckId]);
    }
    
    // Crossfader usando curva de potência igual
    setCrossfader(position) {
        this.crossfaderPosition = position;
        const x = position / 100; // 0 to 1
        const angle = x * Math.PI / 2;
        const gainA = Math.cos(angle);
        const gainB = Math.sin(angle);
        
        if (this.decks.A) {
            this.decks.A.crossfaderGain.gain.setTargetAtTime(gainA, this.engine.currentTime, 0.01);
        }
        if (this.decks.B) {
            this.decks.B.crossfaderGain.gain.setTargetAtTime(gainB, this.engine.currentTime, 0.01);
        }
        this.emit('crossfaderChange', position);
    }
    
    // Fader de volume (0-127 range)
    setVolume(deckId, value) {
        this.volumes[deckId] = value;
        const gain = value / 127; // Linear 0-1
        if (this.decks[deckId]) {
            this.decks[deckId].volumeNode.gain.setTargetAtTime(gain, this.engine.currentTime, 0.01);
        }
    }
    
    // Ganho/Trim (0-200, 100=unity/0dB)
    setGain(deckId, value) {
        this.gains[deckId] = value;
        const db = (value - 100) / 100 * 12; // Mapeia 0-200 para -12dB até +12dB
        const gain = MixMaster.Utils.dbToGain(db);
        if (this.decks[deckId]) {
            this.decks[deckId].gainNode.gain.setTargetAtTime(gain, this.engine.currentTime, 0.01);
        }
    }
    
    // Bandas de EQ (valor em dB: -26 to +6)
    setEQ(deckId, band, value) {
        this.eqValues[deckId][band] = value;
        if (!this.decks[deckId]) return;
        
        const node = band === 'hi' ? this.decks[deckId].eqHigh :
                     band === 'mid' ? this.decks[deckId].eqMid :
                     this.decks[deckId].eqLow;
                     
        node.gain.setTargetAtTime(value, this.engine.currentTime, 0.01);
    }
    
    // Filtro (-100 to 100: negativo=lowpass sweep down, positivo=highpass sweep up, 0=bypass)
    setFilter(deckId, value) {
        this.filterValues[deckId] = value;
        if (!this.decks[deckId]) return;
        
        const filter = this.decks[deckId].filterNode;
        if (value === 0) {
            // Bypass: lowpass na frequência máxima
            filter.type = 'lowpass';
            filter.frequency.setTargetAtTime(20000, this.engine.currentTime, 0.02);
            filter.Q.setTargetAtTime(0.7, this.engine.currentTime, 0.02);
        } else if (value < 0) {
            // Lowpass: sweep de 20kHz down to 100Hz
            filter.type = 'lowpass';
            const freq = MixMaster.Utils.mapRange(value, -100, 0, 100, 20000);
            filter.frequency.setTargetAtTime(freq, this.engine.currentTime, 0.02);
            filter.Q.setTargetAtTime(1 + Math.abs(value) / 20, this.engine.currentTime, 0.02);
        } else {
            // Highpass: sweep de 20Hz up to 10kHz
            filter.type = 'highpass';
            const freq = MixMaster.Utils.mapRange(value, 0, 100, 20, 10000);
            filter.frequency.setTargetAtTime(freq, this.engine.currentTime, 0.02);
            filter.Q.setTargetAtTime(1 + value / 20, this.engine.currentTime, 0.02);
        }
    }
    
    // Volume Master (0-150 range)
    setMasterVolume(value) {
        this.masterVolume = value;
        this.engine.setMasterVolume(value);
    }

    // Crossfade animado entre dois decks (transições automáticas)
    animateCrossfade(fromDeckId, toDeckId, durationSec, onComplete) {
        const startPos = fromDeckId === 'A' ? 0 : 100;
        const endPos = toDeckId === 'A' ? 0 : 100;
        const steps = Math.max(20, Math.floor(durationSec * 30));
        const stepMs = (durationSec * 1000) / steps;
        let step = 0;

        // Garantir volume do deck incoming
        this.setVolume(toDeckId, this.volumes[toDeckId] || 100);

        const interval = setInterval(() => {
            step++;
            const t = step / steps;
            const eased = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
            const pos = startPos + (endPos - startPos) * eased;
            this.setCrossfader(pos);

            const crossfaderEl = document.getElementById('crossfader');
            if (crossfaderEl) crossfaderEl.value = Math.round(pos);

            if (step >= steps) {
                clearInterval(interval);
                this.setCrossfader(endPos);
                if (onComplete) onComplete();
            }
        }, stepMs);
    }

    // Fade de volume suave em um deck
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
