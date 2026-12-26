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

    /**
     * Cauda de efeito (FX tail) — alimenta reverb/delay com um trecho do fim
     * da faixa e aplica um decaimento no envio (wet), simulando a cauda
     * sonora que continua tocando depois do sinal seco ser cortado/reduzido.
     *
     * `options` (ou um número, por compatibilidade) aceita:
     *   - variant: 'reverb_central' | 'reverb_corte_final' | 'reverb_final' | 'meio_corte_eco'
     *     define QUAL efeito usar (reverb ou eco) e o "personagem" da cauda.
     *   - tailDurationSec: quantos segundos do fim da faixa são capturados p/ a cauda.
     *   - decaySec: quão rápido o wet decai — bem curto (corte abrupto) ou longo (decaimento natural).
     */
    playFxTail(deckId, deck, options = 1.5) {
        if (!deck?.buffer || !this.engine?.ctx) return;

        const opts = typeof options === 'number' ? { tailDurationSec: options } : (options || {});
        const variant = opts.variant || 'reverb_final';
        const tailDurationSec = Math.max(1.2, opts.tailDurationSec ?? 1.5);
        // Toda variante de Eco/Delay (sufixo '_eco' ou '_atraso' — as 8 chaves
        // em automix.js#_effectTailOptions) usa eco (delay com feedback +
        // damping — ver _createEcho); as variantes de reverb usam reverb.
        // ANTES só 'meio_corte_eco' era reconhecida aqui — as outras 7
        // variantes de eco/atraso (adicionadas depois em _effectTailOptions)
        // caíam no 'else' e tocavam reverb no lugar de eco, nome e som não
        // batiam.
        const isEchoVariant = variant.endsWith('_eco') || variant.endsWith('_atraso');
        const forcedEffectType = isEchoVariant ? 'echo' : 'reverb';
        const decaySec = opts.decaySec ?? (variant === 'reverb_corte_final' ? 0.15 : 3.0);

        const ctx = this.engine.ctx;
        const currentPlayable = deck.getCurrentTime();
        const tailStartPlayable = Math.max(0, currentPlayable - tailDurationSec);
        const bufferOffset = deck._bufferOffsetFromPlayable
            ? deck._bufferOffsetFromPlayable(tailStartPlayable)
            : tailStartPlayable;

        const tailBuffer = ctx.createBuffer(
            deck.buffer.numberOfChannels,
            Math.ceil(tailDurationSec * deck.buffer.sampleRate),
            deck.buffer.sampleRate
        );

        for (let ch = 0; ch < deck.buffer.numberOfChannels; ch++) {
            const src = deck.buffer.getChannelData(ch);
            const dst = tailBuffer.getChannelData(ch);
            const startSample = Math.floor(bufferOffset * deck.buffer.sampleRate);
            for (let i = 0; i < dst.length && startSample + i < src.length; i++) {
                dst[i] = src[startSample + i];
            }
        }

        const effectType = forcedEffectType;

        if (!this.effects[deckId]?.[effectType]) {
            this.initEffects(deckId);
        }

        const effect = this.effects[deckId][effectType];
        if (!effect) return;

        const wasActive = this.isEffectActive(deckId, effectType);
        const prevMix = this.params[deckId][effectType];

        if (!wasActive) this._connectEffect(deckId, effectType);

        const now = ctx.currentTime;

        // Sincroniza o delay do eco ao BPM real da faixa (colcheia pontuada),
        // conforme a doc de referência ("Eco: ... feedback sincronizado ao
        // BPM da faixa"). ANTES o delayTime de _createEcho era fixo em
        // 0.375s — só por coincidência isso é uma colcheia pontuada a
        // exatos 120 BPM; em qualquer outra faixa o eco saía fora de tempo
        // com a música (arrastando ou adiantando a cada repetição).
        if (effectType === 'echo' && effect.delay) {
            const bpm = deck?.getEffectiveBPM?.() || deck?.bpm || 120;
            const beatSec = 60 / MixMaster.Utils.clamp(bpm, 40, 220);
            const dottedEighthSec = MixMaster.Utils.clamp(beatSec * 0.75, 0.08, 1.9);
            effect.delay.delayTime.cancelScheduledValues(now);
            effect.delay.delayTime.setValueAtTime(dottedEighthSec, now);
        }

        // Densidade do eco: variantes "eco" pedem mais feedback (repiques
        // densos, tipo lavagem); variantes "atraso" pedem menos (1-2 repiques
        // nítidos, tipo slapback) — essa diferença de feedback é o que separa
        // as duas famílias na doc de referência ("Eco" x "Atraso"). Guarda o
        // valor anterior pra restaurar depois — sem isso, o botão manual de
        // Eco do mixer (fora da transição) herdaria o feedback baixo de um
        // 'atraso' usado antes.
        let prevFeedback = null;
        if (effectType === 'echo' && effect.feedback && opts.feedbackAmount != null) {
            prevFeedback = effect.feedback.gain.value;
            effect.feedback.gain.cancelScheduledValues(now);
            effect.feedback.gain.setValueAtTime(MixMaster.Utils.clamp(opts.feedbackAmount, 0, 0.85), now);
        }

        effect.wetGain.gain.cancelScheduledValues(now);
        effect.wetGain.gain.setValueAtTime(Math.max(prevMix, 0.75), now);
        effect.wetGain.gain.setTargetAtTime(0.001, now, decaySec / 3);

        const tailGain = ctx.createGain();
        tailGain.gain.setValueAtTime(0.001, now);
        tailGain.gain.linearRampToValueAtTime(1, now + 0.04);
        tailGain.gain.setValueAtTime(1, now + tailDurationSec - 0.08);
        tailGain.gain.linearRampToValueAtTime(0.001, now + tailDurationSec);

        const tailSource = ctx.createBufferSource();
        tailSource.buffer = tailBuffer;
        tailSource.connect(tailGain);
        tailGain.connect(effect.input);
        tailSource.start(now);

        const cleanupAt = now + tailDurationSec + decaySec;
        setTimeout(() => {
            try { tailSource.disconnect(); } catch (_) { /* ignore */ }
            try { tailGain.disconnect(); } catch (_) { /* ignore */ }
            if (!wasActive) {
                this._disconnectEffect(deckId, effectType);
                this.activeEffects[deckId][effectType] = false;
            }
            effect.wetGain.gain.setTargetAtTime(prevMix, ctx.currentTime, 0.08);
            if (prevFeedback != null) {
                effect.feedback.gain.setTargetAtTime(prevFeedback, ctx.currentTime, 0.08);
            }
        }, (cleanupAt - now) * 1000);
    }

    /**
     * Burst de ruído branco filtrado (riser) — usado pela opção de Filtro
     * "Saída de ruído final" (ruido_final). ANTES essa opção só reusava o
     * mesmo sweep de "Passa-alta na metade da saída" (hp_metade_saida) sem
     * nenhum som próprio, porque o gerador de ruído branco nunca tinha sido
     * implementado (ver limitação documentada na doc técnica, seção
     * "Limitações Técnicas e Roadmap"). Aqui ele soma essa textura por cima
     * do MESMO sweep de filtro (chamado separadamente em automix.js e que
     * continua rodando normalmente) em vez de substituí-lo, pra não
     * regredir o comportamento já correto de hp_metade_saida.
     * Textura: ruído branco com passa-alta subindo de ~800Hz a ~9kHz ao
     * longo do burst (fica mais "fino"/assobiado conforme se aproxima do
     * corte), com envelope de amplitude (ataque curto, sustain, queda no
     * fim — clássico de riser de transição).
     * @param {string} deckId - 'A' ou 'B' (deck de SAÍDA da transição)
     * @param {Object} options - { triggerAt, durationSec, mix }
     */
    playNoiseBurst(deckId, options = {}) {
        const chain = this.deckChains[deckId];
        if (!chain || !this.engine?.ctx) return;

        const ctx = this.engine.ctx;
        const now = ctx.currentTime;
        const triggerAt = Math.max(now, options.triggerAt ?? now);
        const durationSec = MixMaster.Utils.clamp(options.durationSec ?? 1.2, 0.4, 3);
        const mix = MixMaster.Utils.clamp(options.mix ?? 0.35, 0, 1);

        const bufferSize = Math.max(1, Math.ceil(durationSec * ctx.sampleRate));
        const noiseBuffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
        const data = noiseBuffer.getChannelData(0);
        for (let i = 0; i < bufferSize; i++) data[i] = Math.random() * 2 - 1;

        const source = ctx.createBufferSource();
        source.buffer = noiseBuffer;

        const filter = ctx.createBiquadFilter();
        filter.type = 'highpass';
        filter.Q.value = 0.9;
        filter.frequency.setValueAtTime(800, triggerAt);
        filter.frequency.exponentialRampToValueAtTime(9000, triggerAt + durationSec);

        const envelope = ctx.createGain();
        envelope.gain.setValueAtTime(0.0001, triggerAt);
        envelope.gain.exponentialRampToValueAtTime(mix, triggerAt + durationSec * 0.15);
        envelope.gain.setValueAtTime(mix, triggerAt + durationSec * 0.7);
        envelope.gain.exponentialRampToValueAtTime(0.0001, triggerAt + durationSec);

        source.connect(filter);
        filter.connect(envelope);
        // Mesmo ponto de mixagem do send de efeitos (pós-filtro do deck,
        // antes do volumeNode) — o burst segue o crossfader/volume do deck
        // de saída junto com o resto do sinal, em vez de tocar "por cima"
        // de tudo, e some sozinho quando o crossfade terminar.
        envelope.connect(chain.volumeNode);

        source.start(triggerAt);
        source.stop(triggerAt + durationSec + 0.05);
        source.onended = () => {
            try { filter.disconnect(); } catch (_) { /* ignore */ }
            try { envelope.disconnect(); } catch (_) { /* ignore */ }
        };
    }

    /**
     * Variante de playFxTail() para a PRÉVIA de transição
     * (automix.js#previewTransition): em vez de usar a instância de efeito
     * PERSISTENTE de um deck real (this.effects[deckId], plugada em
     * this.deckChains[deckId]), cria um reverb/eco TEMPORÁRIO e isolado,
     * plugado direto no nó de destino informado pelo chamador (o bus da
     * prévia) — assim a prévia nunca liga/desliga efeitos nos decks A/B de
     * verdade nem deixa nada pendurado no grafo de áudio depois de acabar.
     * `audioBuffer` é o buffer inteiro da faixa de saída (a prévia usa
     * fromTrack.audioBuffer — um AudioBuffer puro, não um objeto Deck com
     * getCurrentTime()/buffer "tocável" como playFxTail espera).
     * Retorna uma função de limpeza; quem chama deve executá-la quando a
     * prévia parar (naturalmente ou por intervenção do usuário) — ver
     * automix.js#stopPreview.
     * ANTES a prévia não tocava nenhum efeito: presets que só se
     * diferenciam pelo Efeito (Surgir/Dissolver/Afterglow x Crossfade)
     * soavam idênticos entre si na prévia, mesmo já sendo diferentes de
     * verdade na transição ao vivo.
     * @returns {Function|null} cleanup
     */
    previewFxTail(ctx, audioBuffer, destinationNode, options = {}) {
        if (!ctx || !audioBuffer || !destinationNode) return null;

        const variant = options.variant || 'reverb_final';
        const tailDurationSec = Math.max(0.3, options.tailDurationSec ?? 1.5);
        const isEchoVariant = variant.endsWith('_eco') || variant.endsWith('_atraso');
        const decaySec = Math.max(0.05, options.decaySec ?? (isEchoVariant ? 2.6 : 2.0));
        const triggerAt = Math.max(ctx.currentTime, options.triggerAt ?? ctx.currentTime);

        const effect = isEchoVariant ? this._createEcho(ctx) : this._createReverb(ctx);
        effect.output.connect(destinationNode);

        if (isEchoVariant && effect.feedback && options.feedbackAmount != null) {
            effect.feedback.gain.value = MixMaster.Utils.clamp(options.feedbackAmount, 0, 0.85);
        }
        if (isEchoVariant && effect.delay) {
            const beatSec = 60 / MixMaster.Utils.clamp(options.bpm || 120, 40, 220);
            effect.delay.delayTime.value = MixMaster.Utils.clamp(beatSec * 0.75, 0.08, 1.9);
        }

        effect.wetGain.gain.setValueAtTime(0.0001, ctx.currentTime);
        effect.wetGain.gain.setValueAtTime(0.85, triggerAt);
        effect.wetGain.gain.setTargetAtTime(0.001, triggerAt, decaySec / 3);

        const tailStart = Math.max(0, audioBuffer.duration - tailDurationSec);
        const tailSource = ctx.createBufferSource();
        tailSource.buffer = audioBuffer;
        const tailGain = ctx.createGain();
        tailGain.gain.setValueAtTime(0.0001, triggerAt);
        tailGain.gain.linearRampToValueAtTime(1, triggerAt + 0.04);
        tailSource.connect(tailGain);
        tailGain.connect(effect.input);
        try {
            tailSource.start(triggerAt, tailStart, tailDurationSec);
        } catch (err) {
            MixMaster.Logger?.warn('effects', 'Falha ao iniciar cauda de prévia', err);
        }

        return () => {
            try { tailSource.stop(); } catch (_) { /* já parado/terminado */ }
            try { tailSource.disconnect(); } catch (_) { /* ignore */ }
            try { tailGain.disconnect(); } catch (_) { /* ignore */ }
            try { effect.output.disconnect(); } catch (_) { /* ignore */ }
            try { effect.delay?.disconnect(); } catch (_) { /* ignore */ }
            try { effect.feedback?.disconnect(); } catch (_) { /* ignore */ }
            try { effect.damp?.disconnect(); } catch (_) { /* ignore */ }
            try { effect.convolver?.disconnect(); } catch (_) { /* ignore */ }
        };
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
                // Decaimento exponencial de verdade (e^-t) simula a absorção
                // natural de um ambiente — antes usava Math.pow(1 - i/length, 2),
                // uma parábola decrescente, não uma exponencial (o comentário
                // já dizia "exponencial", a fórmula que não era). -6.5 no
                // expoente deixa a cauda ~-56dB abaixo do início ao fim do
                // buffer de 2s, uma cauda audível mas sem prolongar demais.
                const t = i / length;
                data[i] = (Math.random() * 2 - 1) * Math.exp(-t * 6.5);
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

