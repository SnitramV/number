// ============================================================
// MixMaster DJ — AI DJ Assistant (ai-assistant.js)
// Assistente inteligente que analisa e sugere ações durante a mixagem
// ============================================================
window.MixMaster = window.MixMaster || {};

MixMaster.DJAssistant = class DJAssistant {
    constructor(app) {
        this.app = app;
        this.currentMessage = '';
        this.indicators = [];
        this.lastUpdateTime = 0;
        this.updateInterval = 1000; // Atualizar a cada 1 segundo
        this.tipIndex = 0;
        this.messageQueue = [];
        this.isEnabled = true;
        this.level = 'normal'; // 'verbose', 'normal', 'minimal', 'off'

        // Dicas de DJ para iniciantes
        this.djTips = [
            'Dica: Use o SYNC para alinhar automaticamente o BPM dos dois decks.',
            'Dica: O crossfader controla qual deck o público ouve. Centro = ambos.',
            'Dica: Antes de uma transição, reduza o grave (LOW) do track que está entrando.',
            'Dica: Hot Cues marcam pontos na música. Use para pular para o drop ou refrão.',
            'Dica: O filtro passa-baixa é ótimo para criar tensão antes de um drop.',
            'Dica: Tente fazer transições de 16 ou 32 beats para um mix suave.',
            'Dica: A tonalidade (KEY) indica se duas músicas soam bem juntas harmonicamente.',
            'Dica: Use loops de 4 ou 8 beats para estender uma seção enquanto prepara o mix.',
            'Dica: O Echo é um efeito clássico para transições. Ative antes de parar o deck.',
            'Dica: Mantenha os VU meters na zona verde/amarela. Vermelho = distorção.',
            'Dica: Pré-escute a próxima música antes de soltar para o público.',
            'Dica: Músicas com BPM similar (±3%) são mais fáceis de mixar.',
            'Dica: No Camelot, keys com mesmo número ou ±1 são harmonicamente compatíveis.',
            'Dica: O EQ permite encaixar duas músicas removendo frequências conflitantes.',
            'Dica: Pratique a técnica de EQ swap: troque graves entre os decks durante a transição.',
            'Dica: Use Beat Jump para navegar rapidamente pelos pontos da música.',
            'Dica: A quantização (Quantize) ajuda a manter tudo sincronizado no beat.',
            'Dica: Comece suas transições durante breakdowns ou seções mais calmas.',
            'Dica: Atalhos de teclado aceleram muito o workflow. Pressione ? para ver todos.',
            'Dica: Escute a estrutura da música: Intro, Build, Drop, Break, Drop, Outro.',
        ];
    }

    // ============================================================
    // ATUALIZAÇÃO PRINCIPAL (chamada a cada frame pelo UI)
    // ============================================================
    update() {
        if (!this.isEnabled || this.level === 'off') return;

        const now = Date.now();
        if (now - this.lastUpdateTime < this.updateInterval) return;
        this.lastUpdateTime = now;

        this.indicators = [];
        const messages = [];

        const deckA = this.app.deckA;
        const deckB = this.app.deckB;

        // ---- Verificar se há músicas carregadas ----
        if (!deckA.buffer && !deckB.buffer) {
            this._setMessage('Carregue músicas nos decks para começar. Arraste arquivos ou clique em CARREGAR.');
            this._setIndicators([]);
            return;
        }

        // ---- Análise de BPM ----
        if (deckA.bpm && deckB.bpm) {
            const bpmDiff = Math.abs(deckA.getEffectiveBPM() - deckB.getEffectiveBPM());
            const bpmPercent = (bpmDiff / Math.max(deckA.getEffectiveBPM(), deckB.getEffectiveBPM())) * 100;

            if (bpmPercent > 5) {
                this.indicators.push({ text: 'BPM desalinhado', color: '#ff2d55', icon: 'warning' });
                messages.push(`BPM desalinhado! Diferença de ${bpmDiff.toFixed(1)} BPM (${bpmPercent.toFixed(1)}%). Use SYNC para alinhar.`);
            } else if (bpmPercent > 2) {
                this.indicators.push({ text: 'BPM quase OK', color: '#ff8c00', icon: 'warning' });
                messages.push(`BPM quase alinhado (${bpmDiff.toFixed(1)} BPM de diferença). Ajuste fino no pitch.`);
            } else if (bpmPercent <= 2 && bpmPercent > 0.1) {
                this.indicators.push({ text: 'BPM OK', color: '#00ff88', icon: 'target' });
            } else {
                this.indicators.push({ text: 'BPM perfeito', color: '#00ff88', icon: 'target' });
            }
        }

        // ---- Análise de Tonalidade ----
        if (deckA.key && deckB.key && deckA.key !== '--' && deckB.key !== '--') {
            const compatible = MixMaster.Utils.areKeysCompatible(deckA.key, deckB.key);
            if (compatible) {
                this.indicators.push({ text: `Keys compatíveis (${deckA.key}/${deckB.key})`, color: '#00ff88', icon: 'music' });
            } else {
                this.indicators.push({ text: `Keys incompatíveis (${deckA.key}/${deckB.key})`, color: '#ff8c00', icon: 'warning' });
                if (this.level === 'verbose') {
                    messages.push(`As tonalidades ${deckA.key} e ${deckB.key} não são ideais juntas. Considere usar EQ para suavizar.`);
                }
            }
        }

        // ---- Análise de Volume / Clipping ----
        if (deckA.isPlaying) {
            const levelA = deckA.getLevel();
            if (levelA.isClipping) {
                this.indicators.push({ text: 'Deck A: CLIP!', color: '#ff2d55', icon: 'warning' });
                messages.push('Reduza o volume do Deck A — está distorcendo!');
            }
        }
        if (deckB.isPlaying) {
            const levelB = deckB.getLevel();
            if (levelB.isClipping) {
                this.indicators.push({ text: 'Deck B: CLIP!', color: '#ff2d55', icon: 'warning' });
                messages.push('Reduza o volume do Deck B — está distorcendo!');
            }
        }

        // ---- Sugestão de Transição ----
        if (deckA.isPlaying && deckA.buffer) {
            const remainA = deckA.duration - deckA.getCurrentTime();
            if (remainA < 60 && remainA > 30 && !deckB.isPlaying) {
                messages.push('Deck A está terminando em menos de 1 minuto. Prepare a próxima música no Deck B!');
                this.indicators.push({ text: 'Preparar Deck B', color: '#ffd60a', icon: 'lightbulb' });
            } else if (remainA < 30 && remainA > 10) {
                if (deckB.buffer && !deckB.isPlaying) {
                    messages.push('Menos de 30 segundos! Inicie o Deck B agora e comece a transição!');
                    this.indicators.push({ text: 'Inicie transição AGORA', color: '#ff8c00', icon: 'warning' });
                }
            } else if (remainA < 10 && remainA > 0) {
                messages.push('URGENTE: Deck A acaba em segundos! Transicione imediatamente!');
                this.indicators.push({ text: 'URGENTE!', color: '#ff2d55', icon: 'warning' });
            }
        }

        if (deckB.isPlaying && deckB.buffer) {
            const remainB = deckB.duration - deckB.getCurrentTime();
            if (remainB < 60 && remainB > 30 && !deckA.isPlaying) {
                messages.push('Deck B está terminando. Prepare a próxima música no Deck A!');
            } else if (remainB < 30 && remainB > 10 && deckA.buffer && !deckA.isPlaying) {
                messages.push('Inicie o Deck A para a transição!');
            }
        }

        // ---- Análise de EQ durante transição ----
        if (deckA.isPlaying && deckB.isPlaying) {
            const eqA = this.app.mixer.eqValues.A;
            const eqB = this.app.mixer.eqValues.B;

            // Se ambos tocando com graves altos, sugerir cortar um
            if (eqA.lo > -6 && eqB.lo > -6) {
                messages.push('Ambos os decks com graves altos! Reduza o LOW de um deles para evitar conflito.');
                this.indicators.push({ text: 'Reduza graves', color: '#ff8c00', icon: 'sliders' });
            }

            // Verificar crossfader durante transição
            const cf = this.app.mixer.crossfaderPosition;
            if (cf > 20 && cf < 80) {
                this.indicators.push({ text: 'Em transição', color: '#00d4ff', icon: 'refresh' });
            }
        }

        // ---- Dica rotativa ----
        if (messages.length === 0 && this.level !== 'minimal') {
            // Se não há mensagens de análise, mostrar dica de DJ
            const tip = this.djTips[this.tipIndex % this.djTips.length];
            messages.push(tip);
            // Rotacionar dica a cada 10 segundos
            if (now % 10000 < this.updateInterval) {
                this.tipIndex++;
            }
        }

        // ---- Aplicar mensagem e indicadores ----
        if (messages.length > 0) {
            // Priorizar mensagens de alerta
            const priorityMsg = messages.find(m =>
                /URGENTE|distorcendo|Menos de 30 segundos/i.test(m)
            );
            this._setMessage(priorityMsg || messages[0]);
        }
        this._setIndicators(this.indicators);
    }

    // ============================================================
    // ATUALIZAR SUGESTÕES DE MÚSICA
    // ============================================================
    updateSuggestions() {
        if (!this.app.library) return;

        // Determinar deck ativo
        const activeDeck = this.app.deckA.isPlaying ? this.app.deckA :
                          this.app.deckB.isPlaying ? this.app.deckB :
                          this.app.deckA.buffer ? this.app.deckA :
                          this.app.deckB.buffer ? this.app.deckB : null;

        if (activeDeck) {
            this.app.library.renderSuggestions(activeDeck);
        }
    }

    // ============================================================
    // AVALIAR MIXAGEM
    // ============================================================
    evaluateMix() {
        const scores = {
            bpmSync: 0,
            keyMatch: 0,
            volumeBalance: 0,
            eqManagement: 0,
            transitionSmooth: 0,
            total: 0
        };

        const deckA = this.app.deckA;
        const deckB = this.app.deckB;

        if (!deckA.bpm || !deckB.bpm) return scores;

        // BPM Sync (0-30 pontos)
        const bpmDiff = Math.abs(deckA.getEffectiveBPM() - deckB.getEffectiveBPM());
        if (bpmDiff < 0.5) scores.bpmSync = 30;
        else if (bpmDiff < 1) scores.bpmSync = 25;
        else if (bpmDiff < 2) scores.bpmSync = 15;
        else if (bpmDiff < 5) scores.bpmSync = 5;

        // Key Match (0-20 pontos)
        if (deckA.key && deckB.key && deckA.key !== '--' && deckB.key !== '--') {
            if (MixMaster.Utils.areKeysCompatible(deckA.key, deckB.key)) {
                scores.keyMatch = 20;
            } else {
                scores.keyMatch = 5;
            }
        }

        // Volume Balance (0-20 pontos)
        const levelA = deckA.getLevel();
        const levelB = deckB.getLevel();
        if (!levelA.isClipping && !levelB.isClipping) {
            scores.volumeBalance = 15;
            if (Math.abs(levelA.rms - levelB.rms) < 0.15) scores.volumeBalance = 20;
        } else {
            scores.volumeBalance = 0;
        }

        // EQ Management (0-15 pontos)
        const eqA = this.app.mixer.eqValues.A;
        const eqB = this.app.mixer.eqValues.B;
        if (eqA.lo < -6 || eqB.lo < -6) {
            scores.eqManagement = 15; // Bom! Está gerenciando os graves
        } else if (eqA.lo < 0 || eqB.lo < 0) {
            scores.eqManagement = 8;
        } else {
            scores.eqManagement = 3;
        }

        // Transition Smoothness (0-15 pontos)
        const cf = this.app.mixer.crossfaderPosition;
        if (cf > 15 && cf < 85) {
            scores.transitionSmooth = 15; // Está no meio de uma transição
        } else {
            scores.transitionSmooth = 8;
        }

        scores.total = scores.bpmSync + scores.keyMatch + scores.volumeBalance +
                       scores.eqManagement + scores.transitionSmooth;

        return scores;
    }

    // ============================================================
    // UI UPDATES
    // ============================================================
    _setMessage(msg) {
        if (msg === this.currentMessage) return;
        this.currentMessage = msg;

        const msgEl = document.getElementById('ai-message');
        if (msgEl) {
            msgEl.classList.add('fade-out');
            setTimeout(() => {
                msgEl.textContent = msg;
                msgEl.classList.remove('fade-out');
                msgEl.classList.add('fade-in');
                setTimeout(() => msgEl.classList.remove('fade-in'), 300);
            }, 150);
        }
    }

    _formatIndicatorIcon(icon) {
        if (!icon || typeof icon !== 'string') return '';
        if (/^[a-z0-9-]+$/i.test(icon)) {
            return MixMaster.Utils.iconHtml(icon, 'icon icon-xs');
        }
        return '';
    }

    _setIndicators(indicators) {
        const container = document.getElementById('ai-indicators');
        if (!container) return;

        const visible = indicators.slice(0, 4);
        container.innerHTML = visible.map(ind =>
            `<span class="ai-indicator" style="color:${ind.color}; border-color:${ind.color}40; background:${ind.color}15">
                ${this._formatIndicatorIcon(ind.icon)}${ind.text}
            </span>`
        ).join('');
    }

    setLevel(level) {
        this.level = level;
        this.isEnabled = level !== 'off';
    }

    getRecommendedTransition(outgoing, incoming) {
        if (!outgoing?.bpm || !incoming?.bpm) return null;
        const bpmDiff = Math.abs(outgoing.bpm - incoming.bpm);
        const bpmRatio = outgoing.bpm / incoming.bpm;
        if (bpmDiff > outgoing.bpm * 0.15 && Math.abs(bpmRatio - 2) > 0.1 && Math.abs(bpmRatio - 0.5) > 0.1) {
            return 'filter';
        }
        if (MixMaster.Utils.areKeysCompatible(outgoing.key, incoming.key)) {
            return 'beatmatch';
        }
        if ((outgoing.energy || 0) > 0.7 && (incoming.energy || 0) > 0.7) {
            return 'bass';
        }
        if ((incoming.energy || 0) > (outgoing.energy || 0) + 0.2) {
            return 'energy';
        }
        return 'crossfade';
    }

    getTransitionTiming(outgoing, incoming, remaining, crossfadeDuration) {
        if (!outgoing?.bpm || remaining > crossfadeDuration + 0.5) {
            return { transitionAt: crossfadeDuration };
        }

        const beatDur = 60 / outgoing.bpm;
        const phase = outgoing.getCurrentTime() % beatDur;
        const onBeat = phase < 0.12 || phase > beatDur - 0.12;

        if (onBeat) {
            return { transitionAt: crossfadeDuration };
        }

        return { transitionAt: Math.max(1, crossfadeDuration - beatDur * 0.5) };
    }
};
