// ============================================================
// MixMaster DJ — Main Application (app.js)
// Inicializa e integra todos os módulos do sistema
// ============================================================
window.MixMaster = window.MixMaster || {};

MixMaster.App = class App {
    constructor() {
        this.engine = null;
        this.deckA = null;
        this.deckB = null;
        this.mixer = null;
        this.effects = null;
        this.waveform = null;
        this.ui = null;
        this.library = null;
        this.playlists = null;
        this.automix = null;
        this.assistant = null;
        this.learning = null;
        this.isInitialized = false;
    }

    async init() {
        console.log('%c🎧 MixMaster DJ — Iniciando...', 'color: #00d4ff; font-size: 16px; font-weight: bold;');

        try {
            // 1. Motor de áudio e decks
            this.engine = new MixMaster.AudioEngine();
            await this.engine.init();
            await this.engine.resume();

            this.deckA = new MixMaster.Deck(this.engine, 'A');
            this.deckB = new MixMaster.Deck(this.engine, 'B');

            this.mixer = new MixMaster.Mixer(this.engine);
            this.mixer.registerDeck('A', this.deckA.chain);
            this.mixer.registerDeck('B', this.deckB.chain);
            this.mixer.setCrossfader(50);

            this.effects = new MixMaster.Effects(this.engine);
            this.effects.registerDeck('A', this.deckA.chain);
            this.effects.registerDeck('B', this.deckB.chain);
            this.effects.initEffects('A');
            this.effects.initEffects('B');

            this.waveform = new MixMaster.WaveformRenderer();
            this.waveform.init(
                document.getElementById('waveform-overview-a'),
                document.getElementById('waveform-overview-b'),
                document.getElementById('waveform-detail-a'),
                document.getElementById('waveform-detail-b')
            );
            this.waveform.startAnimation();

            // 2. UI PRIMEIRO — garante que botões funcionem imediatamente
            this.ui = new MixMaster.UI(this);
            this.ui.init();
            this.ui.startUpdateLoop();

            // 3. Módulos auxiliares (leves)
            // ANTES, qualquer erro num construtor deste bloco (classe indefinida,
            // erro de import, etc.) derrubava o try/catch geral do init() e
            // impedia tudo o que vinha depois de ser criado — inclusive o
            // AutomixEngine (prioridade #1 do produto) e o _bindDeckEvents()
            // que liga os eventos 'ended'/'seek' dos decks ao automix. Cada
            // módulo periférico agora é isolado no próprio try/catch (mesmo
            // padrão que track-markers.js já usa em _loadFromStorage), então
            // uma falha aqui vira só um aviso no console/notificação, e o
            // Automix é sempre alcançado e inicializado.
            await this._safeInit('Assistente de IA', () => {
                this.assistant = new MixMaster.DJAssistant(this);
            });

            await this._safeInit('Modo Aprendizado', async () => {
                this.learning = new MixMaster.LearningMode(this);
                await this.learning.init();
            });

            await this._safeInit('Biblioteca', async () => {
                this.library = new MixMaster.Library(this);
                await this.library.init();
            });

            await this._safeInit('Marcadores de faixa', async () => {
                this.trackMarkers = new MixMaster.TrackMarkers(this);
                await this.trackMarkers.init();
                this._bindMarkerPersistence();
            });

            await this._safeInit('Atalhos', async () => {
                this.shortcuts = new MixMaster.Shortcuts(this);
                await this.shortcuts.initUI();
            });

            await this._safeInit('Backup', () => {
                this.backup = new MixMaster.Backup(this);
                this.backup.initUI();
            });

            // Editor de mixagem manual entre pares de faixas da playlist.
            // Sem isto, MixMaster.mixEditor ficava undefined e o clique no
            // chip "🎚 Mix" da playlist não fazia absolutamente nada.
            await this._safeInit('Editor de mixagem', () => {
                this.mixEditor = new MixMaster.MixEditor(this);
                MixMaster.mixEditor = this.mixEditor;
            });

            // Editor de playlist (nome, capa e ordem das faixas) — botão de
            // lápis ao lado do nome da playlist ativa na sidebar.
            await this._safeInit('Editor de playlist', () => {
                this.playlistEditor = new MixMaster.PlaylistEditor(this);
                MixMaster.playlistEditor = this.playlistEditor;
            });

            // Tela de "Transições aprendidas" (Configurações) — upload de
            // print+áudio de exemplos reais pra treinar o Automix (ver
            // learned-transitions.js/transition-image-extractor.js).
            await this._safeInit('Transições aprendidas (UI)', () => {
                this.learnedTransitionsUI = new MixMaster.LearnedTransitionsUI(this);
                this.learnedTransitionsUI.init();
                MixMaster.learnedTransitionsUI = this.learnedTransitionsUI;
            });

            // Botão "Separar em Janelas" ao lado de Configurações — permite
            // destacar Visualização / Decks+Efeitos / Biblioteca+Mixer em até
            // 3 janelas independentes, reordenáveis e reunidas a qualquer hora.
            await this._safeInit('Janelas de workspace', () => {
                this.workspaceWindows = new MixMaster.WorkspaceWindows(this);
                MixMaster.workspaceWindows = this.workspaceWindows;
            });

            // Transições aprendidas (ver js/learned-transitions.js) — precisa
            // estar pronto ANTES do automix.init() abaixo, já que qualquer
            // transição em tempo real pode consultar o banco. Módulo leve
            // (só lê o IndexedDB e cacheia em memória): falhar aqui não deve
            // travar o app inteiro, só deixa o Automix sem exemplos aprendidos.
            await this._safeInit('Transições aprendidas', async () => {
                await MixMaster.LearnedTransitions.init();
            });

            // Automix é a prioridade #1 do produto — não fica mais atrás de
            // nenhum módulo periférico desprotegido; se ele falhar, o erro
            // sobe e é tratado pelo catch geral do init() abaixo (comportamento
            // antigo preservado só para o núcleo, não para os módulos leves).
            this.automix = new MixMaster.AutomixEngine(this);
            this.automix.init();

            this.engine.bindVolumeControls(this);

            this._bindDeckEvents();
            this._bindSettings();

            window.MixMaster.app = this;
            this.isInitialized = true;
            const pythonStatus = document.getElementById('analysis-python-status');
            if (window.electronAPI?.getAnalysisStatus) {
                window.electronAPI.getAnalysisStatus().then(result => {
                    if (pythonStatus) pythonStatus.textContent = result.ok
                        ? 'Análise Python disponível'
                        : `Análise Python indisponível: ${result.error}. As transições usam a análise local.`;
                }).catch(() => { if (pythonStatus) pythonStatus.textContent = 'Análise Python indisponível. As transições usam a análise local.'; });
            } else if (pythonStatus) pythonStatus.textContent = 'Análise Python disponível na versão desktop.';

            console.log('%c🎧 MixMaster DJ — Pronto!',
                'color: #00ff88; font-size: 14px; font-weight: bold;');

            MixMaster.Utils.showNotification(
                window.electronAPI?.isDesktop
                    ? '🎧 MixMaster DJ pronto! Crie playlists e comece a mixar.'
                    : '🎧 MixMaster DJ pronto!',
                'success', 4000
            );

            // 4. Playlists em background (não bloqueia a UI)
            this.playlists = new MixMaster.PlaylistManager(this);
            this.playlists._bindUI();
            await this.playlists.init().catch(err => {
                console.warn('Playlists init:', err);
            });
            // `this.playlists` só existe a partir daqui — não dá pra ligar
            // este listener dentro de automix.init() (roda antes). Trocar de
            // playlist ativa pode trocar o `mixEnabled` que conta pra
            // _isMixIntelligenceEnabled(), então o indicador do slider
            // "Transição gradual" precisa reagir a isso também.
            this.playlists.on('activePlaylistChanged', () => {
                this.automix?.invalidatePlan();
                this.automix?._updateStatusUI?.();
            });

            this.spotify = new MixMaster.SpotifyManager(this);
            await this.spotify.init().catch(err => {
                console.warn('Spotify init:', err);
            });

        } catch (error) {
            console.error('❌ Erro ao inicializar MixMaster DJ:', error);
            MixMaster.Utils.showNotification(
                'Erro ao inicializar: ' + error.message,
                'error', 10000
            );
        }
    }

    // Roda `fn` isolado num try/catch: se um módulo periférico falhar ao
    // instanciar/inicializar, loga o erro, avisa o usuário e deixa o resto
    // do init() continuar — em vez de derrubar tudo o que vem depois
    // (inclusive o Automix) como acontecia antes.
    async _safeInit(name, fn) {
        try {
            await fn();
        } catch (error) {
            console.error(`⚠️ Módulo "${name}" falhou ao inicializar:`, error);
            MixMaster.Utils.showNotification?.(
                `Aviso: "${name}" não pôde ser iniciado (${error.message}).`,
                'warning', 6000
            );
        }
    }

    async flushStorage() {
        await Promise.all([
            this.playlists?.flushStorage?.(), this.trackMarkers?.flushStorage?.(),
            this.shortcuts?.flushStorage?.(), this.learning?.flushStorage?.()
        ]);
    }

    _bindMarkerPersistence() {
        if (!this.trackMarkers) return;
        this.trackMarkers.bindDeck(this.deckA, 'A');
        this.trackMarkers.bindDeck(this.deckB, 'B');
    }

    _bindDeckEvents() {
        ['A', 'B'].forEach(id => {
            const deck = id === 'A' ? this.deckA : this.deckB;
            if (!deck) return;
            deck.on('ended', () => {
                this.automix?._onDeckEnded(id);
            });
            // Sem isto, voltar a música (scrub/seek) não cancelava a transição
            // já agendada pelo automix — ela continuava contando pro horário
            // antigo, agendado no relógio do AudioContext/setTimeout, e cortava
            // o áudio de qualquer forma, ignorando o seek do usuário.
            deck.on('seek', () => {
                this.automix?._onDeckSeek(id);
            });
            deck.on('pitchChange', (_value, options) => {
                if (!options?.internal) this.automix?._onDeckSeek(id);
            });
            // Mesmo motivo do seek: pausar/parar/ejetar manualmente o deck
            // durante a janela de lead-in de uma transição já agendada (ver
            // automix.js#_cancelPendingTransitionForDeck) não cancelava nada
            // antes — o deck de entrada começava a tocar sozinho no horário
            // agendado mesmo com a faixa principal pausada.
            deck.on('pause', () => {
                this.automix?._onDeckPause(id);
            });
            deck.on('stop', () => {
                this.automix?._onDeckStop(id);
            });
            deck.on('cleared', () => {
                this.automix?._onDeckStop(id);
            });
        });
    }

    _bindSettings() {
        const vibeAnalysisToggle = document.getElementById('setting-vibe-analysis');
        if (vibeAnalysisToggle && MixMaster.embeddingEngine) {
            vibeAnalysisToggle.checked = MixMaster.embeddingEngine.enabled;
            const status = document.getElementById('analysis-vibe-status');
            if (status) status.textContent = MixMaster.embeddingEngine.status.message;
            vibeAnalysisToggle.addEventListener('change', () => {
                MixMaster.embeddingEngine.setEnabled(vibeAnalysisToggle.checked);
                if (vibeAnalysisToggle.checked) this.library?.analyzePendingVibes();
            });
        }
        const quantizeSelect = document.getElementById('setting-quantize');
        if (quantizeSelect) {
            quantizeSelect.value = this.deckA.quantizeMode;
            quantizeSelect.addEventListener('change', () => {
                this.deckA.quantizeMode = this.deckB.quantizeMode = quantizeSelect.value;
                localStorage.setItem('mixmaster_quantize', quantizeSelect.value);
                MixMaster.Utils.showNotification(`Quantização: ${quantizeSelect.value}`, 'info');
            });
        }

        const waveformColorSelect = document.getElementById('setting-waveform-color');
        if (waveformColorSelect && this.waveform) {
            waveformColorSelect.value = this.waveform.colorMode;
            waveformColorSelect.addEventListener('change', () => {
                this.waveform.setColorMode(waveformColorSelect.value);
                localStorage.setItem('mixmaster_waveform_color', waveformColorSelect.value);
                MixMaster.Utils.showNotification(`Cores da waveform: ${waveformColorSelect.selectedOptions[0].textContent}`, 'info');
            });
        }

        const waveformSpeedSelect = document.getElementById('setting-waveform-speed');
        if (waveformSpeedSelect && this.waveform) {
            waveformSpeedSelect.value = this.waveform.updateSpeed;
            waveformSpeedSelect.addEventListener('change', () => {
                this.waveform.setUpdateSpeed(waveformSpeedSelect.value);
                localStorage.setItem('mixmaster_waveform_speed', waveformSpeedSelect.value);
                MixMaster.Utils.showNotification(`Velocidade da waveform: ${waveformSpeedSelect.selectedOptions[0].textContent}`, 'info');
            });
        }

        const aiLevelSelect = document.getElementById('setting-ai-level');
        if (aiLevelSelect) {
            aiLevelSelect.addEventListener('change', () => {
                if (this.assistant) {
                    this.assistant.setLevel(aiLevelSelect.value);
                    MixMaster.Utils.showNotification(`IA: ${aiLevelSelect.value}`, 'info');
                }
            });
        }

        const crossfadeDefault = document.getElementById('setting-crossfade-default');
        const crossfadeSettingSlider = document.getElementById('setting-crossfade-slider');
        const crossfadeSettingLabel = document.getElementById('setting-crossfade-label');

        const syncCrossfadeSetting = (val) => {
            if (this.automix) this.automix.crossfadeDuration = val;
            this.automix?.invalidatePlan();
            const slider = document.getElementById('crossfade-duration');
            if (slider) {
                slider.value = val;
                MixMaster.Utils.updateSpotifyRangeProgress?.(slider);
            }
            if (crossfadeSettingSlider) {
                crossfadeSettingSlider.value = val;
                MixMaster.Utils.updateSpotifyRangeProgress?.(crossfadeSettingSlider);
            }
            if (crossfadeDefault) crossfadeDefault.value = String(val);
            const label = document.getElementById('crossfade-duration-label');
            if (label) label.textContent = `${val}s`;
            if (crossfadeSettingLabel) crossfadeSettingLabel.textContent = `${val}s`;
            if (this.automix) this.automix._updateStatusUI();
        };

        if (crossfadeSettingSlider) {
            MixMaster.Utils.updateSpotifyRangeProgress?.(crossfadeSettingSlider);
            crossfadeSettingSlider.addEventListener('input', () => {
                syncCrossfadeSetting(parseInt(crossfadeSettingSlider.value, 10));
            });
        }

        if (crossfadeDefault) {
            crossfadeDefault.addEventListener('change', () => {
                syncCrossfadeSetting(parseInt(crossfadeDefault.value, 10));
            });
        }

        const normSetting = document.getElementById('setting-volume-normalization');
        if (normSetting) {
            normSetting.addEventListener('change', () => {
                if (this.engine) {
                    this.engine.setVolumeNormalization(normSetting.checked);
                    this.engine._reapplyNormalizationForLoadedDecks();
                }
                const toggle = document.getElementById('volume-normalization-toggle');
                if (toggle) toggle.checked = normSetting.checked;
            });
        }

        const vibeWeightSlider = document.getElementById('setting-vibe-weight');
        const vibeWeightLabel = document.getElementById('setting-vibe-weight-label');
        if (vibeWeightSlider) {
            vibeWeightSlider.value = String(this.playlists?.vibeWeight ?? MixMaster.PlaylistManager.DEFAULT_VIBE_WEIGHT);
            if (vibeWeightLabel) vibeWeightLabel.textContent = vibeWeightSlider.value;
            MixMaster.Utils.updateSpotifyRangeProgress?.(vibeWeightSlider);
            vibeWeightSlider.addEventListener('input', () => {
                const val = parseInt(vibeWeightSlider.value, 10);
                localStorage.setItem('mixmaster_vibe_weight', String(val));
                if (this.playlists) this.playlists.vibeWeight = val;
                if (vibeWeightLabel) vibeWeightLabel.textContent = String(val);
                MixMaster.Utils.updateSpotifyRangeProgress?.(vibeWeightSlider);
            });

            // O peso da Vibe só entra na conta no critério 'umbra' — nos
            // critérios 'bpm' e 'type' o termo de embedding nem é somado ao
            // score (ver _scoreLibraryCompatibility/_scoreTrackCompatibility),
            // então o slider mexia sem nenhum efeito visível, sem avisar o
            // usuário. Desativa o slider quando NENHUM dos dois lugares que
            // usam critério (Biblioteca e Faixas) está em 'umbra' — reativa
            // assim que qualquer um dos dois voltar pra lá.
            const librarySelect = document.getElementById('library-sort-criteria');
            const playlistSelect = document.getElementById('playlist-sort-criteria');
            const updateVibeAvailability = () => {
                const relevant = librarySelect?.value === 'umbra' || playlistSelect?.value === 'umbra';
                vibeWeightSlider.disabled = !relevant;
                vibeWeightSlider.title = relevant
                    ? ''
                    : 'Só faz efeito com o critério "Umbra (BPM+Tom+Energia)" — mude o critério da Biblioteca ou das Faixas pra "Umbra" pra usar este peso.';
                const row = vibeWeightSlider.closest('.setting-item, .setting-group') || vibeWeightSlider.parentElement;
                row?.classList.toggle('setting-disabled', !relevant);
            };
            updateVibeAvailability();
            librarySelect?.addEventListener('change', updateVibeAvailability);
            playlistSelect?.addEventListener('change', updateVibeAvailability);
        }

        document.querySelectorAll('input[name="setting-volume-level"]').forEach(radio => {
            radio.addEventListener('change', () => {
                if (!radio.checked || !this.engine) return;
                this.engine.setVolumeLevel(radio.value);
                this.engine._syncVolumeLevelRadios(radio.value);
            });
        });
    }
};

document.addEventListener('DOMContentLoaded', async () => {
    if (window.electronAPI?.isDesktop) {
        document.body.classList.add('is-desktop');
    }

    const app = new MixMaster.App();
    try {
        await app.init();
        setTimeout(() => window.dispatchEvent(new Event('resize')), 150);
    } catch (error) {
        console.error('Erro na inicialização:', error);
    }
});
