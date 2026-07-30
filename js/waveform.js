window.MixMaster = window.MixMaster || {};

/**
 * MixMaster.WaveformRenderer
 * 
 * Renderizador de formas de onda na tela utilizando Canvas 2D.
 * Possui duas abordagens:
 * 1. Visão Geral (Overview): Renderiza a faixa inteira agrupada e colorida
 *    de acordo com as frequências (graves = vermelho, médios = verde, agudos = azul).
 * 2. Visão Detalhada (Detail): Renderiza a forma de onda rolando em tempo real
 *    ao redor da posição de reprodução atual, com qualidade superior.
 */
window.MixMaster.WaveformRenderer = class WaveformRenderer {
    constructor() {
        this.overviewCanvases = { A: null, B: null };
        this.detailCanvases = { A: null, B: null };
        this.decks = { A: null, B: null };
        this.animationId = null;
        this.isRunning = false;
        
        // Paleta de cores moderna com efeitos Neon para melhor visualização
        this.colors = {
            A: { primary: '#00d4ff', secondary: 'rgba(0,212,255,0.3)', bg: 'rgba(0,212,255,0.05)' },
            B: { primary: '#ff006e', secondary: 'rgba(255,0,110,0.3)', bg: 'rgba(255,0,110,0.05)' }
        };
        
        // Cache de imagens das formas de onda para performance
        this._overviewImageData = {};
    }
    
    /**
     * Inicializa o renderizador recebendo as referências dos canvases HTML.
     */
    init(overviewCanvasA, overviewCanvasB, detailCanvasA, detailCanvasB) {
        this.overviewCanvases.A = overviewCanvasA;
        this.overviewCanvases.B = overviewCanvasB;
        this.detailCanvases.A = detailCanvasA;
        this.detailCanvases.B = detailCanvasB;
        
        // Ajusta dimensões dos canvases de acordo com o CSS
        this._resizeCanvases();
        window.addEventListener('resize', () => this._resizeCanvases());
    }
    
    /**
     * Registra o objeto do deck para que possamos extrair os dados de áudio.
     */
    setDeck(deckId, deck) { 
        this.decks[deckId] = deck; 
    }
    
    /**
     * Renderiza a visão geral (Overview). Esta função é custosa e deve ser 
     * chamada apenas quando a música for carregada ou quando a tela for redimensionada.
     */
    renderOverview(deckId) {
        const canvas = this.overviewCanvases[deckId];
        const deck = this.decks[deckId];
        
        if (!canvas || !deck || !deck.waveformData || !deck.waveformData.peaks) return;
        
        const ctx = canvas.getContext('2d', { alpha: false }); // Otimização
        const width = canvas.width;
        const height = canvas.height;
        const data = deck.waveformData;
        
        // Limpa preenchendo o fundo de forma escura
        ctx.fillStyle = '#111';
        ctx.fillRect(0, 0, width, height);
        
        const barWidth = width / data.peaks.length;
        const centerY = height / 2;
        
        for (let i = 0; i < data.peaks.length; i++) {
            const peak = data.peaks[i];
            const x = i * barWidth;
            
            // Coloração RGB baseada em frequências (baixo = vermelho, médio = verde, alto = azul)
            const r = Math.floor(peak.low * 255);
            const g = Math.floor(peak.mid * 255);
            const b = Math.floor(peak.high * 255);
            
            // Função clamp garante limites seguros para CSS RGB
            const safeR = MixMaster.Utils ? MixMaster.Utils.clamp(r+50, 0, 255) : Math.min(255, Math.max(0, r+50));
            const safeG = MixMaster.Utils ? MixMaster.Utils.clamp(g+30, 0, 255) : Math.min(255, Math.max(0, g+30));
            const safeB = MixMaster.Utils ? MixMaster.Utils.clamp(b+100, 0, 255) : Math.min(255, Math.max(0, b+100));
            
            ctx.fillStyle = `rgb(${safeR}, ${safeG}, ${safeB})`;
            
            // Renderiza metade superior (picos máximos)
            const upperHeight = peak.max * centerY;
            ctx.fillRect(x, centerY - upperHeight, Math.max(barWidth - 0.5, 1), upperHeight);
            
            // Renderiza metade inferior (picos mínimos, espelhados)
            const lowerHeight = Math.abs(peak.min) * centerY;
            ctx.fillRect(x, centerY, Math.max(barWidth - 0.5, 1), lowerHeight);
        }
        
        // Cacheia a imagem final para poupar processamento nas próximas renderizações
        this._overviewImageData[deckId] = ctx.getImageData(0, 0, width, height);
    }
    
    /**
     * Atualiza overlays em cima do canvas de overview: barra de progresso,
     * marcação de loops e hot cues. Chamado a cada frame.
     */
    _updateOverview(deckId) {
        const canvas = this.overviewCanvases[deckId];
        const deck = this.decks[deckId];
        if (!canvas || !deck || !deck.buffer) return;
        
        const ctx = canvas.getContext('2d');
        const width = canvas.width;
        const height = canvas.height;
        
        // Restaura a waveform base
        if (this._overviewImageData && this._overviewImageData[deckId]) {
            ctx.putImageData(this._overviewImageData[deckId], 0, 0);
        }
        
        const progress = typeof deck.getProgress === 'function' ? deck.getProgress() : 0;
        const colors = this.colors[deckId];
        
        // Máscara semitransparente na parte da música que já tocou
        ctx.fillStyle = 'rgba(0,0,0,0.5)';
        ctx.fillRect(0, 0, width * progress, height);
        
        // Desenha a região do Loop
        if (deck.loopActive && deck.loopIn !== null && deck.loopOut !== null) {
            const loopStartX = (deck.loopIn / deck.duration) * width;
            const loopEndX = (deck.loopOut / deck.duration) * width;
            
            ctx.fillStyle = 'rgba(0,255,136,0.2)';
            ctx.fillRect(loopStartX, 0, loopEndX - loopStartX, height);
            
            // Bordas do Loop
            ctx.strokeStyle = '#00ff88';
            ctx.lineWidth = 2;
            ctx.beginPath(); 
            ctx.moveTo(loopStartX, 0); ctx.lineTo(loopStartX, height); 
            ctx.moveTo(loopEndX, 0); ctx.lineTo(loopEndX, height); 
            ctx.stroke();
        }
        
        // Desenha marcadores de Hot Cues
        if (deck.hotCues && deck.hotCues.length) {
            deck.hotCues.forEach((cue, i) => {
                if (!cue) return;
                const x = (cue.time / deck.duration) * width;
                const cueColors = ['#ff2d55','#ff8c00','#ffd60a','#00ff88','#00d4ff','#5e5ce6','#bf5af2','#ff375f'];
                ctx.fillStyle = cueColors[i];
                
                // Triângulo superior
                ctx.beginPath();
                ctx.moveTo(x - 6, 0); 
                ctx.lineTo(x + 6, 0); 
                ctx.lineTo(x, 10);
                ctx.closePath(); 
                ctx.fill();
                
                // Linha vertical
                ctx.strokeStyle = cueColors[i];
                ctx.globalAlpha = 0.8;
                ctx.lineWidth = 1;
                ctx.beginPath(); 
                ctx.moveTo(x, 0); 
                ctx.lineTo(x, height); 
                ctx.stroke();
                ctx.globalAlpha = 1;
            });
        }
        
        // Desenha o cursor (Playhead)
        const playheadX = width * progress;
        ctx.strokeStyle = colors.primary;
        ctx.lineWidth = 2;
        ctx.shadowColor = colors.primary;
        ctx.shadowBlur = 10;
        ctx.beginPath();
        ctx.moveTo(playheadX, 0);
        ctx.lineTo(playheadX, height);
        ctx.stroke();
        ctx.shadowBlur = 0; // Desativa o blur pro resto do desenho
    }
    
    /**
     * Renderiza o detalhamento da waveform em movimento (rolling waveform).
     * O som atual fica exatamente no meio.
     */
    _updateDetail(deckId) {
        const canvas = this.detailCanvases[deckId];
        const deck = this.decks[deckId];
        if (!canvas || !deck || !deck.buffer) return;
        
        const ctx = canvas.getContext('2d');
        const width = canvas.width;
        const height = canvas.height;
        const colors = this.colors[deckId];
        
        // Limpeza do frame
        ctx.fillStyle = '#0a0a0a';
        ctx.fillRect(0, 0, width, height);
        
        // Recupera os dados de canal PCM (raw áudio)
        const channelData = deck.buffer.getChannelData(0);
        const sampleRate = deck.buffer.sampleRate;
        const currentTime = typeof deck.getCurrentTime === 'function' ? deck.getCurrentTime() : 0;
        
        // Mostra aproximadamente 4 segundos de áudio (2s antes, 2s depois)
        const windowDuration = 4;
        const centerSample = Math.floor(currentTime * sampleRate);
        const windowSamples = Math.floor(windowDuration * sampleRate);
        const startSample = Math.max(0, centerSample - windowSamples / 2);
        const endSample = Math.min(channelData.length, centerSample + windowSamples / 2);
        
        const samplesPerPixel = (endSample - startSample) / width;
        const centerY = height / 2;
        
        ctx.beginPath();
        
        for (let x = 0; x < width; x++) {
            const sampleStart = Math.floor(startSample + x * samplesPerPixel);
            const sampleEnd = Math.floor(sampleStart + samplesPerPixel);
            
            // Encontra os picos máximo e mínimo na janela deste pixel
            let min = 1, max = -1;
            for (let s = sampleStart; s < sampleEnd && s < channelData.length; s++) {
                if (s < 0) continue;
                const val = channelData[s];
                if (val < min) min = val;
                if (val > max) max = val;
            }
            
            if (min > max) continue; // Pode ocorrer se houver trechos sem som ou limites ultrapassados
            
            const topY = centerY - max * centerY;
            const bottomY = centerY - min * centerY;
            
            // Efeito gradiente para ficar "bonito e moderno"
            const gradient = ctx.createLinearGradient(x, topY, x, bottomY);
            gradient.addColorStop(0, colors.primary);
            gradient.addColorStop(0.5, colors.secondary);
            gradient.addColorStop(1, colors.primary);
            
            ctx.fillStyle = gradient;
            ctx.fillRect(x, topY, 1, Math.max(1, bottomY - topY));
        }
        
        // Desenha a grade de batidas (Beat Grid)
        if (deck.beatGrid && deck.beatGrid.length > 0) {
            const startTime = currentTime - windowDuration / 2;
            const endTime = currentTime + windowDuration / 2;
            
            let beatCount = 0;
            for (const beatTime of deck.beatGrid) {
                if (beatTime < startTime) { beatCount++; continue; }
                if (beatTime > endTime) break;
                
                const x = ((beatTime - startTime) / windowDuration) * width;
                
                // Realça a primeira batida (downbeat - a cada compasso de 4 tempos)
                if (beatCount % 4 === 0) {
                    ctx.strokeStyle = 'rgba(255, 255, 255, 0.5)';
                    ctx.lineWidth = 1.5;
                } else {
                    ctx.strokeStyle = 'rgba(255, 255, 255, 0.15)';
                    ctx.lineWidth = 0.5;
                }
                
                ctx.beginPath();
                ctx.moveTo(x, 0);
                ctx.lineTo(x, height);
                ctx.stroke();
                beatCount++;
            }
        }
        
        // Playhead central incandescente
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2;
        ctx.shadowColor = colors.primary;
        ctx.shadowBlur = 12;
        ctx.beginPath();
        ctx.moveTo(width / 2, 0);
        ctx.lineTo(width / 2, height);
        ctx.stroke();
        ctx.shadowBlur = 0; // Desativa
    }
    
    /**
     * Inicia o loop de animação.
     */
    startAnimation() {
        if (this.isRunning) return;
        this.isRunning = true;
        this._animate();
    }
    
    /**
     * Método interno recursivo atrelado ao ciclo de frames do navegador.
     */
    _animate() {
        if (!this.isRunning) return;
        
        // Renderiza cada deck sequencialmente
        ['A', 'B'].forEach(deckId => {
            this._updateOverview(deckId);
            this._updateDetail(deckId);
        });
        
        this.animationId = requestAnimationFrame(() => this._animate());
    }
    
    /**
     * Para a animação e poupa recursos de GPU/CPU.
     */
    stopAnimation() {
        this.isRunning = false;
        if (this.animationId) {
            cancelAnimationFrame(this.animationId);
            this.animationId = null;
        }
    }
    
    /**
     * Ajusta as dimensões baseadas na resolução atual e DPI, prevenindo borrados.
     */
    _resizeCanvases() {
        const dpr = window.devicePixelRatio || 1;
        
        ['A', 'B'].forEach(deckId => {
            [this.overviewCanvases[deckId], this.detailCanvases[deckId]].forEach(canvas => {
                if (!canvas) return;
                
                const rect = canvas.getBoundingClientRect();
                if (rect.width > 0 && rect.height > 0) {
                    canvas.width = rect.width * dpr;
                    canvas.height = rect.height * dpr;
                    
                    // Ajusta escala p/ não precisar mexer em todos os cálculos
                    // Mas repare que em nossos métodos readaptamos usando width/height diretos do DOM.
                    // Para evitar bugs com stroke, só reatribuímos propriedades.
                }
            });
            
            // Re-renderiza o overview estático para nova proporção
            if (this.decks[deckId] && this.decks[deckId].waveformData) {
                this.renderOverview(deckId);
            }
        });
    }
};
