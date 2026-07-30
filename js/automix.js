// ============================================================
// MixMaster DJ - Automix & Transitions (automix.js)
// Sistema de transições e controle da fila de reprodução (Queue)
// ============================================================
window.MixMaster = window.MixMaster || {};

MixMaster.AutomixEngine = class AutomixEngine extends MixMaster.EventEmitter {
    constructor(app) {
        super();
        this.app = app;
        // Configurações de transição
        this.enabled = false;
        this.crossfadeDuration = 8;       // Em segundos (1-12)
        this.transitionMode = 'smart';    // smart, crossfade, beatmatch, filter, echo, bass, energy, cut, reverb
        this.repeatMode = 'off';          // off, all, one
        this.shuffle = false;

        // Fila de reprodução
        this.queue = [];
        this.queueIndex = -1;
        this.activeDeck = 'A';            // Deck tocando ao vivo
        this.incomingDeck = 'B';          // Deck preparando para entrar
        this.isTransitioning = false;
        this.transitionTimer = null;
        this._monitorInterval = null;
    }

    init() {
        this._bindUI();
        this._startMonitor();
    }

    // ============================================================
    // INTEGRAÇÃO COM A INTERFACE E BOTÕES DA FILA
    // ============================================================

    _bindUI() {
        const toggle = document.getElementById('automix-toggle');
        const crossfadeSlider = document.getElementById('crossfade-duration');
        const modeSelect = document.getElementById('transition-mode');
        const repeatBtn = document.getElementById('btn-repeat-mode');
        const shuffleBtn = document.getElementById('btn-shuffle');
        const btnPlayAll = document.getElementById('btn-play-playlist');

        if (toggle) {
            toggle.addEventListener('change', () => {
                this.enabled = toggle.checked;
                this._updateStatusUI();
                MixMaster.Utils.showNotification(
                    this.enabled ? 'Automix ativado' : 'Automix desativado', 'info'
                );
            });
        }

        if (crossfadeSlider) {
            crossfadeSlider.addEventListener('input', () => {
                this.crossfadeDuration = parseInt(crossfadeSlider.value);
                const label = document.getElementById('crossfade-duration-label');
                if (label) label.textContent = `${this.crossfadeDuration}s`;
            });
        }

        if (modeSelect) {
            modeSelect.addEventListener('change', () => {
                this.transitionMode = modeSelect.value;
                this._updateStatusUI();
            });
        }

        if (repeatBtn) {
            repeatBtn.addEventListener('click', () => {
                const modes = ['off', 'all', 'one'];
                const titles = { off: 'Repetir desligado', all: 'Repetir tudo', one: 'Repetir uma faixa' };
                const idx = modes.indexOf(this.repeatMode);
                this.repeatMode = modes[(idx + 1) % modes.length];
                repeatBtn.title = titles[this.repeatMode];
                repeatBtn.classList.toggle('active', this.repeatMode !== 'off');
                repeatBtn.dataset.mode = this.repeatMode;
            });
        }

        if (shuffleBtn) {
            shuffleBtn.addEventListener('click', () => {
                this.shuffle = !this.shuffle;
                shuffleBtn.classList.toggle('active', this.shuffle);
                MixMaster.Utils.showNotification(
                    this.shuffle ? 'Ordem aleatória ativada' : 'Ordem normal', 'info'
                );
            });
        }

        if (btnPlayAll) {
            btnPlayAll.addEventListener('click', () => this.playActivePlaylist());
        }

        // Botão de pular para a próxima música (Skip)
        const btnSkip = document.getElementById('btn-skip-track');
        if (btnSkip) {
            btnSkip.addEventListener('click', () => {
                if (this.queue.length === 0) {
                    MixMaster.Utils.showNotification('A fila está vazia!', 'warning');
                    return;
                }
                this.skipToNext();
                MixMaster.Utils.showNotification('Próxima faixa da fila', 'info');
            });
        }

        // Botão de voltar música anterior (Prev) - Funciona se houver no HTML #btn-prev-track
        const btnPrev = document.getElementById('btn-prev-track');
        if (btnPrev) {
            btnPrev.addEventListener('click', () => {
                if (this.queue.length === 0) {
                    MixMaster.Utils.showNotification('A fila está vazia!', 'warning');
                    return;
                }
                this.skipToPrevious();
                MixMaster.Utils.showNotification('Faixa anterior da fila', 'info');
            });
        }

        // Suporte aos menus no Electron
        if (window.electronAPI?.isDesktop) {
            window.electronAPI.onMenuToggleAutomix(() => {
                this.enabled = !this.enabled;
                if (toggle) toggle.checked = this.enabled;
                this._updateStatusUI();
            });
        }
    }

    _updateStatusUI() {
        const statusEl = document.getElementById('automix-status');
        if (!statusEl) return;
        const modeLabels = {
            smart: 'Inteligente',
            crossfade: 'Crossfade',
            beatmatch: 'Beat Match',
            filter: 'Filter Sweep',
            echo: 'Echo Out',
            bass: 'Bass Swap',
            energy: 'Energy Build',
            cut: 'Hard Cut',
            reverb: 'Reverb Wash'
        };
        statusEl.textContent = this.enabled
            ? `${modeLabels[this.transitionMode] || this.transitionMode} — ${this.crossfadeDuration}s`
            : 'Desligado';
        statusEl.classList.toggle('active', this.enabled);
    }

    // ============================================================
    // GESTÃO DA FILA DE REPRODUÇÃO (QUEUE)
    // ============================================================

    setQueueFromPlaylist(tracks, startIndex = 0) {
        this.queue = this.shuffle ? this._shuffleArray([...tracks]) : [...tracks];
        this.queueIndex = startIndex;
        this._renderQueue();
    }

    playActivePlaylist() {
        const pm = this.app.playlists;
        if (!pm) return;
        const tracks = pm.getActiveTracks();
        if (tracks.length === 0) {
            MixMaster.Utils.showNotification('Playlist vazia — adicione músicas primeiro', 'warning');
            return;
        }
        this.setQueueFromPlaylist(tracks, 0);
        this._loadQueueTrackToDeck(0);
        MixMaster.Utils.showNotification(
            `Fila pronta (${tracks.length} faixas) — faixa 1 no Deck ${this.activeDeck}. Pressione ▶ para tocar.`,
            'success'
        );
    }

    async _loadQueueTrackToDeck(index, options = {}) {
        if (index < 0 || index >= this.queue.length) return;
        this.queueIndex = index;
        const track = this.queue[index];
        const library = this.app.library;
        const deckId = options.deckId || this.activeDeck;
        await library._loadTrackToDeck(track, deckId, { autoPlay: false });
        this._highlightQueueTrack(track.id);
        this._renderQueue();
        this.emit('trackLoaded', { track, deck: deckId, index });
    }

    async playQueueTrack(index, options = {}) {
        if (index < 0 || index >= this.queue.length) return;
        this.queueIndex = index;
        const track = this.queue[index];
        const deckId = options.deckId || this.activeDeck;
        const library = this.app.library;
        await library._loadTrackToDeck(track, deckId, { autoPlay: !!options.autoPlay });
        if (options.autoPlay) {
            this.app.mixer.setCrossfader(deckId === 'A' ? 0 : 100);
            const crossfaderEl = document.getElementById('crossfader');
            if (crossfaderEl) crossfaderEl.value = deckId === 'A' ? 0 : 100;
        }
        this._highlightQueueTrack(track.id);
        this._renderQueue();
        this.emit('trackStarted', { track, deck: deckId, index });
    }

    // Pular para a próxima música
    skipToNext() {
        if (this.queue.length === 0 || this.isTransitioning) return;
        const nextIndex = this.queueIndex + 1;
        if (nextIndex >= this.queue.length) {
            if (this.repeatMode === 'all') {
                this.transitionToTrack(0);
            } else {
                MixMaster.Utils.showNotification('Fim da playlist', 'info');
            }
        } else {
            this.transitionToTrack(nextIndex);
        }
    }

    // Voltar para a música anterior
    skipToPrevious() {
        if (this.queue.length === 0 || this.isTransitioning) return;
        const prevIndex = this.queueIndex - 1;
        if (prevIndex >= 0) {
            this.transitionToTrack(prevIndex);
        } else {
            MixMaster.Utils.showNotification('Esta já é a primeira música da fila', 'info');
        }
    }

    // ============================================================
    // MOTOR DE TRANSIÇÕES AUTOMÁTICAS
    // ============================================================

    async transitionToTrack(nextIndex) {
        if (this.isTransitioning || nextIndex < 0 || nextIndex >= this.queue.length) return;
        this.isTransitioning = true;
        const outgoingDeckId = this.activeDeck;
        const incomingDeckId = this.incomingDeck;
        const outgoingDeck = this._getDeck(outgoingDeckId);
        const incomingDeck = this._getDeck(incomingDeckId);
        const nextTrack = this.queue[nextIndex];
        const duration = this.crossfadeDuration;
        const mixer = this.app.mixer;
        const effects = this.app.effects;
        const library = this.app.library;

        await library._loadTrackToDeck(nextTrack, incomingDeckId, { autoPlay: false });
        const nameEl = document.getElementById(`deck-${incomingDeckId.toLowerCase()}-track-name`);
        if (nameEl) nameEl.textContent = nextTrack.name;
        this.app.waveform.renderOverview(incomingDeckId);

        await this._executeTransition({
            mode: this.transitionMode,
            outgoingDeck, incomingDeck,
            outgoingDeckId, incomingDeckId,
            duration, mixer, effects
        });

        incomingDeck.play();
        this.activeDeck = incomingDeckId;
        this.incomingDeck = outgoingDeckId;
        this.queueIndex = nextIndex;
        this.isTransitioning = false;
        this._highlightQueueTrack(nextTrack.id);
        this._renderQueue();
        this.emit('transitionComplete', { track: nextTrack, deck: incomingDeckId });
    }

    async _executeTransition({ mode, outgoingDeck, incomingDeck, outgoingDeckId, incomingDeckId, duration, mixer, effects }) {
        const smartMode = mode === 'smart' ? this._chooseSmartTransition(outgoingDeck, incomingDeck) : mode;
        switch (smartMode) {
            case 'beatmatch':
                await this._transitionBeatMatch(outgoingDeck, incomingDeck, outgoingDeckId, incomingDeckId, duration, mixer);
                break;
            case 'filter':
                await this._transitionFilterSweep(outgoingDeckId, incomingDeckId, duration, mixer);
                break;
            case 'echo':
                await this._transitionEchoOut(outgoingDeckId, incomingDeckId, duration, mixer, effects);
                break;
            case 'bass':
                await this._transitionBassSwap(outgoingDeckId, incomingDeckId, duration, mixer);
                break;
            case 'energy':
                await this._transitionEnergyBuild(outgoingDeckId, incomingDeckId, duration, mixer);
                break;
            case 'cut':
                await this._transitionHardCut(outgoingDeckId, incomingDeckId, mixer);
                break;
            case 'reverb':
                await this._transitionReverbWash(outgoingDeckId, incomingDeckId, duration, mixer, effects);
                break;
            case 'crossfade':
            default:
                await this._transitionCrossfade(outgoingDeckId, incomingDeckId, duration, mixer);
                break;
        }
    }

    _chooseSmartTransition(outgoing, incoming) {
        if (!outgoing.bpm || !incoming.bpm) return 'crossfade';
        const bpmDiff = Math.abs(outgoing.bpm - incoming.bpm);
        const bpmRatio = outgoing.bpm / incoming.bpm;
        if (bpmDiff > outgoing.bpm * 0.15 && Math.abs(bpmRatio - 2) > 0.1 && Math.abs(bpmRatio - 0.5) > 0.1) {
            return 'filter';
        }
        if (MixMaster.Utils.areKeysCompatible(outgoing.key, incoming.key)) {
            return 'beatmatch';
        }
        if (outgoing.energy > 0.7 && incoming.energy > 0.7) {
            return 'bass';
        }
        if (incoming.energy > outgoing.energy + 0.2) {
            return 'energy';
        }
        return 'crossfade';
    }

    _transitionCrossfade(outId, inId, duration, mixer) {
        return new Promise(resolve => {
            mixer.animateCrossfade(outId, inId, duration, () => {
                this._getDeck(outId === 'A' ? 'A' : 'B').pause();
                resolve();
            });
        });
    }

    async _transitionBeatMatch(outDeck, inDeck, outId, inId, duration, mixer) {
        inDeck.syncTo(outDeck);
        const beatDur = 60 / (outDeck.bpm || 120);
        const currentTime = outDeck.getCurrentTime();
        const nextBeat = Math.ceil(currentTime / beatDur) * beatDur;
        const waitMs = Math.max(0, (nextBeat - currentTime) * 1000);
        if (waitMs > 50 && waitMs < beatDur * 1000) {
            await this._sleep(waitMs);
        }
        return this._transitionCrossfade(outId, inId, duration, mixer);
    }

    _transitionFilterSweep(outId, inId, duration, mixer) {
        return new Promise(resolve => {
            mixer.setFilter(outId, -100);
            const filterSteps = 20;
            for (let i = 0; i <= filterSteps; i++) {
                setTimeout(() => {
                    mixer.setFilter(outId, MixMaster.Utils.mapRange(i, 0, filterSteps, 0, -100));
                }, (duration * 1000 / 2) * (i / filterSteps));
            }
            mixer.setVolume(inId, 0);
            mixer.setFilter(inId, 100);
            mixer.animateCrossfade(outId, inId, duration, () => {
                mixer.setFilter(outId, 0);
                mixer.setFilter(inId, 0);
                this._getDeck(outId).pause();
                resolve();
            });
            for (let i = 0; i <= filterSteps; i++) {
                setTimeout(() => {
                    mixer.setFilter(inId, MixMaster.Utils.mapRange(i, 0, filterSteps, 100, 0));
                }, (duration * 1000 / 2) * (i / filterSteps));
            }
        });
    }

    _transitionEchoOut(outId, inId, duration, mixer, effects) {
        return new Promise(resolve => {
            effects.setEffectActive(outId, 'echo', true);
            effects.setEffectMix(outId, 'echo', 80);
            mixer.animateCrossfade(outId, inId, duration, () => {
                setTimeout(() => {
                    effects.setEffectActive(outId, 'echo', false);
                    effects.setEffectMix(outId, 'echo', 50);
                    this._getDeck(outId).pause();
                    resolve();
                }, 500);
            });
        });
    }

    _transitionBassSwap(outId, inId, duration, mixer) {
        return new Promise(resolve => {
            const steps = 30;
            for (let i = 0; i <= steps; i++) {
                setTimeout(() => {
                    const t = i / steps;
                    mixer.setEQ(outId, 'lo', MixMaster.Utils.mapRange(t, 0, 1, 0, -26));
                    mixer.setEQ(inId, 'lo', MixMaster.Utils.mapRange(t, 0, 1, -26, 0));
                }, (duration * 1000) * (i / steps));
            }
            mixer.animateCrossfade(outId, inId, duration, () => {
                mixer.setEQ(outId, 'lo', 0);
                this._getDeck(outId).pause();
                resolve();
            });
        });
    }

    _transitionEnergyBuild(outId, inId, duration, mixer) {
        return new Promise(resolve => {
            const steps = 30;
            for (let i = 0; i <= steps; i++) {
                setTimeout(() => {
                    const t = i / steps;
                    mixer.setEQ(outId, 'hi', MixMaster.Utils.mapRange(t, 0, 1, 0, -12));
                    mixer.setEQ(inId, 'hi', MixMaster.Utils.mapRange(t, 0, 1, -12, 3));
                    mixer.setEQ(inId, 'mid', MixMaster.Utils.mapRange(t, 0, 1, -6, 3));
                }, (duration * 1000) * (i / steps));
            }
            mixer.animateCrossfade(outId, inId, duration, () => {
                mixer.setEQ(outId, 'hi', 0);
                mixer.setEQ(outId, 'mid', 0);
                this._getDeck(outId).pause();
                resolve();
            });
        });
    }

    _transitionHardCut(outId, inId, mixer) {
        return new Promise(resolve => {
            mixer.setCrossfade(inId === 'A' ? 0 : 100);
            this._getDeck(outId).stop();
            resolve();
        });
    }

    _transitionReverbWash(outId, inId, duration, mixer, effects) {
        return new Promise(resolve => {
            effects.setEffectActive(outId, 'reverb', true);
            effects.setEffectMix(outId, 'reverb', 90);
            mixer.animateCrossfade(outId, inId, duration * 1.2, () => {
                setTimeout(() => {
                    effects.setEffectActive(outId, 'reverb', false);
                    effects.setEffectMix(outId, 'reverb', 50);
                    this._getDeck(outId).pause();
                    resolve();
                }, 800);
            });
        });
    }

    // ============================================================
    // MONITOR DE FIM DE MÚSICA
    // ============================================================

    _startMonitor() {
        this._monitorInterval = setInterval(() => {
            if (!this.enabled || this.isTransitioning || this.queue.length === 0) return;
            const deck = this._getDeck(this.activeDeck);
            if (!deck.isPlaying || !deck.duration) return;
            const remaining = deck.duration - deck.getCurrentTime();
            const triggerPoint = this.crossfadeDuration + 2;
            if (remaining <= triggerPoint && remaining > 0) {
                const nextIndex = this.queueIndex + 1;
                if (nextIndex < this.queue.length) {
                    this.transitionToTrack(nextIndex);
                } else if (this.repeatMode === 'all') {
                    this.transitionToTrack(0);
                } else if (this.repeatMode === 'one') {
                    deck.seek(0);
                    deck.play();
                }
            }
        }, 500);
    }

    _renderQueue() {
        const el = document.getElementById('queue-list');
        const countEl = document.getElementById('queue-count');
        if (!el) return;
        if (countEl) {
            countEl.textContent = this.queue.length === 1
                ? '1 faixa'
                : `${this.queue.length} faixas`;
        }
        if (this.queue.length === 0) {
            el.innerHTML = `
                <div class="queue-empty">
                    <p>Nenhuma faixa na fila</p>
                    <p class="queue-empty-hint">Selecione uma playlist e clique em ▶ numa faixa, ou use 'Tocar' acima.</p>
                </div>`;
            return;
        }
        el.innerHTML = this.queue.map((track, i) => `
            <div class="queue-item ${i === this.queueIndex ? 'current' : ''} ${i < this.queueIndex ? 'played' : ''}" data-index="${i}">
                <span class="queue-num">${i + 1}</span>
                <span class="queue-name" title="${String(track.name).replace(/"/g, '&quot;')}">${String(track.name).replace(/</g, '&lt;')}</span>
                <span class="queue-bpm">${track.bpm ? track.bpm.toFixed(0) + ' BPM' : ''}</span>
            </div>
        `).join('');
    }

    _highlightQueueTrack(trackId) {
        document.querySelectorAll('.playlist-track-row').forEach(row => {
            row.classList.toggle('playing', parseInt(row.dataset.trackId) === trackId);
        });
    }

    _getDeck(id) {
        return id === 'A' ? this.app.deckA : this.app.deckB;
    }

    _shuffleArray(arr) {
        for (let i = arr.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [arr[i], arr[j]] = [arr[j], arr[i]];
        }
        return arr;
    }

    _sleep(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    destroy() {
        if (this._monitorInterval) clearInterval(this._monitorInterval);
    }
};