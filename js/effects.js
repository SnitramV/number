window.MixMaster = window.MixMaster || {};

/**
 * MixMaster.Effects
 * Gerencia os efeitos de áudio para os dois decks. Cada efeito é um grafo
 * auto-contido de nós de áudio que pode ser inserido na cadeia de áudio do deck.
 * Funciona como um sistema de envio paralelo (parallel send), permitindo
 * que o sinal original (seco/dry) continue fluindo enquanto os efeitos (molhado/wet)
 * são mixados de volta no sinal principal.
 */
window.MixMaster.Effects = class Effects extends MixMaster.EventEmitter {
    constructor(engine) {
        super();
        this.engine = engine;
        
        // Instâncias de efeitos armazenadas por deck
        this.effects = {
            A: { echo: null, reverb: null, delay: null, flanger: null, phaser: null },
            B: { echo: null, reverb: null, delay: null, flanger: null, phaser: null }
        };
        
        // Rastreamento do estado ativo dos efeitos (ligado/desligado)
        this.activeEffects = {
            A: { echo: false, reverb: false, delay: false, flanger: false, phaser: false },
            B: { echo: false, reverb: false, delay: false, flanger: false, phaser: false }
        };
        
        // Parâmetros dos efeitos (quantidade da mixagem, valores entre 0 e 1)
        this.params = {
            A: { echo: 0.5, reverb: 0.5, delay: 0.5, flanger: 0.5, phaser: 0.5 },
            B: { echo: 0.5, reverb: 0.5, delay: 0.5, flanger: 0.5, phaser: 0.5 }
        };
        
        // Referências para as cadeias de áudio de cada deck
        this.deckChains = {}; 
    }
    
    /**
     * Registra a cadeia de áudio de um deck para roteamento dos efeitos.
     * @param {string} deckId - 'A' ou 'B'
     * @param {Object} chain - A cadeia de nós de áudio do deck
     */
    registerDeck(deckId, chain) { 
        this.deckChains[deckId] = chain; 
    }
    
    /**
     * Inicializa todos os efeitos para um deck, criando os nós de áudio.
     * Os nós são criados, mas iniciam desconectados da cadeia principal.
     * @param {string} deckId - 'A' ou 'B'
     */
    initEffects(deckId) {
        if (!this.engine || !this.engine.ctx) {
            console.warn('Motor de áudio não disponível para inicializar efeitos.');
            return;
        }
        const ctx = this.engine.ctx;
        this.effects[deckId] = {
            echo: this._createEcho(ctx),
            reverb: this._createReverb(ctx),
            delay: this._createDelay(ctx),
            flanger: this._createFlanger(ctx),
            phaser: this._createPhaser(ctx)
        };
    }
    
    /**
     * Alterna o estado de um efeito (liga ou desliga).
     * @param {string} deckId - 'A' ou 'B'
     * @param {string} effectType - 'echo', 'reverb', 'delay', etc.
     */
    toggleEffect(deckId, effectType) {
        if (!this.effects[deckId] || !this.effects[deckId][effectType]) return;
        
        const isActive = this.activeEffects[deckId][effectType];
        if (isActive) {
            this._disconnectEffect(deckId, effectType);
        } else {
            this._connectEffect(deckId, effectType);
        }
        
        this.activeEffects[deckId][effectType] = !isActive;
        this.emit('effectToggle', { deckId, effectType, active: !isActive });
    }
    
    /**
     * Define o parâmetro/mix do efeito (0-100 a partir da UI, convertido para 0-1).
     * @param {string} deckId - 'A' ou 'B'
     * @param {string} effectType - O tipo do efeito
     * @param {number} value - Valor de 0 a 100
     */
    setEffectParam(deckId, effectType, param, value) {
        const normalized = MixMaster.Utils ? MixMaster.Utils.clamp(value / 100, 0, 1) : Math.max(0, Math.min(1, value / 100));
        this.params[deckId][effectType] = normalized;
        
        const effect = this.effects[deckId] ? this.effects[deckId][effectType] : null;
        if (effect && effect.wetGain && this.engine && this.engine.ctx) {
            // Usa transição suave (setTargetAtTime) para evitar cliques no áudio
            effect.wetGain.gain.setTargetAtTime(normalized, this.engine.currentTime, 0.02);
        }
    }
    
    /**
     * Verifica se um efeito específico está ativo no deck.
     * @param {string} deckId - 'A' ou 'B'
     * @param {string} effectType - O tipo do efeito
     * @returns {boolean}
     */
    isEffectActive(deckId, effectType) {
        return this.activeEffects[deckId] ? this.activeEffects[deckId][effectType] || false : false;
    }

    setEffectActive(deckId, effectType, active) {
        const isActive = this.activeEffects[deckId]?.[effectType];
        if (active && !isActive) this._connectEffect(deckId, effectType);
        else if (!active && isActive) this._disconnectEffect(deckId, effectType);
        if (this.activeEffects[deckId]) this.activeEffects[deckId][effectType] = active;
    }

    setEffectMix(deckId, effectType, value) {
        this.setEffectParam(deckId, effectType, 'mix', value);
    }
    
    // ---- CRIADORES DE EFEITOS ----
    
    /**
     * Cria um efeito de Eco.
     * O eco consiste em uma linha de atraso com feedback (realimentação) e um filtro de atenuação (damp).
     */
    _createEcho(ctx) {
        const input = ctx.createGain();
        const output = ctx.createGain();
        const wetGain = ctx.createGain();
        wetGain.gain.value = 0.5;
        
        const delay = ctx.createDelay(2.0);
        delay.delayTime.value = 0.375; // 3/8 de segundo, cria uma batida clássica de eco
        
        const feedback = ctx.createGain();
        feedback.gain.value = 0.4;
        
        // Filtro para diminuir as altas frequências a cada repetição (dampening)
        const damp = ctx.createBiquadFilter();
        damp.type = 'lowpass';
        damp.frequency.value = 4000;
        
        // Roteamento interno do efeito
        input.connect(delay);
        delay.connect(damp);
        damp.connect(feedback);
        feedback.connect(delay); // Loop de feedback
        
        damp.connect(wetGain);
        wetGain.connect(output);
        
        return { input, output, wetGain, delay, feedback, damp, type: 'echo' };
    }
    
    /**
     * Cria um efeito de Reverb utilizando convolução.
     * Gera uma resposta ao impulso sintética em vez de carregar um arquivo de áudio.
     */
    _createReverb(ctx) {
        const input = ctx.createGain();
        const output = ctx.createGain();
        const wetGain = ctx.createGain();
        wetGain.gain.value = 0.5;
        
        const convolver = ctx.createConvolver();
        
        // Gera resposta de impulso sintética (ruído branco com decaimento exponencial)
        const length = ctx.sampleRate * 2; // reverb de 2 segundos
        const impulse = ctx.createBuffer(2, length, ctx.sampleRate);
        
        for (let ch = 0; ch < 2; ch++) {
            const data = impulse.getChannelData(ch);
            for (let i = 0; i < length; i++) {
                // Decaimento exponencial simula a absorção natural de um ambiente
                data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / length, 2);
            }
        }
        convolver.buffer = impulse;
        
        input.connect(convolver);
        convolver.connect(wetGain);
        wetGain.connect(output);
        
        return { input, output, wetGain, convolver, type: 'reverb' };
    }
    
    /**
     * Cria um efeito de Delay simples.
     * Semelhante ao eco, mas com tempos e características um pouco diferentes.
     */
    _createDelay(ctx) {
        const input = ctx.createGain();
        const output = ctx.createGain();
        const wetGain = ctx.createGain();
        wetGain.gain.value = 0.5;
        
        const delay = ctx.createDelay(5.0);
        delay.delayTime.value = 0.25; // 250ms (semínima em 120bpm aprox.)
        
        const feedback = ctx.createGain();
        feedback.gain.value = 0.3;
        
        input.connect(delay);
        delay.connect(feedback);
        feedback.connect(delay); // Loop
        
        delay.connect(wetGain);
        wetGain.connect(output);
        
        return { input, output, wetGain, delay, feedback, type: 'delay' };
    }
    
    /**
     * Cria um efeito de Flanger.
     * Flanger utiliza um atraso (delay) extremamente curto modulado por um oscilador de baixa frequência (LFO).
     */
    _createFlanger(ctx) {
        const input = ctx.createGain();
        const output = ctx.createGain();
        const wetGain = ctx.createGain();
        wetGain.gain.value = 0.5;
        
        const delay = ctx.createDelay(0.02);
        delay.delayTime.value = 0.005; // Atraso central de 5ms
        
        const lfo = ctx.createOscillator();
        lfo.type = 'sine';
        lfo.frequency.value = 0.25; // Varredura lenta de 0.25 Hz
        
        const lfoGain = ctx.createGain();
        lfoGain.gain.value = 0.003; // Profundidade de modulação (3ms)
        
        const feedback = ctx.createGain();
        feedback.gain.value = 0.5;
        
        // Modulação: LFO altera o tempo de atraso
        lfo.connect(lfoGain);
        lfoGain.connect(delay.delayTime);
        lfo.start();
        
        input.connect(delay);
        delay.connect(feedback);
        feedback.connect(delay);
        
        delay.connect(wetGain);
        wetGain.connect(output);
        
        return { input, output, wetGain, delay, lfo, lfoGain, feedback, type: 'flanger' };
    }
    
    /**
     * Cria um efeito de Phaser.
     * Utiliza uma cascata de filtros Allpass modulados por um LFO para criar alterações de fase.
     */
    _createPhaser(ctx) {
        const input = ctx.createGain();
        const output = ctx.createGain();
        const wetGain = ctx.createGain();
        wetGain.gain.value = 0.5;
        
        // Configuração de 6 estágios allpass em série
        const numStages = 6;
        const filters = [];
        const lfo = ctx.createOscillator();
        lfo.type = 'sine';
        lfo.frequency.value = 0.3; // LFO de 0.3 Hz
        
        let prevNode = input;
        for (let i = 0; i < numStages; i++) {
            const f = ctx.createBiquadFilter();
            f.type = 'allpass';
            f.frequency.value = 1000 + i * 500;
            f.Q.value = 5;
            
            const lfoGain = ctx.createGain();
            lfoGain.gain.value = 500;
            
            lfo.connect(lfoGain);
            lfoGain.connect(f.frequency);
            
            prevNode.connect(f);
            prevNode = f;
            filters.push(f);
        }
        
        lfo.start();
        prevNode.connect(wetGain);
        wetGain.connect(output);
        
        return { input, output, wetGain, filters, lfo, type: 'phaser' };
    }
    
    /**
     * Conecta o efeito na cadeia de áudio do deck.
     * Usa o nó filterNode como ponto de derivação (tap), pois ele já está conectado
     * ao volumeNode na cadeia principal. O efeito é conectado em paralelo.
     */
    _connectEffect(deckId, effectType) {
        const chain = this.deckChains[deckId];
        const effect = this.effects[deckId] ? this.effects[deckId][effectType] : null;
        if (!chain || !effect) return;
        
        try {
            // Cria um nó de envio dedicado se não existir
            if (!chain._effectSend) {
                chain._effectSend = this.engine.ctx.createGain();
                chain._effectSend.gain.value = 1.0;
                // Conecta o filterNode ao send (o filterNode já está conectado ao volumeNode)
                chain.filterNode.connect(chain._effectSend);
            }
            
            // Conecta: send → effect.input → effect.output → volumeNode
            chain._effectSend.connect(effect.input);
            effect.output.connect(chain.volumeNode);
        } catch(e) { 
            console.warn(`Erro ao conectar o efeito ${effectType} no deck ${deckId}:`, e); 
        }
    }
    
    /**
     * Desconecta o efeito da cadeia de áudio do deck.
     */
    _disconnectEffect(deckId, effectType) {
        const chain = this.deckChains[deckId];
        const effect = this.effects[deckId] ? this.effects[deckId][effectType] : null;
        if (!chain || !effect) return;
        
        try {
            if (chain._effectSend) {
                chain._effectSend.disconnect(effect.input);
            }
            effect.output.disconnect(chain.volumeNode);
        } catch(e) { 
            console.warn(`Erro ao desconectar o efeito ${effectType} no deck ${deckId}:`, e); 
        }
    }
};

