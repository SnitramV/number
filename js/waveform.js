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

        // Cache do gradiente e do fade de borda da waveform "detail" — antes
        // eram recriados a cada frame (nos dois decks, ~60x/s); como só
        // dependem da altura/largura do canvas, ficam guardados aqui e só
        // são recalculados quando o canvas é redimensionado.
        this._detailGradients = {};
        this._detailEdgeFade = {};
        this._detailCssSize = { A: null, B: null };

        // Configurações de Interface (Configurações → Interface)
        this.colorMode = localStorage.getItem('mixmaster_waveform_color') || 'frequency';
        this.updateSpeed = localStorage.getItem('mixmaster_waveform_speed') || 'normal';
        // Frames a pular entre redesenhos do overlay (playhead/progresso) por modo
        this._speedSkipFrames = { slow: 3, normal: 1, fast: 0 };
        this._frameCounter = 0;

        // Transition Editor
        this.stackedCanvas = null;
        this.transitionEditorSection = null;
        this.transitionEditorVisible = false;
        this.transitionBars = 8;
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

        // Observa os próprios canvases em vez de só o 'resize' da janela
        // principal. Com "Separar em Janelas", esses elementos podem estar
        // fisicamente dentro de OUTRA janela (window.open) — redimensionar
        // essa janela nunca dispara 'resize' na janela principal, então a
        // waveform nunca se readaptava (ficava com o tamanho/DPR antigos até
        // a janela principal por acaso ser redimensionada). ResizeObserver
        // reage ao elemento em si, não importa em qual janela ele estiver.
        // O debounce evita recalcular a waveform inteira várias vezes por
        // segundo durante o arraste/redimensionamento de uma janela — cada
        // recálculo percorre todos os picos da faixa (caro), então sem isso
        // o arraste vira uma sequência de travadinhas.
        if (typeof ResizeObserver !== 'undefined') {
            let resizeTimer = null;
            this._resizeObserver = new ResizeObserver(() => {
                clearTimeout(resizeTimer);
                resizeTimer = setTimeout(() => this._resizeCanvases(), 100);
            });
            [overviewCanvasA, overviewCanvasB, detailCanvasA, detailCanvasB].forEach(c => {
                if (c) this._resizeObserver.observe(c);
            });
        }

        window.addEventListener('resize', () => this._resizeCanvases());
        this._initTransitionEditor();
    }
    
    /**
     * Registra o objeto do deck para que possamos extrair os dados de áudio.
     */
    setDeck(deckId, deck) { 
        this.decks[deckId] = deck;
        if (this.transitionEditorVisible) {
            this.refreshStackedWaveforms();
        }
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
        const colors = this.colors[deckId];
        const mode = this.colorMode || 'frequency';

        if (mode === 'frequency') {
            // Antes: a altura da barra usava max(amplitude real, agudo*0.5),
            // então faixas com muito agudo (hi-hat, synth) forçavam quase
            // toda a waveform pra altura máxima, achatando a dinâmica real
            // num bloco esticado. Agora usa só a amplitude real do áudio.
            //
            // Antes também: cor = R(grave) / G(médio) / B(agudo) como canais
            // RGB independentes — isso produz combinações aleatórias (roxo,
            // amarelo, magenta) sem relação com a identidade visual do deck.
            // Agora a cor fica dentro da família do próprio deck (ciano no A,
            // magenta no B), variando só entre um tom escuro/saturado
            // (grave) e um tom claro (agudo) — dá pra "ver" a energia de
            // frequência sem virar confete.
            const lowTone = deckId === 'A' ? [10, 60, 85] : [85, 10, 45];
            const highTone = deckId === 'A' ? [150, 230, 255] : [255, 150, 205];

            for (let i = 0; i < data.peaks.length; i++) {
                const peak = data.peaks[i];
                const x = i * barWidth;
                const topY = centerY - Math.abs(peak.max) * centerY;
                const bottomY = centerY + Math.abs(peak.min) * centerY;

                // Dominância de agudo vs grave nesta barra — só decide o
                // ponto de interpolação entre os dois tons acima.
                const brightness = MixMaster.Utils.clamp(
                    (peak.high * 0.6 + peak.mid * 0.3) - peak.low * 0.2 + 0.4, 0, 1
                );
                const r = Math.round(MixMaster.Utils.lerp(lowTone[0], highTone[0], brightness));
                const g = Math.round(MixMaster.Utils.lerp(lowTone[1], highTone[1], brightness));
                const b = Math.round(MixMaster.Utils.lerp(lowTone[2], highTone[2], brightness));
                ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
                ctx.fillRect(x, topY, Math.ceil(barWidth), Math.max(1, bottomY - topY));
            }
        } else {
            ctx.beginPath();
            ctx.moveTo(0, centerY);
            for (let i = 0; i < data.peaks.length; i++) {
                const peak = data.peaks[i];
                const x = i * barWidth + barWidth / 2;
                const y = centerY - Math.abs(peak.max) * centerY;
                ctx.lineTo(x, y);
            }
            for (let i = data.peaks.length - 1; i >= 0; i--) {
                const peak = data.peaks[i];
                const x = i * barWidth + barWidth / 2;
                const y = centerY + Math.abs(peak.min) * centerY;
                ctx.lineTo(x, y);
            }
            ctx.closePath();

            if (mode === 'mono') {
                // Cor única, sem degradê — visual monocromático mais neutro
                ctx.fillStyle = 'rgba(215, 215, 215, 0.85)';
            } else {
                const gradient = ctx.createLinearGradient(0, 0, 0, height);
                gradient.addColorStop(0, colors.primary);
                gradient.addColorStop(0.5, colors.secondary);
                gradient.addColorStop(1, colors.primary);
                ctx.fillStyle = gradient;
            }
            ctx.fill();

            ctx.strokeStyle = mode === 'mono' ? 'rgba(215, 215, 215, 0.5)' : colors.primary;
            ctx.lineWidth = 1;
            ctx.globalAlpha = 0.35;
            ctx.stroke();
            ctx.globalAlpha = 1;
        }

        // Cacheia a imagem final para poupar processamento nas próximas renderizações
        this._overviewImageData[deckId] = ctx.getImageData(0, 0, width, height);
    }

    /**
     * Aplica o modo de coloração da waveform (Configurações → Interface →
     * Cores da Waveform) e re-renderiza as faixas já carregadas.
     */
    setColorMode(mode) {
        this.colorMode = mode;
        ['A', 'B'].forEach(deckId => {
            if (this.decks[deckId] && this.decks[deckId].waveformData) {
                this.renderOverview(deckId);
            }
        });
    }

    /**
     * Aplica a velocidade de atualização do overlay (playhead/progresso) da
     * waveform (Configurações → Interface → Velocidade da Waveform).
     */
    setUpdateSpeed(speed) {
        this.updateSpeed = speed;
        this._frameCounter = 0;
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
            const dur = deck.playableDuration || deck.duration;
            const loopStartX = (deck.loopIn / dur) * width;
            const loopEndX = (deck.loopOut / dur) * width;
            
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
                const dur = deck.playableDuration || deck.duration;
                const x = (cue.time / dur) * width;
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
        // Desenha em espaço de coordenadas CSS (o canvas já tem uma matriz de
        // escala pelo devicePixelRatio aplicada no resize) em vez de pixels
        // físicos — numa tela retina/4K isso reduz à metade (ou a um terço)
        // o número de amostras varridas no loop abaixo a cada frame, sem
        // perder nitidez.
        const size = this._detailCssSize[deckId];
        const width = size ? size.w : canvas.width;
        const height = size ? size.h : canvas.height;
        const colors = this.colors[deckId];
        
        // Limpeza do frame
        ctx.fillStyle = '#0a0a0a';
        ctx.fillRect(0, 0, width, height);
        
        // Recupera os dados de canal PCM (raw áudio)
        const channelData = deck.buffer.getChannelData(0);
        const sampleRate = deck.buffer.sampleRate;
        const currentTime = typeof deck.getCurrentTime === 'function' ? deck.getCurrentTime() : 0;
        
        // Mostra uma janela de áudio ao redor do playhead (metade antes, metade
        // depois). A largura da janela é controlada pela config. "Velocidade da
        // Waveform": janela mais estreita = a música "passa" mais rápido na tela.
        const windowDurationBySpeed = { slow: 6, normal: 4, fast: 2.5 };
        const windowDuration = windowDurationBySpeed[this.updateSpeed] ?? 4;
        const centerSample = Math.floor(currentTime * sampleRate);
        const windowSamples = Math.floor(windowDuration * sampleRate);
        const startSample = Math.max(0, centerSample - windowSamples / 2);
        const endSample = Math.min(channelData.length, centerSample + windowSamples / 2);
        
        const samplesPerPixel = (endSample - startSample) / width;
        const centerY = height / 2;

        // Gradiente vertical cacheado por deck (só é recriado quando o canvas
        // muda de tamanho) — antes era recriado do zero a cada frame, nos
        // dois decks, o que pesava sem trazer nenhuma diferença visual.
        let gradient = this._detailGradients[deckId];
        if (!gradient) {
            gradient = ctx.createLinearGradient(0, 0, 0, height);
            gradient.addColorStop(0, colors.primary);
            gradient.addColorStop(0.5, colors.secondary);
            gradient.addColorStop(1, colors.primary);
            this._detailGradients[deckId] = gradient;
        }

        // Barras finas com pontas arredondadas, desenhadas como um único
        // caminho (Path2D) e um só stroke() — visualmente mais refinado que
        // os blocos retos de antes, e muito mais barato que centenas de
        // chamadas de desenho por frame. Quando há folga de zoom (mais de ~3
        // amostras por pixel), abre um pequeno espaçamento entre as barras
        // pra um efeito mais "digital" e limpo; em janelas mais densas,
        // mantém as barras coladas pra não virar ruído visual.
        const useGaps = samplesPerPixel < 3;
        const step = useGaps ? 2 : 1;
        const barPath = new Path2D();

        for (let x = 0; x < width; x += step) {
            const sampleStart = Math.floor(startSample + x * samplesPerPixel);
            const sampleEnd = Math.floor(sampleStart + samplesPerPixel * step);
            
            // Encontra os picos máximo e mínimo na janela desta barra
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
            const barHeight = Math.max(1.5, bottomY - topY);

            barPath.moveTo(x + 0.5, topY);
            barPath.lineTo(x + 0.5, topY + barHeight);
        }

        ctx.lineCap = 'round';
        ctx.lineWidth = useGaps ? 1.3 : 1;
        ctx.strokeStyle = gradient;
        ctx.stroke(barPath);

        // Esmaecimento sutil nas bordas esquerda/direita da janela — a forma
        // de onda entra/sai de cena suavemente em vez de cortar de forma
        // abrupta, deixando a rolagem mais elegante. Cacheado por largura.
        let edgeFade = this._detailEdgeFade[deckId];
        if (!edgeFade || edgeFade.width !== width) {
            const fadeWidth = Math.min(40, width * 0.08);
            const grad = ctx.createLinearGradient(0, 0, fadeWidth, 0);
            grad.addColorStop(0, '#0a0a0a');
            grad.addColorStop(1, 'rgba(10,10,10,0)');
            edgeFade = { gradient: grad, fadeWidth, width };
            this._detailEdgeFade[deckId] = edgeFade;
        }
        ctx.fillStyle = edgeFade.gradient;
        ctx.fillRect(0, 0, edgeFade.fadeWidth, height);
        ctx.save();
        ctx.translate(width, 0);
        ctx.scale(-1, 1);
        ctx.fillStyle = edgeFade.gradient;
        ctx.fillRect(0, 0, edgeFade.fadeWidth, height);
        ctx.restore();
        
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
        ctx.shadowBlur = 8;
        ctx.beginPath();
        ctx.moveTo(width / 2, 0);
        ctx.lineTo(width / 2, height);
        ctx.stroke();
        ctx.shadowBlur = 0; // Desativa
    }

    /**
     * Prepara canvas do editor (sem bindings de UI — controlado por ui.js).
     */
    _initTransitionEditor() {
        this.stackedCanvas = document.getElementById('stacked-waveform-canvas');
        this.transitionEditorSection = document.getElementById('transition-editor');
        if (!this.stackedCanvas) return;
        this._resizeStackedCanvas();
    }

    setTransitionEditorActive(active) {
        this.transitionEditorVisible = !!active;
        if (this.transitionEditorVisible) {
            this._resizeStackedCanvas();
        }
    }

    setTransitionBars(bars) {
        this.transitionBars = bars || 8;
    }

    refreshStackedWaveforms() {
        this.renderStackedWaveforms(this.decks.A, this.decks.B, this.transitionBars);
    }

    _resizeStackedCanvas() {
        const canvas = this.stackedCanvas;
        if (!canvas) return;

        const wrap = canvas.parentElement;
        const rect = wrap ? wrap.getBoundingClientRect() : canvas.getBoundingClientRect();
        const dpr = window.devicePixelRatio || 1;
        const w = Math.max(320, rect.width);
        const h = Math.max(240, rect.height);

        canvas.width = w * dpr;
        canvas.height = h * dpr;
        canvas.style.width = `${w}px`;
        canvas.style.height = `${h}px`;

        const ctx = canvas.getContext('2d');
        if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    /**
     * Desenha waveforms empilhadas com sobreposição na zona de transição,
     * grade de compassos sincronizada pelo BPM e envelope de automação simulado.
     */
    renderStackedWaveforms(deckA, deckB, transitionBars) {
        const canvas = this.stackedCanvas;
        if (!canvas) return;

        const ctx = canvas.getContext('2d');
        const dpr = window.devicePixelRatio || 1;
        const width = canvas.width / dpr;
        const height = canvas.height / dpr;
        if (width <= 0 || height <= 0) return;

        const halfH = height / 2;
        const bars = transitionBars || this.transitionBars || 8;
        const layout = this._computeStackedLayout(deckA, deckB, bars, width);

        ctx.fillStyle = '#121212';
        ctx.fillRect(0, 0, width, height);

        ctx.fillStyle = 'rgba(255, 200, 50, 0.08)';
        ctx.fillRect(layout.transitionStartX, 0, layout.transitionEndX - layout.transitionStartX, height);

        ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
        ctx.lineWidth = 1;
        ctx.setLineDash([5, 5]);
        ctx.beginPath();
        ctx.moveTo(layout.transitionStartX, 0);
        ctx.lineTo(layout.transitionStartX, height);
        ctx.moveTo(layout.transitionEndX, 0);
        ctx.lineTo(layout.transitionEndX, height);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.strokeStyle = 'rgba(255, 255, 255, 0.2)';
        ctx.beginPath();
        ctx.moveTo(0, halfH);
        ctx.lineTo(width, halfH);
        ctx.stroke();

        this._drawStackedBeatGrid(ctx, width, height, layout);

        // Curvas de automação REAIS (Volume/EQ/Filtro/Efeitos), calculadas
        // por automix.js#getPreviewExecutionPlan/getPreviewCurves a partir
        // do que o Automix realmente decidiria pro par A→B agora — em vez
        // da curva linear "simulada" e desconectada de tudo que existia
        // aqui antes (ver auditoria: _automationGain nunca refletia o
        // preset/config de verdade). Sem automix disponível ou decks sem
        // BPM detectado ainda, cai pro envelope linear genérico de sempre,
        // só pra manter o painel utilizável antes da análise terminar.
        const transitionDuration = layout.transitionEnd - layout.transitionStart;
        const plan = MixMaster.app?.automix?.getPreviewExecutionPlan?.(deckA, deckB) || null;
        const curves = plan
            ? MixMaster.app.automix.getPreviewCurves(plan.exec, transitionDuration, layout.masterBpm)
            : null;

        const sampleCurve = (points, timelineT) => {
            if (!points) return null;
            const localT = MixMaster.Utils.clamp(timelineT - layout.transitionStart, 0, transitionDuration);
            const pos = (localT / Math.max(0.001, transitionDuration)) * (points.length - 1);
            const i0 = Math.floor(pos);
            const i1 = Math.min(points.length - 1, i0 + 1);
            return MixMaster.Utils.lerp(points[i0], points[i1], pos - i0);
        };

        const envelopeOut = (t) => (curves && sampleCurve(curves.volume.outPoints, t)) ??
            this._automationGain('out', t, layout.transitionStart, layout.transitionEnd);
        const envelopeIn = (t) => (curves && sampleCurve(curves.volume.inPoints, t)) ??
            this._automationGain('in', t, layout.transitionStart, layout.transitionEnd);

        if (deckA?.buffer) {
            this._drawStackedWaveformRow(ctx, deckA, {
                rowTop: 0,
                rowHeight: halfH,
                width,
                layout,
                mapTimelineToAudio: (t) => layout.aWindowStart + t,
                isVisibleAt: (t) => t <= layout.transitionEnd,
                envelope: envelopeOut,
                color: this.colors.A.primary,
                secondary: this.colors.A.secondary
            });
        } else {
            this._drawStackedEmptyRow(ctx, 0, halfH, width, 'Carregue uma faixa no Deck A');
        }

        if (deckB?.buffer) {
            this._drawStackedWaveformRow(ctx, deckB, {
                rowTop: halfH,
                rowHeight: halfH,
                width,
                layout,
                mapTimelineToAudio: (t) => {
                    const elapsed = t - layout.transitionStart;
                    return elapsed * layout.bpmRatioB;
                },
                isVisibleAt: (t) => t >= layout.transitionStart,
                envelope: envelopeIn,
                color: this.colors.B.primary,
                secondary: this.colors.B.secondary
            });
        } else {
            this._drawStackedEmptyRow(ctx, halfH, halfH, width, 'Carregue uma faixa no Deck B');
        }

        // Faixa de automação com as 4 cores documentadas (Azul=Volume,
        // Amarelo=EQ, Rosa=Filtro, Cinza=Efeitos) — substitui as duas
        // linhas genéricas (uma por lado, sem relação com categoria
        // nenhuma) que existiam antes. Categorias sem curva (ex: Filtro
        // configurado como "Nenhum") simplesmente não desenham nada, em
        // vez de fingir uma automação que não existe.
        this._drawAutomationLane(ctx, {
            laneTop: halfH - 30,
            laneHeight: 60,
            width,
            layout,
            curves
        });

        const playheadX = this._getStackedPlayheadX(deckA, deckB, width, layout);
        if (playheadX !== null) {
            ctx.strokeStyle = '#00ff66';
            ctx.lineWidth = 2;
            ctx.shadowColor = '#00ff66';
            ctx.shadowBlur = 16;
            ctx.beginPath();
            ctx.moveTo(playheadX, 0);
            ctx.lineTo(playheadX, height);
            ctx.stroke();
            ctx.shadowBlur = 0;

            ctx.fillStyle = '#00ff66';
            ctx.beginPath();
            ctx.moveTo(playheadX - 5, 0);
            ctx.lineTo(playheadX + 5, 0);
            ctx.lineTo(playheadX, 7);
            ctx.closePath();
            ctx.fill();
        }

        ctx.fillStyle = 'rgba(255,255,255,0.5)';
        ctx.font = '10px JetBrains Mono, monospace';
        ctx.textAlign = 'center';
        const midX = (layout.transitionStartX + layout.transitionEndX) / 2;
        const presetLabel = plan?.presetLabel ? ` · ${plan.presetLabel}` : '';
        ctx.fillText(
            `${bars} compasso${bars > 1 ? 's' : ''} · ${layout.masterBpm.toFixed(0)} BPM${presetLabel}`,
            midX,
            halfH - 36
        );
    }

    _computeStackedLayout(deckA, deckB, bars, width) {
        const bpmA = this._resolveDeckBpm(deckA) || 120;
        const bpmB = this._resolveDeckBpm(deckB) || bpmA;
        const masterBpm = bpmA;
        const beatDuration = 60 / masterBpm;
        const barDuration = beatDuration * 4;
        const transitionDuration = bars * barDuration;
        const contextBars = Math.max(2, Math.ceil(bars / 2));
        const preDuration = contextBars * barDuration;
        const postDuration = contextBars * barDuration;
        const totalDuration = preDuration + transitionDuration + postDuration;
        const transitionStart = preDuration;
        const transitionEnd = preDuration + transitionDuration;

        const durA = deckA ? (deckA.playableDuration || deckA.duration || 0) : 0;

        return {
            masterBpm,
            bpmA,
            bpmB,
            bpmRatioB: bpmA / bpmB,
            barDuration,
            beatDuration,
            totalDuration,
            transitionStart,
            transitionEnd,
            transitionStartX: (transitionStart / totalDuration) * width,
            transitionEndX: (transitionEnd / totalDuration) * width,
            aWindowStart: Math.max(0, durA - preDuration - transitionDuration),
            width
        };
    }

    _automationGain(direction, timelineT, transitionStart, transitionEnd) {
        if (direction === 'out') {
            if (timelineT <= transitionStart) return 1;
            if (timelineT >= transitionEnd) return 0;
            return 1 - (timelineT - transitionStart) / (transitionEnd - transitionStart);
        }
        if (timelineT <= transitionStart) return 0;
        if (timelineT >= transitionEnd) return 1;
        return (timelineT - transitionStart) / (transitionEnd - transitionStart);
    }

    _resolveDeckBpm(deck) {
        if (!deck) return 0;
        if (typeof deck.getEffectiveBPM === 'function') return deck.getEffectiveBPM();
        return deck.bpm || 0;
    }

    _drawStackedEmptyRow(ctx, rowTop, rowHeight, width, message) {
        ctx.fillStyle = 'rgba(255,255,255,0.04)';
        ctx.fillRect(0, rowTop, width, rowHeight);
        ctx.fillStyle = 'rgba(255,255,255,0.35)';
        ctx.font = '12px Inter, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(message, width / 2, rowTop + rowHeight / 2 + 4);
    }

    _drawStackedWaveformRow(ctx, deck, opts) {
        const { rowTop, rowHeight, width, layout, mapTimelineToAudio, isVisibleAt, envelope, color, secondary } = opts;
        const duration = deck.playableDuration || deck.duration || 1;
        const peaks = deck.waveformData?.peaks;
        const channelData = deck.buffer?.getChannelData(0);
        const sampleRate = deck.buffer?.sampleRate || 44100;
        const centerY = rowTop + rowHeight / 2;
        const baseAmp = rowHeight * 0.4;
        const step = width > 1200 ? 2 : 1;

        for (let x = 0; x < width; x += step) {
            const timelineT = (x / width) * layout.totalDuration;
            if (!isVisibleAt(timelineT)) continue;

            const audioTime = mapTimelineToAudio(timelineT);
            if (audioTime < 0 || audioTime > duration) continue;

            const gain = envelope(timelineT);
            if (gain <= 0.001) continue;

            const amp = baseAmp * gain;
            let min = 0;
            let max = 0;

            if (peaks?.length) {
                const peakIdx = Math.min(peaks.length - 1, Math.floor((audioTime / duration) * peaks.length));
                const peak = peaks[peakIdx];
                max = Math.max(Math.abs(peak.max), peak.high * 0.5) * gain;
                min = Math.max(Math.abs(peak.min), peak.low * 0.5) * gain;
            } else if (channelData) {
                const sampleStart = Math.floor(audioTime * sampleRate);
                const samplesPerPixel = Math.max(1, Math.floor(sampleRate * (layout.totalDuration / width)));
                min = 1;
                max = -1;
                for (let s = sampleStart; s < sampleStart + samplesPerPixel && s < channelData.length; s++) {
                    const val = channelData[s];
                    if (val < min) min = val;
                    if (val > max) max = val;
                }
                if (min > max) continue;
                min = Math.abs(min) * gain;
                max = Math.abs(max) * gain;
            } else {
                continue;
            }

            const topY = centerY - max * amp;
            const bottomY = centerY + min * amp;
            ctx.fillStyle = color;
            ctx.globalAlpha = 0.35 + gain * 0.65;
            ctx.fillRect(x, topY, step, Math.max(1, bottomY - topY));
            ctx.globalAlpha = 1;
        }

        ctx.globalAlpha = 0.25;
        ctx.strokeStyle = secondary;
        ctx.lineWidth = 1;
        ctx.strokeRect(0, rowTop, width, rowHeight);
        ctx.globalAlpha = 1;
    }

    _drawStackedBeatGrid(ctx, width, height, layout) {
        const { beatDuration, totalDuration, transitionStart, transitionEnd } = layout;
        let t = 0;
        let beatIndex = 0;

        while (t <= totalDuration + 0.001) {
            const x = (t / totalDuration) * width;
            const inTransition = t >= transitionStart && t <= transitionEnd;
            const isDownbeat = beatIndex % 4 === 0;

            ctx.strokeStyle = inTransition
                ? (isDownbeat ? 'rgba(255, 214, 10, 0.4)' : 'rgba(255, 214, 10, 0.14)')
                : (isDownbeat ? 'rgba(255, 255, 255, 0.25)' : 'rgba(255, 255, 255, 0.08)');
            ctx.lineWidth = isDownbeat ? 1.5 : 0.5;
            ctx.beginPath();
            ctx.moveTo(x, 0);
            ctx.lineTo(x, height);
            ctx.stroke();

            if (isDownbeat && inTransition) {
                ctx.fillStyle = 'rgba(255, 214, 10, 0.55)';
                ctx.font = '9px JetBrains Mono, monospace';
                ctx.textAlign = 'left';
                ctx.fillText(`${Math.floor(beatIndex / 4) + 1}`, x + 3, 12);
            }

            beatIndex++;
            t += beatDuration;
            if (beatIndex > 512) break;
        }
    }

    /**
     * Desenha até 4 curvas de automação coloridas dentro de uma faixa
     * horizontal fina centrada na "costura" entre as duas waveforms —
     * Azul=Volume, Amarelo=EQ, Rosa/Magenta=Filtro, Cinza=Efeitos, igual à
     * documentação (seção "Representação Gráfica de Automação"). Cada
     * curva é opcional: quando `curves` é null (automix indisponível ou
     * decks sem BPM detectado ainda) ou uma categoria específica não tem
     * dado (ex: Filtro = "Nenhum", Efeitos = "Nenhum"), essa curva
     * simplesmente não é desenhada — em vez da versão anterior, que sempre
     * desenhava duas linhas genéricas (uma por lado) sem relação nenhuma
     * com Volume/EQ/Filtro/Efeitos reais.
     */
    _drawAutomationLane(ctx, { laneTop, laneHeight, width, layout, curves }) {
        const { transitionStartX, transitionEndX } = layout;
        const laneBottom = laneTop + laneHeight;
        const spanX = Math.max(1, transitionEndX - transitionStartX);

        ctx.save();
        ctx.fillStyle = 'rgba(0, 0, 0, 0.35)';
        ctx.fillRect(0, laneTop, width, laneHeight);
        ctx.strokeStyle = 'rgba(255,255,255,0.08)';
        ctx.lineWidth = 1;
        ctx.strokeRect(0, laneTop, width, laneHeight);

        const plotOne = (points, color) => {
            if (!points || !points.length) return;
            ctx.strokeStyle = color;
            ctx.lineWidth = 2;
            ctx.shadowColor = color;
            ctx.shadowBlur = 6;
            ctx.beginPath();
            for (let i = 0; i < points.length; i++) {
                const x = transitionStartX + (i / (points.length - 1)) * spanX;
                const y = laneBottom - MixMaster.Utils.clamp(points[i], 0, 1) * laneHeight;
                if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
            }
            ctx.stroke();
            ctx.shadowBlur = 0;
        };

        const legendItems = [];
        if (curves) {
            // Volume: desenha a curva de SAÍDA (out) — a de entrada é o
            // espelho dela, já visível nas duas waveforms acima/abaixo.
            if (curves.volume?.outPoints) { plotOne(curves.volume.outPoints, '#3b82f6'); legendItems.push(['Volume', '#3b82f6']); }
            if (curves.eq) { plotOne(curves.eq, '#ffd60a'); legendItems.push(['EQ', '#ffd60a']); }
            if (curves.filter) { plotOne(curves.filter, '#ff2d9e'); legendItems.push(['Filtro', '#ff2d9e']); }
            if (curves.effects) { plotOne(curves.effects, '#9ca3af'); legendItems.push(['Efeitos', '#9ca3af']); }
        }
        ctx.restore();

        if (!legendItems.length) {
            ctx.fillStyle = 'rgba(255,255,255,0.3)';
            ctx.font = '9px Inter, sans-serif';
            ctx.textAlign = 'center';
            ctx.fillText('analisando faixas…', width / 2, laneTop + laneHeight / 2 + 3);
            return;
        }

        ctx.save();
        ctx.font = '9px Inter, sans-serif';
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'left';
        let lx = 8;
        const ly = laneTop + 10;
        legendItems.forEach(([label, color]) => {
            ctx.fillStyle = color;
            ctx.fillRect(lx, ly - 3, 8, 3);
            ctx.fillStyle = 'rgba(255,255,255,0.55)';
            ctx.fillText(label, lx + 12, ly);
            lx += 12 + ctx.measureText(label).width + 10;
        });
        ctx.restore();
    }

    _getStackedPlayheadX(deckA, deckB, width, layout) {
        const durA = deckA ? (deckA.playableDuration || deckA.duration || 0) : 0;
        const { totalDuration, transitionStart, aWindowStart } = layout;

        if (deckA?.isPlaying && !deckA.isPaused) {
            const t = deckA.getCurrentTime();
            if (t >= aWindowStart && t <= durA) {
                return ((t - aWindowStart) / totalDuration) * width;
            }
        }

        if (deckB?.isPlaying && !deckB.isPaused) {
            const t = deckB.getCurrentTime();
            const timelineT = transitionStart + t * layout.bpmRatioB;
            if (timelineT >= 0 && timelineT <= totalDuration) {
                return (timelineT / totalDuration) * width;
            }
        }

        if (deckA?.buffer && durA > 0) {
            const t = deckA.getCurrentTime();
            if (t >= aWindowStart) {
                return Math.min(width, ((t - aWindowStart) / totalDuration) * width);
            }
        }

        return null;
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

        const skip = this._speedSkipFrames[this.updateSpeed] ?? 1;
        const drawSlowLayer = this._frameCounter % (skip + 1) === 0;

        // A waveform "detail" (rolagem em tempo real) é a parte mais sensível
        // a qualquer soluço visual, então sempre roda no frame rate nativo do
        // navegador. O overview (barra de progresso, hot cues, loop) e o
        // editor de transição mudam bem mais devagar e continuam seguindo a
        // cadência de "Velocidade da Waveform" — isso libera CPU/GPU exatamente
        // onde o olho não percebe diferença, mantendo a rolagem fluida sem
        // pesar mais no total.
        ['A', 'B'].forEach(deckId => {
            this._updateDetail(deckId);
            if (drawSlowLayer) this._updateOverview(deckId);
        });

        if (drawSlowLayer && this.transitionEditorVisible) {
            this.renderStackedWaveforms(this.decks.A, this.decks.B, this.transitionBars);
        }
        this._frameCounter++;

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
        
        ['A', 'B'].forEach((deckId, idx) => {
            const overviewCanvas = this.overviewCanvases[deckId];
            if (overviewCanvas) {
                const rect = overviewCanvas.getBoundingClientRect();
                if (rect.width > 0 && rect.height > 0) {
                    overviewCanvas.width = rect.width * dpr;
                    overviewCanvas.height = rect.height * dpr;
                }
            }

            const detailCanvas = this.detailCanvases[deckId];
            if (detailCanvas) {
                const rect = detailCanvas.getBoundingClientRect();
                if (rect.width > 0 && rect.height > 0) {
                    detailCanvas.width = rect.width * dpr;
                    detailCanvas.height = rect.height * dpr;
                    // Passa a desenhar em coordenadas CSS — o navegador escala
                    // pro pixel físico automaticamente, mantendo nitidez e
                    // cortando o custo do loop de amostras em telas retina/4K.
                    const dctx = detailCanvas.getContext('2d');
                    dctx.setTransform(dpr, 0, 0, dpr, 0, 0);
                    this._detailCssSize[deckId] = { w: rect.width, h: rect.height };
                    this._detailGradients[deckId] = null;
                    this._detailEdgeFade[deckId] = null;
                }
            }
            
            // Re-renderiza o overview estático pra nova proporção. Esse
            // recálculo percorre todos os picos da faixa — caro o bastante
            // pra, se os dois decks rodarem de uma vez só (ex: logo depois
            // de abrir as janelas separadas, quando ambos os overviews
            // precisam se readaptar), travar um frame inteiro visivelmente.
            // Roda o deck A imediatamente e adia o B pro próximo frame, pra
            // dividir o custo em dois quadros menores em vez de um só maior.
            if (this.decks[deckId] && this.decks[deckId].waveformData) {
                if (idx === 0) {
                    this.renderOverview(deckId);
                } else {
                    requestAnimationFrame(() => this.renderOverview(deckId));
                }
            }
        });

        if (this.transitionEditorVisible) {
            this._resizeStackedCanvas();
            this.renderStackedWaveforms(this.decks.A, this.decks.B, this.transitionBars);
        }
    }
};
