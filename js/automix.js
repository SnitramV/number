// ============================================================
// MixMaster DJ - Automix & Transitions (automix.js)
// Transições estilo Spotify: gapless, automix inteligente, crossfade
// ============================================================
window.MixMaster = window.MixMaster || {};

MixMaster.AutomixEngine = class AutomixEngine extends MixMaster.EventEmitter {
    constructor(app) {
        super();
        this.app = app;
        this.enabled = false;           // Toggle "Automix"
        this.gaplessEnabled = true;     // Toggle "Reprodução sem pausas"
        this.crossfadeDuration = 8;     // Slider "Transição gradual" (0–12 s)
        this.repeatMode = 'off';
        this.shuffle = false;
        this.autoplayEnabled = true;

        this.queue = [];
        this.queueIndex = -1;
        // Ordenação simples da fila (Título/BPM/Duração/Energia) — mesmo
        // campo/botão de direção usados em Biblioteca (library.js#sortByField)
        // e Faixas (playlists.js#setSortMode).
        this.queueSortField = 'none';
        this.queueSortDir = localStorage.getItem('mixmaster_queue_sort_dir') === 'desc' ? 'desc' : 'asc';
        this.activeDeck = 'A';
        this.incomingDeck = 'B';
        this.isTransitioning = false;
        this._monitorInterval = null;
        this._preloadedIndex = -1;
        this._autoplayInjecting = false;
        this._lastUpcomingIndex = -1;
        this._contextMenu = null;
        this._scheduleToken = 0;
        this._schedulePlayTimeout = null;
        this._scheduleCompleteTimeout = null;
        this._automixScheduledForIndex = -1;
        // true só durante a janela em que _scheduleAutomixIfReady já reservou
        // o índice (_automixScheduledForIndex) mas ainda está esperando a
        // análise assíncrona (_buildAutomixPlan: IPC de IA + Spotify) — antes
        // de _schedulePlayTimeout/_scheduleCompleteTimeout existirem. Ver uso
        // em _shouldDeferToScheduledAutomix().
        this._automixScheduling = false;
        this._suppressPlayCancel = false;
        this._internalPlayDecks = new Set();
        this._internalPlayPromises = new Map();
        this._preloadJob = null;
        this._scheduleResolvers = new Set();
        this._auxTransitionTimers = new Set();
        this._transitionWatchdog = null;
        // BUG (regressão do fix da fila vazia não se recuperar sozinha —
        // ver comentário em _shouldAutoAdvance): sem isto, "Limpar fila" só
        // durava até o próximo tick do monitor de 200ms, que via a fila
        // vazia e chamava _syncQueueFromActivePlaylist() de novo — as
        // faixas "voltavam sozinhas" e "Carregar" na sequência não parecia
        // fazer nada (a fila já estava repovoada com a mesma playlist/
        // ordem, então só reordenava em silêncio). Fica `true` só entre um
        // clearQueue() explícito e a próxima vez que a fila for preenchida
        // de propósito (qualquer método que adicione faixa já zera isto).
        this._autoResyncSuspended = false;
    }

    init() {
        this._bindUI();
        this._bindTrackContextMenus();
        this._updateStatusUI();
        this._osd = typeof MixMaster.AutomixOSD === 'function' ? new MixMaster.AutomixOSD() : null;
        const crossfadeSlider = document.getElementById('crossfade-duration');
        if (crossfadeSlider) MixMaster.Utils.updateSpotifyRangeProgress(crossfadeSlider);
        this._startMonitor();
    }

    _bindUI() {
        const gaplessToggle = document.getElementById('gapless-toggle');
        const automixToggle = document.getElementById('automix-toggle');
        const crossfadeSlider = document.getElementById('crossfade-duration');
        const repeatBtn = document.getElementById('btn-repeat-mode');
        const shuffleBtn = document.getElementById('btn-shuffle');
        const btnPlayAll = document.getElementById('btn-play-playlist');

        if (gaplessToggle) {
            gaplessToggle.checked = this.gaplessEnabled;
            gaplessToggle.addEventListener('change', () => {
                this.gaplessEnabled = gaplessToggle.checked;
                this.invalidatePlan();
                this._updateStatusUI();
                MixMaster.Utils.showNotification(
                    this.gaplessEnabled
                        ? 'Reprodução sem pausas ativada'
                        : 'Reprodução sem pausas desativada',
                    'info'
                );
            });
        }

        if (automixToggle) {
            automixToggle.addEventListener('change', () => {
                this.enabled = automixToggle.checked;
                this.invalidatePlan();
                if (this.enabled) {
                    this._detectActiveDeckFromPlayback();
                    const ok = this._syncQueueFromActivePlaylist();
                    if (!ok) {
                        MixMaster.Utils.showNotification(
                            'Automix ativado — selecione uma playlist e carregue na fila',
                            'warning'
                        );
                    }
                }
                this._updateStatusUI();
                MixMaster.Utils.showNotification(
                    this.enabled ? 'Automix ativado' : 'Automix desativado', 'info'
                );
            });
        }

        if (crossfadeSlider) {
            MixMaster.Utils.updateSpotifyRangeProgress(crossfadeSlider);
            crossfadeSlider.addEventListener('input', () => {
                this.crossfadeDuration = parseInt(crossfadeSlider.value, 10);
                this.invalidatePlan();
                MixMaster.Utils.updateSpotifyRangeProgress(crossfadeSlider);
                const label = document.getElementById('crossfade-duration-label');
                if (label) label.textContent = `${this.crossfadeDuration}s`;
                const settingSlider = document.getElementById('setting-crossfade-slider');
                const settingLabel = document.getElementById('setting-crossfade-label');
                if (settingSlider) {
                    settingSlider.value = this.crossfadeDuration;
                    MixMaster.Utils.updateSpotifyRangeProgress(settingSlider);
                }
                if (settingLabel) settingLabel.textContent = `${this.crossfadeDuration}s`;
                this._updateStatusUI();
            });
        }

        if (repeatBtn) {
            repeatBtn.title = { off: 'Repetir desligado', all: 'Repetir tudo', one: 'Repetir uma faixa' }[this.repeatMode];
            repeatBtn.classList.toggle('active', this.repeatMode !== 'off');
            repeatBtn.dataset.mode = this.repeatMode;
            repeatBtn.addEventListener('click', () => {
                const modes = ['off', 'all', 'one'];
                const titles = { off: 'Repetir desligado', all: 'Repetir tudo', one: 'Repetir uma faixa' };
                const idx = modes.indexOf(this.repeatMode);
                this.repeatMode = modes[(idx + 1) % modes.length];
                this.invalidatePlan();
                repeatBtn.title = titles[this.repeatMode];
                repeatBtn.classList.toggle('active', this.repeatMode !== 'off');
                repeatBtn.dataset.mode = this.repeatMode;
                MixMaster.Utils.showNotification(titles[this.repeatMode], 'info');
            });
        }

        if (shuffleBtn) {
            shuffleBtn.addEventListener('click', () => {
                this.shuffle = !this.shuffle;
                shuffleBtn.classList.toggle('active', this.shuffle);
                // BUG: ligar "Aleatório" só entrava em vigor da próxima vez que a
                // fila fosse montada do zero a partir da playlist — a fila que já
                // estava tocando ficava intocada, então clicar no botão parecia
                // não fazer nada. Embaralha agora mesmo as faixas que ainda não
                // tocaram, preservando a que está tocando e o histórico já
                // passado (ver _reshuffleUpcoming).
                if (this.shuffle) this._reshuffleUpcoming();
                MixMaster.Utils.showNotification(
                    this.shuffle ? 'Ordem aleatória ativada' : 'Ordem normal', 'info'
                );
            });
        }

        if (btnPlayAll) {
            btnPlayAll.addEventListener('click', () => this.playActivePlaylist());
        }

        const btnClearQueue = document.getElementById('btn-clear-queue');
        if (btnClearQueue) {
            btnClearQueue.addEventListener('click', () => this.clearQueue());
        }

        const queueSortField = document.getElementById('queue-sort-field');
        const queueSortDirBtn = document.getElementById('btn-queue-sort-dir');
        if (queueSortDirBtn) queueSortDirBtn.dataset.dir = this.queueSortDir;
        if (queueSortField) {
            queueSortField.addEventListener('change', () => {
                this.sortQueue(queueSortField.value, this.queueSortDir);
            });
        }
        if (queueSortDirBtn) {
            queueSortDirBtn.addEventListener('click', () => {
                this.queueSortDir = this.queueSortDir === 'desc' ? 'asc' : 'desc';
                queueSortDirBtn.dataset.dir = this.queueSortDir;
                try { localStorage.setItem('mixmaster_queue_sort_dir', this.queueSortDir); } catch (err) { /* localStorage indisponível */ }
                if (this.queueSortField && this.queueSortField !== 'none') {
                    this.sortQueue(this.queueSortField, this.queueSortDir);
                }
            });
        }

        const autoplayToggle = document.getElementById('autoplay-toggle');
        if (autoplayToggle) {
            autoplayToggle.checked = this.autoplayEnabled;
            autoplayToggle.addEventListener('change', () => {
                this.autoplayEnabled = autoplayToggle.checked;
                MixMaster.Utils.showNotification(
                    this.autoplayEnabled
                        ? 'Autoplay ativado — streaming contínuo'
                        : 'Autoplay desativado',
                    'info'
                );
            });
        }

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

        if (window.electronAPI?.isDesktop) {
            window.electronAPI.onMenuToggleAutomix(() => {
                this.enabled = !this.enabled;
                if (automixToggle) automixToggle.checked = this.enabled;
                this._updateStatusUI();
            });
        }
    }

    _updateStatusUI() {
        const statusEl = document.getElementById('automix-status');
        if (!statusEl) return;

        const mixIntelligence = this._isMixIntelligenceEnabled();
        if (this.gaplessEnabled) {
            // Gapless tem prioridade sobre o crossfade fixo (ver _executeTransition/
            // _getTransitionLeadTime) — o rótulo não pode continuar dizendo
            // "Transição Xs" quando esse crossfade não vai rodar de fato.
            statusEl.textContent = mixIntelligence ? 'Mix inteligente (sem pausa)' : 'Reprodução sem pausas';
        } else if (mixIntelligence) {
            statusEl.textContent = this.enabled ? 'Automix' : 'Mix inteligente';
        } else if (this.crossfadeDuration > 0) {
            statusEl.textContent = `Transição ${this.crossfadeDuration}s`;
        } else {
            statusEl.textContent = 'Desligado';
        }
        statusEl.classList.toggle('active', mixIntelligence || this.gaplessEnabled || this.crossfadeDuration > 0);

        // O slider "Transição gradual" perde pra gapless e pro automix/mix
        // manual (ver hierarquia em _executeTransition) — antes ficava
        // sempre mexível mesmo quando não fazia nenhuma diferença, sem
        // avisar o motivo. Mesmo tratamento visual já usado em app.js pro
        // slider de peso da Vibe (.setting-disabled).
        const overridden = mixIntelligence || this.gaplessEnabled;
        const overrideTitle = this.gaplessEnabled
            ? 'Sem efeito: desligue "Reprodução sem pausas" para usar a transição gradual'
            : mixIntelligence
                ? 'Sem efeito: desligue o Automix (ou o "Mix entre faixas" da playlist) para usar a transição gradual'
                : '';

        // Mesmo slider aparece duas vezes na interface (painel de streaming e
        // Configurações, sincronizados — ver syncCrossfadeSetting em app.js);
        // as duas cópias precisam do mesmo indicador de "sem efeito agora".
        const crossfadeSlider = document.getElementById('crossfade-duration');
        if (crossfadeSlider) {
            crossfadeSlider.disabled = overridden;
            crossfadeSlider.title = overrideTitle || 'Duração da sobreposição entre faixas (automix e transição gradual)';
            const wrap = crossfadeSlider.closest('.streaming-slider-section') || crossfadeSlider.parentElement;
            wrap?.classList.toggle('setting-disabled', overridden);
        }

        const settingCrossfadeSlider = document.getElementById('setting-crossfade-slider');
        if (settingCrossfadeSlider) {
            settingCrossfadeSlider.disabled = overridden;
            settingCrossfadeSlider.title = overrideTitle;
            const settingWrap = settingCrossfadeSlider.closest('.setting-item') || settingCrossfadeSlider.parentElement;
            settingWrap?.classList.toggle('setting-disabled', overridden);
        }
    }

    // ============================================================
    // FILA
    // ============================================================

    _getTrackKey(track) {
        if (!track) return '';
        if (track.id != null) return `id:${track.id}`;
        const name = track.fullName || track.name;
        return name ? `name:${name}` : '';
    }

    _deckHasTrack(deck, track) {
        if (!deck?.buffer || !track) return false;
        if (deck.trackId != null && track.id != null) return deck.trackId === track.id;
        if (deck.filePath && track.filePath) return deck.filePath === track.filePath;
        const name = deck.fileName || '';
        return name === track.fullName || name === track.name;
    }

    _findQueueIndexForDeck(deck) {
        if (!deck?.fileName || this.queue.length === 0) return -1;
        if (this._deckHasTrack(deck, this.queue[this.queueIndex])) return this.queueIndex;
        return this.queue.findIndex(track => this._deckHasTrack(deck, track));
    }

    _isTrackInQueue(track, excludeIndex = -1) {
        const key = this._getTrackKey(track);
        if (!key) return false;
        return this.queue.some((t, i) => i !== excludeIndex && this._getTrackKey(t) === key);
    }

    // true se `tracks` tem exatamente o mesmo conjunto de faixas que já está
    // na fila (mesmas chaves, mesma quantidade — só a ORDEM pode diferir).
    // Usado por playActivePlaylist() pra distinguir "reordenei a playlist e
    // cliquei de novo" de "adicionei/troquei faixas de verdade".
    _queueMatchesTrackSet(tracks) {
        if (tracks.length !== this.queue.length) return false;
        const queueKeys = new Set(this.queue.map(t => this._getTrackKey(t)));
        if (queueKeys.size !== this.queue.length) return false; // fila com chave duplicada/vazia — não arrisca
        return tracks.every(t => queueKeys.has(this._getTrackKey(t)));
    }

    // Reaplica `tracks` (nova ordem da playlist) à fila já carregada,
    // preservando qual faixa está tocando agora (só o ÍNDICE dela na fila
    // muda pra bater com a nova posição — o deck que já está tocando não é
    // tocado). Cancela qualquer transição já agendada, já que os índices que
    // ela usava podem não valer mais depois do reorder.
    _resyncQueueOrder(tracks) {
        const currentTrack = this.queue[this.queueIndex] || null;
        const ordered = this.shuffle ? this._shuffleArray([...tracks]) : [...tracks];

        this._cancelScheduledTransition();
        this.queue = ordered;
        this.queueIndex = currentTrack
            ? Math.max(0, this.queue.findIndex(t => this._getTrackKey(t) === this._getTrackKey(currentTrack)))
            : 0;
        this._preloadedIndex = -1;
        this._lastUpcomingIndex = -1;
        this._renderQueue();
        this.emit('queueUpdated', { action: 'reorder' });
    }

    // Embaralha só a parte da fila que ainda não tocou (mantém a faixa atual
    // e tudo que já passou intacto), pra ligar "Aleatório" no meio da
    // reprodução ter efeito imediato — ver chamada em btn-shuffle.
    _reshuffleUpcoming() {
        if (this.queue.length === 0) return;
        const boundary = Math.max(0, this.queueIndex + 1);
        const played = this.queue.slice(0, boundary);
        const upcoming = this._shuffleArray(this.queue.slice(boundary));
        this.queue = [...played, ...upcoming];
        this._preloadedIndex = -1;
        this._lastUpcomingIndex = -1;
        this._cancelScheduledTransition();
        this._renderQueue();
        this.emit('queueUpdated', { action: 'reshuffle' });
    }

    _anyDeckPlaying() {
        return !!(this.app.deckA?.isPlaying || this.app.deckB?.isPlaying);
    }

    _getFreeDeckId({ forActive = false } = {}) {
        const a = this.app.deckA;
        const b = this.app.deckB;
        const isEmpty = (d) => !d?.buffer;
        const isIdle = (d) => !d?.isPlaying;

        if (forActive) {
            if (isEmpty(a) && isEmpty(b)) return this.activeDeck;
            if (isEmpty(a)) return 'A';
            if (isEmpty(b)) return 'B';
            if (this.activeDeck === 'A' && isIdle(b)) return 'B';
            if (this.activeDeck === 'B' && isIdle(a)) return 'A';
            if (isIdle(a) && !isIdle(b)) return 'A';
            if (isIdle(b) && !isIdle(a)) return 'B';
            return this.incomingDeck;
        }

        const incoming = this._getDeck(this.incomingDeck);
        if (isEmpty(incoming) || isIdle(incoming)) return this.incomingDeck;
        const other = this.incomingDeck === 'A' ? 'B' : 'A';
        const otherDeck = this._getDeck(other);
        if (isEmpty(otherDeck) || isIdle(otherDeck)) return other;
        return this.incomingDeck;
    }

    _syncQueueIndexFromDecks() {
        if (this.queue.length === 0) return;

        const a = this.app.deckA;
        const b = this.app.deckB;
        const playingDeck = a?.isPlaying ? a : (b?.isPlaying ? b : null);
        if (playingDeck) {
            const idx = this._findQueueIndexForDeck(playingDeck);
            if (idx >= 0) {
                this.queueIndex = idx;
                return;
            }
        }

        const active = this._getDeck(this.activeDeck);
        if (active?.buffer) {
            const idx = this._findQueueIndexForDeck(active);
            if (idx >= 0) this.queueIndex = idx;
        }
    }

    _shouldDeferToScheduledAutomix() {
        // BUG: entre o momento em que _scheduleAutomixIfReady reserva
        // _automixScheduledForIndex e o momento em que _runAutomixTransition
        // termina de aguardar _buildAutomixPlan (análise de IA/Spotify via
        // IPC, pode levar segundos), NENHUM _schedulePlayTimeout ou
        // _scheduleCompleteTimeout existe ainda — eles só são criados depois
        // do await. Se a faixa de saída terminar de tocar sozinha (buffer
        // acaba) bem nessa janela, a checagem antiga (baseada só nos
        // timeouts) dizia "não há nada agendado" e o _onDeckEnded disparava
        // uma SEGUNDA transição em paralelo (via transitionToTrack) — com
        // isTransitioning ainda false nesse instante, pois quem controla essa
        // flag é a própria transitionToTrack. As duas transições mexendo nos
        // mesmos decks ao mesmo tempo é o que fazia o deck preparado (que
        // tinha a próxima faixa correta) acabar não assumindo e a faixa atual
        // parecendo "repetir" em vez de avançar. _automixScheduling cobre
        // exatamente essa janela.
        //
        // BUG 2 (achado depois): esta função só checava `this.enabled`
        // (toggle "Automix"/IA). Só que _scheduleAutomixIfReady() também
        // agenda quando existe uma transição MANUAL salva pro par atual,
        // mesmo com Automix desligado (ver hasManualForNext no monitor e em
        // _executeTransition). Com Automix desligado, esta função sempre
        // devolvia false mesmo já havendo uma transição manual agendada e em
        // andamento — então _onDeckEnded e o monitor de 200ms achavam que
        // "nada foi agendado", cancelavam a transição manual (já rodando com
        // precisão de sample) e disparavam outra por cima. É isso que causava
        // corte/timing errado mesmo com Automix desligado, mix manual
        // configurado, e reprodução-sem-pausa/repetir ligados.
        //
        // BUG 3 (achado depois): idem para o gapless puro — desde que
        // _runGaplessTransition passou a ter agendamento próprio (ver
        // _scheduleAutomixIfReady), esta checagem também precisa reconhecer
        // esse caso, senão _onDeckEnded cancela um corte gapless já agendado
        // com precisão de sample e dispara outro por cima, exatamente o
        // mesmo bug de antes só que no modo "sem pausa".
        const hasManualScheduled = !!this._getManualTransitionOverride();
        return (this._isMixIntelligenceEnabled() || hasManualScheduled || this.gaplessEnabled)
            && this._automixScheduledForIndex >= 0
            && !this.isTransitioning
            && (this._automixScheduling || !!(this._schedulePlayTimeout || this._scheduleCompleteTimeout));
    }

    _playDeckWithoutCancel(deck, playOptions) {
        if (this._internalPlayPromises.has(deck)) return this._internalPlayPromises.get(deck);
        this._internalPlayDecks.add(deck);
        try {
            const promise = Promise.resolve(deck.play(playOptions)).then(started => {
                if (started === false) this._cancelScheduledTransition({ silent: true });
                return started;
            }).catch(error => {
                this._cancelScheduledTransition({ silent: true });
                MixMaster.Logger?.error('automix', 'Não foi possível iniciar o deck de entrada', error, true);
            }).finally(() => { this._internalPlayDecks.delete(deck); this._internalPlayPromises.delete(deck); });
            this._internalPlayPromises.set(deck, promise);
            return promise;
        } catch (error) {
            this._internalPlayDecks.delete(deck);
            this._cancelScheduledTransition({ silent: true });
            throw error;
        }
    }

    _getAdvanceTargetIndex() {
        const nextIndex = this._getNextQueueIndex();
        if (nextIndex >= 0) return nextIndex;
        if (this.repeatMode === 'all' && this.queue.length > 0) return 0;
        return -1;
    }

    _findDeckWithQueueTrack(index) {
        if (index < 0 || index >= this.queue.length) return null;
        const track = this.queue[index];
        for (const id of ['A', 'B']) {
            if (this._deckHasTrack(this._getDeck(id), track)) return id;
        }
        return null;
    }

    _findPlayingDeckWithTrack(track) {
        if (!track) return null;
        for (const id of ['A', 'B']) {
            const deck = this._getDeck(id);
            if (deck?.isPlaying && this._deckHasTrack(deck, track)) return id;
        }
        return null;
    }

    _tryRecoverPartialTransition() {
        if (this.isTransitioning || this.queue.length === 0) return false;
        if (this._shouldDeferToScheduledAutomix()) return false;

        const targetIndex = this._getAdvanceTargetIndex();
        if (targetIndex < 0) return false;

        const nextTrack = this.queue[targetIndex];
        const incomingId = this._findPlayingDeckWithTrack(nextTrack);
        if (!incomingId) return false;

        const outgoingId = this._findDeckWithQueueTrack(this.queueIndex);
        if (!outgoingId || outgoingId === incomingId) return false;

        const outgoing = this._getDeck(outgoingId);
        const outgoingAtEnd = outgoing?.buffer
            && !outgoing.isPlaying
            && outgoing.pauseOffset >= Math.max(0, (outgoing.playableDuration || 0) - 0.2);
        if (!outgoingAtEnd) return false;

        this._cancelScheduledTransition({ silent: true });
        this.isTransitioning = true;
        try {
            this._finalizeTransitionState(targetIndex, outgoingId, incomingId);
        } finally {
            this.isTransitioning = false;
        }
        return true;
    }

    _hasDuplicateInFuture(track, fromIndex = null) {
        const start = fromIndex != null ? fromIndex : Math.max(0, this.queueIndex + 1);
        const key = this._getTrackKey(track);
        if (!key) return false;
        for (let i = start; i < this.queue.length; i++) {
            if (this._getTrackKey(this.queue[i]) === key) return true;
        }
        return false;
    }

    _resolvePlayableTrack(track) {
        if (!track || !MixMaster.UI.isTrackPlayable(track)) return null;
        return track.audioBuffer
            ? track
            : this.app.library?.tracks.find(t => t.id === track._spotifyEntry?.localTrackId) || null;
    }

    addToQueue(track, options = {}) {
        const playable = this._resolvePlayableTrack(track);
        if (!playable) {
            MixMaster.Utils.showNotification('Faixa indisponível para a fila', 'warning');
            return false;
        }

        const { force = false, position = null, silent = false } = options;
        const insertAt = position != null
            ? Math.max(0, Math.min(position, this.queue.length))
            : this.queue.length;

        if (!force && this._hasDuplicateInFuture(playable, insertAt)) {
            if (silent) return false;
            const name = playable.name || playable.fullName || 'Esta faixa';
            if (!confirm(`"${name}" já está nas próximas posições da fila. Adicionar mesmo assim?`)) {
                MixMaster.Utils.showNotification('Faixa não adicionada — já está na fila', 'info');
                return false;
            }
        }

        this.queue.splice(insertAt, 0, playable);
        if (insertAt <= this.queueIndex) {
            this.queueIndex++;
        }
        this._autoResyncSuspended = false;
        this._preloadedIndex = -1;
        this._lastUpcomingIndex = -1;
        this._renderQueue();
        this.emit('queueUpdated', { action: 'add', track: playable, index: insertAt });
        return true;
    }

    playNext(track, options = {}) {
        const playable = this._resolvePlayableTrack(track);
        if (!playable) {
            MixMaster.Utils.showNotification('Faixa indisponível para a fila', 'warning');
            return false;
        }

        const { force = false } = options;
        const insertAt = this.queueIndex < 0 ? 0 : this.queueIndex + 1;

        if (!force && this._hasDuplicateInFuture(playable, insertAt)) {
            const name = playable.name || playable.fullName || 'Esta faixa';
            if (!confirm(`"${name}" já está programada a seguir. Inserir mesmo assim?`)) {
                MixMaster.Utils.showNotification('Faixa não adicionada — já está na fila', 'info');
                return false;
            }
        }

        this.queue.splice(insertAt, 0, playable);
        if (insertAt <= this.queueIndex) {
            this.queueIndex++;
        }
        this._autoResyncSuspended = false;
        this._preloadedIndex = -1;
        this._lastUpcomingIndex = -1;
        this._renderQueue();
        this.emit('queueUpdated', { action: 'playNext', track: playable, index: insertAt });
        MixMaster.Utils.showNotification(
            `"${playable.name}" será a próxima faixa`,
            'success',
            2500
        );
        return true;
    }

    clearQueue() {
        this.queue = [];
        this.queueIndex = -1;
        this._preloadedIndex = -1;
        this._lastUpcomingIndex = -1;
        // Fila vazia por uma ação EXPLÍCITA do usuário — o monitor de 200ms
        // (_startMonitor) não pode reencher sozinho a partir da playlist
        // ativa enquanto isto estiver marcado, senão "Limpar fila" nunca
        // fica limpa de verdade. Some assim que a fila for preenchida de
        // propósito de novo (addToQueue/playNext/setQueueFromPlaylist/
        // loadPlaylistToQueue/appendTracksToQueue/_resyncQueueOrder).
        this._autoResyncSuspended = true;
        this._renderQueue();
        this.emit('queueCleared');
        MixMaster.Utils.showNotification('Fila limpa', 'info');
    }

    setQueueFromPlaylist(tracks, startIndex = 0) {
        this.queue = this.shuffle ? this._shuffleArray([...tracks]) : [...tracks];
        this.queueIndex = startIndex;
        this._autoResyncSuspended = false;
        this._preloadedIndex = -1;
        this._lastUpcomingIndex = -1;
        this._cancelScheduledTransition();
        this._renderQueue();
    }

    appendTracksToQueue(tracks, options = {}) {
        const playable = this._resolvePlayableTracks(tracks);
        let added = 0;
        for (const track of playable) {
            if (this._isTrackInQueue(track)) continue;
            this.queue.push(track);
            added++;
        }
        if (added > 0) {
            this._autoResyncSuspended = false;
            this._preloadedIndex = -1;
            this._lastUpcomingIndex = -1;
            this._renderQueue();
            this.emit('queueUpdated', { action: 'append', added });
        }
        return added;
    }

    loadPlaylistToQueue(tracks, startIndex = 0, options = {}) {
        const playable = this._resolvePlayableTracks(tracks);
        if (!playable.length) return { added: 0, startIndex: -1 };

        const { append = false, autoPlay = false } = options;

        if (append && this.queue.length > 0) {
            const added = this.appendTracksToQueue(playable);
            const idxInNew = Math.max(0, Math.min(startIndex, playable.length - 1));
            const targetTrack = playable[idxInNew];
            const queueIdx = this.queue.findIndex(
                t => this._getTrackKey(t) === this._getTrackKey(targetTrack)
            );
            if (autoPlay && queueIdx >= 0) {
                this._smartLoadQueueTrack(queueIdx, { autoPlay: true });
            }
            return { added, startIndex: queueIdx };
        }

        const ordered = this.shuffle ? this._shuffleArray([...playable]) : [...playable];
        this.queue = ordered;
        const idx = Math.max(0, Math.min(startIndex, this.queue.length - 1));
        this.queueIndex = idx;
        this._autoResyncSuspended = false;
        this._preloadedIndex = -1;
        this._lastUpcomingIndex = -1;
        this._cancelScheduledTransition();
        this._renderQueue();

        if (autoPlay) {
            this._smartLoadQueueTrack(idx, { autoPlay: true });
        }
        return { added: ordered.length, startIndex: idx };
    }

    playActivePlaylist() {
        const pm = this.app.playlists;
        if (!pm) return;
        const tracks = this._resolvePlayableTracks(pm.getActiveTracks());
        if (tracks.length === 0) {
            MixMaster.Utils.showNotification('Playlist vazia — adicione músicas tocáveis primeiro', 'warning');
            return;
        }

        // BUG relatado: reordenar a playlist e clicar em "Adicionar à fila"
        // de novo não tinha efeito nenhum na ordem. Causa: como a fila já
        // tinha essas mesmas faixas, caía no branch `append` abaixo, e
        // appendTracksToQueue() pula qualquer faixa que já esteja na fila —
        // ou seja, com o mesmo conjunto de faixas (só a ordem mudando), ZERO
        // faixas eram "novas" e nada era resincronizado. Detecta esse caso
        // (mesmo conjunto de faixas, fila já carregada) e reordena a fila
        // existente pra bater com a nova ordem da playlist, preservando a
        // faixa que está tocando agora.
        if (this.queue.length > 0 && this._queueMatchesTrackSet(tracks)) {
            this._resyncQueueOrder(tracks);
            MixMaster.Utils.showNotification('Ordem da fila atualizada', 'success', 2000);
            return;
        }

        const append = this.queue.length > 0;
        const result = this.loadPlaylistToQueue(tracks, 0, {
            append,
            autoPlay: !append || !this._anyDeckPlaying()
        });
        if (append) {
            MixMaster.Utils.showNotification(
                result.added > 0
                    ? `${result.added} faixa${result.added > 1 ? 's' : ''} adicionada${result.added > 1 ? 's' : ''} à fila (duplicatas ignoradas)`
                    : 'Nenhuma faixa nova — todas já estavam na fila',
                result.added > 0 ? 'success' : 'info'
            );
        } else {
            MixMaster.Utils.showNotification(
                `Fila pronta (${tracks.length} faixas) — tocando no Deck ${this.activeDeck}`,
                'success'
            );
        }
    }

    async _smartLoadQueueTrack(index, options = {}) {
        if (index < 0 || index >= this.queue.length) return;
        this._syncQueueIndexFromDecks();

        const track = this.queue[index];
        const autoPlay = !!options.autoPlay;
        let deckId = options.deckId;

        if (!deckId) {
            const onA = this._deckHasTrack(this.app.deckA, track);
            const onB = this._deckHasTrack(this.app.deckB, track);
            if (autoPlay) {
                if (onA && this.app.deckA.isPlaying) deckId = 'A';
                else if (onB && this.app.deckB.isPlaying) deckId = 'B';
                else deckId = this._getFreeDeckId({ forActive: true });
            } else {
                deckId = this._getFreeDeckId({ forActive: false });
            }
        }

        this.queueIndex = index;
        if (autoPlay) {
            this.activeDeck = deckId;
            this.incomingDeck = deckId === 'A' ? 'B' : 'A';
        }

        this._preloadedIndex = -1;
        this._cancelScheduledTransition();
        await this.app.library._loadTrackToDeck(track, deckId, { autoPlay });
        if (autoPlay) this._focusCrossfader(deckId);
        this._highlightQueueTrack(track.id);
        this._renderQueue();
        this.emit(autoPlay ? 'trackStarted' : 'trackLoaded', { track, deck: deckId, index });
    }

    async _loadQueueTrackToDeck(index, options = {}) {
        return this._smartLoadQueueTrack(index, options);
    }

    async playQueueTrack(index, options = {}) {
        if (index < 0 || index >= this.queue.length) return;
        this._cancelScheduledTransition();
        this._preloadedIndex = -1;
        this._automixScheduledForIndex = -1;
        await this._smartLoadQueueTrack(index, {
            deckId: options.deckId,
            autoPlay: options.autoPlay !== false
        });
    }

    skipToNext() {
        if (this.queue.length === 0 || this.isTransitioning) return;
        this._cancelScheduledTransition();
        this._automixScheduledForIndex = -1;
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

    skipToPrevious() {
        if (this.queue.length === 0 || this.isTransitioning) return;
        this._cancelScheduledTransition();
        this._automixScheduledForIndex = -1;
        const prevIndex = this.queueIndex - 1;
        if (prevIndex >= 0) {
            this.transitionToTrack(prevIndex);
        } else if (this.repeatMode === 'all' && this.queue.length > 0) {
            this.transitionToTrack(this.queue.length - 1);
        } else {
            MixMaster.Utils.showNotification('Esta já é a primeira música da fila', 'info');
        }
    }

    // ============================================================
    // MOTOR DE TRANSIÇÕES (estilo Spotify)
    // ============================================================

    async transitionToTrack(nextIndex) {
        if (this.isTransitioning || nextIndex < 0 || nextIndex >= this.queue.length) return;
        this._cancelScheduledTransition();
        this._automixScheduledForIndex = -1;
        this.isTransitioning = true;
        const transitionToken = this._scheduleToken;

        // Watchdog: enquanto isTransitioning é true, praticamente toda a engine
        // (_onDeckEnded, o monitor de 200ms, skipToNext/Previous...) simplesmente
        // retorna sem fazer nada — de propósito, pra não haver duas transições
        // simultâneas. O problema é que isso depende inteiramente do `finally`
        // abaixo rodar. Se _executeTransition ficar preso num await que nunca
        // resolve nem rejeita (ex: decodeAudioData/loadTrack travando ao
        // carregar a faixa que vai repetir), o finally nunca roda e a flag
        // fica true para sempre — a partir daí a fila para de reagir a tudo,
        // inclusive à repetição. Este watchdog força a flag a voltar pra
        // false depois de um tempo generoso, mesmo que o que travou por baixo
        // continue travado, pra engine nunca ficar permanentemente surda.
        clearTimeout(this._transitionWatchdog);
        this._transitionWatchdog = setTimeout(() => {
            if (this.isTransitioning && transitionToken === this._scheduleToken) {
                console.warn('[Automix] Watchdog: transição travada há muito tempo — liberando isTransitioning à força.');
                this._cancelScheduledTransition({ silent: true });
            }
        }, 45000);

        try {
            await this._executeTransition(nextIndex);
        } catch (err) {
            console.error('Erro na transição da fila:', err);
            MixMaster.Utils.showNotification('Erro ao avançar para a próxima faixa', 'error');
        } finally {
            if (transitionToken === this._scheduleToken) {
                clearTimeout(this._transitionWatchdog);
                this.isTransitioning = false;
            }
        }
    }

    async _ensureIncomingHasTrack(nextTrack, outgoingDeckId, incomingDeckId) {
        if (this._preloadJob) await this._preloadJob;
        const library = this.app.library;
        const outgoing = this._getDeck(outgoingDeckId);
        const incoming = this._getDeck(incomingDeckId);
        const matchesNext = this._deckHasTrack(incoming, nextTrack);
        const sameAsOutgoing = outgoing?.buffer && incoming?.buffer
            && outgoing.fileName === incoming.fileName;

        if (matchesNext && !sameAsOutgoing) {
            if (incoming.pauseOffset >= incoming.playableDuration - 0.1) {
                incoming.pauseOffset = 0;
            }
            incoming._automixTransitionStart = undefined;
            incoming._automixIntroStart = undefined;
            return;
        }

        if (matchesNext && sameAsOutgoing) {
            if (incoming.isPlaying) incoming.pause();
            incoming.pauseOffset = 0;
            incoming._automixTransitionStart = undefined;
            incoming._automixIntroStart = undefined;
            return;
        }

        const loaded = await library._loadTrackToDeck(nextTrack, incomingDeckId, { autoPlay: false });
        if (loaded === false || !this._deckHasTrack(incoming, nextTrack)) throw new Error('A próxima faixa não pôde ser carregada');
    }

    async _executeTransition(nextIndex) {
        const token = this._scheduleToken;
        const outgoingDeckId = this.activeDeck;
        const incomingDeckId = this.incomingDeck;
        const outgoingDeck = this._getDeck(outgoingDeckId);
        const incomingDeck = this._getDeck(incomingDeckId);
        const nextTrack = this.queue[nextIndex];
        const mixer = this.app.mixer;

        await this._ensureIncomingHasTrack(nextTrack, outgoingDeckId, incomingDeckId);
        if (token !== this._scheduleToken) return;

        if (!outgoingDeck.isPlaying) {
            this._focusCrossfader(incomingDeckId);
            if (!incomingDeck.isPlaying) await this._playDeckWithoutCancel(incomingDeck);
            if (token !== this._scheduleToken) return;
            outgoingDeck._automixTransitionStart = undefined;
            this.activeDeck = incomingDeckId;
            this.incomingDeck = outgoingDeckId;
            this.queueIndex = nextIndex;
            this._preloadedIndex = -1;
            this._highlightQueueTrack(nextTrack.id);
            this._renderQueue();
            this.emit('transitionComplete', { track: nextTrack, deck: incomingDeckId });
            return;
        }

        this._focusCrossfader(outgoingDeckId);

        // Antes só rodava aqui com o Automix (toggle global "IA") ligado — uma
        // transição salva manualmente no Mix Editor pra este par específico de
        // faixas (preset, volume/EQ/filtro/efeitos/loop/duração em compassos)
        // era completamente ignorada e a engine caía sempre no bass-swap
        // genérico de `this.crossfadeDuration` (8s por padrão) logo abaixo,
        // não importa o que o usuário tivesse configurado no modal. Isso é o
        // motivo de mexer nos parâmetros do editor "não parecer fazer nada":
        // eles só eram lidos se o Automix também estivesse ativo.
        const hasManualOverride = !!this._getManualTransitionOverride();

        if (this._isMixIntelligenceEnabled() || hasManualOverride) {
            await this._runAutomixTransition(
                outgoingDeck, incomingDeck, outgoingDeckId, incomingDeckId, mixer, { nextIndex, immediate: true }
            );
        } else if (this.gaplessEnabled) {
            // "Reprodução sem pausa" tem prioridade sobre o slider de crossfade
            // fixo (`crossfadeDuration`) — ANTES o crossfade genérico (8s por
            // padrão) vencia incondicionalmente aqui, então o toggle "sem pausa"
            // ficava sem efeito nenhum sempre que o slider não estivesse em 0s
            // (ver diagnóstico). Os dois controles competiam escondidos; agora
            // "sem pausa" ligado significa junção seca (sem crossfade nenhum) de
            // verdade — pra usar o crossfade de 8s, o usuário precisa desligar
            // "sem pausa" primeiro.
            if (!incomingDeck.isPlaying) this._playDeckWithoutCancel(incomingDeck);
            await this._transitionGaplessCut(outgoingDeckId, incomingDeckId, mixer);
        } else if (this.crossfadeDuration > 0) {
            // Sem Automix ligado, a transição gradual é só um crossfade com bass
            // swap — não deve tocar no BPM/pitch do deck de entrada. Antes disso
            // chamava incomingDeck.syncTo(outgoingDeck) aqui também, então mesmo
            // com o Automix desligado o BPM do deck preparado era alterado.
            if (!incomingDeck.isPlaying) this._playDeckWithoutCancel(incomingDeck);
            await this._transitionBassSwap(
                outgoingDeckId, incomingDeckId,
                this.crossfadeDuration, mixer
            );
        } else {
            await this._transitionHardCut(outgoingDeckId, incomingDeckId, mixer);
        }

        if (token === this._scheduleToken) this._finalizeTransitionState(nextIndex, outgoingDeckId, incomingDeckId);
    }

    _finalizeTransitionState(nextIndex, outgoingDeckId, incomingDeckId) {
        const outgoingDeck = this._getDeck(outgoingDeckId);
        const nextTrack = this.queue[nextIndex];
        if (!nextTrack) return;
        this._pendingJoin = null;
        this._withInternalTransport(() => outgoingDeck.pause());
        outgoingDeck._automixTransitionStart = undefined;
        this._focusCrossfader(incomingDeckId);
        this.activeDeck = incomingDeckId;
        this.incomingDeck = outgoingDeckId;
        this.queueIndex = nextIndex;
        this._preloadedIndex = -1;
        this._automixScheduledForIndex = -1;
        this._highlightQueueTrack(nextTrack.id);
        this._renderQueue();
        this.emit('transitionComplete', { track: nextTrack, deck: incomingDeckId });
    }

    _resolveTrackFilePath(deck, track) {
        return deck?.filePath || track?.filePath || null;
    }

    _absoluteToPlayableTime(deck, absoluteSec) {
        const trim = deck?.trimStart || 0;
        const max = deck?.playableDuration ?? deck?.duration ?? 0;
        return Math.max(0, Math.min(absoluteSec - trim, max));
    }

    _mockAIAnalysis(deck) {
        const duration = deck?.playableDuration || deck?.duration || 180;
        const bpm = deck?.getEffectiveBPM?.() || deck?.bpm || 128;
        const beatDur = 60 / bpm;
        const transition_duration = Math.max(this.crossfadeDuration || 0, 16 * beatDur);
        const intro_start = deck?.beatGrid?.[0] || 0;
        const outro_start = Math.max(0, (deck?.trimStart || 0) + duration - transition_duration);
        return { bpm, intro_start, outro_start, transition_duration };
    }

    async _fetchAIAnalysis(deck, track) {
        const filePath = this._resolveTrackFilePath(deck, track);
        if (filePath && window.electronAPI?.analyzeAudioAI &&
            !this.app.deckA?.isPlaying && !this.app.deckB?.isPlaying) {
            try {
                const result = await window.electronAPI.analyzeAudioAI(filePath);
                if (result?.ok && result.data && result.data.ok !== false) {
                    console.log('[Automix] AI analysis OK', { filePath, ...result.data });
                    return result.data;
                }
                console.warn('[Automix] AI analysis falhou, usando mock', result?.error || result?.data?.error);
            } catch (err) {
                console.warn('[Automix] AI analysis erro, usando mock', err);
            }
        }

        // Sem Electron (build web comum): usa as fronteiras de intro/outro
        // já detectadas via YAMNet (embedding-engine.js#computeStructureBoundaries)
        // — a mesma rede neural usada pra "vibe", só que aqui aplicada pra
        // achar ONDE a estrutura da música muda, em vez de fórmula fixa.
        // `aiBoundaries` é calculado em background ao importar a faixa (ver
        // library.js); normalmente já está pronto neste ponto.
        if (track?.aiBoundaries?.confidence >= MixMaster.EmbeddingEngine?.BOUNDARY_MIN_CONFIDENCE) {
            const mock = this._mockAIAnalysis(deck);
            return {
                bpm: mock.bpm,
                intro_start: track.aiBoundaries.intro_start ?? mock.intro_start,
                outro_start: track.aiBoundaries.outro_start ?? mock.outro_start,
                transition_duration: mock.transition_duration
            };
        }

        // Ainda não calculado pra essa faixa (ex: importada antes desse
        // recurso existir, ou o cálculo em background não terminou a tempo)
        // — dispara agora em segundo plano pra ficar pronto na próxima vez,
        // mas usa o mock só desta transição pra não atrasar o corte atual.
        if (MixMaster.embeddingEngine?.enabled && deck?.buffer && track &&
            track.aiBoundariesModel !== MixMaster.EmbeddingEngine.BOUNDARY_MODEL_VERSION &&
            !this._boundaryComputeInFlight?.has(track.id)) {
            this._boundaryComputeInFlight = this._boundaryComputeInFlight || new Set();
            this._boundaryComputeInFlight.add(track.id);
            MixMaster.embeddingEngine.computeStructureBoundaries(deck.buffer)
                .then(boundaries => {
                    if (!boundaries) return;
                    track.aiBoundaries = boundaries;
                    track.aiBoundariesModel = MixMaster.EmbeddingEngine.BOUNDARY_MODEL_VERSION;
                    this.app.playlists?._registerTrack?.(track);
                    this.app.playlists?._saveToStorage?.();
                })
                .catch(err => MixMaster.Logger?.warn('automix', `Falha ao detectar estrutura de "${track.name}"`, err))
                .finally(() => this._boundaryComputeInFlight.delete(track.id));
        }

        return this._mockAIAnalysis(deck);
    }

    async _buildAutomixPlan(outDeck, inDeck, outTrack, inTrack, options = {}) {
        // Realtime scheduling only consumes metadata already available. A
        // slow network or model must never delay the next source's start.
        const plan = MixMaster.TransitionPlanner.create(outDeck, inDeck,
            this._getTransitionOverlapDuration(outDeck, inDeck),
            { outTrack, inTrack, manual: !!this._getManualTransitionOverride(),
                adaptive: this._isMixIntelligenceEnabled() && !this._getLearnedExactMatch(), ...options });
        outDeck._cachedAutomixPlan = inDeck._cachedAutomixPlan = plan;
        outDeck._automixTransitionStart = plan.outroStart;
        inDeck._automixIntroStart = plan.introStart;
        return plan;
    }

    async _warmAutomixAnalysis(outDeck, inDeck) {
        const outTrack = this.queue[this.queueIndex];
        const nextIdx = this._getNextQueueIndex();
        const inTrack = nextIdx >= 0 ? this.queue[nextIdx] : null;
        if (!outTrack || !inTrack || !outDeck?.buffer || !inDeck?.buffer) return;
        try {
            await this._buildAutomixPlan(outDeck, inDeck, outTrack, inTrack);
        } catch (err) {
            console.warn('[Automix] Pré-análise falhou', err);
        }
    }

    _cancelScheduledTransition(options = {}) {
        const { silent = false } = options;
        this._scheduleToken += 1;
        this.isTransitioning = false;
        clearTimeout(this._transitionWatchdog);
        for (const timer of this._auxTransitionTimers) clearTimeout(timer);
        this._auxTransitionTimers.clear();
        for (const resolve of this._scheduleResolvers) resolve();
        this._scheduleResolvers.clear();
        this._automixScheduling = false;
        if (this._schedulePlayTimeout) {
            clearTimeout(this._schedulePlayTimeout);
            this._schedulePlayTimeout = null;
        }
        if (this._scheduleCompleteTimeout) {
            clearTimeout(this._scheduleCompleteTimeout);
            this._scheduleCompleteTimeout = null;
        }
        // O sweep de filtro (highpass/lowpass) agora é adiado com seu próprio
        // setTimeout (ver _scheduleFilterSweep) pra não trocar o `.type` do
        // filtro antes da hora. Se a transição for cancelada antes desse
        // timeout disparar, ele precisa ser cancelado também — senão o
        // filtro muda de tipo sozinho mais tarde, sem relação com nenhuma
        // transição em andamento.
        if (this._filterSweepTimeout) {
            clearTimeout(this._filterSweepTimeout);
            this._filterSweepTimeout = null;
        }
        if (this._filterSweepResetTimeout) {
            clearTimeout(this._filterSweepResetTimeout);
            this._filterSweepResetTimeout = null;
        }
        this._automixScheduledForIndex = -1;

        if (this._osd && !silent) {
            this._osd.setStatus('CANCELLED');
            this._osd.hideAfter(1500);
        }

        const engine = this.app.engine || this.app.audioEngine;
        if (!engine) return;
        const now = engine.currentTime;
        const mixer = this.app.mixer;
        const join = this._pendingJoin;
        this._pendingJoin = null;
        if (join) {
            const incoming = this._getDeck(join.inId);
            if (incoming?.isPlaying) this._withInternalTransport(() => incoming.pause());
            if (mixer) mixer.crossfaderPosition = join.previousCrossfader;
        }
        ['A', 'B'].forEach((id) => {
            const deck = this._getDeck(id);
            if (deck?._preAutoLoopState) this._withInternalTransport(() => deck.disableAutoLoop());
            if (!deck?.chain) return;
            try {
                deck.chain.crossfaderGain?.gain.cancelScheduledValues(now);
                deck.chain.eq3?.low?.cancelScheduledValues(now);
                deck.chain.eq3?.mid?.cancelScheduledValues(now);
                deck.chain.eqLow?.gain?.cancelScheduledValues(now);
                deck.chain.eqMid?.gain?.cancelScheduledValues(now);
                deck.chain.filterNode?.frequency.cancelScheduledValues(now);
                deck.chain.filterNode?.Q.cancelScheduledValues(now);
            } catch (_) { /* ignore */ }
            // IMPORTANTE: cancelScheduledValues() só impede automação FUTURA —
            // o parâmetro fica parado no valor em que estava no meio da rampa
            // (ex: grave cortado a -24dB durante um bass-swap interrompido).
            // Sem isto, uma transição cancelada podia deixar o deck com o
            // grave/médio "preso" cortado pra sempre, soando como se tivesse
            // mutado. Aqui devolvemos o EQ pro valor neutro (0dB) de fato.
            // O mesmo vale pro filtro highpass/lowpass do sweep: se a
            // transição for cancelada bem no meio da varredura (depois que
            // _filterSweepTimeout já disparou, mas antes do reset automático
            // dele — que também acabamos de cancelar acima), o filtro ficaria
            // preso filtrando o deck pra sempre. mixer.setFilter já cuida de
            // devolver type/frequency/Q ao neutro.
            if (mixer) {
                mixer.setEQ(id, 'lo', 0);
                mixer.setEQ(id, 'mid', 0);
                mixer.setFilter(id, 0);
            }
        });

        // Mesmo problema do EQ acontece com o próprio crossfader: cancelar a
        // curva de crossfade no meio do caminho deixa o ganho "congelado" no
        // valor em que a curva estava (podendo estar perto de 0, ou seja,
        // mudo) em vez de voltar pra posição real do crossfader. Reaplicar
        // setCrossfader aqui garante que o áudio volte a fazer sentido com
        // o que está de fato selecionado no mixer.
        if (mixer) {
            mixer.setCrossfader(mixer.crossfaderPosition);
        }
    }

    _scheduledPromise(executor) {
        return new Promise((resolve, reject) => {
            const finish = () => { this._scheduleResolvers.delete(finish); resolve(); };
            this._scheduleResolvers.add(finish);
            try { executor(finish); }
            catch (error) { this._scheduleResolvers.delete(finish); reject(error); }
        });
    }

    _withInternalTransport(action) {
        this._internalTransportDepth = (this._internalTransportDepth || 0) + 1;
        try { return action(); }
        finally { this._internalTransportDepth--; }
    }

    invalidatePlan() {
        this._cancelScheduledTransition({ silent: true });
        this._preloadedIndex = -1;
        for (const deck of [this.app.deckA, this.app.deckB]) {
            if (!deck) continue;
            deck._cachedAutomixPlan = null;
            deck._automixTransitionStart = deck._automixIntroStart = undefined;
        }
        const description = document.getElementById('automix-plan-status');
        if (description) description.textContent = 'Automix: o próximo mix será recalculado com as configurações atuais.';
    }

    _updateScheduledFaderState() {
        const join = this._pendingJoin;
        const mixer = this.app.mixer;
        if (!join || !mixer) return;
        const elapsed = this.app.engine.currentTime - join.startAt;
        const fraction = elapsed < 0 ? 0 : join.duration > 0 ? Math.min(1, elapsed / join.duration) : 1;
        const target = join.inId === 'A' ? 0 : 100;
        mixer.crossfaderPosition = join.previousCrossfader + (target - join.previousCrossfader) * fraction;
        const slider = document.getElementById('crossfader');
        if (slider) slider.value = mixer.crossfaderPosition;
    }

    _transitionTimer(callback, delay) {
        const token = this._scheduleToken;
        const timer = setTimeout(() => {
            this._auxTransitionTimers.delete(timer);
            if (token === this._scheduleToken) callback();
        }, delay);
        this._auxTransitionTimers.add(timer);
        return timer;
    }

    _scheduleCrossfade(fromDeckId, toDeckId, durationSec, mixer, startTime) {
        if (durationSec <= 0) {
            mixer.setCrossfader(toDeckId === 'A' ? 0 : 100);
            return;
        }

        const engine = this.app.engine || this.app.audioEngine;
        const now = engine.currentTime;
        const safeStart = Math.max(now + 0.02, startTime);
        const outChain = mixer.decks[fromDeckId];
        const inChain = mixer.decks[toDeckId];
        if (!outChain || !inChain) return;

        mixer.setVolume(toDeckId, mixer.volumes[toDeckId] || 100);
        const { fadeOut, fadeIn } = mixer._getEqualPowerCurves(durationSec);

        outChain.crossfaderGain.gain.cancelScheduledValues(now);
        inChain.crossfaderGain.gain.cancelScheduledValues(now);
        outChain.crossfaderGain.gain.setValueCurveAtTime(fadeOut, safeStart, durationSec);
        inChain.crossfaderGain.gain.setValueCurveAtTime(fadeIn, safeStart, durationSec);

        mixer.crossfaderPosition = toDeckId === 'A' ? 0 : 100;
        const crossfaderEl = document.getElementById('crossfader');
        if (crossfaderEl) crossfaderEl.value = mixer.crossfaderPosition;
    }

    // Onde, DENTRO da janela de transição, a rampa de EQ acontece — é isso
    // que diferencia de fato "Troca de grave central" (no meio), "Fim da
    // troca de graves" (só perto do fim), "Corte rápido de graves" (logo no
    // início, íngreme) e "Corte longo de graves" (esticado quase pela janela
    // toda) — ver transicoes-spotify-referencia.md, seção EQ. Antes disso
    // todo eqStyle (exceto "Nenhum") rodava a MESMA rampa linear cobrindo a
    // janela inteira, então essas opções soavam idênticas.
    _eqRampWindow(duration, eqStyle) {
        switch (eqStyle) {
            case 'troca_grave_suave': return { start: duration * 0.35, end: duration * 0.65 };
            // Mirror de 'fim_troca_graves' (0.65→1.0): a troca de grave
            // acontece logo no INÍCIO da janela de transição em vez do fim.
            // Antes esta opção nem tinha chave no dropdown (ver playlists.js).
            case 'inicio_troca_graves': return { start: 0, end: duration * 0.35 };
            case 'fim_troca_graves': return { start: duration * 0.65, end: duration };
            case 'corte_rapido_graves': return { start: 0, end: Math.min(duration, duration * 0.25 + 0.3) };
            case 'corte_longo_graves': return { start: 0, end: duration * 0.9 };
            case 'fade_out_graves': return { start: 0, end: duration };
            case 'troca_grave_central':
            default: return { start: duration * 0.4, end: duration * 0.6 };
        }
    }

    // Automação de EQ (grave sempre; médio também; agudo só no estilo
    // "Transição de 3 bandas") — separada do crossfade de volume, pra poder
    // ser chamada tanto no bass-swap normal quanto no preset "Sobrepor"
    // (onde NÃO deve haver fade de volume nenhum, só separação por EQ).
    _scheduleBassSwapEQ(outId, inId, duration, mixer, scheduleAt, eqStyle) {
        if (eqStyle === 'troca_grave_suave') return this._scheduleAutomaticBassSwap(outId,inId,duration,mixer,scheduleAt);
        const outDeck = this._getDeck(outId);
        const inDeck = this._getDeck(inId);
        const engine = this.app.engine || this.app.audioEngine;
        const now = engine.currentTime;
        const safeScheduleAt = Math.max(now + 0.02, scheduleAt);
        const { start, end } = this._eqRampWindow(duration, eqStyle);
        const rampStart = safeScheduleAt + start;
        const rampEnd = Math.max(rampStart + 0.05, safeScheduleAt + end);
        const includeHi = eqStyle === 'tres_bandas';

        const scheduleEqRamp = (deck, band, fromVal, toVal) => {
            if (deck.chain.eq3) {
                const param = band === 'lo' ? deck.chain.eq3.low : band === 'mid' ? deck.chain.eq3.mid : deck.chain.eq3.high;
                if (!param) return;
                param.cancelScheduledValues(now);
                param.setValueAtTime(fromVal, rampStart);
                param.linearRampToValueAtTime(toVal, rampEnd);
            } else {
                const node = band === 'lo' ? deck.chain.eqLow : band === 'mid' ? deck.chain.eqMid : deck.chain.eqHigh;
                if (!node) return;
                node.gain.cancelScheduledValues(now);
                node.gain.setValueAtTime(fromVal, rampStart);
                node.gain.linearRampToValueAtTime(toVal, rampEnd);
            }
        };

        scheduleEqRamp(outDeck, 'lo', mixer.eqValues[outId].lo, -24);
        scheduleEqRamp(inDeck, 'lo', mixer.eqValues[inId].lo, 0);
        scheduleEqRamp(outDeck, 'mid', mixer.eqValues[outId].mid, -8);
        scheduleEqRamp(inDeck, 'mid', mixer.eqValues[inId].mid, 0);
        if (includeHi) {
            scheduleEqRamp(outDeck, 'hi', mixer.eqValues[outId].hi, -6);
            scheduleEqRamp(inDeck, 'hi', mixer.eqValues[inId].hi, 0);
        }

        mixer.eqValues[outId].lo = -24;
        mixer.eqValues[inId].lo = 0;
        mixer.eqValues[outId].mid = -8;
        mixer.eqValues[inId].mid = 0;
        if (includeHi) {
            mixer.eqValues[outId].hi = -6;
            mixer.eqValues[inId].hi = 0;
        }

        const resetDelayMs = Math.max(0, (rampEnd - now) * 1000 + 30);
        setTimeout(() => {
            mixer.setEQ(outId, 'lo', 0);
            mixer.setEQ(outId, 'mid', 0);
            mixer.setEQ(inId, 'mid', 0);
            if (includeHi) {
                mixer.setEQ(outId, 'hi', 0);
                mixer.setEQ(inId, 'hi', 0);
            }
        }, resetDelayMs);
    }

    _scheduleAutomaticBassSwap(outId, inId, duration, mixer, scheduleAt) {
        const now = (this.app.engine || this.app.audioEngine).currentTime;
        const start = Math.max(now+0.02,scheduleAt), end = start+duration;
        const rampStart = start+duration*0.35, rampEnd = start+duration*0.65;
        for (const [id,incoming] of [[outId,false],[inId,true]]) {
            const chain = this._getDeck(id)?.chain;
            const param = chain?.eq3?.low || chain?.eqLow?.gain;
            if (!param) continue;
            const value = mixer.eqValues[id].lo;
            const base = mixer._eqDbValue ? mixer._eqDbValue(value) : value;
            const reduced = Math.max(-60,base-12);
            param.cancelScheduledValues(now);
            param.setValueAtTime(incoming ? reduced : base,start);
            param.setValueAtTime(incoming ? reduced : base,rampStart);
            param.linearRampToValueAtTime(incoming ? base : reduced,rampEnd);
            // Hold outgoing bass down until its volume is zero. Restoring
            // it mid-fade causes a second bass surge. Mids/highs stay intact.
            param.setValueAtTime(incoming ? base : reduced,end);
            param.setValueAtTime(base,end+0.01);
        }
    }

    // "Sobrepor": as duas faixas tocam a volume cheio ao mesmo tempo, sem
    // NENHUMA curva de fade de ganho — típico de mixagem eletrônica, onde a
    // separação entre as faixas fica só por conta do EQ/Filtro (ver doc de
    // referência, seção Volume). Restaura a posição normal do crossfader ao
    // fim da janela.
    _scheduleOverlapVolume(outId, inId, mixer, scheduleAt, duration) {
        const engine = this.app.engine || this.app.audioEngine;
        const now = engine.currentTime;
        const safeStart = Math.max(now + 0.02, scheduleAt);
        const outChain = mixer.decks[outId];
        const inChain = mixer.decks[inId];
        if (outChain) {
            outChain.crossfaderGain.gain.cancelScheduledValues(now);
            outChain.crossfaderGain.gain.setValueAtTime(1, safeStart);
        }
        if (inChain) {
            inChain.crossfaderGain.gain.cancelScheduledValues(now);
            inChain.crossfaderGain.gain.setValueAtTime(1, safeStart);
        }
        const restoreDelayMs = Math.max(0, (safeStart - now + duration) * 1000 + 30);
        this._transitionTimer(() => mixer.setCrossfader(mixer.crossfaderPosition), restoreDelayMs);
    }

    // ============================================================
    // FORMAS DE ENVELOPE DE VOLUME — cada uma das 9 opções do dropdown de
    // Volume (playlists.js#TRANSITION_OPTIONS.volume) ganha aqui uma curva
    // PRÓPRIA. ANTES só existiam 3 comportamentos reais (corte quase
    // instantâneo, overlap sem fade, e UM crossfade equal-power genérico
    // usado por TODAS as 5 opções restantes — "Fade in com saída rápida"
    // soava idêntico a "Fade in / fade out" e a "Transição gradual", porque
    // _transitionBassSwapAt nem recebia o volume escolhido como parâmetro).
    //
    // Mantém a lei de Potência Constante (Equal Power: saída=cos(θ),
    // entrada=sin(θ), evitando a queda de -3dB no meio da soma — ver doc
    // técnica, seção 4/Volume) pra QUALQUER forma: o que muda de uma opção
    // pra outra é como o progresso normalizado da janela (0→1) é distorcido
    // ANTES de virar o ângulo θ — não a lei de potência em si, que continua
    // valendo pros dois lados.
    // ============================================================

    // Funções de distorção de tempo (progresso 0..1 -> progresso 0..1).
    // t=0 é o início da janela de transição, t=1 é o fim de scheduleAt+duration.
    _volumeWarpFns() {
        return {
            linear: (t) => t,
            // "Sigmoide" (smoothstep) — doc técnica descreve 'Fade in / fade
            // out' explicitamente assim: ease-in-ease-out nos dois extremos,
            // mais suave que o equal-power puro (que já é suave, mas tem
            // derivada não-nula nas pontas).
            sigmoid: (t) => t * t * (3 - 2 * t),
            // Termina (chega a 1) já em `frac` da janela e trava lá — usado
            // pro lado que precisa "sair"/"chegar" mais cedo que o normal.
            earlyComplete: (frac) => (t) => Math.min(1, t / Math.max(0.01, frac)),
            // Salto quase-degrau no ponto `frac` — corte/aparição abrupta.
            stepAt: (frac) => (t) => (t < frac ? 0 : 1)
        };
    }

    // Curva de crossfade com o eixo do tempo distorcido por outWarp/inWarp
    // antes de virar ângulo equal-power — cada lado pode progredir num ritmo
    // diferente ao longo da MESMA janela, o que é justamente o que dá forma
    // realmente distinta pras opções assimétricas de Volume ("entrada suave,
    // saída abrupta" etc. — ver _scheduleVolumeEnvelope).
    _scheduleShapedCrossfade(outId, inId, mixer, scheduleAt, durationSec, outWarp, inWarp) {
        if (durationSec <= 0) {
            mixer.setCrossfader(inId === 'A' ? 0 : 100);
            return;
        }
        const engine = this.app.engine || this.app.audioEngine;
        const now = engine.currentTime;
        const safeStart = Math.max(now + 0.02, scheduleAt);
        const outChain = mixer.decks[outId];
        const inChain = mixer.decks[inId];
        if (!outChain || !inChain) return;

        mixer.setVolume(inId, mixer.volumes[inId] || 100);

        const steps = Math.min(4096, Math.max(2, Math.ceil(durationSec * 128)));
        const fadeOut = new Float32Array(steps);
        const fadeIn = new Float32Array(steps);
        for (let i = 0; i < steps; i++) {
            const t = i / (steps - 1);
            fadeOut[i] = Math.cos(outWarp(t) * Math.PI / 2);
            fadeIn[i] = Math.sin(inWarp(t) * Math.PI / 2);
        }

        outChain.crossfaderGain.gain.cancelScheduledValues(now);
        inChain.crossfaderGain.gain.cancelScheduledValues(now);
        outChain.crossfaderGain.gain.setValueCurveAtTime(fadeOut, safeStart, durationSec);
        inChain.crossfaderGain.gain.setValueCurveAtTime(fadeIn, safeStart, durationSec);

        // Mesma ressalva de animateCrossfade (mixer.js): só atualiza a
        // posição "oficial" do crossfader quando a curva termina de fato,
        // não na hora de agendar — senão o slider mente sobre o que já tocou.
        const finalPosition = inId === 'A' ? 0 : 100;
        setTimeout(() => {
            mixer.crossfaderPosition = finalPosition;
            const crossfaderEl = document.getElementById('crossfader');
            if (crossfaderEl) crossfaderEl.value = finalPosition;
        }, (safeStart - now + durationSec) * 1000 + 20);
    }

    // "Sobreposição de 1 compasso com corte na saída": como
    // _scheduleOverlapVolume (as duas em volume cheio ao mesmo tempo), mas só
    // durante `boundedSec` (1 compasso — não a janela de transição inteira)
    // e com CORTE (não fade) da saída assim que esse compasso termina.
    // Diferente de 'sobrepor' puro, que segura o overlap pela duração toda
    // configurada no editor.
    _scheduleBoundedOverlap(outId, inId, mixer, scheduleAt, boundedSec, totalDuration) {
        const engine = this.app.engine || this.app.audioEngine;
        const now = engine.currentTime;
        const safeStart = Math.max(now + 0.02, scheduleAt);
        const outChain = mixer.decks[outId];
        const inChain = mixer.decks[inId];
        if (!outChain || !inChain) return;

        const boundEnd = safeStart + MixMaster.Utils.clamp(boundedSec, 0.05, totalDuration);

        outChain.crossfaderGain.gain.cancelScheduledValues(now);
        inChain.crossfaderGain.gain.cancelScheduledValues(now);
        outChain.crossfaderGain.gain.setValueAtTime(1, safeStart);
        inChain.crossfaderGain.gain.setValueAtTime(1, safeStart);
        outChain.crossfaderGain.gain.setValueAtTime(0, boundEnd);

        const restoreDelayMs = Math.max(0, (safeStart - now + totalDuration) * 1000 + 30);
        this._transitionTimer(() => mixer.setCrossfader(mixer.crossfaderPosition), restoreDelayMs);
    }

    // Crossfade com a curva REAL de um exemplo aprendido (ver
    // learned-transitions.js) em vez de uma forma gerada por fórmula —
    // mesmíssimo mecanismo de agendamento de _scheduleShapedCrossfade
    // (mesmos `steps`, mesmo setValueCurveAtTime, mesma restauração do
    // crossfader ao fim), só troca a ORIGEM da curva.
    //
    // `blend` (0..1) mistura a curva aprendida com o crossfade equal-power
    // linear padrão — usado quando o match é GENERALIZADO (par nunca visto,
    // só parecido com um exemplo já aprendido: blend = confiança da
    // semelhança, sempre < 1) em vez de EXATO (blend = 1, curva aprendida
    // pura, sem mistura nenhuma).
    _scheduleLearnedCrossfade(outId, inId, mixer, scheduleAt, durationSec, learnedCurve, blend = 1) {
        if (!learnedCurve?.out?.length || !learnedCurve?.in?.length || durationSec <= 0) {
            // Entry sem curva utilizável (dado incompleto/corrompido) — cai
            // pro crossfade linear de sempre em vez de travar a transição.
            const W = this._volumeWarpFns();
            this._scheduleShapedCrossfade(outId, inId, mixer, scheduleAt, durationSec, W.linear, W.linear);
            return;
        }

        const engine = this.app.engine || this.app.audioEngine;
        const now = engine.currentTime;
        const safeStart = Math.max(now + 0.02, scheduleAt);
        const outChain = mixer.decks[outId];
        const inChain = mixer.decks[inId];
        if (!outChain || !inChain) return;

        mixer.setVolume(inId, mixer.volumes[inId] || 100);

        const steps = Math.min(4096, Math.max(2, Math.ceil(durationSec * 128)));
        const learnedOut = MixMaster.LearnedTransitions.resampleCurve(learnedCurve.out, steps);
        const learnedIn = MixMaster.LearnedTransitions.resampleCurve(learnedCurve.in, steps);
        const b = MixMaster.Utils.clamp(blend ?? 1, 0, 1);

        const fadeOut = new Float32Array(steps);
        const fadeIn = new Float32Array(steps);
        for (let i = 0; i < steps; i++) {
            const t = i / (steps - 1);
            const linearOut = Math.cos(t * Math.PI / 2);
            const linearIn = Math.sin(t * Math.PI / 2);
            fadeOut[i] = b * learnedOut[i] + (1 - b) * linearOut;
            fadeIn[i] = b * learnedIn[i] + (1 - b) * linearIn;
        }

        outChain.crossfaderGain.gain.cancelScheduledValues(now);
        inChain.crossfaderGain.gain.cancelScheduledValues(now);
        outChain.crossfaderGain.gain.setValueCurveAtTime(fadeOut, safeStart, durationSec);
        inChain.crossfaderGain.gain.setValueCurveAtTime(fadeIn, safeStart, durationSec);

        // Mesma ressalva de _scheduleShapedCrossfade: só atualiza a posição
        // "oficial" do crossfader quando a curva termina de fato de tocar.
        const finalPosition = inId === 'A' ? 0 : 100;
        setTimeout(() => {
            mixer.crossfaderPosition = finalPosition;
            const crossfaderEl = document.getElementById('crossfader');
            if (crossfaderEl) crossfaderEl.value = finalPosition;
        }, (safeStart - now + durationSec) * 1000 + 20);
    }

    // "Fade in de 1 compasso com corte na saída": a ENTRADA faz um fade
    // normal (equal power) mas comprimido em `boundedSec` (1 compasso) em vez
    // de esticado pela janela inteira, e segura em volume cheio depois disso.
    // A SAÍDA segura o volume e CORTA perto do fim da janela (mesma ideia do
    // warp 'stepAt' usado em 'fade_corte', só que aplicado isoladamente aqui
    // porque a entrada não segue o ritmo normal da janela).
    _scheduleBoundedFadeIn(outId, inId, mixer, scheduleAt, boundedSec, totalDuration) {
        const engine = this.app.engine || this.app.audioEngine;
        const now = engine.currentTime;
        const safeStart = Math.max(now + 0.02, scheduleAt);
        const outChain = mixer.decks[outId];
        const inChain = mixer.decks[inId];
        if (!outChain || !inChain) return;

        const fadeInSec = MixMaster.Utils.clamp(boundedSec, 0.05, totalDuration);
        const cutAt = safeStart + Math.max(fadeInSec, totalDuration * 0.85);

        outChain.crossfaderGain.gain.cancelScheduledValues(now);
        outChain.crossfaderGain.gain.setValueAtTime(1, safeStart);
        outChain.crossfaderGain.gain.setValueAtTime(1, cutAt);
        outChain.crossfaderGain.gain.setValueAtTime(0, cutAt + 0.01);

        const steps = Math.min(2048, Math.max(2, Math.ceil(fadeInSec * 128)));
        const fadeIn = new Float32Array(steps);
        for (let i = 0; i < steps; i++) {
            fadeIn[i] = Math.sin((i / (steps - 1)) * Math.PI / 2);
        }
        inChain.crossfaderGain.gain.cancelScheduledValues(now);
        inChain.crossfaderGain.gain.setValueAtTime(0, safeStart);
        inChain.crossfaderGain.gain.setValueCurveAtTime(fadeIn, safeStart, fadeInSec);
        inChain.crossfaderGain.gain.setValueAtTime(1, safeStart + fadeInSec);

        const restoreDelayMs = Math.max(0, (safeStart - now + totalDuration) * 1000 + 30);
        this._transitionTimer(() => mixer.setCrossfader(mixer.crossfaderPosition), restoreDelayMs);
    }

    // Ponto único que decide qual das 9 formas de Volume usar, a partir do
    // estilo cru salvo/preset (config.volume) — substitui a cadeia antiga de
    // if/else que só distinguia hardCut/overlap/skipEq/default (3
    // comportamentos reais pras 9 opções do dropdown). `bpm` só é usado pelas
    // 2 variantes "de 1 compasso", pra converter compasso -> segundos (mesma
    // fórmula de playlists.js#transitionBarsToSeconds, com 4 tempos/compasso).
    // `learnedCurve`/`learnedBlend` só são usados pelo case 'learned' abaixo
    // (sentinel que _runAutomixTransition liga quando learned-transitions.js
    // encontra um exemplo aprendido pro par atual — ver
    // MixMaster.LearnedTransitions.buildExecFromLearnedEntry). Nos demais
    // estilos, esses dois parâmetros vêm undefined e são ignorados.
    _scheduleVolumeEnvelope(outId, inId, mixer, scheduleAt, duration, volumeStyle, bpm, learnedCurve, learnedBlend) {
        const W = this._volumeWarpFns();
        const oneBarSec = 4 * (60 / MixMaster.Utils.clamp(bpm || 120, 40, 220));

        switch (volumeStyle) {
            case 'learned':
                this._scheduleLearnedCrossfade(outId, inId, mixer, scheduleAt, duration, learnedCurve, learnedBlend);
                return;
            case 'corte_central':
            case 'nenhum':
                this._scheduleCrossfade(outId, inId, Math.min(duration, 0.4), mixer, scheduleAt);
                return;
            case 'sobrepor':
                this._scheduleOverlapVolume(outId, inId, mixer, scheduleAt, duration);
                return;
            case 'sobrepor_1_compasso':
                this._scheduleBoundedOverlap(outId, inId, mixer, scheduleAt, oneBarSec, duration);
                return;
            case 'fade_1_compasso':
                this._scheduleBoundedFadeIn(outId, inId, mixer, scheduleAt, oneBarSec, duration);
                return;
            case 'fade_in_out':
                this._scheduleShapedCrossfade(outId, inId, mixer, scheduleAt, duration, W.sigmoid, W.sigmoid);
                return;
            // "Entrada suave, saída abrupta": a entrada segue o ritmo normal
            // da janela inteira (linear); a saída já chega a silêncio em 60%
            // da janela e fica muda no resto — sai mais rápido que a entrada
            // sobe, mas ainda é um FADE (contínuo), não um corte.
            case 'fade_saida_rapida':
                this._scheduleShapedCrossfade(outId, inId, mixer, scheduleAt, duration, W.earlyComplete(0.6), W.linear);
                return;
            // "Entrada suave, corte abrupto na saída": entrada linear normal;
            // saída segura o volume até 85% da janela e então CORTA (degrau)
            // — mais abrupto que 'fade_saida_rapida', que ainda é um fade.
            case 'fade_corte':
                this._scheduleShapedCrossfade(outId, inId, mixer, scheduleAt, duration, W.stepAt(0.85), W.linear);
                return;
            // Mirror de 'fade_corte': agora quem corta é a ENTRADA (aparece
            // de repente aos 15% da janela); a SAÍDA que se apaga suave.
            case 'corte_fade':
                this._scheduleShapedCrossfade(outId, inId, mixer, scheduleAt, duration, W.linear, W.stepAt(0.15));
                return;
            case 'gradual':
            default:
                this._scheduleShapedCrossfade(outId, inId, mixer, scheduleAt, duration, W.linear, W.linear);
                return;
        }
    }

    _transitionBassSwapAt(outId, inId, duration, mixer, scheduleAt, eqStyle = 'troca_grave_central') {
        this._scheduleBassSwapEQ(outId, inId, duration, mixer, scheduleAt, eqStyle);
        this._scheduleCrossfade(outId, inId, duration, mixer, scheduleAt);
    }

    /**
     * Automix sample-accurate: IA (Librosa) + Pre-Scheduling Web Audio API.
     * setTimeout dispara inDeck.play(); crossfade/EQ usam audioContext.currentTime futuro.
     */
    async _runAutomixTransition(outDeck, inDeck, outId, inId, mixer, options = {}) {
        const { nextIndex = null, onScheduledComplete = null, immediate = false } = options;

        // Captura o token ANTES de qualquer `await`. O plano de transição
        // (análise de IA via IPC + Spotify) pode demorar segundos. Se durante
        // essa espera a faixa terminar sozinha, outro caminho (_onDeckEnded,
        // fallback "atEnd" do monitor, seek, skip manual) pode já ter
        // cancelado/realizado a transição chamando _cancelScheduledTransition(),
        // que incrementa this._scheduleToken pra sinalizar isso. Antes, o
        // token só era lido DEPOIS do await (tarde demais: já vinha o valor
        // já atualizado), então essa checagem nunca pegava o cancelamento. O
        // automix "atrasado" continuava, mostrava o OSD e agendava um
        // crossfade real por cima de uma transição que já tinha acontecido
        // por outro caminho — mexendo no EQ/crossfader de decks cujo papel
        // de saída/entrada já tinha mudado. É exatamente esse crossfade
        // fantasma que aparece "quando o OSD começa a rodar" e deixa o
        // áudio preso/mudo.
        const tokenAtStart = this._scheduleToken;

        const outTrack = this.queue[this.queueIndex];
        const inTrack = nextIndex != null
            ? this.queue[nextIndex]
            : (this.queue[this._getNextQueueIndex()] || this.queue[this.queueIndex + 1]);

        const manual = this._getManualTransitionOverride();
        const score = this._computeTransitionScore(outTrack, inTrack);
        const strategy = this._chooseTransitionStrategy(score);

        // Se ninguém salvou uma transição manual pra esse par específico
        // (editor de mix da playlist), o automix escolhe sozinho um dos
        // PRESETS nomeados — os mesmos do documento de referência (Automático,
        // Crossfade, Crescendo, Corte seco, Dissolver...) — em vez de aplicar
        // só um sweep de filtro genérico. Presets também são transições: essa
        // escolha reaproveita a mesma infraestrutura de execução
        // (_mapManualConfigToExecution) que já existia só pra transições
        // salvas manualmente, agora acionada pelo score automático de
        // compatibilidade (BPM/tonalidade/energia) entre as duas faixas.
        const autoPreset = (!manual && this._isMixIntelligenceEnabled())
            ? this._chooseAutomaticPreset(outTrack, inTrack, score, strategy)
            : null;

        const activeConfig = manual ? manual.config : autoPreset;
        let exec = activeConfig ? this._mapManualConfigToExecution(activeConfig) : null;

        // Exemplo aprendido (ver learned-transitions.js) — mesma hierarquia
        // de prioridade do override manual: só entra quando NÃO há uma
        // transição salva à mão pra este par. Um match EXATO (as duas
        // faixas já apareceram juntas num exemplo ensinado pelo usuário)
        // substitui a curva de Volume inteira; um match GENERALIZADO (par
        // nunca visto, mas parecido com um exemplo já aprendido) mistura a
        // curva real com o crossfade automático padrão, na proporção da
        // confiança — ver _scheduleLearnedCrossfade. Sem exemplo parecido o
        // bastante, learnedMatch é null e o preset automático escolhido
        // acima continua valendo sem nenhuma mudança (sem regressão).
        const learnedMatch = (!manual && this._isMixIntelligenceEnabled() && window.MixMaster?.LearnedTransitions)
            ? MixMaster.LearnedTransitions.findBestMatch(this.app, outTrack, inTrack)
            : null;
        if (learnedMatch) {
            const learnedExec = MixMaster.LearnedTransitions.buildExecFromLearnedEntry(
                learnedMatch.entry, learnedMatch.kind, learnedMatch.confidence
            );
            // Só a FORMA de Volume vem do exemplo aprendido — EQ/Filtro/
            // Efeitos continuam vindo do preset automático escolhido acima
            // (Fase 1: só a curva de Volume é harvestada de verdade).
            exec = exec
                ? { ...exec, volumeStyle: learnedExec.volumeStyle, learnedCurve: learnedExec.learnedCurve, learnedBlend: learnedExec.learnedBlend, learnedSource: learnedExec.learnedSource }
                : learnedExec;
        }

        const adaptive = !manual && this._isMixIntelligenceEnabled() && learnedMatch?.kind !== 'exact';
        const pairPolicy = adaptive ? MixMaster.TransitionPlanner.assessPair(outDeck,inDeck) : null;
        if (pairPolicy ? pairPolicy.shouldSync : (!manual || manual.config.beatMatch !== false)) {
            // preservePitch: true — ver deck.js#syncTo. "Match de beats" na
            // transição deve casar o BPM sem alterar o tom, não só quando o
            // usuário lembrou de ligar o Key Lock manualmente por fora.
            await inDeck.syncTo(outDeck, { preservePitch: true, tempoMultiplier: pairPolicy?.tempoMultiplier || 1 });
        }

        const plan = await this._buildAutomixPlan(outDeck, inDeck, outTrack, inTrack, { adaptive, policy: pairPolicy });
        if (plan.policy) exec = this._applyMusicalPolicy(exec, plan.policy);
        const filterStyle = exec ? exec.filterStyle : strategy.style;
        if (immediate) {
            plan.outroStart = outDeck.getCurrentTime();
            plan.duration = Math.min(plan.duration, 4);
        }

        // A transição pode ter sido cancelada/já realizada por outro caminho
        // enquanto aguardávamos a análise acima. Prosseguir agora mostraria o
        // OSD e agendaria um crossfade "fantasma" por cima de um estado que
        // já mudou (é essa a causa real do silêncio ao reaparecer o OSD).
        // Aborta silenciosamente, sem tocar em nenhum nó de áudio.
        if (tokenAtStart !== this._scheduleToken) {
            return;
        }
        if (plan.duration <= 0.01) {
            if (immediate) {
                await this._playDeckWithoutCancel(inDeck);
                await this._transitionGaplessCut(outId, inId, mixer);
                return;
            }
            return this._runGaplessTransition(outDeck, inDeck, outId, inId, options);
        }

        const { introStart, outroStart, duration } = plan;
        outDeck._cachedAutomixPlan = null;
        inDeck._cachedAutomixPlan = null;

        outDeck._automixTransitionStart = outroStart;
        inDeck._automixIntroStart = introStart;
        inDeck.pauseOffset = introStart;

        const rate = typeof outDeck._getEffectivePlaybackRate === 'function'
            ? outDeck._getEffectivePlaybackRate()
            : (outDeck.playbackRate || 1);
        let timeUntilTransition = (outroStart - outDeck.getCurrentTime()) / Math.max(rate, 0.01);
        if (timeUntilTransition < 0) timeUntilTransition = 0;

        const engine = this.app.engine || this.app.audioEngine;
        const ctxNow = engine.currentTime;
        const scheduleAt = ctxNow + timeUntilTransition;
        const endAt = scheduleAt + duration;
        this._pendingJoin = { inId, startAt: scheduleAt, duration, previousCrossfader: mixer.crossfaderPosition };
        this.lastPlan = { ...plan, from: outTrack?.name || outDeck.fileName, to: inTrack?.name || inDeck.fileName };
        const description = document.getElementById('automix-plan-status');
        if (description) description.textContent = `Mix estimado: saída aos ${outroStart.toFixed(1)}s; entrada aos ${introStart.toFixed(1)}s da próxima; sobreposição ${duration.toFixed(1)}s. Base: ${plan.source}.${plan.policy ? ` ${plan.policy.reason}.` : ''}`;

        console.log('[Automix] Pre-schedule sample-accurate', {
            introStart: introStart.toFixed(4),
            outroStart: outroStart.toFixed(4),
            transitionDurationSec: duration.toFixed(4),
            currentPlayableSec: outDeck.getCurrentTime().toFixed(4),
            timeUntilTransitionMs: (timeUntilTransition * 1000).toFixed(2),
            audioContextNow: ctxNow.toFixed(4),
            scheduleAt: scheduleAt.toFixed(4),
            crossfadeEndAt: endAt.toFixed(4),
            playbackRate: rate.toFixed(4),
            strategy: strategy.style,
            compatibilityScore: strategy.score,
            manualTransition: manual ? manual.config.preset : null,
            autoPreset: autoPreset ? autoPreset.name : null,
            learnedTransition: learnedMatch
                ? { kind: learnedMatch.kind, confidence: learnedMatch.confidence, id: learnedMatch.entry.id, label: learnedMatch.entry.label || null }
                : null
        });

        // O OSD é a ferramenta de debug do "Automix" (IA) — mesmo que uma
        // transição MANUAL reaproveite este mesmo agendador sample-accurate
        // (ver hasManualOverride em _executeTransition), ela não deve abrir
        // o OSD: pro usuário, "Automix" está desligado, e o overlay de debug
        // aparecendo do nada nesse caso é o bug relatado.
        if (this.enabled && localStorage.getItem('mixmaster_automix_debug') === 'true') {
            this._osd?.showSchedule({
                outDeck,
                inDeck,
                outroStart,
                introStart,
                duration,
                scheduleAt,
                endAt,
                ctxNowAtSchedule: ctxNow,
                initialTimeUntilSec: timeUntilTransition,
                rate,
                engine,
                immediate: timeUntilTransition <= 0
            });
        }

        // Outro já passou (análise IA demorou) — transição imediata
        if (timeUntilTransition <= 0) {
            const immediateDuration = Math.min(duration, 10);
            return this._scheduledPromise((resolve) => {
                const finish = () => {
                    if (tokenAtStart !== this._scheduleToken) {
                        resolve();
                        return;
                    }
                    this._scheduleCompleteTimeout = null;
                    this._osd?.setStatus('DONE');
                    this._osd?.hideAfter(5000);
                    if (onScheduledComplete) onScheduledComplete();
                    resolve();
                };

                if (!inDeck.isPlaying) {
                    this._playDeckWithoutCancel(inDeck);
                }
                // EQ agora é agendado SEMPRE que houver um estilo real (skipEq
                // só quando config.eq === 'nenhum'), independente da forma de
                // Volume escolhida — ANTES um Volume 'corte_central'/'nenhum'
                // com EQ configurado perdia o EQ silenciosamente, porque o
                // ramo hardCut nunca chamava _scheduleBassSwapEQ.
                if (!exec?.skipEq) {
                    this._scheduleBassSwapEQ(outId, inId, immediateDuration, mixer, ctxNow + 0.02, exec?.eqStyle);
                }
                const immediateBpm = outDeck?.getEffectiveBPM?.() || outDeck?.bpm || 120;
                this._scheduleVolumeEnvelope(outId, inId, mixer, ctxNow + 0.02, immediateDuration, exec?.volumeStyle, immediateBpm, exec?.learnedCurve, exec?.learnedBlend);
                this._scheduleFilterSweep(outId, inId, filterStyle, mixer, ctxNow + 0.02, immediateDuration);
                this._updateScheduledFaderState();
                if (exec?.effectVariant) {
                    const opts = this._effectTailOptions(exec.effectVariant, immediateDuration);
                    this._transitionTimer(() => this.app.effects?.playFxTail(outId, outDeck, opts), opts.triggerOffsetSec * 1000);
                }
                if (exec?.loopBeats) this._scheduleManualLoop(outDeck, exec.loopBeats, 0, immediateDuration);
                this._scheduleCompleteTimeout = setTimeout(finish, immediateDuration * 1000 + 80);
            });
        }

        return this._scheduledPromise((resolve) => {
            const finish = () => {
                if (tokenAtStart !== this._scheduleToken) {
                    resolve();
                    return;
                }
                this._schedulePlayTimeout = null;
                this._scheduleCompleteTimeout = null;
                this._osd?.setStatus('DONE');
                this._osd?.hideAfter(5000);
                if (onScheduledComplete) onScheduledComplete();
                resolve();
            };

            const triggerIncomingPlay = () => {
                this._schedulePlayTimeout = null;
                if (tokenAtStart !== this._scheduleToken) return;
                this._osd?.setStatus('PLAY IN');
                if (!inDeck.isPlaying) {
                    console.log('[Automix] inDeck.play() agendado com precisão de sample', {
                        leadBeforeOutroMs: (timeUntilTransition * 1000).toFixed(2),
                        introStartSec: introStart.toFixed(4),
                        scheduledCrossfadeAt: scheduleAt.toFixed(4)
                    });
                    // `when: scheduleAt` — o início REAL do áudio é agendado no
                    // relógio do AudioContext, não no instante em que este
                    // callback do setTimeout roda (ver deck.js#play). Isso é o
                    // que torna o join sample-accurate mesmo se este timer
                    // disparar um pouco cedo ou atrasado (jitter do main
                    // thread) — a folga de 250ms abaixo existe exatamente pra
                    // dar margem a esse jitter sem passar de scheduleAt.
                    this._playDeckWithoutCancel(inDeck, { when: scheduleAt });
                }
            };

            // Mesma correção do ramo imediato acima: EQ agora agenda sempre
            // que houver estilo real, independente da forma de Volume.
            if (!exec?.skipEq) {
                this._scheduleBassSwapEQ(outId, inId, duration, mixer, scheduleAt, exec?.eqStyle);
            }
            const scheduledBpm = outDeck?.getEffectiveBPM?.() || outDeck?.bpm || 120;
            this._scheduleVolumeEnvelope(outId, inId, mixer, scheduleAt, duration, exec?.volumeStyle, scheduledBpm, exec?.learnedCurve, exec?.learnedBlend);
            this._scheduleFilterSweep(outId, inId, filterStyle, mixer, scheduleAt, duration);
            this._updateScheduledFaderState();
            if (exec?.effectVariant) {
                const opts = this._effectTailOptions(exec.effectVariant, duration);
                const tailDelayMs = Math.max(0, (scheduleAt - ctxNow + opts.triggerOffsetSec) * 1000);
                this._transitionTimer(() => this.app.effects?.playFxTail(outId, outDeck, opts), tailDelayMs);
            }
            if (exec?.loopBeats) {
                this._scheduleManualLoop(outDeck, exec.loopBeats, timeUntilTransition, duration);
            }

            // Folga de segurança ampliada de 30ms pra 250ms: como a precisão do
            // início agora vem de `when` (não de quando este setTimeout de
            // fato dispara), não há mais motivo pra cortar em cima da hora —
            // só precisa disparar ANTES de scheduleAt, com margem suficiente
            // pra absorver jitter do main thread (GC, decode, etc).
            const playLeadSec = Math.max(0, timeUntilTransition - 1);
            this._schedulePlayTimeout = setTimeout(triggerIncomingPlay, playLeadSec * 1000);

            const completeDelayMs = Math.max(0, (scheduleAt - ctxNow + duration) * 1000 + 30);
            this._scheduleCompleteTimeout = setTimeout(finish, completeDelayMs);
        });
    }

    /**
     * Junção gapless sample-accurate ("Reprodução sem pausa" sem Automix/mix
     * de playlist inteligente ativos, e sem transição manual salva pro par):
     * SEM curva de ganho nenhuma — decisão consciente: "sem pausa" deve
     * soar como um corte exato, não como um crossfade curtinho disfarçado.
     * O ponto central: outDeck já sabe seu PRÓPRIO horário de parada desde
     * que começou a tocar (ver Deck#getScheduledStopTime, calculado a partir
     * de startTime em deck.js#_scheduleTrimEndStop) — em vez de cada lado
     * ler `engine.currentTime` num instante ligeiramente diferente (a causa
     * original do "seco" mesmo com sem-pausa ligado), lemos esse ÚNICO valor
     * já agendado e passamos pro play() do inDeck — os dois lados da junção
     * compartilham exatamente o mesmo número no relógio do AudioContext.
     */
    _runGaplessTransition(outDeck, inDeck, outId, inId, options = {}) {
        const { onScheduledComplete = null } = options;
        const tokenAtStart = this._scheduleToken;
        const engine = this.app.engine || this.app.audioEngine;

        const stopAt = outDeck.getScheduledStopTime();
        // Sem parada agendada pra ler (ex: loop ativo no deck de saída) —
        // não há valor confiável pra sincronizar os dois lados; o fallback
        // reativo do monitor (_startMonitor) continua cobrindo esse caso.
        if (stopAt == null) return Promise.resolve();
        this._pendingJoin = { inId, startAt: stopAt, duration: 0, previousCrossfader: this.app.mixer?.crossfaderPosition ?? 50 };

        return this._scheduledPromise((resolve) => {
            const finish = () => {
                if (tokenAtStart !== this._scheduleToken) { resolve(); return; }
                this._scheduleCompleteTimeout = null;
                if (onScheduledComplete) onScheduledComplete();
                resolve();
            };

            const triggerIncomingPlay = () => {
                this._schedulePlayTimeout = null;
                if (tokenAtStart !== this._scheduleToken) return;
                if (!inDeck.isPlaying) {
                    this._playDeckWithoutCancel(inDeck, { when: stopAt });
                }
            };

            const mixer = this.app.mixer;
            const outChain = mixer?.decks?.[outId];
            const inChain = mixer?.decks?.[inId];
            // O degrau do crossfader (quem fica audível, A ou B) precisa
            // acontecer no MESMO instante `stopAt` — não "agora" quando este
            // código roda (que é ~250ms ANTES de stopAt, ver leadSec abaixo).
            // ANTES esta chamada usava mixer.setCrossfader(), que aplica a
            // mudança de imediato via setTargetAtTime(..., now, ...) — ou
            // seja, mutava o deck de saída ~250ms cedo demais, criando
            // exatamente o buraco de silêncio prematuro que essa correção
            // inteira existe pra eliminar. Agenda-se aqui, direto nos
            // AudioParams, como automação futura (mesmo princípio de
            // source.start(when)): a precisão vem do relógio do
            // AudioContext, não de quando o JS executa esta linha.
            if (outChain && inChain) {
                const nowCf = engine.currentTime;
                const jumpAt = Math.max(nowCf, stopAt);
                outChain.crossfaderGain.gain.cancelScheduledValues(nowCf);
                inChain.crossfaderGain.gain.cancelScheduledValues(nowCf);
                outChain.crossfaderGain.gain.setValueAtTime(outChain.crossfaderGain.gain.value, nowCf);
                inChain.crossfaderGain.gain.setValueAtTime(inChain.crossfaderGain.gain.value, nowCf);
                outChain.crossfaderGain.gain.setValueAtTime(0, jumpAt);
                inChain.crossfaderGain.gain.setValueAtTime(1, jumpAt);
            }
            if (mixer) {
                // Só o estado/UI (posição do slider) — não afeta o áudio, que já
                // foi agendado com precisão acima. Mesmo padrão de
                // _scheduleCrossfade: atualiza a posição mostrada na hora de
                // AGENDAR, não espera o instante real chegar.
                mixer.crossfaderPosition = inId === 'A' ? 0 : 100;
                const crossfaderEl = document.getElementById('crossfader');
                if (crossfaderEl) crossfaderEl.value = mixer.crossfaderPosition;
            }

            // Mesma folga de segurança do automix (ver _runAutomixTransition):
            // dispara o setTimeout com antecedência, não em cima da hora — a
            // precisão do INÍCIO real vem de `when` no play(), não de quando
            // este timer efetivamente roda, contanto que rode antes de stopAt.
            this._updateScheduledFaderState();
            const now = engine.currentTime;
            const leadSec = Math.max(0, (stopAt - now) - 1);
            this._schedulePlayTimeout = setTimeout(triggerIncomingPlay, leadSec * 1000);

            const completeDelayMs = Math.max(0, (stopAt - now) * 1000 + 30);
            this._scheduleCompleteTimeout = setTimeout(finish, completeDelayMs);
        });
    }

    async _scheduleAutomixIfReady() {
        const smartMode = this._isMixIntelligenceEnabled() || !!this._getManualTransitionOverride();
        if (!(smartMode || this.gaplessEnabled) || this.isTransitioning || this._preloadJob) return;

        const nextIndex = this._getNextQueueIndex();
        if (nextIndex < 0) return;
        if (this._automixScheduledForIndex === nextIndex) return;

        const outDeck = this._getDeck(this.activeDeck);
        const inDeck = this._getDeck(this.incomingDeck);
        if (!outDeck?.isPlaying || outDeck.loopActive || !inDeck?.buffer || !inDeck.playableDuration) return;

        const nextTrack = this.queue[nextIndex];
        const loaded = inDeck.fileName === nextTrack.fullName || inDeck.fileName === nextTrack.name;
        if (!loaded) return;

        // Gapless puro só agenda com precisão se outDeck já conhece seu
        // próprio instante exato de parada — sem isso (loop ativo, etc.) não
        // há valor confiável pra sincronizar os dois lados; deixa pro
        // fallback reativo do monitor, como sempre funcionou.
        if (!smartMode && outDeck.getScheduledStopTime() == null) return;

        this._automixScheduledForIndex = nextIndex;
        // Cobre a janela entre reservar o índice e _runAutomixTransition
        // terminar de aguardar a análise assíncrona (ver comentário em
        // _shouldDeferToScheduledAutomix). Fica true por toda a duração
        // desta função — inclusive depois que os setTimeout de agendamento
        // já existem, o que é redundante mas inofensivo.
        this._automixScheduling = true;
        const scheduleToken = this._scheduleToken;
        const outId = this.activeDeck;
        const inId = this.incomingDeck;

        console.log(`[Automix] Agendando transição ${smartMode ? 'inteligente' : 'gapless'} (faixa carregada no deck)`, {
            nextIndex,
            outId,
            inId,
            track: nextTrack.name
        });

        const onScheduledComplete = () => {
            if (this.isTransitioning) return;
            this.isTransitioning = true;
            try {
                this._finalizeTransitionState(nextIndex, outId, inId);
            } finally {
                this.isTransitioning = false;
            }
        };

        try {
            if (smartMode) {
                await this._runAutomixTransition(outDeck, inDeck, outId, inId, this.app.mixer, {
                    nextIndex,
                    onScheduledComplete
                });
            } else {
                await this._runGaplessTransition(outDeck, inDeck, outId, inId, { onScheduledComplete });
            }
        } catch (err) {
            console.error('[Automix] Falha ao agendar transição', err);
            this._automixScheduledForIndex = -1;
        } finally {
            if (scheduleToken === this._scheduleToken) this._automixScheduling = false;
            if (scheduleToken === this._scheduleToken && this._automixScheduledForIndex === nextIndex && !this._scheduleCompleteTimeout) {
                this._automixScheduledForIndex = -1;
            }
        }
    }

    async _loadSpotifyAnalysis(outDeck, inDeck) {
        const spotify = this.app.spotify;
        if (!spotify?.isAvailable) return;

        const loadForDeck = async (deck, track) => {
            const spotifyId = deck.spotifyId || track?._spotifyEntry?.spotifyId || track?.spotifyId;
            if (!spotifyId || deck.spotifyAnalysis) return;
            deck.spotifyAnalysis = await spotify.getAudioAnalysisCached(spotifyId);
        };

        const outTrack = this.queue[this.queueIndex];
        const inTrack = this.queue[this._getNextQueueIndex()] || this.queue[this.queueIndex + 1];

        await Promise.all([
            loadForDeck(outDeck, outTrack),
            loadForDeck(inDeck, inTrack)
        ]);
    }

    _findIntroSection(sections) {
        if (!sections?.length) return null;
        const early = sections.filter(s => s.start < 60);
        const pool = early.length ? early : sections.slice(0, 2);
        return pool.reduce((best, s) => {
            if (!best) return s;
            return s.loudness < best.loudness ? s : best;
        }, null) || sections[0];
    }

    _findOutroSection(sections, duration) {
        if (!sections?.length) return null;
        const lateStart = duration * 0.65;
        const late = sections.filter(s => s.start >= lateStart);
        const pool = late.length ? late : sections.slice(-2);
        return pool.reduce((best, s) => {
            if (!best) return s;
            return s.loudness < best.loudness ? s : best;
        }, null) || sections[sections.length - 1];
    }

    _sectionToPlayableTime(deck, sectionStart) {
        return Math.max(0, Math.min(sectionStart - deck.trimStart, deck.playableDuration));
    }

    // "Mix entre faixas" (pl.mixEnabled) ligado na playlist ativa dá acesso à
    // MESMA inteligência do toggle global "Automix" (score de BPM/tom/energia
    // escolhendo o preset por par — ver _chooseAutomaticPreset — e o
    // pré-agendamento sample-accurate) — não só ao crossfade genérico de
    // `crossfadeDuration`. ANTES só `this.enabled` (o toggle "Automix"/IA)
    // dava acesso a isso; ligar "Mix entre faixas" e deixar os pares em
    // "Automático" (o padrão, sem precisar abrir/salvar cada par — ver
    // playlists.js#getTransitionConfig) não tinha NENHUM efeito na
    // reprodução, porque nada disso era lido fora da tela de edição. Esta
    // função central substitui todo uso solto de `this.enabled` que decidia
    // "a transição deve ser inteligente?" (agendamento sample-accurate,
    // escolha automática de preset, etc.) — uma transição salva manualmente
    // pra um par específico continua sendo checada à parte via
    // _getManualTransitionOverride(), não aqui.
    _isMixIntelligenceEnabled() {
        return this.enabled || !!this.app.playlists?.getActivePlaylist?.()?.mixEnabled;
    }

    // ============================================================
    // MIXAGEM MANUAL — se o par atual (outTrack -> inTrack) tem uma
    // transição salva na playlist ativa (ver playlists.js), ela tem
    // prioridade sobre a estratégia automática calculada acima.
    // ============================================================
    _getManualTransitionOverride() {
        const outTrack = this.queue[this.queueIndex];
        const nextIdx = this._getNextQueueIndex();
        const inTrack = nextIdx >= 0 ? this.queue[nextIdx] : (this.queue[this.queueIndex + 1] || null);
        const pl = this.app.playlists?.getActivePlaylist?.();
        if (!pl || !outTrack || !inTrack) return null;

        const key = `${outTrack.id}::${inTrack.id}`;
        const config = pl.transitions?.[key];
        if (!config) return null; // nada salvo pra este par — usa o automix inteligente normal

        const bpm = this._getDeck(this.activeDeck)?.getEffectiveBPM?.() || outTrack.outroBpm || outTrack.bpm || 120;
        const durationSec = config.preset === 'sem_transicao'
            ? 0
            : this.app.playlists.transitionBarsToSeconds(config.durationBars || 2, bpm);

        return { config, durationSec };
    }

    // Mesma ideia de _getManualTransitionOverride() acima, mas consultando
    // learned-transitions.js em vez da playlist ativa — usado por
    // _getTransitionOverlapDuration() pra decidir a duração real de um
    // exemplo aprendido EXATO. Independente/redundante com o lookup feito
    // em _runAutomixTransition (mesmo padrão já usado pelo par
    // manual/score/estratégia, cada função re-deriva outTrack/inTrack do
    // zero em vez de receber estado emprestado de outro lugar).
    _getLearnedExactMatch() {
        if (!window.MixMaster?.LearnedTransitions) return null;
        const outTrack = this.queue[this.queueIndex];
        const nextIdx = this._getNextQueueIndex();
        const inTrack = nextIdx >= 0 ? this.queue[nextIdx] : (this.queue[this.queueIndex + 1] || null);
        if (!outTrack || !inTrack) return null;
        return MixMaster.LearnedTransitions.findExactMatch(outTrack, inTrack);
    }

    // Traduz os parâmetros salvos (volume/eq/filtro/efeitos) pra chamadas de
    // execução já existentes no automix — reaproveita toda a infraestrutura
    // de agendamento sample-accurate, só troca QUAL função tocar.
    _mapManualConfigToExecution(config) {
        const hardCut = config.preset === 'sem_transicao'
            || config.volume === 'corte_central'
            || config.volume === 'nenhum';
        // Mantido só pra prévia (previewTransition ainda lê exec.hardCut pra
        // decidir a duração do fade simplificado). A transição AO VIVO não
        // lê mais isto — usa volumeStyle direto (ver _scheduleVolumeEnvelope).
        // 'sobrepor_1_compasso' não entra mais aqui: ganhou agendamento
        // próprio (_scheduleBoundedOverlap), já que "1 compasso" é uma janela
        // limitada, diferente do overlap pela transição inteira que
        // 'sobrepor' puro faz.
        const overlap = config.volume === 'sobrepor';
        return {
            hardCut,
            overlap,
            // Chave crua de Volume (gradual, fade_saida_rapida, fade_corte,
            // corte_fade, fade_in_out, fade_1_compasso, sobrepor_1_compasso,
            // sobrepor, corte_central, nenhum) pra _scheduleVolumeEnvelope
            // escolher a FORMA de curva certa — antes 5 das 9 opções caíam
            // todas no mesmo crossfade equal-power genérico, sem nenhuma
            // diferença sonora entre si (ver diagnóstico).
            volumeStyle: config.volume,
            skipEq: config.eq === 'nenhum',
            // Repassa a chave crua de EQ (troca_grave_central, fim_troca_graves,
            // corte_rapido_graves, corte_longo_graves, fade_out_graves,
            // tres_bandas...) pra _scheduleBassSwapEQ escolher a JANELA de
            // tempo certa dentro da transição — antes toda opção de EQ
            // (exceto "Nenhum") executava a mesmíssima rampa linear inteira.
            eqStyle: config.eq,
            // Repassa a chave crua do filtro (hp_in_hp_out, hp_in_lp_out,
            // hp_metade_saida, ruido_final, lp_in_hp_out, nenhum) direto pra
            // _computeFilterSweepPlan() — ANTES isto passava por um mapa que
            // achatava as 6 opções em só 3 comportamentos ('blend'/'rise'/
            // 'cut'), então até 4 opções com nomes/descrições diferentes no
            // dropdown soavam idênticas (ver diagnóstico).
            filterStyle: config.filter || 'nenhum',
            // 'nenhum' vira null (sem cauda de efeito); qualquer outro valor
            // carrega consigo QUAL variante usar — cada uma tem timing/decaimento
            // próprios, ver _effectTailOptions().
            effectVariant: config.effects && config.effects !== 'nenhum' ? config.effects : null,
            // Quantidade de batidas pra travar em loop a faixa que está saindo
            // durante a janela de transição (0 = sem loop). Ver _scheduleManualLoop().
            loopBeats: config.loop > 0 ? config.loop : 0
        };
    }

    // Cauda de eco proporcional à duração da transição — usada pelas 3
    // variantes "saída Xy com eco final" (½, ¾ ou toda a saída, ver doc). O
    // nome descreve QUANTO da saída fica coberto por eco, então a cauda
    // (tailDurationSec) escala com a fração, terminando junto com o fim da
    // transição (mesma lógica de triggerOffsetSec dos reverbs "_final"
    // acima). Clampada entre 1.2s (mínimo aceito por playFxTail) e 6s (pra
    // não virar um buffer gigante em transições longas de até 24s).
    _proportionalEcoTail(durationSec, frac) {
        const tailDurationSec = MixMaster.Utils.clamp(durationSec * frac, 1.2, 6);
        return { tailDurationSec, triggerOffsetSec: Math.max(0, durationSec - tailDurationSec) };
    }

    // Traduz cada variante de "Efeitos" (config.effects) num conjunto concreto
    // de parâmetros pro playFxTail: QUAL efeito usar (reverb/echo), QUANTO tempo
    // de cauda gravar, QUANDO disparar dentro da janela de transição (em
    // segundos, relativo ao início da transição — scheduleAt) e, pras variantes
    // de eco/atraso, QUANTO feedback usar (feedbackAmount — ver playFxTail).
    //   reverb_central      -> dispara no meio da transição, decaimento natural
    //   reverb_corte_final  -> dispara perto do fim, mas corta a cauda de forma abrupta
    //   reverb_final        -> dispara perto do fim, com decaimento natural e longo
    //   *_saida_eco (½/¾/1) -> eco "natural" cobrindo uma fração crescente da
    //                          saída, decaimento longo — soa como uma cauda que
    //                          se dissolve, não como um corte.
    //   *_corte_eco (½/¾/1) -> eco disparado perto do PONTO DE CORTE, mais
    //                          repiques (feedbackAmount alto) — cauda "densa".
    //   *_corte_atraso (½/¾) -> mesma ideia do corte_eco, mas com MENOS
    //                          feedback (1-2 repiques nítidos, tipo slapback,
    //                          não uma "lavagem" de eco) e decaimento mais curto
    //                          — é isso que diferencia "atraso" de "eco" na doc.
    // Antes só 'meio_corte_eco' existia; as outras 7 variantes de Eco/Delay
    // documentadas (metade da subcategoria inteira) não tinham execução —
    // inclusive 'meio_saida_eco', que é o efeito que o preset Dissolver usa.
    _effectTailOptions(variant, durationSec) {
        const table = {
            reverb_central: {
                variant, tailDurationSec: 1.5, decaySec: 3.0,
                triggerOffsetSec: Math.max(0, durationSec * 0.5 - 0.75)
            },
            reverb_corte_final: {
                variant, tailDurationSec: 1.2, decaySec: 0.15,
                triggerOffsetSec: Math.max(0, durationSec - 1.2)
            },
            reverb_final: {
                variant, tailDurationSec: 1.5, decaySec: 3.0,
                triggerOffsetSec: Math.max(0, durationSec - 1.5)
            },
            meio_saida_eco: {
                variant, decaySec: 2.6, feedbackAmount: 0.40,
                ...this._proportionalEcoTail(durationSec, 0.5)
            },
            saida_3_4_eco: {
                variant, decaySec: 3.0, feedbackAmount: 0.40,
                ...this._proportionalEcoTail(durationSec, 0.75)
            },
            saida_total_eco: {
                variant, decaySec: 3.4, feedbackAmount: 0.42,
                ...this._proportionalEcoTail(durationSec, 1.0)
            },
            meio_corte_eco: {
                variant, tailDurationSec: 1.8, decaySec: 4.0, feedbackAmount: 0.42,
                triggerOffsetSec: Math.max(0, durationSec - 1.0)
            },
            corte_3_4_eco: {
                variant, tailDurationSec: 2.6, decaySec: 4.0, feedbackAmount: 0.44,
                triggerOffsetSec: Math.max(0, durationSec - 1.3)
            },
            corte_total_eco: {
                variant, tailDurationSec: 3.2, decaySec: 4.2, feedbackAmount: 0.46,
                triggerOffsetSec: Math.max(0, durationSec - 1.6)
            },
            meio_corte_atraso: {
                variant, tailDurationSec: 1.6, decaySec: 0.9, feedbackAmount: 0.15,
                triggerOffsetSec: Math.max(0, durationSec - 0.9)
            },
            corte_3_4_atraso: {
                variant, tailDurationSec: 2.2, decaySec: 1.1, feedbackAmount: 0.15,
                triggerOffsetSec: Math.max(0, durationSec - 1.2)
            }
        };
        return table[variant] || table.reverb_final;
    }

    // Ativa o loop automático da faixa que está saindo bem no início da janela
    // de transição — mesma técnica de "esticar" um trecho instrumental (drum
    // break, groove neutro) enquanto a próxima faixa entra por cima — e
    // desativa ao final da janela pra não deixar o deck preso em loop depois
    // que a transição (e o fade da faixa) já tiverem terminado.
    _scheduleManualLoop(outDeck, beats, leadSec, durationSec) {
        if (!beats) return;
        const startDelayMs = Math.max(0, leadSec * 1000 - 20);
        this._transitionTimer(() => {
            // auto:true — deixa o deck guardar (e depois devolver, em
            // disableAutoLoop) um loop manual que o usuário já tivesse
            // configurado nesse deck, em vez de sobrescrever pra sempre.
            if (outDeck.isPlaying) this._withInternalTransport(() => outDeck.setAutoLoop(beats, { auto: true }));
        }, startDelayMs);

        const stopDelayMs = startDelayMs + Math.max(0, durationSec) * 1000 + 40;
        this._transitionTimer(() => outDeck.disableAutoLoop?.(), stopDelayMs);
    }

    _computeAutomixDuration(outDeck, inDeck) {
        return this._getTransitionOverlapDuration(outDeck, inDeck);
    }

    // ============================================================
    // INTELIGÊNCIA DA TRANSIÇÃO — score de compatibilidade do par
    // atual (outTrack -> inTrack) e escolha de estratégia/duração.
    // Mesma lógica de pontuação da ordenação "Umbra" (playlists.js),
    // aplicada aqui pra decidir COMO transicionar, não só a ordem.
    // ============================================================
    _computeTransitionScore(outTrack, inTrack) {
        if (!outTrack || !inTrack) return 0;
        let score = 0;

        const curBpm = outTrack.outroBpm || outTrack.bpm;
        const candBpm = inTrack.introBpm || inTrack.bpm;
        if (curBpm > 0 && candBpm > 0) {
            const bpmDiff = Math.abs(candBpm - curBpm);
            const bpmRatio = candBpm / curBpm;
            if (bpmDiff < curBpm * 0.03) score += 40;
            else if (bpmDiff < curBpm * 0.06) score += 25;
            else if (bpmDiff < curBpm * 0.10) score += 10;
            if (Math.abs(bpmRatio - 2) < 0.05 || Math.abs(bpmRatio - 0.5) < 0.05) score += 20;

            // Tiebreaker contínuo — mesma correção aplicada em playlists.js:
            // os degraus acima só pontuam dentro de 10% de diferença; fora
            // disso, todo par "longe" empatava em 0 e a escolha de estratégia/
            // preset (_chooseTransitionStrategy/_chooseAutomaticPreset) parava
            // de refletir qual dos dois é realmente MENOS incompatível. Teto
            // (9) abaixo do menor degrau (10), só desempata sem inverter a
            // prioridade dos degraus.
            const bpmRelDiff = Math.min(1, bpmDiff / curBpm);
            score += 9 * (1 - bpmRelDiff);
        }

        const curKey = outTrack.key && outTrack.key !== '--' ? outTrack.key : null;
        const candKey = inTrack.key && inTrack.key !== '--' ? inTrack.key : null;
        if (curKey && candKey) {
            // Mesma lógica de confiança aplicada em playlists.js:
            // _scoreTrackCompatibility — keyConfidence null (Spotify/faixa
            // sem o campo) vale confiança máxima; abaixo de 0.5 de
            // correlação do chromagram, o bônus de harmonia é atenuado.
            const trustOf = (conf) => (conf == null) ? 1 : MixMaster.Utils.clamp(conf / 0.5, 0, 1);
            const trust = Math.min(trustOf(outTrack.keyConfidence), trustOf(inTrack.keyConfidence));
            if (curKey === candKey) score += 35 * trust;
            else if (MixMaster.Utils.areKeysCompatible(curKey, candKey)) score += 30 * trust;
        }

        const curEnergy = outTrack.outroEnergy ?? outTrack.energy;
        const candEnergy = inTrack.introEnergy ?? inTrack.energy;
        if (curEnergy != null && candEnergy != null) {
            const energyDiff = Math.abs(curEnergy - candEnergy);
            if (energyDiff < 0.15) score += 15;
            else if (energyDiff < 0.3) score += 8;
            // Mesmo raciocínio do tiebreaker de BPM. Teto (7) abaixo do
            // menor degrau (8).
            score += 7 * (1 - Math.min(1, energyDiff));
        }

        // Vibe (embedding de áudio, ex: YAMNet) — o mesmo termo usado na
        // ordenação inteligente de playlists.js/library.js, agora também
        // influenciando COMO o automix transiciona ao vivo. Faixas sem
        // embedding calculado ainda (cosineSimilarity devolve null) não
        // contribuem esse termo — degrada de volta pro score de sempre.
        const vibeSim = MixMaster.Utils.cosineSimilarity(outTrack.embedding, inTrack.embedding);
        if (vibeSim !== null) {
            const vibeWeight = this.app.playlists?.vibeWeight ?? MixMaster.PlaylistManager.DEFAULT_VIBE_WEIGHT;
            score += Math.max(0, vibeSim) * vibeWeight;
        }

        return score;
    }

    // Score alto (>=70): faixas já "combinam" — transição longa e suave,
    // sem mascarar nada (blend). Score médio: build-up com filtro (rise).
    // Score baixo (<35): faixas pouco compatíveis — transição mais curta
    // e um sweep de filtro mais agressivo pra disfarçar o choque (cut).
    _chooseTransitionStrategy(score) {
        if (score >= 70) return { style: 'blend', durationMultiplier: 1.3, score };
        if (score >= 35) return { style: 'rise', durationMultiplier: 1.0, score };
        return { style: 'cut', durationMultiplier: 0.65, score };
    }

    // ============================================================
    // PRESETS AUTOMÁTICOS — quando o par atual não tem uma transição
    // salva manualmente na playlist, o automix escolhe sozinho um dos
    // presets NOMEADOS (mesmos do editor de mix / da referência do
    // Spotify: Crossfade, Mistura suave, Afterglow, Automático,
    // Crescendo, Onda grave, Dissolver, Surgir, Corte seco) em vez de só
    // aplicar um sweep de filtro genérico. Cada entrada já está no
    // formato que _mapManualConfigToExecution() sabe traduzir pra
    // execução real (volume/eq/filter/effects/loop) — a mesma
    // infraestrutura usada pelas transições configuradas à mão no editor.
    // Presets também são transições; só a ESCOLHA de qual usar é que
    // passa a ser automática, guiada pelo score de compatibilidade
    // (BPM/tonalidade/energia) do par atual.
    // ============================================================
    // Fonte ÚNICA de verdade: cada entrada abaixo só referencia a CHAVE do
    // preset canônico em playlists.js (TRANSITION_PRESETS) — nunca duplica
    // volume/eq/filtro/efeitos/loop inline. ANTES este catálogo tinha uma
    // cópia solta desses valores, que foi divergindo aos poucos do preset
    // "de verdade" (o mesmo que aparece no editor de mix):
    //   • "Automático" e "Crescendo" aqui usavam filter: 'hp_in_hp_out',
    //     enquanto o preset real dos dois é 'lp_in_hp_out';
    //   • "Crescendo" aqui tinha loop: 4, o preset real tem loop: 0;
    //   • "Dissolver" aqui tinha effects: 'reverb_corte_final', o preset
    //     real tem effects: 'nenhum';
    //   • "Afterglow" aqui tinha effects: 'reverb_final', o preset real tem
    //     effects: 'reverb_central'.
    // Resultado: o MESMO preset soava diferente dependendo de ter sido
    // escolhido pelo Automix (IA) sozinho ou pelo usuário no editor de mix.
    // Referenciar a chave em vez de duplicar o objeto torna essa divergência
    // estruturalmente impossível — não tem como os dois voltarem a divergir.
    _getAutomaticPresetCatalog() {
        const byKey = (key) => {
            const preset = MixMaster.PlaylistManager.TRANSITION_PRESETS[key];
            return { name: preset.label, preset: key, ...preset };
        };
        return {
            // score >= 70 — faixas já combinam, transição longa e suave.
            blend: [byKey('crossfade'), byKey('mistura_suave'), byKey('afterglow')],
            // score 35-69 — compatibilidade média, build-up com filtro.
            rise: [byKey('automatico'), byKey('crescendo'), byKey('onda_grave')],
            // score < 35 — faixas pouco compatíveis, disfarça com filtro
            // agressivo e transição mais curta (ou desiste de disfarçar).
            cut: [byKey('dissolver'), byKey('surgir'), byKey('corte_seco')]
        };
    }

    _chooseAutomaticPreset(outTrack, inTrack, score, strategy) {
        const catalog = this._getAutomaticPresetCatalog();
        const bucket = catalog[strategy.style] || catalog.rise;

        const curBpm = outTrack?.outroBpm || outTrack?.bpm || 0;
        const candBpm = inTrack?.introBpm || inTrack?.bpm || 0;
        const isHalfOrDoubleBpm = curBpm > 0 && candBpm > 0
            && (Math.abs(candBpm / curBpm - 2) < 0.05 || Math.abs(candBpm / curBpm - 0.5) < 0.05);

        const curEnergy = outTrack?.outroEnergy ?? outTrack?.energy ?? null;
        const candEnergy = inTrack?.introEnergy ?? inTrack?.energy ?? null;
        const energyRising = curEnergy != null && candEnergy != null && (candEnergy - curEnergy) > 0.1;
        const energyFalling = curEnergy != null && candEnergy != null && (curEnergy - candEnergy) > 0.1;

        if (strategy.style === 'blend') {
            // Energia caindo (próxima faixa mais "calma"): deixa uma cauda
            // de reverb se dissolvendo por cima em vez de cortar seco.
            if (energyFalling) return bucket[2]; // Afterglow
            // As duas com energia parecida e alta: mistura as 3 bandas.
            if (curEnergy != null && curEnergy >= 0.6) return bucket[1]; // Mistura suave
            return bucket[0]; // Crossfade
        }

        if (strategy.style === 'rise') {
            // BPM em relação de dobro/metade (ex: 65 vs 130): trava um loop
            // curto na saída pra "ganhar tempo" até uma frase melhor.
            if (isHalfOrDoubleBpm) return bucket[1]; // Crescendo
            // Salto de energia pra cima: build clássico de filtro.
            if (energyRising) return bucket[2]; // Onda grave
            return bucket[0]; // Automático
        }

        // cut: faixas pouco compatíveis.
        // Score muito baixo — nem tenta disfarçar, corte seco de verdade.
        if (score < 12) return bucket[2]; // Corte seco
        if (energyRising) return bucket[1]; // Surgir
        return bucket[0]; // Dissolver
    }

    // ============================================================
    // PRÉVIA VISUAL (painel de waveform empilhada — ver waveform.js
    // #renderStackedWaveforms / ui.js#_bindTransitionEditor). Este painel
    // é uma seção HTML separada do modal de edição (#transition-editor,
    // não #transition-editor-modal) — mostra o que os decks A/B fariam
    // AGORA, sem depender de nenhuma playlist/preset salvo. ANTES ele
    // desenhava só uma curva linear "simulada" (ver comentário antigo em
    // renderStackedWaveforms), sem nenhuma relação com o que a transição
    // real ia soar — nem as 4 cores documentadas (Volume azul/EQ amarelo/
    // Filtro rosa/Efeitos cinza), só duas linhas genéricas (uma por lado).
    // Os métodos abaixo NÃO agendam nada nem tocam nenhum nó de áudio —
    // só calculam, reaproveitando exatamente as mesmas funções puras que
    // decidem o som de verdade (_computeTransitionScore,
    // _chooseTransitionStrategy, _chooseAutomaticPreset,
    // _mapManualConfigToExecution, _volumeWarpFns, _eqRampWindow,
    // _computeFilterSweepPlan, _effectTailOptions), então o desenho fica
    // garantidamente fiel ao que o Automix executaria.
    // Limitação consciente: não consulta _getManualTransitionOverride()
    // porque este painel não sabe a qual playlistId/fromId/toId os decks
    // atuais correspondem (ele só enxerga os decks, não a playlist) —
    // sempre mostra o caminho AUTOMÁTICO, mesmo que exista uma transição
    // salva manualmente pra esse par específico em alguma playlist.
    // ============================================================

    _applyMusicalPolicy(exec, policy) {
        // Transparent automatic transitions: do not introduce unsolicited
        // loops, echoes or filter sweeps to hide an incompatible pair.
        return { ...exec, hardCut: false, overlap: false,
            volumeStyle: exec?.learnedCurve ? exec.volumeStyle : 'gradual',
            skipEq: policy.mode === 'short', eqStyle: 'troca_grave_suave',
            filterStyle: 'nenhum', effectVariant: null, loopBeats: 0 };
    }

    getPreviewExecutionPlan(outDeck, inDeck) {
        if (!outDeck?.bpm || !inDeck?.bpm) return null;

        const score = this._computeTransitionScore(outDeck, inDeck);
        const strategy = this._chooseTransitionStrategy(score);
        const policy = MixMaster.TransitionPlanner.assessPair(outDeck,inDeck);
        return { exec: this._applyMusicalPolicy(null,policy), policy,
            presetLabel: policy.mode === 'short' ? 'Passagem curta' : 'Mix suave', strategyStyle: strategy.style, score };
    }

    // Gera curvas normalizadas (0–1, `samples` pontos ao longo de
    // durationSec) por categoria, pra desenho. `volume` sempre vem
    // preenchido; `eq`/`filter`/`effects` vêm `null` quando a categoria é
    // 'nenhum' (sem curva pra desenhar = sem processamento, corretamente).
    getPreviewCurves(exec, durationSec, bpm, samples = 64) {
        const dur = Math.max(0.1, durationSec || 0.1);
        const step = dur / (samples - 1);
        const t = (i) => i * step;

        const W = this._volumeWarpFns();
        const oneBarSec = 4 * (60 / MixMaster.Utils.clamp(bpm || 120, 40, 220));
        const isOverlap = exec.volumeStyle === 'sobrepor' || exec.volumeStyle === 'sobrepor_1_compasso';
        const isBoundedFadeIn = exec.volumeStyle === 'fade_1_compasso';
        let outWarp = W.linear, inWarp = W.linear;
        switch (exec.volumeStyle) {
            case 'fade_in_out': outWarp = W.sigmoid; inWarp = W.sigmoid; break;
            case 'fade_saida_rapida': outWarp = W.earlyComplete(0.6); inWarp = W.linear; break;
            case 'fade_corte': outWarp = W.stepAt(0.85); inWarp = W.linear; break;
            case 'corte_fade': outWarp = W.linear; inWarp = W.stepAt(0.15); break;
        }

        const volumeOut = [];
        const volumeIn = [];
        for (let i = 0; i < samples; i++) {
            const ti = t(i);
            const nt = ti / dur;
            if (isOverlap) {
                const boundedSec = exec.volumeStyle === 'sobrepor_1_compasso' ? Math.min(oneBarSec, dur) : dur;
                volumeOut.push(ti <= boundedSec ? 1 : 0);
                volumeIn.push(1);
            } else if (isBoundedFadeIn) {
                const fadeInSec = Math.min(oneBarSec, dur);
                volumeIn.push(ti <= fadeInSec ? Math.sin((ti / fadeInSec) * Math.PI / 2) : 1);
                const cutAt = Math.max(fadeInSec, dur * 0.85);
                volumeOut.push(ti <= cutAt ? 1 : 0);
            } else {
                volumeOut.push(Math.cos(outWarp(nt) * Math.PI / 2));
                volumeIn.push(Math.sin(inWarp(nt) * Math.PI / 2));
            }
        }

        let eqPoints = null;
        if (!exec.skipEq) {
            const win = this._eqRampWindow(dur, exec.eqStyle);
            eqPoints = [];
            for (let i = 0; i < samples; i++) {
                const ti = t(i);
                if (ti < win.start) eqPoints.push(0);
                else if (ti > win.end) eqPoints.push(1);
                else eqPoints.push((ti - win.start) / Math.max(0.001, win.end - win.start));
            }
        }

        let filterPoints = null;
        const plan = this._computeFilterSweepPlan(exec.filterStyle, dur);
        const side = plan.out || plan.in;
        if (side) {
            filterPoints = [];
            const [ws, we] = side.window;
            for (let i = 0; i < samples; i++) {
                const ti = t(i);
                if (ti < ws) filterPoints.push(0);
                else if (ti > we) filterPoints.push(1);
                else filterPoints.push((ti - ws) / Math.max(0.001, we - ws));
            }
        }

        let effectsPoints = null;
        if (exec.effectVariant) {
            const opts = this._effectTailOptions(exec.effectVariant, dur);
            effectsPoints = [];
            const triggerAt = opts.triggerOffsetSec;
            const attackSec = 0.3;
            const decayEnd = triggerAt + attackSec + Math.max(0.3, opts.decaySec);
            for (let i = 0; i < samples; i++) {
                const ti = t(i);
                if (ti < triggerAt) effectsPoints.push(0);
                else if (ti < triggerAt + attackSec) effectsPoints.push((ti - triggerAt) / attackSec);
                else effectsPoints.push(Math.max(0, 1 - (ti - triggerAt - attackSec) / Math.max(0.3, decayEnd - triggerAt - attackSec)));
            }
        }

        return { volume: { outPoints: volumeOut, inPoints: volumeIn }, eq: eqPoints, filter: filterPoints, effects: effectsPoints, samples, durationSec: dur };
    }

    _getCurrentTransitionStrategy() {
        const outTrack = this.queue[this.queueIndex];
        const nextIdx = this._getNextQueueIndex();
        const inTrack = nextIdx >= 0 ? this.queue[nextIdx] : (this.queue[this.queueIndex + 1] || null);
        if (!outTrack || !inTrack) return { style: 'blend', durationMultiplier: 1, score: 0 };
        return this._chooseTransitionStrategy(this._computeTransitionScore(outTrack, inTrack));
    }

    _getTransitionOverlapDuration(outDeck, inDeck) {
        const manual = this._getManualTransitionOverride();
        if (manual) return manual.durationSec;

        // Exemplo aprendido EXATO pra este par (ver learned-transitions.js)
        // — mesma prioridade lógica do override manual acima: se o usuário
        // já capturou a duração real dessa transição específica, usa ela em
        // vez do cálculo genérico abaixo. Só o match EXATO decide duração —
        // um match GENERALIZADO só empresta a FORMA da curva (ver
        // _runAutomixTransition/_scheduleLearnedCrossfade), nunca faz
        // sentido impor a duração de um par diferente a este.
        const learnedExact = this._getLearnedExactMatch();
        if (learnedExact?.entry?.durationSec > 0) return learnedExact.entry.durationSec;

        const bpm = outDeck?.getEffectiveBPM?.() || outDeck?.bpm || inDeck?.bpm || 120;
        const beatDur = 60 / bpm;
        const fourBars = 16 * beatDur;
        const userSec = this.crossfadeDuration > 0 ? this.crossfadeDuration : fourBars;
        const base = Math.max(userSec, fourBars * 0.75, 6);

        const { durationMultiplier } = this._getCurrentTransitionStrategy();
        return Math.max(4, Math.min(base * durationMultiplier, base * 1.6, 24));
    }

    _snapOutroStart(deck, overlapDuration, preferredStart = null) {
        const latest = Math.max(0, (deck?.playableDuration || 0) - overlapDuration * MixMaster.TransitionPlanner.rate(deck) - 0.03);
        const candidate = Number.isFinite(preferredStart) ? Math.min(latest, Math.max(0, preferredStart)) : latest;
        return MixMaster.TransitionPlanner.snap(deck, candidate, 0, latest);
    }

    _snapToNearestTransient(deck, candidate, duration) {
        const raw = duration * MixMaster.TransitionPlanner.rate(deck);
        const latest = Math.max(0, (deck?.playableDuration || 0) - raw);
        return MixMaster.TransitionPlanner.refine(deck, candidate, 0, latest, raw).position;
    }

    _getSmartIntroStart(deck) {
        return MixMaster.TransitionPlanner.intro(deck, this.queue[this._getNextQueueIndex()]);
    }

    _getIntroStartPlayable(deck) {
        return MixMaster.TransitionPlanner.intro(deck);
    }

    _getOutroStartPlayable(deck, inDeck) {
        const duration = this._computeAutomixDuration(deck, inDeck);
        const sections = deck.spotifyAnalysis?.sections;

        if (sections?.length) {
            const outro = this._findOutroSection(sections, deck.duration);
            if (outro) return this._sectionToPlayableTime(deck, outro.start);
        }

        if (!deck.beatGrid?.length || !deck.bpm) {
            return Math.max(0, deck.playableDuration - duration);
        }

        const endTime = deck.playableDuration;
        let transitionStart = Math.max(0, endTime - duration);
        const beatDur = 60 / deck.bpm;
        const gridOrigin = deck.beatGrid[0] || 0;
        const absStart = deck.trimStart + transitionStart;
        const beatIndex = Math.round((absStart - gridOrigin) / beatDur);
        const snappedAbs = gridOrigin + beatIndex * beatDur;
        transitionStart = Math.max(0, snappedAbs - deck.trimStart);
        return transitionStart;
    }

    /** Plano de sobreposição: Outro(A) e Intro(B) alinhados ao beat grid + seções Spotify */
    _computePhraseOverlap(outDeck, inDeck) {
        return MixMaster.TransitionPlanner.create(outDeck, inDeck,
            this._getTransitionOverlapDuration(outDeck, inDeck), {
                outTrack: this.queue[this.queueIndex], inTrack: this.queue[this._getNextQueueIndex()],
                manual: !!this._getManualTransitionOverride(),
                adaptive: this._isMixIntelligenceEnabled() && !this._getLearnedExactMatch()
            });
    }

    _cachePhrasePlanOnDecks(outDeck, inDeck) {
        if (!outDeck?.buffer || !inDeck?.buffer || this._pendingJoin) return;
        const plan = this._computePhraseOverlap(outDeck, inDeck);
        outDeck._automixTransitionStart = plan.outroStart;
        inDeck._automixIntroStart = plan.introStart;
    }

    _transitionCrossfade(outId, inId, duration, mixer) {
        return new Promise(resolve => {
            if (duration <= 0) {
                this._transitionHardCut(outId, inId, mixer).then(resolve);
                return;
            }
            mixer.animateCrossfade(outId, inId, duration, (overridden) => {
                // Se o usuário mexeu manualmente no crossfader durante a
                // transição (ver mixer.js#animateCrossfade), não força a
                // pausa do deck de saída — ele pode ter trazido essa faixa
                // de volta ao mix de propósito, e pausar por baixo desfaria
                // a escolha dele sem aviso.
                if (!overridden) this._withInternalTransport(() => this._getDeck(outId).pause());
                resolve();
            });
        });
    }

    _transitionBassSwap(outId, inId, duration, mixer) {
        const outDeck = this._getDeck(outId);
        const inDeck = this._getDeck(inId);
        const engine = this.app.engine || this.app.audioEngine;
        const now = engine.currentTime;
        const endTime = now + duration;

        const scheduleEqRamp = (deck, band, fromVal, toVal) => {
            if (deck.chain.eq3) {
                const param = band === 'lo' ? deck.chain.eq3.low : deck.chain.eq3.mid;
                param.cancelScheduledValues(now);
                param.setValueAtTime(fromVal, now);
                param.linearRampToValueAtTime(toVal, endTime);
            } else {
                const node = band === 'lo' ? deck.chain.eqLow : deck.chain.eqMid;
                if (!node) return;
                node.gain.cancelScheduledValues(now);
                node.gain.setValueAtTime(fromVal, now);
                node.gain.linearRampToValueAtTime(toVal, endTime);
            }
        };

        scheduleEqRamp(outDeck, 'lo', mixer.eqValues[outId].lo, -24);
        scheduleEqRamp(inDeck, 'lo', mixer.eqValues[inId].lo, 0);
        scheduleEqRamp(outDeck, 'mid', mixer.eqValues[outId].mid, -8);
        scheduleEqRamp(inDeck, 'mid', mixer.eqValues[inId].mid, 0);

        mixer.eqValues[outId].lo = -24;
        mixer.eqValues[inId].lo = 0;
        mixer.eqValues[outId].mid = -8;
        mixer.eqValues[inId].mid = 0;

        return this._transitionCrossfade(outId, inId, duration, mixer).then(() => {
            mixer.setEQ(outId, 'lo', 0);
            mixer.setEQ(outId, 'mid', 0);
            mixer.setEQ(inId, 'mid', 0);
        });
    }

    // Descreve, pra cada uma das 6 opções do dropdown "Filtro" (mais os 3
    // buckets internos de compatibilidade 'blend'/'rise'/'cut', usados só
    // como fallback quando não há preset/config manual nenhum — ver
    // `filterStyle` em _runAutomixTransition), QUAL tratamento aplicar em
    // cada lado (saída/entrada) e QUANDO dentro da janela de transição.
    // Função pura, sem agendar nada — compartilhada entre a transição ao
    // vivo (_scheduleFilterSweep) e a prévia do editor de mix
    // (_schedulePreviewFilterSweep), justamente pra essas duas nunca mais
    // divergirem uma da outra (ver diagnóstico: a prévia usava frequências
    // — e no caso do 'cut', até LADOS — diferentes da transição real).
    //
    // ANTES disso, as 6 chaves do dropdown eram achatadas em só 3
    // comportamentos (hp_in_hp_out, hp_in_lp_out e hp_metade_saida
    // soavam TODAS como 'rise' — só passa-alta na saída, sem diferença
    // nenhuma entre si), e o 'cut' (usado por "Passa-baixa na entrada /
    // passa-alta na saída") tinha o passa-baixa e o passa-alta em lados
    // TROCADOS: o código aplicava passa-BAIXA na SAÍDA e passa-ALTA na
    // ENTRADA — exatamente o oposto do nome da opção (e do preset
    // "Automático"/"Crescendo"/"Onda grave", que usam essa opção).
    _computeFilterSweepPlan(style, duration) {
        const noop = { out: null, in: null };
        switch (style) {
            case 'nenhum':
            case 'blend':
                return noop;

            // Bucket interno (score de compatibilidade média, sem preset
            // nomeado por trás) — só afina a saída, como sempre foi.
            case 'rise':
                return { out: { type: 'highpass', from: 20, to: 1200, q: 0.7, window: [0, duration] }, in: null };

            // "Passa-alta na entrada / passa-alta na saída": as DUAS faixas
            // ficam finas ao mesmo tempo — a que sai continua afinando até
            // desaparecer; a que entra começa fina e recupera o corpo (o
            // highpass fecha quase a 0Hz, ou seja, para de filtrar) assim
            // que a transição termina.
            case 'hp_in_hp_out':
                return {
                    out: { type: 'highpass', from: 20, to: 1200, q: 0.7, window: [0, duration] },
                    in: { type: 'highpass', from: 900, to: 20, q: 0.7, window: [0, duration] }
                };

            // "Passa-alta na entrada" e "Passa-alta na saída" isoladas —
            // antes só existiam combinadas (hp_in_hp_out/hp_in_lp_out). Cada
            // uma reaproveita o lado correspondente já usado acima, só que
            // sozinho (o outro lado fica 'null', sem filtro nenhum).
            case 'hp_entrada':
                return { out: null, in: { type: 'highpass', from: 900, to: 20, q: 0.7, window: [0, duration] } };
            case 'hp_saida':
                return { out: { type: 'highpass', from: 20, to: 1200, q: 0.7, window: [0, duration] }, in: null };

            // "Passa-alta na entrada / passa-baixa na saída": a que sai fica
            // abafada (grave fechando) em vez de fina — textura diferente do
            // highpass acima — enquanto a que entra segue o mesmo "reveal".
            case 'hp_in_lp_out':
                return {
                    out: { type: 'lowpass', from: 20000, to: 400, q: 0.8, window: [0, duration] },
                    in: { type: 'highpass', from: 900, to: 20, q: 0.7, window: [0, duration] }
                };

            // "Passa-baixa na saída" e "Passa-baixa na entrada" isoladas —
            // mesmo lado/curva usados em hp_in_lp_out, só que sozinhos.
            case 'lp_saida':
                return { out: { type: 'lowpass', from: 20000, to: 400, q: 0.8, window: [0, duration] }, in: null };
            // Mirror do lado 'out' acima: a entrada começa abafada (corte
            // baixo) e "abre" (corte sobe) até o corpo cheio no fim da
            // transição — mesmo princípio de "reveal" do highpass em 'in',
            // só que com passa-baixa.
            case 'lp_entrada':
                return { out: null, in: { type: 'lowpass', from: 400, to: 18000, q: 0.8, window: [0, duration] } };

            // "Passa-baixa na entrada / passa-baixa na saída": as DUAS ficam
            // com passa-baixa, mas em direções opostas — a que sai fecha
            // (perde agudo até desaparecer), a que entra abre (começa abafada
            // e recupera o corpo) — mesma lógica de "troca" do hp_in_hp_out,
            // só que com o filtro oposto.
            case 'lp_in_lp_out':
                return {
                    out: { type: 'lowpass', from: 20000, to: 400, q: 0.8, window: [0, duration] },
                    in: { type: 'lowpass', from: 400, to: 18000, q: 0.8, window: [0, duration] }
                };

            // "Passa-alta na metade da saída": só a faixa que sai, e só na
            // METADE final da janela, não a janela inteira como as opções
            // acima.
            case 'hp_metade_saida':
                return {
                    out: { type: 'highpass', from: 20, to: 1200, q: 0.7, window: [duration * 0.5, duration] },
                    in: null
                };

            // "Saída de ruído final": mesma base de hp_metade_saida (a saída
            // continua afinando) + um burst de ruído branco filtrado — ver
            // effects.js#playNoiseBurst. ANTES esta opção reusava o MESMO
            // plano de hp_metade_saida sem nenhuma diferença sonora própria,
            // porque o gerador de ruído branco nunca tinha sido implementado
            // (ver limitação documentada na doc técnica). `noise.triggerAt`
            // é relativo ao início da transição, igual a `window`.
            case 'ruido_final':
                return {
                    out: { type: 'highpass', from: 20, to: 1200, q: 0.7, window: [duration * 0.5, duration] },
                    in: null,
                    noise: { triggerAt: duration * 0.75, durationSec: MixMaster.Utils.clamp(duration * 0.3, 0.6, 1.4) }
                };

            // "Passa-baixa na entrada / passa-alta na saída" (presets
            // Automático/Crescendo/Onda grave) e o bucket interno de baixa
            // compatibilidade: as DUAS faces do "cut" — a que sai fica
            // fina/estridente (highpass mais agressivo que o 'rise' normal,
            // sinalizando tensão antes do corte), a que entra fica abafada
            // (lowpass) e só abre de vez quando a transição termina.
            case 'lp_in_hp_out':
            case 'cut':
                return {
                    out: { type: 'highpass', from: 20, to: 2200, q: 1, window: [0, duration] },
                    in: { type: 'lowpass', from: 18000, to: 300, q: 1, window: [0, duration] }
                };

            default:
                return noop;
        }
    }

    _scheduleFilterSweep(outId, inId, style, mixer, scheduleAt, duration) {
        const plan = this._computeFilterSweepPlan(style, duration);
        if (!plan.out && !plan.in && !plan.noise) return;

        const outDeck = this._getDeck(outId);
        const inDeck = this._getDeck(inId);
        const engine = this.app.engine || this.app.audioEngine;
        const now = engine.currentTime;
        const safeStart = Math.max(now + 0.02, scheduleAt);

        const outFilter = outDeck?.chain?.filterNode;
        const inFilter = inDeck?.chain?.filterNode;

        // IMPORTANTE: BiquadFilterNode.type NÃO é um AudioParam — ao contrário
        // de frequency/Q, não existe como agendá-lo para o futuro com
        // setValueAtTime. Antes, a linha `outFilter.type = 'highpass'` rodava
        // na hora (assim que o automix pré-agenda a transição), enquanto só
        // frequency/Q ficavam agendados pra `safeStart`. Isso deixava o
        // filtro no tipo errado com a frequência antiga (ex: highpass ainda
        // em ~20000Hz) durante todo o intervalo entre o agendamento e o
        // início real da rampa — que pode ser vários segundos com o
        // pre-scheduling sample-accurate — cortando praticamente todo o
        // áudio do deck ativo até a rampa "de verdade" começar. Por isso a
        // troca de tipo (e o valor inicial de frequency/Q) agora só acontece
        // dentro de um setTimeout dispara no instante em que a rampa deve
        // de fato começar, não no instante em que ela é agendada.
        const leadMs = Math.max(0, (safeStart - now) * 1000);

        this._filterSweepTimeout = setTimeout(() => {
            const liveNow = engine.currentTime;
            const liveStart = Math.max(liveNow + 0.005, safeStart);

            // Aplica um lado (saída OU entrada) do plano. Tipo e valor
            // INICIAL de frequência são sempre setados JUNTOS em `liveStart`
            // — mesmo quando a janela audível deste lado só começa mais
            // tarde (ex: "metade da saída", window=[duration*0.5, duration])
            // — porque o valor inicial (`side.from`) é sempre o extremo
            // NEUTRO daquele tipo (20Hz pra highpass, ~18-20kHz pra lowpass):
            // segurar nele não filtra nada audível. Só ao chegar em
            // `rampStart` a rampa exponencial de verdade começa a se mover
            // pro valor final (`side.to`). Isso evita reintroduzir o mesmo
            // bug do comentário acima (tipo já trocado, frequência ainda no
            // valor errado) pras janelas que não começam em t=0.
            const applySide = (filterNode, side) => {
                if (!filterNode || !side) return;
                const [winStart, winEnd] = side.window;
                const rampStart = liveStart + winStart;
                const rampEnd = Math.max(rampStart + 0.05, liveStart + winEnd);
                filterNode.type = side.type;
                filterNode.Q.cancelScheduledValues(liveNow);
                filterNode.Q.setValueAtTime(side.q, liveStart);
                filterNode.frequency.cancelScheduledValues(liveNow);
                filterNode.frequency.setValueAtTime(side.from, liveStart);
                if (rampStart > liveStart) filterNode.frequency.setValueAtTime(side.from, rampStart);
                filterNode.frequency.exponentialRampToValueAtTime(side.to, rampEnd);
            };

            applySide(outFilter, plan.out);
            applySide(inFilter, plan.in);

            if (plan.noise) {
                const noiseDelayMs = Math.max(0, plan.noise.triggerAt * 1000);
                this._transitionTimer(() => {
                    this.app.effects?.playNoiseBurst(outId, { durationSec: plan.noise.durationSec });
                }, noiseDelayMs);
            }

            const resetDelayMs = Math.max(0, (liveStart - liveNow + duration) * 1000 + 30);
            this._filterSweepResetTimeout = setTimeout(() => {
                mixer.setFilter(outId, 0);
                mixer.setFilter(inId, 0);
            }, resetDelayMs);
        }, leadMs);
    }

    async _transitionGaplessCut(outId, inId, mixer) {
        const inDeck = this._getDeck(inId);
        if (!inDeck.isPlaying) await this._playDeckWithoutCancel(inDeck);
        mixer.setCrossfader(inId === 'A' ? 0 : 100);
        const crossfaderEl = document.getElementById('crossfader');
        if (crossfaderEl) crossfaderEl.value = inId === 'A' ? 0 : 100;
        this._withInternalTransport(() => this._getDeck(outId).pause());
    }

    _transitionHardCut(outId, inId, mixer) {
        const outDeck = this._getDeck(outId);
        const effects = this.app.effects;

        if (outDeck.isPlaying && effects) {
            effects.playFxTail(outId, outDeck);
        }

        return this._transitionGaplessCut(outId, inId, mixer);
    }

    _getTransitionLeadTime(outDeck, inDeck) {
        if (this._isMixIntelligenceEnabled() || this._getManualTransitionOverride()) {
            this._cachePhrasePlanOnDecks(outDeck, inDeck);
            return this._computePhraseOverlap(outDeck, inDeck).duration;
        }
        // Mesma prioridade de _executeTransition: "sem pausa" ligado não deixa
        // sobrar nenhuma folga pro crossfade fixo — o monitor deve tratar a
        // troca como iminente (fallback em remaining <= 0.1s, ver _startMonitor)
        // em vez de esperar os `crossfadeDuration` segundos de antecedência que
        // só fariam sentido se um crossfade fosse de fato acontecer.
        if (this.gaplessEnabled) return 0;
        return this.crossfadeDuration;
    }

    _getEffectiveRemaining(deck) {
        return deck.getRemainingTime() / MixMaster.TransitionPlanner.rate(deck);
    }

    // ============================================================
    // MONITOR
    // ============================================================

    _shouldAutoAdvance() {
        // BUG: antes retornava `false` de cara com a fila vazia — só que
        // `_startMonitor()` usa exatamente este retorno pra decidir se tenta
        // repor a fila a partir da playlist ativa quando ela está vazia (ver
        // `_syncQueueFromActivePlaylist()` logo abaixo dessa checagem). Com o
        // early-return aqui, aquele bloco de recuperação nunca era alcançado
        // — código morto. Resultado: se a fila zerasse (ex: "Limpar fila"),
        // nada voltava a tocar sozinho mesmo com Autoplay/Repetir ligados,
        // até o usuário mandar tocar a playlist manualmente de novo. Os
        // chamadores que dependem de haver faixas na fila (`_onDeckEnded`,
        // o corpo do monitor) já protegem os próprios acessos a `this.queue`
        // separadamente, então remover o early-return aqui é seguro.
        return this._isMixIntelligenceEnabled()
            || !!this._getManualTransitionOverride()
            || this.gaplessEnabled
            || this.crossfadeDuration > 0
            || this.autoplayEnabled
            || this.repeatMode !== 'off';
    }

    _isDeckPlayingQueueTrack(deck, index = this.queueIndex) {
        if (!deck?.buffer || index < 0 || index >= this.queue.length) return false;
        const track = this.queue[index];
        return this._deckHasTrack(deck, track);
    }

    // O automix agenda transições com um horário ABSOLUTO no relógio do
    // AudioContext (setValueCurveAtTime/linearRampToValueAtTime) e também
    // com setTimeout (_schedulePlayTimeout/_scheduleCompleteTimeout), que
    // rodam no relógio de parede — nenhum dos dois sabe reagir sozinho a
    // uma mudança de posição da música. Sem isto, voltar a faixa (scrub/seek)
    // não tinha efeito nenhum: a automação continuava contando pro "prazo"
    // antigo e cortava o áudio no horário errado, como se nada tivesse sido
    // feito. Qualquer seek no deck que está prestes a fazer (ou já tem) uma
    // transição agendada cancela essa automação, para que o monitor (rodando
    // a cada 200ms) reagende do zero com base na nova posição real.
    // Lógica compartilhada entre _onDeckSeek/_onDeckPause/_onDeckStop: qualquer
    // interrupção externa (não vinda do próprio motor de transição) no estado
    // de reprodução de um deck relevante invalida uma junção já agendada no
    // relógio do AudioContext — ela não sabe reagir sozinha a isso.
    //
    // O guard `this.isTransitioning` é o que diferencia uma interrupção
    // externa de verdade de uma pausa que O PRÓPRIO _finalizeTransitionState
    // dá no deck de saída ao TERMINAR uma transição spread (ver
    // outgoingDeck.pause() ali) — isTransitioning já está true durante essa
    // pausa "esperada", então ela não passa por aqui. Sem este guard, toda
    // transição bem-sucedida cancelaria a si mesma no instante em que
    // terminasse, só por causa do pause() de limpeza no deck que saiu.
    _cancelPendingTransitionForDeck(deckId) {
        if (this._internalTransportDepth > 0) return;

        const hasScheduled = this._automixScheduledForIndex >= 0
            || !!this._schedulePlayTimeout
            || !!this._scheduleCompleteTimeout
            || (this.isTransitioning && deckId === this.activeDeck);

        const isRelevantDeck = deckId === this.activeDeck || deckId === this.incomingDeck;
        if (!hasScheduled || !isRelevantDeck) return;

        this._cancelScheduledTransition({ silent: true });
    }

    _onDeckSeek(deckId) {
        this._cancelPendingTransitionForDeck(deckId);
    }

    // Sem isto, pausar manualmente o deck que está tocando durante a janela
    // de lead-in de uma transição já agendada (Automix, mix da playlist, ou
    // o gapless sample-accurate — ver _runGaplessTransition) não cancelava
    // nada: o setTimeout de agendamento disparava do mesmo jeito mais tarde
    // e o deck de entrada começava a tocar sozinho, com a faixa principal
    // pausada — o oposto do que o usuário pediu ao apertar pausa.
    _onDeckPause(deckId) {
        this._cancelPendingTransitionForDeck(deckId);
    }

    // Idem pausa: ejetar/parar manualmente o deck (botão Stop/Clear) no meio
    // de uma transição agendada tira a fonte de áudio de baixo do
    // agendamento sem avisar o motor — cancela pelo mesmo motivo.
    _onDeckStop(deckId) {
        this._cancelPendingTransitionForDeck(deckId);
    }

    _onDeckEnded(deckId) {
        if (this.isTransitioning || !this._shouldAutoAdvance()) return;
        if (this._shouldDeferToScheduledAutomix()) return;

        const deck = this._getDeck(deckId);
        if (!deck?.buffer) return;

        this._syncQueueIndexFromDecks();

        const playsQueueTrack = this._isDeckPlayingQueueTrack(deck);
        if (!playsQueueTrack && this.activeDeck !== deckId) return;

        // "Repetir uma faixa": precisa ser checado ANTES de calcular qualquer
        // alvo de avanço — _getAdvanceTargetIndex()/_getNextQueueIndex() não
        // sabem nada sobre repeatMode 'one' (só tratam 'all'), então sem este
        // atalho o motor sempre avança pra próxima faixa da fila normalmente.
        if (this.repeatMode === 'one') {
            this._cancelScheduledTransition({ silent: true });
            deck.seek(0);
            deck.play();
            return;
        }

        const targetIndex = this._getAdvanceTargetIndex();
        const nextTrack = targetIndex >= 0 ? this.queue[targetIndex] : null;
        const incomingId = nextTrack ? this._findPlayingDeckWithTrack(nextTrack) : null;
        const outgoingId = this._findDeckWithQueueTrack(this.queueIndex);

        if (targetIndex >= 0 && incomingId && outgoingId && incomingId !== outgoingId) {
            const outgoing = this._getDeck(outgoingId);
            const outgoingAtEnd = outgoing?.buffer
                && !outgoing.isPlaying
                && outgoing.pauseOffset >= Math.max(0, (outgoing.playableDuration || 0) - 0.2);
            if (outgoingAtEnd) {
                this._cancelScheduledTransition({ silent: true });
                this.isTransitioning = true;
                try {
                    this._finalizeTransitionState(targetIndex, outgoingId, incomingId);
                } finally {
                    this.isTransitioning = false;
                }
                return;
            }
        }

        if (this.activeDeck !== deckId) {
            this.activeDeck = deckId;
            this.incomingDeck = deckId === 'A' ? 'B' : 'A';
        }

        if (targetIndex >= 0) {
            this._cancelScheduledTransition();
            this.transitionToTrack(targetIndex);
        }
    }

    _startMonitor() {
        this._monitorInterval = setInterval(() => {
            this._updateScheduledFaderState();
            const shouldMonitor = this._shouldAutoAdvance();
            if (!shouldMonitor || this.isTransitioning) return;

            if (this.queue.length === 0) {
                // Não reencher sozinho logo depois de um "Limpar fila"
                // explícito — ver flag em clearQueue(). Volta a tentar assim
                // que a fila for preenchida de propósito por qualquer via.
                if (this._autoResyncSuspended) return;
                this._syncQueueFromActivePlaylist();
                if (this.queue.length === 0) return;
            }

            this._detectActiveDeckFromPlayback();

            if (this._tryRecoverPartialTransition()) {
                this._refreshQueueTransitionUI();
                return;
            }

            const deck = this._getDeck(this.activeDeck);
            if (!deck?.buffer || !deck.playableDuration) return;

            const nextIndex = this._getNextQueueIndex();
            const remaining = deck.isPlaying
                ? this._getEffectiveRemaining(deck)
                : Math.max(0, deck.playableDuration - deck.pauseOffset);
            const atEnd = !deck.isPlaying
                && deck.pauseOffset >= Math.max(0, deck.playableDuration - 0.15);

            // "Repetir uma faixa": mesmo motivo do _onDeckEnded — precisa vir
            // antes de qualquer checagem de avanço (atEnd, autoplay, fallback
            // universal), senão o motor sempre acaba trocando de faixa antes
            // que este bloco seja alcançado.
            if (this.repeatMode === 'one' && (atEnd || remaining <= 0.15)) {
                this._cancelScheduledTransition({ silent: true });
                deck.seek(0);
                if (!deck.isPlaying) deck.play();
                this._refreshQueueTransitionUI();
                return;
            }

            if (atEnd) {
                const targetIndex = this._getAdvanceTargetIndex();
                if (targetIndex >= 0 && !this._shouldDeferToScheduledAutomix()) {
                    this._cancelScheduledTransition();
                    this.transitionToTrack(targetIndex);
                    this._refreshQueueTransitionUI();
                    return;
                }
            }

            if (!deck.isPlaying) {
                const outgoingId = this._findDeckWithQueueTrack(this.queueIndex);
                if (outgoingId && outgoingId !== this.activeDeck) {
                    const outgoing = this._getDeck(outgoingId);
                    const outgoingAtEnd = outgoing?.buffer
                        && !outgoing.isPlaying
                        && outgoing.pauseOffset >= Math.max(0, (outgoing.playableDuration || 0) - 0.15);
                    if (outgoingAtEnd) {
                        const targetIndex = this._getAdvanceTargetIndex();
                        if (targetIndex >= 0 && !this._shouldDeferToScheduledAutomix()) {
                            this._cancelScheduledTransition();
                            this.transitionToTrack(targetIndex);
                            this._refreshQueueTransitionUI();
                            return;
                        }
                    }
                }
                this._refreshQueueTransitionUI();
                return;
            }

            const inDeck = this._getDeck(this.incomingDeck);
            const leadTime = this._getTransitionLeadTime(deck, inDeck);

            // Autoplay: injeta faixas similares cedo na última música para o automix ter tempo de preparar
            if (
                this.autoplayEnabled
                && this.queueIndex >= this.queue.length - 1
                && nextIndex < 0
                && deck.isPlaying
                && !this._autoplayInjecting
            ) {
                const autoplayLead = Math.max(leadTime + 35, 50);
                if (remaining <= autoplayLead) {
                    const added = this._injectSimilarTracks();
                    if (added > 0) {
                        this._preloadedIndex = -1;
                        this._preloadNextTrack().catch(() => {});
                    }
                }
            }

            const effectiveNext = this._getNextQueueIndex();
            if (effectiveNext >= 0 && deck.isPlaying) {
                this._preloadNextTrack().catch(() => {});
            }

            const hasManualForNext = !!this._getManualTransitionOverride();
            if (deck.loopActive) { this._refreshQueueTransitionUI(); return; }
            // Gapless puro (sem modo inteligente/override) também tem agendamento
            // próprio agora — ver _runGaplessTransition — então também dispara
            // _scheduleAutomixIfReady() aqui, em vez de só cair no fallback
            // reativo abaixo (que aí SEMPRE chamava play() em cima da hora).
            if (
                (this._isMixIntelligenceEnabled() || hasManualForNext || this.gaplessEnabled)
                && effectiveNext >= 0
                && remaining > 0
                && deck.isPlaying
                && this._automixScheduledForIndex < 0
            ) {
                this._scheduleAutomixIfReady().catch(() => {});
            }

            // Fallback universal: se ninguém agendou a troca a tempo (automix não
            // conseguiu preparar a análise/carregar a faixa, faixa de saída em
            // loop sem stopAt confiável, ou o modo crossfade fixo, que não tem
            // agendamento próprio), força a transição AGORA, enquanto o deck de
            // saída ainda está tocando. Antes disso não existia: o único outro
            // gatilho era o `atEnd` acima, que só dispara depois que a faixa já
            // parou sozinha — e nesse ponto `_executeTransition` sempre cai no
            // corte seco (deck de saída já parado), então a transição
            // gradual/gapless/automix nunca chegava a rodar de fato.
            const automixPending = (this._isMixIntelligenceEnabled() || hasManualForNext || this.gaplessEnabled) && this._automixScheduledForIndex === effectiveNext;
            if (
                effectiveNext >= 0
                && deck.isPlaying
                && !automixPending
                && !this._preloadJob
                && remaining <= Math.max(leadTime, 0.1)
            ) {
                this._cancelScheduledTransition({ silent: true });
                this.transitionToTrack(effectiveNext);
                this._refreshQueueTransitionUI();
                return;
            }

            if (
                this.autoplayEnabled
                && this.queueIndex >= this.queue.length - 1
                && this._getNextQueueIndex() < 0
                && remaining <= 8
                && !this._autoplayInjecting
            ) {
                this._injectSimilarTracks();
            }

            // Transição automix: agendada via Web Audio ao preload (_scheduleAutomixIfReady).
            // Fallback: fim da faixa (atEnd acima) ou skip manual.
            // (repeat-one agora é tratado logo após o cálculo de `atEnd`, no início deste loop)

            this._refreshQueueTransitionUI();
        }, 200);
    }

    _getUpcomingTransitionIndex() {
        if (this.isTransitioning) {
            const next = this._getAdvanceTargetIndex();
            return next >= 0 ? next : -1;
        }

        // Mesma checagem de _shouldDeferToScheduledAutomix(): uma transição
        // pode estar agendada por causa de um mix manual salvo pro par, não
        // só pelo toggle "Automix" — sem isto a UI mostrava "nada agendado"
        // (e recalculava um horário genérico) mesmo com a transição manual
        // já rodando via Web Audio.
        if ((this._isMixIntelligenceEnabled() || !!this._getManualTransitionOverride() || this.gaplessEnabled) && this._automixScheduledForIndex >= 0) {
            return this._automixScheduledForIndex;
        }

        const nextIndex = this._getAdvanceTargetIndex();
        if (nextIndex < 0 || this.queue.length === 0) return -1;

        const deck = this._getDeck(this.activeDeck);
        if (!deck?.isPlaying || !deck.playableDuration) return -1;

        const inDeck = this._getDeck(this.incomingDeck);
        const remaining = this._getEffectiveRemaining(deck);
        const leadTime = this._getTransitionLeadTime(deck, inDeck);

        if (remaining > 0 && remaining <= leadTime) {
            return nextIndex;
        }
        return -1;
    }

    _refreshQueueTransitionUI() {
        const upcoming = this._getUpcomingTransitionIndex();
        if (upcoming === this._lastUpcomingIndex || this.queue.length === 0) return;
        this._lastUpcomingIndex = upcoming;
        this._renderQueue();
    }

    _getNextQueueIndex() {
        // "Repetir uma faixa": não existe "próxima" enquanto isso estiver
        // ligado — sem este guard, todo o resto do motor (preload da faixa
        // seguinte, análise de IA/Spotify, agendamento do crossfade real)
        // continuava se preparando com base na fila normalmente, usando só
        // o tempo restante da faixa atual como gatilho. A checagem que já
        // existia pra "repetir" (ver onDeckEnded/monitor) só intercepta bem
        // no finalzinho (faixa acabando ou já parada) — tarde demais, porque
        // o Automix agenda a transição com vários segundos de antecedência
        // (a duração do crossfade inteira). Na prática, com Automix ligado,
        // "Repetir uma faixa" ligado e mais de uma música na fila, o motor
        // podia mesmo assim trocar de faixa de verdade, ignorando o repeat.
        // Com _getNextQueueIndex() sempre devolvendo -1 aqui, todo esse
        // aparato nem chega a se armar.
        if (this.repeatMode === 'one') return -1;
        const nextIndex = this.queueIndex + 1;
        if (nextIndex < this.queue.length) return nextIndex;
        if (this.repeatMode === 'all') return 0;
        return -1;
    }

    _injectSimilarTracks() {
        if (this._autoplayInjecting) return 0;
        const deck = this._getDeck(this.activeDeck);
        const library = this.app.library;
        if (!deck?.buffer || !library) return 0;

        this._autoplayInjecting = true;

        const queueIds = new Set(this.queue.map(t => t.id));
        const queueNames = new Set(this.queue.map(t => t.fullName || t.name).filter(Boolean));
        const currentName = deck.fileName || '';

        // BUG: o Autoplay pescava direto de `library.tracks` — a biblioteca
        // INTEIRA, não as faixas da playlist ativa — e, quando nenhuma
        // batia a pontuação mínima de compatibilidade, caía num fallback
        // que pegava as 8 primeiras faixas tocáveis da biblioteca NA ORDEM
        // EM QUE ESTAVAM GUARDADAS, sem checar compatibilidade nem se
        // pertenciam à playlist. Era assim que músicas de fora da playlist
        // ativa apareciam sozinhas na fila. Agora o Autoplay fica restrito
        // às faixas da playlist ativa (como o Spotify faz — estende a
        // sessão dentro do mesmo "clima" escolhido pelo usuário); só usa a
        // biblioteca inteira quando NÃO há playlist ativa (tocando faixas
        // avulsas), e mesmo assim sempre com a pontuação real de
        // getSuggestedTracks — nunca um "pega os primeiros que aparecerem".
        const pm = this.app.playlists;
        const activeTracks = pm ? this._resolvePlayableTracks(pm.getActiveTracks()) : [];
        const scopeIds = activeTracks.length > 0 ? new Set(activeTracks.map(t => t.id)) : null;

        const suggestions = library.getSuggestedTracks(deck)
            .filter(t => MixMaster.UI.isTrackPlayable(t))
            .filter(t => !scopeIds || scopeIds.has(t.id))
            .filter(t => !queueIds.has(t.id))
            .filter(t => {
                const name = t.fullName || t.name;
                return name !== currentName && !queueNames.has(name);
            })
            .slice(0, 8);

        if (suggestions.length === 0) {
            this._autoplayInjecting = false;
            return 0;
        }

        let added = 0;
        suggestions.forEach(track => {
            if (this.addToQueue(track, { force: false, silent: true })) added++;
        });

        if (added > 0) {
            this.emit('autoplayInjected', { tracks: suggestions.slice(0, added) });
            MixMaster.Utils.showNotification(
                `Autoplay: ${added} faixa${added > 1 ? 's' : ''} similar${added > 1 ? 'es' : ''} adicionada${added > 1 ? 's' : ''}`,
                'info'
            );
        }

        this._autoplayInjecting = false;
        return added;
    }

    async _preloadNextTrack() {
        const nextIndex = this._getNextQueueIndex();
        if (nextIndex < 0) return;
        const outId = this.activeDeck;
        const inId = this.incomingDeck;
        const nextTrack = this.queue[nextIndex];
        const incomingDeck = this._getDeck(inId);
        if (nextIndex === this._preloadedIndex && this._deckHasTrack(incomingDeck, nextTrack)) return;
        if (this._preloadJob) return this._preloadJob;
        const token = this._scheduleToken;
        const load = async () => {
            if (incomingDeck.isPlaying) return; // Never overwrite a live deck.
            if (!this._deckHasTrack(incomingDeck, nextTrack)) {
                const loaded = await this.app.library._loadTrackToDeck(nextTrack, inId, { autoPlay: false });
                if (loaded === false) return;
            }
            if (this.activeDeck !== outId || this.incomingDeck !== inId || this.queue[nextIndex] !== nextTrack || token !== this._scheduleToken) return;
            incomingDeck.pauseOffset = 0;
            incomingDeck.loopActive = false;
            this._preloadedIndex = nextIndex;
            this.app.waveform.renderOverview(inId);
            if (this._isMixIntelligenceEnabled() || this._getManualTransitionOverride() || this.gaplessEnabled) {
                this._cachePhrasePlanOnDecks(this._getDeck(outId), incomingDeck);
                this._scheduleAutomixIfReady().catch(error => console.warn('Agendar automix:', error));
            }
        };
        const job = load().finally(() => { if (this._preloadJob === job) this._preloadJob = null; });
        this._preloadJob = job;
        return job;
    }

    _resolvePlayableTracks(tracks) {
        return (tracks || [])
            .filter(t => MixMaster.UI.isTrackPlayable(t))
            .map(t => t.audioBuffer
                ? t
                : this.app.library?.tracks.find(lt => lt.id === t._spotifyEntry?.localTrackId))
            .filter(Boolean);
    }

    _syncQueueFromActivePlaylist() {
        const pm = this.app.playlists;
        if (!pm) return false;

        const tracks = this._resolvePlayableTracks(pm.getActiveTracks());
        if (!tracks.length) return false;

        let idx = 0;
        const liveDeck = this._getDeck(this.activeDeck);
        const liveName = liveDeck?.fileName || liveDeck?.track?.name;
        if (liveName) {
            const found = tracks.findIndex(t => t.fullName === liveName || t.name === liveName);
            if (found >= 0) idx = found;
        }

        this.setQueueFromPlaylist(tracks, idx);
        return true;
    }

    _detectActiveDeckFromPlayback() {
        if (this._pendingJoin || this._automixScheduling || this.isTransitioning) return;
        if (this._getDeck(this.activeDeck)?.isPlaying) return;
        const a = this.app.deckA;
        const b = this.app.deckB;
        if (a?.isPlaying && !b?.isPlaying) {
            this.activeDeck = 'A';
            this.incomingDeck = 'B';
        } else if (b?.isPlaying && !a?.isPlaying) {
            this.activeDeck = 'B';
            this.incomingDeck = 'A';
        } else if (a?.isPlaying) {
            this.activeDeck = 'A';
            this.incomingDeck = 'B';
        } else if (b?.isPlaying) {
            this.activeDeck = 'B';
            this.incomingDeck = 'A';
        }
    }

    onDeckPlay(deckId) {
        // Internal play arms the incoming source; the queue advances only
        // when the crossfade completes, for synchronous AND async Key Lock.
        if (this._internalPlayDecks.has(this._getDeck(deckId))) return;

        // Play do deck de entrada durante transição automix agendada — não cancelar
        if (this._automixScheduledForIndex >= 0 && deckId === this.incomingDeck) {
            return;
        }

        this._cancelScheduledTransition();
        this._preloadedIndex = -1;
        this._automixScheduledForIndex = -1;
        this.activeDeck = deckId;
        this.incomingDeck = deckId === 'A' ? 'B' : 'A';
        const deck = this._getDeck(deckId);
        if (!deck?.fileName || this.queue.length === 0) return;
        const idx = this._findQueueIndexForDeck(deck);
        if (idx >= 0) this.queueIndex = idx;
    }

    onDeckClear(deckId) {
        this._cancelScheduledTransition();
        this._preloadedIndex = -1;
        this._automixScheduledForIndex = -1;
        if (deckId === this.activeDeck) {
            const other = deckId === 'A' ? 'B' : 'A';
            const otherDeck = this._getDeck(other);
            if (otherDeck?.buffer) {
                this.activeDeck = other;
                this.incomingDeck = deckId;
            }
        }
        this._syncQueueIndexFromDecks();
        this._renderQueue();
    }

    reorderQueue(fromIndex, toIndex) {
        if (fromIndex === toIndex || fromIndex < 0 || toIndex < 0) return;
        if (fromIndex >= this.queue.length || toIndex >= this.queue.length) return;
        const [item] = this.queue.splice(fromIndex, 1);
        this.queue.splice(toIndex, 0, item);
        if (this.queueIndex === fromIndex) {
            this.queueIndex = toIndex;
        } else if (fromIndex < this.queueIndex && toIndex >= this.queueIndex) {
            this.queueIndex--;
        } else if (fromIndex > this.queueIndex && toIndex <= this.queueIndex) {
            this.queueIndex++;
        }
        if (this._preloadedIndex === fromIndex) this._preloadedIndex = toIndex;
        this._lastUpcomingIndex = -1;
        this._renderQueue();
    }

    static QUEUE_SORT_COMPARATORS = {
        title: (a, b) => (a.name || '').localeCompare(b.name || '', 'pt-BR', { sensitivity: 'base' }),
        bpm: (a, b) => (a.bpm || 0) - (b.bpm || 0),
        duration: (a, b) => (a.duration || 0) - (b.duration || 0),
        energy: (a, b) => (a.energy ?? 0) - (b.energy ?? 0)
    };

    // Ordenação simples da fila inteira por campo — mesmo conjunto de campos
    // e mesmo botão de direção da Biblioteca/Faixas (ver library.js#sortByField
    // e playlists.js#setSortMode), pras três sessões ficarem parecidas.
    // 'none' restaura a ordem em que as faixas foram colocadas na fila.
    sortQueue(field, dir = 'asc') {
        this.queueSortField = field;
        this.queueSortDir = dir === 'desc' ? 'desc' : 'asc';

        if (field === 'none' || !MixMaster.AutomixEngine.QUEUE_SORT_COMPARATORS[field]) {
            this._renderQueue();
            return;
        }
        if (this.queue.length < 2) return;

        // A faixa atual (tocando/preparada) precisa continuar sendo "a atual"
        // depois do reorder — sem isto, queueIndex ficaria apontando pra
        // posição numérica antiga, agora ocupada por outra faixa.
        const currentTrack = this.queue[this.queueIndex] || null;

        const cmp = MixMaster.AutomixEngine.QUEUE_SORT_COMPARATORS[field];
        const dirMul = this.queueSortDir === 'desc' ? -1 : 1;
        this.queue.sort((a, b) => dirMul * cmp(a, b));

        if (currentTrack) {
            const newIndex = this.queue.indexOf(currentTrack);
            if (newIndex >= 0) this.queueIndex = newIndex;
        }
        this._preloadedIndex = -1;
        this._lastUpcomingIndex = -1;
        this._renderQueue();
    }

    _renderQueue() {
        const el = document.getElementById('queue-list');
        const countEl = document.getElementById('queue-count');
        const clearBtn = document.getElementById('btn-clear-queue');
        if (!el) return;
        if (countEl) {
            countEl.textContent = this.queue.length === 1
                ? '1 faixa'
                : `${this.queue.length} faixas`;
        }
        if (clearBtn) {
            clearBtn.disabled = this.queue.length === 0;
            clearBtn.classList.toggle('is-disabled', this.queue.length === 0);
        }
        if (this.queue.length === 0) {
            this._lastUpcomingIndex = -1;
            el.innerHTML = `
                <div class="queue-empty">
                    <svg class="icon icon-lg" aria-hidden="true"><use href="#icon-queue"/></svg>
                    <p>Nenhuma faixa na fila</p>
                    <p class="queue-empty-hint">Selecione uma playlist e use o botão Fila numa faixa, ou Carregar acima.</p>
                </div>`;
            return;
        }

        const upcomingIndex = this._getUpcomingTransitionIndex();
        this._lastUpcomingIndex = upcomingIndex;

        el.innerHTML = this.queue.map((track, i) => {
            const isCurrent = i === this.queueIndex;
            const isPlayed = i < this.queueIndex;
            const isUpcoming = i === upcomingIndex;
            const transitionBadge = isUpcoming
                ? `<span class="queue-transition-badge" title="Próxima na transição">
                        <span class="queue-wave-icon" aria-hidden="true"><span></span><span></span><span></span></span>
                        <span class="queue-transition-label">Próxima</span>
                   </span>`
                : '';
            return `
            <div class="queue-item${isCurrent ? ' current' : ''}${isPlayed ? ' played' : ''}${isUpcoming ? ' upcoming-transition' : ''}" data-index="${i}" draggable="true">
                <span class="queue-drag-handle" title="Arrastar para reordenar">⠿</span>
                <span class="queue-num">${i + 1}</span>
                <span class="queue-name" title="${String(track.name).replace(/"/g, '&quot;')}">${String(track.name).replace(/</g, '&lt;')}</span>
                ${transitionBadge}
                <span class="queue-bpm">${track.bpm ? track.bpm.toFixed(0) + ' BPM' : ''}</span>
            </div>`;
        }).join('');

        this._bindQueueReorder(el);
        el.querySelectorAll('.queue-item').forEach(item => {
            item.addEventListener('dblclick', () => {
                const idx = parseInt(item.dataset.index, 10);
                if (Number.isNaN(idx)) return;
                this.playQueueTrack(idx, { autoPlay: true });
            });
        });
    }

    _bindQueueReorder(el) {
        let dragIndex = null;

        el.querySelectorAll('.queue-item').forEach(item => {
            item.addEventListener('dragstart', (e) => {
                dragIndex = parseInt(item.dataset.index, 10);
                item.classList.add('dragging');
                e.dataTransfer.effectAllowed = 'move';
            });

            item.addEventListener('dragend', () => {
                item.classList.remove('dragging');
                dragIndex = null;
                el.querySelectorAll('.queue-item').forEach(q => q.classList.remove('drag-over'));
            });

            item.addEventListener('dragover', (e) => {
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                item.classList.add('drag-over');
            });

            item.addEventListener('dragleave', () => item.classList.remove('drag-over'));

            item.addEventListener('drop', (e) => {
                e.preventDefault();
                item.classList.remove('drag-over');
                const toIndex = parseInt(item.dataset.index, 10);
                if (dragIndex != null && dragIndex !== toIndex) {
                    this.reorderQueue(dragIndex, toIndex);
                }
            });
        });
    }

    _highlightQueueTrack(trackId) {
        document.querySelectorAll('.playlist-track-row').forEach(row => {
            row.classList.toggle('playing', parseInt(row.dataset.trackId) === trackId);
        });
    }

    // ============================================================
    // MENU DE CONTEXTO (Biblioteca / Playlist → Fila)
    // ============================================================

    _bindTrackContextMenus() {
        this._ensureContextMenu();

        document.addEventListener('contextmenu', (e) => {
            const row = e.target.closest('.library-row, .playlist-track-row');
            if (!row || e.target.closest('button, input, a')) return;

            const trackId = parseInt(row.dataset.trackId, 10);
            if (Number.isNaN(trackId)) return;

            let track = null;
            if (row.classList.contains('library-row')) {
                track = this.app.library?.tracks.find(t => t.id === trackId);
            } else {
                track = this.app.playlists?._resolveTrack(trackId);
            }

            const playable = this._resolvePlayableTrack(track);
            if (!playable) return;

            e.preventDefault();
            this._showTrackContextMenu(e.clientX, e.clientY, playable);
        });

        document.addEventListener('click', (e) => {
            if (this._contextMenu?.contains(e.target)) return;
            this._hideContextMenu();
        });
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') this._hideContextMenu();
        });
        window.addEventListener('scroll', () => this._hideContextMenu(), true);
    }

    _ensureContextMenu() {
        if (this._contextMenu) return;
        const menu = document.createElement('div');
        menu.id = 'track-queue-context-menu';
        menu.className = 'track-queue-context-menu hidden';
        menu.innerHTML = `
            <button type="button" class="track-queue-menu-item" data-action="play-next">
                <svg class="icon icon-sm" aria-hidden="true"><use href="#icon-skip"/></svg>
                Tocar a seguir
            </button>
            <button type="button" class="track-queue-menu-item" data-action="add-queue">
                <svg class="icon icon-sm" aria-hidden="true"><use href="#icon-queue"/></svg>
                Adicionar à fila
            </button>
            <p class="track-queue-menu-hint">Segure Shift ao clicar para forçar duplicata</p>
        `;
        document.body.appendChild(menu);
        this._contextMenu = menu;
        menu.addEventListener('mousedown', (e) => e.stopPropagation());

        menu.querySelector('[data-action="play-next"]')?.addEventListener('click', (e) => {
            const track = menu._track;
            if (track) this.playNext(track, { force: e.shiftKey });
            this._hideContextMenu();
        });

        menu.querySelector('[data-action="add-queue"]')?.addEventListener('click', (e) => {
            const track = menu._track;
            if (track) {
                const ok = this.addToQueue(track, { force: e.shiftKey });
                if (ok) {
                    MixMaster.Utils.showNotification(`"${track.name}" adicionada à fila`, 'success', 2000);
                }
            }
            this._hideContextMenu();
        });
    }

    _showTrackContextMenu(x, y, track) {
        this._ensureContextMenu();
        const menu = this._contextMenu;
        menu._track = track;
        menu.classList.remove('hidden');
        menu.style.visibility = 'hidden';
        menu.style.left = '0px';
        menu.style.top = '0px';

        const rect = menu.getBoundingClientRect();
        const maxX = window.innerWidth - rect.width - 8;
        const maxY = window.innerHeight - rect.height - 8;
        menu.style.left = `${Math.max(8, Math.min(x, maxX))}px`;
        menu.style.top = `${Math.max(8, Math.min(y, maxY))}px`;
        menu.style.visibility = '';
    }

    _hideContextMenu() {
        if (this._contextMenu) {
            this._contextMenu.classList.add('hidden');
            this._contextMenu._track = null;
        }
    }

    _focusCrossfader(deckId) {
        this.app.mixer.setCrossfader(deckId === 'A' ? 0 : 100);
        const crossfaderEl = document.getElementById('crossfader');
        if (crossfaderEl) crossfaderEl.value = deckId === 'A' ? 0 : 100;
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

    // ============================================================
    // PRÉVIA DA TRANSIÇÃO (chamado pelo mix-editor.js)
    // Toca um trecho curto — fim da faixa A + início da faixa B —
    // num player PRÓPRIO da prévia (dois nós de áudio temporários, mesma
    // topologia de engine.createDeckChain() dos Decks A/B de verdade),
    // conectados a um bus dedicado dentro do masterBus. Ele não usa os
    // Decks A/B reais para tocar, mas se algum deles já estiver tocando
    // quando a prévia começa, esse deck é PAUSADO primeiro — pra prévia
    // não competir com o que já está soando — e é retomado automaticamente
    // (do ponto exato em que parou) quando a prévia termina ou é
    // interrompida.
    //
    // O que a prévia REPRODUZ, a partir do mesmo `_mapManualConfigToExecution`
    // usado na transição real: a forma específica da opção de Volume
    // escolhida (_schedulePreviewVolumeEnvelope, mesma tabela de curvas de
    // _scheduleVolumeEnvelope — não mais um equal-power genérico único),
    // troca de grave/médio/agudo (EQ, via _eqRampWindow compartilhado),
    // sweep de filtro incluindo o burst de ruído de "Saída de ruído final"
    // (via _computeFilterSweepPlan compartilhado), a cauda de Efeito
    // (reverb/eco, via effects.js#previewFxTail — instância temporária,
    // nunca toca nos decks A/B reais) e uma aproximação do Loop da faixa de
    // saída (loopStart/loopEnd nativos do BufferSource).
    // Limitações que continuam (menores, e assim documentadas): o beatmatch
    // (config.beatMatch) é aproximado ajustando o playbackRate da faixa de
    // entrada pela razão de BPM, sem o time-stretch completo via SoundTouch
    // que um Deck real usaria; e o Loop usa loopStart/loopEnd em vez do
    // reagendamento "ao vivo" que _scheduleManualLoop faz num Deck real.
    // ============================================================
    async previewTransition(playlistId, fromId, toId, config) {
        this.stopPreview();

        const engine = this.app.engine || this.app.audioEngine;
        if (!engine?.ctx) throw new Error('Motor de áudio indisponível');
        await engine.resume();

        const fromTrack = this.app.playlists?._resolveTrack(fromId);
        const toTrack = this.app.playlists?._resolveTrack(toId);
        if (!fromTrack?.audioBuffer || !toTrack?.audioBuffer) {
            throw new Error('Faixas ainda não carregadas na biblioteca (áudio indisponível)');
        }

        // Pausa qualquer deck real que esteja tocando agora — a prévia tem
        // o palco só pra ela. Guarda quais decks foram pausados por causa
        // dela pra retomar exatamente esses (e só esses) depois.
        const pausedDeckIds = [];
        ['A', 'B'].forEach((id) => {
            const deck = this._getDeck(id);
            if (deck?.isPlaying) {
                deck.pause();
                pausedDeckIds.push(id);
            }
        });

        const bpm = fromTrack.outroBpm || fromTrack.bpm || 120;
        const rawDuration = this.app.playlists.transitionBarsToSeconds(config.durationBars || 2, bpm);
        const crossDuration = MixMaster.Utils.clamp(rawDuration || 2, 1, 12);
        const leadSec = 1.5;   // trecho da faixa A tocando sozinha antes do crossfade
        const tailSec = 1.5;   // trecho da faixa B tocando sozinha depois do crossfade

        const ctx = engine.ctx;
        const now = ctx.currentTime;
        const startAt = now + 0.05;
        const crossStart = startAt + leadSec;

        const exec = this._mapManualConfigToExecution(config);

        const outChain = engine.createDeckChain();
        const inChain = engine.createDeckChain();
        const bus = this._previewBus(engine);
        outChain.output.connect(bus);
        inChain.output.connect(bus);

        const fromDur = fromTrack.audioBuffer.duration;
        const toDur = toTrack.audioBuffer.duration;
        const fromWindow = Math.min(fromDur, leadSec + crossDuration);
        const fromOffset = Math.max(0, fromDur - fromWindow);
        const toWindow = Math.min(toDur, crossDuration + tailSec);

        const fromSource = ctx.createBufferSource();
        fromSource.buffer = fromTrack.audioBuffer;
        fromSource.connect(outChain.input);

        const toSource = ctx.createBufferSource();
        toSource.buffer = toTrack.audioBuffer;
        toSource.connect(inChain.input);

        // Loop (config.loop / exec.loopBeats) — aproximação com
        // loopStart/loopEnd nativos do próprio BufferSource: toca ~leadSec
        // normalmente e, a partir daí, repete só o trecho final de
        // `loopBeats` batidas pelo resto do orçamento de duração (fromWindow
        // — start() já limita o total, então o loop nunca ultrapassa isso).
        // loopSec é limitado a 40% da janela pra sempre sobrar espaço de
        // verdade pra repetir pelo menos uma vez — a primeira versão deste
        // fix calculava loopEnd = fromOffset + fromWindow, o que consumia
        // TODO o orçamento de duração já na primeira passada e o loop nunca
        // chegava a repetir (pego antes de entregar — ver conversa). ANTES
        // deste fix (as duas versões), a prévia ignorava exec.loopBeats por
        // completo — com um loop de 4 ou 8 batidas configurado, tocava a
        // faixa de saída "reta" do início ao fim, sem repetir nada.
        if (exec.loopBeats > 0) {
            const beatSec = 60 / MixMaster.Utils.clamp(bpm, 40, 220);
            const loopSec = MixMaster.Utils.clamp(exec.loopBeats * beatSec, 0.15, fromWindow * 0.4);
            const preLoopSec = Math.min(leadSec, fromWindow - loopSec);
            const loopEnd = fromOffset + Math.max(loopSec, preLoopSec);
            fromSource.loop = true;
            fromSource.loopStart = Math.max(fromOffset, loopEnd - loopSec);
            fromSource.loopEnd = loopEnd;
        }

        if (config.beatMatch !== false) {
            const fromBpm = fromTrack.outroBpm || fromTrack.bpm;
            const toBpm = toTrack.introBpm || toTrack.bpm;
            if (fromBpm && toBpm) {
                toSource.playbackRate.value = MixMaster.Utils.clamp(fromBpm / toBpm, 0.85, 1.15);
            }
        }

        // Volume / crossfade — agora usa a MESMA tabela de formas
        // (_volumeWarpFns) que a transição ao vivo, em vez de um
        // equal-power genérico único pra qualquer volumeStyle. ANTES as 9
        // opções de Volume soavam todas idênticas na prévia (só
        // distinguindo corte quase-instantâneo via exec.hardCut), mesmo já
        // diferenciadas de verdade em _scheduleVolumeEnvelope.
        const fadeDuration = exec.hardCut ? Math.min(crossDuration, 0.4) : crossDuration;
        this._schedulePreviewVolumeEnvelope(outChain, inChain, fadeDuration, crossStart, exec.volumeStyle, bpm);

        // EQ — troca de grave/médio (bass swap), a menos que o preset peça "flat"
        if (!exec.skipEq) {
            this._schedulePreviewBassSwap(outChain, inChain, crossDuration, crossStart, exec.eqStyle);
        }

        // Filtro — sweep de acordo com o estilo do preset
        this._schedulePreviewFilterSweep(outChain, inChain, exec.filterStyle, crossDuration, crossStart);

        // Efeitos (reverb/eco) — instância própria e temporária, plugada
        // direto no bus da prévia (nunca nos decks A/B reais — ver
        // effects.js#previewFxTail). ANTES a prévia não tocava efeito
        // nenhum, então presets que só se diferenciam pelo Efeito
        // (Surgir/Dissolver/Afterglow x Crossfade) soavam idênticos entre
        // si na prévia.
        const effectCleanups = [];
        if (exec.effectVariant && this.app.effects?.previewFxTail) {
            const fxOpts = this._effectTailOptions(exec.effectVariant, crossDuration);
            const triggerAt = crossStart + fxOpts.triggerOffsetSec;
            const cleanup = this.app.effects.previewFxTail(ctx, fromTrack.audioBuffer, bus, {
                variant: exec.effectVariant,
                tailDurationSec: fxOpts.tailDurationSec,
                decaySec: fxOpts.decaySec,
                feedbackAmount: fxOpts.feedbackAmount,
                triggerAt,
                bpm
            });
            if (typeof cleanup === 'function') effectCleanups.push(cleanup);
        }

        fromSource.start(startAt, fromOffset, fromWindow);
        toSource.start(startAt, 0, toWindow);

        const totalSec = Math.max(fromWindow, toWindow) + 0.1;

        return new Promise((resolve) => {
            const stopTimer = setTimeout(() => this.stopPreview(), totalSec * 1000);
            this._activePreview = { fromSource, toSource, outChain, inChain, stopTimer, pausedDeckIds, effectCleanups, resolve };
        });
    }

    stopPreview() {
        const p = this._activePreview;
        if (!p) return;
        clearTimeout(p.stopTimer);

        const engine = this.app.engine || this.app.audioEngine;
        const now = engine?.ctx?.currentTime ?? 0;
        [p.fromSource, p.toSource].forEach(src => {
            try { src.stop(now); } catch (_) { /* já parado/terminado */ }
            try { src.disconnect(); } catch (_) { /* ignore */ }
        });
        [p.outChain, p.inChain].forEach(chain => {
            try { chain.output.disconnect(); } catch (_) { /* ignore */ }
        });
        (p.effectCleanups || []).forEach(fn => { try { fn(); } catch (_) { /* ignore */ } });

        // Retoma, do ponto exato em que pararam, só os decks que a própria
        // prévia pausou ao começar — se o usuário pausou outro deck na mão
        // enquanto a prévia tocava, esse continua pausado.
        (p.pausedDeckIds || []).forEach((id) => {
            const deck = this._getDeck(id);
            if (deck && !deck.isPlaying) deck.play();
        });

        this._activePreview = null;
        p.resolve?.();
    }

    // Bus dedicado da prévia dentro do masterBus — respeita o volume master,
    // mas nunca é tocado pelo crossfader/EQ/PFL dos decks A/B reais.
    _previewBus(engine) {
        if (!this._previewBusNode || this._previewBusNode._ctx !== engine.ctx) {
            const bus = engine.ctx.createGain();
            bus.gain.value = 1;
            bus.connect(engine.masterBus);
            bus._ctx = engine.ctx;
            this._previewBusNode = bus;
        }
        return this._previewBusNode;
    }

    // ANTES esta função (_schedulePreviewCrossfade) sempre agendava um
    // crossfade equal-power genérico pra QUALQUER volumeStyle — na PRÉVIA
    // (e só nela), as 9 opções de Volume soavam todas idênticas (só
    // distinguindo corte quase-instantâneo via exec.hardCut/fadeDuration),
    // mesmo já diferenciadas de verdade em _scheduleVolumeEnvelope pra
    // transição ao vivo. Mesma ideia de _schedulePreviewBassSwap/
    // _schedulePreviewFilterSweep: reaproveita a tabela de formas
    // (_volumeWarpFns), escrevendo direto no crossfaderGain dos chains
    // temporários da prévia em vez de passar por mixer.decks[id] (que não
    // existe pra esses chains) como as versões "ao vivo" fazem.
    _schedulePreviewVolumeEnvelope(outChain, inChain, durationSec, startAt, volumeStyle, bpm) {
        const ctx = outChain.output.context;
        const W = this._volumeWarpFns();
        const oneBarSec = 4 * (60 / MixMaster.Utils.clamp(bpm || 120, 40, 220));

        const shaped = (outWarp, inWarp) => {
            const steps = Math.min(2048, Math.max(2, Math.ceil(durationSec * 128)));
            const fadeOut = new Float32Array(steps);
            const fadeIn = new Float32Array(steps);
            for (let i = 0; i < steps; i++) {
                const t = i / (steps - 1);
                fadeOut[i] = Math.cos(outWarp(t) * Math.PI / 2);
                fadeIn[i] = Math.sin(inWarp(t) * Math.PI / 2);
            }
            outChain.crossfaderGain.gain.setValueAtTime(1, ctx.currentTime);
            inChain.crossfaderGain.gain.setValueAtTime(0, ctx.currentTime);
            outChain.crossfaderGain.gain.setValueCurveAtTime(fadeOut, startAt, durationSec);
            inChain.crossfaderGain.gain.setValueCurveAtTime(fadeIn, startAt, durationSec);
        };

        const overlap = () => {
            outChain.crossfaderGain.gain.setValueAtTime(1, startAt);
            inChain.crossfaderGain.gain.setValueAtTime(1, startAt);
        };

        const boundedOverlap = (boundedSec) => {
            const boundEnd = startAt + MixMaster.Utils.clamp(boundedSec, 0.05, durationSec);
            outChain.crossfaderGain.gain.setValueAtTime(1, startAt);
            inChain.crossfaderGain.gain.setValueAtTime(1, startAt);
            outChain.crossfaderGain.gain.setValueAtTime(0, boundEnd);
        };

        const boundedFadeIn = (boundedSec) => {
            const fadeInSec = MixMaster.Utils.clamp(boundedSec, 0.05, durationSec);
            const cutAt = startAt + Math.max(fadeInSec, durationSec * 0.85);
            outChain.crossfaderGain.gain.setValueAtTime(1, startAt);
            outChain.crossfaderGain.gain.setValueAtTime(1, cutAt);
            outChain.crossfaderGain.gain.setValueAtTime(0, cutAt + 0.01);

            const steps = Math.min(2048, Math.max(2, Math.ceil(fadeInSec * 128)));
            const fadeIn = new Float32Array(steps);
            for (let i = 0; i < steps; i++) fadeIn[i] = Math.sin((i / (steps - 1)) * Math.PI / 2);
            inChain.crossfaderGain.gain.setValueAtTime(0, startAt);
            inChain.crossfaderGain.gain.setValueCurveAtTime(fadeIn, startAt, fadeInSec);
            inChain.crossfaderGain.gain.setValueAtTime(1, startAt + fadeInSec);
        };

        // corte_central/nenhum já chegam aqui com durationSec bem curto
        // (o chamador aplica Math.min(crossDuration, 0.4) via exec.hardCut
        // antes de passar pra cá — mesma ideia de _scheduleCrossfade na
        // transição ao vivo), então um equal-power linear simples já
        // reproduz o "corte rápido" sem precisar de uma forma dedicada.
        switch (volumeStyle) {
            case 'sobrepor':
                overlap();
                return;
            case 'sobrepor_1_compasso':
                boundedOverlap(oneBarSec);
                return;
            case 'fade_1_compasso':
                boundedFadeIn(oneBarSec);
                return;
            case 'fade_in_out':
                shaped(W.sigmoid, W.sigmoid);
                return;
            case 'fade_saida_rapida':
                shaped(W.earlyComplete(0.6), W.linear);
                return;
            case 'fade_corte':
                shaped(W.stepAt(0.85), W.linear);
                return;
            case 'corte_fade':
                shaped(W.linear, W.stepAt(0.15));
                return;
            case 'corte_central':
            case 'nenhum':
            case 'gradual':
            default:
                shaped(W.linear, W.linear);
                return;
        }
    }

    // ANTES esta função ignorava por completo o eqStyle e sempre rodava uma
    // única rampa linear cobrindo a janela inteira — então, na PRÉVIA (e só
    // nela), as 5 opções nomeadas de EQ (Troca de grave central, Fim da
    // troca de graves, Corte rápido/longo de graves, Fade out de graves)
    // soavam todas idênticas, mesmo já sendo corretamente diferenciadas na
    // transição ao vivo via _eqRampWindow(). Reaproveitar a mesma função
    // aqui garante que "Ouvir prévia" passe a representar fielmente o que
    // realmente vai tocar.
    _schedulePreviewBassSwap(outChain, inChain, durationSec, startAt, eqStyle) {
        const { start, end } = this._eqRampWindow(durationSec, eqStyle);
        const rampStart = startAt + start;
        const rampEnd = Math.max(rampStart + 0.05, startAt + end);
        const includeHi = eqStyle === 'tres_bandas';
        const ramp = (chain, band, fromVal, toVal) => {
            if (chain.eq3) {
                const param = band === 'lo' ? chain.eq3.low : band === 'mid' ? chain.eq3.mid : chain.eq3.high;
                if (!param) return;
                param.setValueAtTime(fromVal, rampStart);
                param.linearRampToValueAtTime(toVal, rampEnd);
            } else {
                const node = band === 'lo' ? chain.eqLow : band === 'mid' ? chain.eqMid : chain.eqHigh;
                if (!node) return;
                node.gain.setValueAtTime(fromVal, rampStart);
                node.gain.linearRampToValueAtTime(toVal, rampEnd);
            }
        };
        ramp(outChain, 'lo', 0, -24);
        ramp(inChain, 'lo', -24, 0);
        ramp(outChain, 'mid', 0, -8);
        ramp(inChain, 'mid', -8, 0);
        if (includeHi) {
            ramp(outChain, 'hi', 0, -6);
            ramp(inChain, 'hi', -6, 0);
        }
    }

    // Reaproveita _computeFilterSweepPlan (a mesma "fonte de verdade" usada
    // pela transição ao vivo em _scheduleFilterSweep) em vez de manter uma
    // segunda implementação à parte. ANTES a prévia: (a) só reconhecia
    // 'rise'/'cut'/'blend', então as 6 opções nomeadas do dropdown Filtro
    // colapsavam em só 2 comportamentos aqui; (b) usava frequências
    // diferentes da transição real (8000Hz em vez de 1200Hz no 'rise');
    // (c) no 'cut', só tocava no filtro da ENTRADA (lowpass) e nunca no da
    // SAÍDA — a transição real (antes do fix) tocava nos dois, só que com
    // os lados trocados. Ou seja, prévia e transição real nunca bateram uma
    // com a outra pra essa opção.
    _schedulePreviewFilterSweep(outChain, inChain, style, durationSec, startAt) {
        const plan = this._computeFilterSweepPlan(style, durationSec);
        const applySide = (filterNode, side) => {
            if (!filterNode || !side) return;
            const [winStart, winEnd] = side.window;
            const rampStart = startAt + winStart;
            const rampEnd = Math.max(rampStart + 0.05, startAt + winEnd);
            filterNode.type = side.type;
            filterNode.frequency.setValueAtTime(side.from, startAt);
            if (rampStart > startAt) filterNode.frequency.setValueAtTime(side.from, rampStart);
            filterNode.frequency.exponentialRampToValueAtTime(side.to, rampEnd);
        };
        applySide(outChain.filterNode, plan.out);
        applySide(inChain.filterNode, plan.in);

        // "Saída de ruído final" — versão local da textura de
        // effects.js#playNoiseBurst, plugada direto no outChain temporário
        // da prévia (que não passa por this.deckChains['A'/'B']).
        if (plan.noise) {
            const ctx = outChain.output.context;
            const triggerAt = startAt + plan.noise.triggerAt;
            const noiseDur = plan.noise.durationSec;
            const bufferSize = Math.max(1, Math.ceil(noiseDur * ctx.sampleRate));
            const noiseBuffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
            const data = noiseBuffer.getChannelData(0);
            for (let i = 0; i < bufferSize; i++) data[i] = Math.random() * 2 - 1;

            const source = ctx.createBufferSource();
            source.buffer = noiseBuffer;
            const filter = ctx.createBiquadFilter();
            filter.type = 'highpass';
            filter.Q.value = 0.9;
            filter.frequency.setValueAtTime(800, triggerAt);
            filter.frequency.exponentialRampToValueAtTime(9000, triggerAt + noiseDur);
            const envelope = ctx.createGain();
            envelope.gain.setValueAtTime(0.0001, triggerAt);
            envelope.gain.exponentialRampToValueAtTime(0.35, triggerAt + noiseDur * 0.15);
            envelope.gain.setValueAtTime(0.35, triggerAt + noiseDur * 0.7);
            envelope.gain.exponentialRampToValueAtTime(0.0001, triggerAt + noiseDur);
            source.connect(filter);
            filter.connect(envelope);
            envelope.connect(outChain.volumeNode);
            try {
                source.start(triggerAt);
                source.stop(triggerAt + noiseDur + 0.05);
            } catch (_) { /* ignore */ }
            source.onended = () => {
                try { filter.disconnect(); } catch (_) { /* ignore */ }
                try { envelope.disconnect(); } catch (_) { /* ignore */ }
            };
        }
    }

    destroy() {
        this._cancelScheduledTransition();
        this.stopPreview();
        this._osd?.hide();
        if (this._monitorInterval) clearInterval(this._monitorInterval);
    }
};
