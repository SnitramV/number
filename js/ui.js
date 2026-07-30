// ============================================================
// MixMaster DJ — UI Controller (ui.js)
// Conecta a interface HTML aos módulos de áudio
// ============================================================
window.MixMaster = window.MixMaster || {};

MixMaster.UI = class UI {
    constructor(app) {
        this.app = app;
        this.mode = 'beginner'; // 'beginner' or 'advanced'
        this.vuAnimationId = null;
        this.knobElements = {};
    }

    init() {
        try {
            this._bindDeckControls('A');
            this._bindDeckControls('B');
            this._bindMixerControls();
            this._bindEffectControls();
            this._bindModeToggle();
            this._bindOverlays();
            this._bindKeyboardShortcuts();
            this._initKnobVisuals();
            this._bindKnobDrag();
            this._startVUMeters();
            this._startJogWheelAnimation();
            this._applyMode();
            console.log('✅ UI conectada');
        } catch (err) {
            console.error('Erro ao conectar UI:', err);
            MixMaster.Utils.showNotification('Erro na interface: ' + err.message, 'error', 8000);
        }
    }

    // ============================================================
    // DECK CONTROLS
    // ============================================================
    _bindDeckControls(deckId) {
        const d = deckId.toLowerCase();
        const deck = deckId === 'A' ? this.app.deckA : this.app.deckB;

        // --- Load Track ---
        const loadBtn = document.getElementById(`deck-${d}-load`);
        const fileInput = document.getElementById(`deck-${d}-file`);
        if (loadBtn && fileInput) {
            loadBtn.addEventListener('click', () => fileInput.click());
            fileInput.addEventListener('change', async (e) => {
                const file = e.target.files[0];
                if (!file) return;
                try {
                    loadBtn.classList.add('loading');
                    loadBtn.innerHTML = '<span class="load-icon">⏳</span> CARREGANDO...';
                    const arrayBuffer = await file.arrayBuffer();
                    const audioBuffer = await this.app.engine.decodeAudio(arrayBuffer);
                    await deck.loadTrack(audioBuffer, file.name);

                    // Atualizar UI após carregar
                    this._updateDeckInfo(deckId);
                    this.app.waveform.setDeck(deckId, deck);
                    this.app.waveform.renderOverview(deckId);

                    // Adicionar à biblioteca
                    if (this.app.library) {
                        this.app.library.addTrackFromDeck(file.name, deck);
                    }

                    MixMaster.Utils.showNotification(
                        `${file.name} carregado no Deck ${deckId}`, 'success'
                    );
                } catch (err) {
                    console.error('Erro ao carregar:', err);
                    MixMaster.Utils.showNotification(
                        `Erro ao carregar arquivo: ${err.message}`, 'error'
                    );
                } finally {
                    loadBtn.classList.remove('loading');
                    loadBtn.innerHTML = '<span class="load-icon">📂</span> CARREGAR';
                    fileInput.value = '';
                }
            });
        }

        // --- Transport: Play/Pause ---
        const playBtn = document.getElementById(`deck-${d}-play`);
        if (playBtn) {
            playBtn.addEventListener('click', () => {
                if (!deck.buffer) return;
                deck.togglePlay();
            });
        }

        // --- Transport: Cue ---
        const cueBtn = document.getElementById(`deck-${d}-cue`);
        if (cueBtn) {
            cueBtn.addEventListener('mousedown', () => {
                if (!deck.buffer) return;
                if (deck.isPlaying) {
                    deck.pause();
                    deck.setCue();
                } else {
                    deck.gotoCue();
                }
            });
        }

        // --- Transport: Stop ---
        const stopBtn = document.getElementById(`deck-${d}-stop`);
        if (stopBtn) {
            stopBtn.addEventListener('click', () => {
                if (!deck.buffer) return;
                deck.stop();
            });
        }

        // --- Pitch Fader ---
        const pitchFader = document.getElementById(`deck-${d}-pitch`);
        const pitchDisplay = document.getElementById(`deck-${d}-pitch-display`);
        if (pitchFader) {
            pitchFader.addEventListener('input', () => {
                const val = -parseFloat(pitchFader.value); // Invert: up = faster
                deck.setPitch(val);
                if (pitchDisplay) {
                    pitchDisplay.textContent = (val >= 0 ? '+' : '') + val.toFixed(1) + '%';
                }
            });
            // Double-click to reset
            pitchFader.addEventListener('dblclick', () => {
                pitchFader.value = 0;
                deck.setPitch(0);
                if (pitchDisplay) pitchDisplay.textContent = '0.0%';
            });
        }

        // --- Pitch Range Buttons ---
        document.querySelectorAll(`.btn-pitch-range[data-deck="${deckId}"]`).forEach(btn => {
            btn.addEventListener('click', () => {
                const range = parseInt(btn.dataset.range);
                deck.setPitchRange(range);
                if (pitchFader) {
                    pitchFader.min = -range;
                    pitchFader.max = range;
                }
                document.querySelectorAll(`.btn-pitch-range[data-deck="${deckId}"]`).forEach(b =>
                    b.classList.toggle('active', b === btn)
                );
            });
        });

        // --- Sync ---
        const syncBtn = document.getElementById(`deck-${d}-sync`);
        if (syncBtn) {
            syncBtn.addEventListener('click', () => {
                const otherDeck = deckId === 'A' ? this.app.deckB : this.app.deckA;
                deck.syncTo(otherDeck);
                syncBtn.classList.add('active');
                setTimeout(() => syncBtn.classList.remove('active'), 1000);
                // Update pitch fader
                if (pitchFader && pitchDisplay) {
                    pitchFader.value = -deck.pitchValue;
                    pitchDisplay.textContent =
                        (deck.pitchValue >= 0 ? '+' : '') + deck.pitchValue.toFixed(1) + '%';
                }
                MixMaster.Utils.showNotification(
                    `Deck ${deckId} sincronizado: ${deck.getEffectiveBPM().toFixed(1)} BPM`, 'info'
                );
            });
        }

        // --- Hot Cues ---
        document.querySelectorAll(`.btn-hot-cue[data-deck="${deckId}"]`).forEach(btn => {
            const cueIndex = parseInt(btn.dataset.cue) - 1;
            btn.addEventListener('click', () => {
                if (!deck.buffer) return;
                deck.setHotCue(cueIndex);
                this._updateHotCueButtons(deckId);
            });
            // Right-click to delete
            btn.addEventListener('contextmenu', (e) => {
                e.preventDefault();
                deck.deleteHotCue(cueIndex);
                this._updateHotCueButtons(deckId);
            });
        });

        // --- Loop Auto ---
        document.querySelectorAll(`.btn-loop-auto[data-deck="${deckId}"]`).forEach(btn => {
            btn.addEventListener('click', () => {
                if (!deck.buffer || !deck.bpm) return;
                const beats = parseFloat(btn.dataset.beats);
                deck.setAutoLoop(beats);
                // Update active state
                document.querySelectorAll(`.btn-loop-auto[data-deck="${deckId}"]`).forEach(b =>
                    b.classList.toggle('active', b === btn && deck.loopActive)
                );
                this._updateLoopButtons(deckId);
            });
        });

        // --- Loop Manual ---
        const loopInBtn = document.getElementById(`deck-${d}-loop-in`);
        const loopOutBtn = document.getElementById(`deck-${d}-loop-out`);
        const loopToggle = document.getElementById(`deck-${d}-loop-toggle`);
        if (loopInBtn) loopInBtn.addEventListener('click', () => { if (deck.buffer) deck.setLoopIn(); });
        if (loopOutBtn) loopOutBtn.addEventListener('click', () => { if (deck.buffer) deck.setLoopOut(); });
        if (loopToggle) loopToggle.addEventListener('click', () => {
            if (deck.buffer) {
                deck.toggleLoop();
                this._updateLoopButtons(deckId);
            }
        });

        // --- Beat Jump ---
        document.querySelectorAll(`.btn-beat-jump[data-deck="${deckId}"]`).forEach(btn => {
            btn.addEventListener('click', () => {
                if (!deck.buffer) return;
                const beats = parseInt(btn.dataset.beats);
                deck.beatJump(beats);
            });
        });

        // --- Waveform Overview Click (seek) ---
        const overviewCanvas = document.getElementById(`waveform-overview-${d}`);
        if (overviewCanvas) {
            overviewCanvas.addEventListener('click', (e) => {
                if (!deck.buffer) return;
                const rect = overviewCanvas.getBoundingClientRect();
                const x = (e.clientX - rect.left) / rect.width;
                deck.seek(x);
            });
            overviewCanvas.style.cursor = 'pointer';
        }

        // --- Jog Wheel (seek by drag) ---
        const jogWheel = document.getElementById(`jog-wheel-${d}`);
        if (jogWheel) {
            let isDragging = false;
            let lastAngle = 0;

            const getAngle = (e, el) => {
                const rect = el.getBoundingClientRect();
                const cx = rect.left + rect.width / 2;
                const cy = rect.top + rect.height / 2;
                return Math.atan2(e.clientY - cy, e.clientX - cx);
            };

            jogWheel.addEventListener('mousedown', (e) => {
                if (!deck.buffer) return;
                isDragging = true;
                lastAngle = getAngle(e, jogWheel);
                jogWheel.style.cursor = 'grabbing';
            });

            document.addEventListener('mousemove', (e) => {
                if (!isDragging) return;
                const angle = getAngle(e, jogWheel);
                let delta = angle - lastAngle;
                // Normalize delta
                if (delta > Math.PI) delta -= 2 * Math.PI;
                if (delta < -Math.PI) delta += 2 * Math.PI;
                // Convert rotation to time: full rotation = 2 seconds
                const timeShift = (delta / (2 * Math.PI)) * 2;
                const newTime = MixMaster.Utils.clamp(
                    deck.getCurrentTime() + timeShift, 0, deck.duration
                );
                deck.seek(newTime / deck.duration);
                lastAngle = angle;
            });

            document.addEventListener('mouseup', () => {
                isDragging = false;
                if (jogWheel) jogWheel.style.cursor = 'grab';
            });
        }

        // --- Deck Events ---
        deck.on('play', () => {
            if (playBtn) { playBtn.textContent = '⏸'; playBtn.classList.add('active'); }
        });
        deck.on('pause', () => {
            if (playBtn) { playBtn.textContent = '▶'; playBtn.classList.remove('active'); }
        });
        deck.on('stop', () => {
            if (playBtn) { playBtn.textContent = '▶'; playBtn.classList.remove('active'); }
        });
        deck.on('loaded', () => {
            this._updateDeckInfo(deckId);
            this._updateHotCueButtons(deckId);
        });
    }

    // ============================================================
    // MIXER CONTROLS
    // ============================================================
    _bindMixerControls() {
        const mixer = this.app.mixer;

        // --- Gain Knobs ---
        ['a', 'b'].forEach(d => {
            const deckId = d.toUpperCase();
            const gainInput = document.getElementById(`mixer-gain-${d}`);
            const gainDisplay = document.getElementById(`mixer-gain-${d}-display`);
            if (gainInput) {
                gainInput.addEventListener('input', () => {
                    const val = parseInt(gainInput.value);
                    mixer.setGain(deckId, val);
                    const db = ((val - 100) / 100 * 12).toFixed(1);
                    if (gainDisplay) gainDisplay.textContent = `${db >= 0 ? '+' : ''}${db} dB`;
                    this._updateKnobVisual(`mixer-gain-${d}`, val, 0, 200);
                });
                gainInput.addEventListener('dblclick', () => {
                    gainInput.value = 100;
                    mixer.setGain(deckId, 100);
                    if (gainDisplay) gainDisplay.textContent = '0.0 dB';
                    this._updateKnobVisual(`mixer-gain-${d}`, 100, 0, 200);
                });
            }
        });

        // --- EQ Knobs ---
        ['a', 'b'].forEach(d => {
            const deckId = d.toUpperCase();
            ['hi', 'mid', 'lo'].forEach(band => {
                const eqInput = document.getElementById(`eq-${band}-${d}`);
                if (eqInput) {
                    eqInput.addEventListener('input', () => {
                        const val = parseFloat(eqInput.value);
                        mixer.setEQ(deckId, band, val);
                        this._updateKnobVisual(`eq-${band}-${d}`, val, -26, 6);
                    });
                    eqInput.addEventListener('dblclick', () => {
                        eqInput.value = 0;
                        mixer.setEQ(deckId, band, 0);
                        this._updateKnobVisual(`eq-${band}-${d}`, 0, -26, 6);
                    });
                }
            });
        });

        // --- Filter Knobs ---
        ['a', 'b'].forEach(d => {
            const deckId = d.toUpperCase();
            const filterInput = document.getElementById(`filter-${d}`);
            if (filterInput) {
                filterInput.addEventListener('input', () => {
                    const val = parseInt(filterInput.value);
                    mixer.setFilter(deckId, val);
                    this._updateKnobVisual(`filter-${d}`, val, -100, 100);
                });
                filterInput.addEventListener('dblclick', () => {
                    filterInput.value = 0;
                    mixer.setFilter(deckId, 0);
                    this._updateKnobVisual(`filter-${d}`, 0, -100, 100);
                });
            }
        });

        // --- Volume Faders ---
        ['a', 'b'].forEach(d => {
            const deckId = d.toUpperCase();
            const volInput = document.getElementById(`volume-${d}`);
            if (volInput) {
                volInput.addEventListener('input', () => {
                    mixer.setVolume(deckId, parseInt(volInput.value));
                });
            }
        });

        // --- Crossfader ---
        const crossfader = document.getElementById('crossfader');
        if (crossfader) {
            crossfader.addEventListener('input', () => {
                mixer.setCrossfader(parseInt(crossfader.value));
            });
            crossfader.addEventListener('dblclick', () => {
                crossfader.value = 50;
                mixer.setCrossfader(50);
            });
        }

        // --- Master Volume ---
        const masterVol = document.getElementById('master-volume');
        if (masterVol) {
            masterVol.addEventListener('input', () => {
                mixer.setMasterVolume(parseInt(masterVol.value));
                this._updateKnobVisual('master-volume', parseInt(masterVol.value), 0, 150);
            });
        }
    }

    // ============================================================
    // EFFECT CONTROLS
    // ============================================================
    _bindEffectControls() {
        // Toggle effect buttons
        document.querySelectorAll('.btn-effect').forEach(btn => {
            btn.addEventListener('click', () => {
                const deckId = btn.dataset.deck;
                const effectType = btn.dataset.effect;
                this.app.effects.toggleEffect(deckId, effectType);
                btn.classList.toggle('active', this.app.effects.isEffectActive(deckId, effectType));
            });
        });

        // Effect parameter knobs
        document.querySelectorAll('.effect-knob').forEach(knob => {
            knob.addEventListener('input', () => {
                const deckId = knob.dataset.deck;
                const effectType = knob.dataset.effect;
                const param = knob.dataset.param;
                this.app.effects.setEffectParam(deckId, effectType, param, parseInt(knob.value));
            });
        });
    }

    // ============================================================
    // MODE TOGGLE
    // ============================================================
    _bindModeToggle() {
        const btn = document.getElementById('btn-mode-toggle');
        const modeText = document.getElementById('mode-text');
        if (btn) {
            btn.addEventListener('click', () => {
                this.mode = this.mode === 'beginner' ? 'advanced' : 'beginner';
                btn.dataset.mode = this.mode;
                if (modeText) {
                    modeText.textContent = this.mode === 'beginner' ? 'Iniciante' : 'Avançado';
                }
                const modeIconUse = btn.querySelector('.mode-icon use');
                if (modeIconUse) {
                    modeIconUse.setAttribute('href', this.mode === 'beginner' ? '#icon-graduation' : '#icon-target');
                }
                this._applyMode();
                MixMaster.Utils.showNotification(
                    `Modo ${this.mode === 'beginner' ? 'Iniciante' : 'Avançado'} ativado`, 'info'
                );
            });
        }
    }

    _applyMode() {
        document.body.classList.toggle('mode-beginner', this.mode === 'beginner');
        document.body.classList.toggle('mode-advanced', this.mode === 'advanced');
    }

    // ============================================================
    // OVERLAYS (Shortcuts, Settings, Learning)
    // ============================================================
    _bindOverlays() {
        // Keyboard Shortcuts overlay
        const shortcutsBtn = document.getElementById('btn-keyboard-shortcuts');
        const shortcutsOverlay = document.getElementById('shortcuts-overlay');
        const closeShortcuts = document.getElementById('btn-close-shortcuts');
        if (shortcutsBtn && shortcutsOverlay) {
            shortcutsBtn.addEventListener('click', () => shortcutsOverlay.classList.remove('hidden'));
        }
        if (closeShortcuts && shortcutsOverlay) {
            closeShortcuts.addEventListener('click', () => shortcutsOverlay.classList.add('hidden'));
        }

        // Settings overlay
        const settingsBtn = document.getElementById('btn-settings');
        const settingsOverlay = document.getElementById('settings-overlay');
        const closeSettings = document.getElementById('btn-close-settings');
        if (settingsBtn && settingsOverlay) {
            settingsBtn.addEventListener('click', () => settingsOverlay.classList.remove('hidden'));
        }
        if (closeSettings && settingsOverlay) {
            closeSettings.addEventListener('click', () => settingsOverlay.classList.add('hidden'));
        }

        // Learning overlay
        const learningBtn = document.getElementById('btn-learning');
        const learningOverlay = document.getElementById('learning-overlay');
        const closeLearning = document.getElementById('btn-close-learning');
        if (learningBtn && learningOverlay) {
            learningBtn.addEventListener('click', () => {
                learningOverlay.classList.remove('hidden');
                if (this.app.learning) this.app.learning.open();
            });
        }
        if (closeLearning && learningOverlay) {
            closeLearning.addEventListener('click', () => {
                learningOverlay.classList.add('hidden');
                if (this.app.learning) this.app.learning.close();
            });
        }

        // Close overlays on backdrop click
        [shortcutsOverlay, settingsOverlay, learningOverlay].forEach(overlay => {
            if (overlay) {
                overlay.addEventListener('click', (e) => {
                    if (e.target === overlay) overlay.classList.add('hidden');
                });
            }
        });

        // Library tabs
        document.querySelectorAll('.library-tab').forEach(tab => {
            tab.addEventListener('click', () => {
                const tabName = tab.dataset.tab;
                document.querySelectorAll('.library-tab').forEach(t => t.classList.toggle('active', t === tab));
                document.querySelectorAll('.library-list').forEach(list =>
                    list.classList.toggle('active', list.dataset.tabContent === tabName)
                );
            });
        });

        // AI toggle
        const aiBtn = document.getElementById('btn-ai-toggle');
        const aiBar = document.getElementById('now-playing-ai');
        if (aiBtn && aiBar) {
            aiBtn.addEventListener('click', () => {
                aiBar.classList.toggle('hidden');
                aiBtn.classList.toggle('active');
            });
        }

        const aiDetailsBtn = document.getElementById('btn-ai-details');
        if (aiDetailsBtn) {
            aiDetailsBtn.addEventListener('click', () => {
                document.querySelector('.library-tab[data-tab="suggestions"]')?.click();
            });
        }
    }

    // ============================================================
    // KEYBOARD SHORTCUTS
    // ============================================================
    _bindKeyboardShortcuts() {
        document.addEventListener('keydown', (e) => {
            // Ignorar se estiver digitando em um input
            if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT') return;

            const key = e.key.toLowerCase();

            // Deck A controls
            switch (key) {
                case 'q': this.app.deckA.buffer && this.app.deckA.togglePlay(); break;
                case 'w': if (this.app.deckA.buffer) { if (this.app.deckA.isPlaying) { this.app.deckA.pause(); this.app.deckA.setCue(); } else { this.app.deckA.gotoCue(); } } break;
                case 'e': document.getElementById('deck-a-sync')?.click(); break;
                case 'a': this.app.deckA.buffer && this.app.deckA.setHotCue(0); this._updateHotCueButtons('A'); break;
                case 's': this.app.deckA.buffer && this.app.deckA.setHotCue(1); this._updateHotCueButtons('A'); break;
                case 'd': this.app.deckA.buffer && this.app.deckA.setHotCue(2); this._updateHotCueButtons('A'); break;
                case 'f': this.app.deckA.buffer && this.app.deckA.setHotCue(3); this._updateHotCueButtons('A'); break;
                case 'z': this.app.deckA.buffer && this.app.deckA.setHotCue(4); this._updateHotCueButtons('A'); break;
                case 'x': this.app.deckA.buffer && this.app.deckA.setHotCue(5); this._updateHotCueButtons('A'); break;
                case 'c': this.app.deckA.buffer && this.app.deckA.setHotCue(6); this._updateHotCueButtons('A'); break;
                case 'v': this.app.deckA.buffer && this.app.deckA.setHotCue(7); this._updateHotCueButtons('A'); break;
                case 'r': if (this.app.deckA.buffer) this.app.deckA.setLoopIn(); break;
                case 't': if (this.app.deckA.buffer) this.app.deckA.setLoopOut(); break;
                // Deck A loop auto: keys 1-6
                case '1': this.app.deckA.buffer && this.app.deckA.bpm && this.app.deckA.setAutoLoop(0.5); break;
                case '2': this.app.deckA.buffer && this.app.deckA.bpm && this.app.deckA.setAutoLoop(1); break;
                case '3': this.app.deckA.buffer && this.app.deckA.bpm && this.app.deckA.setAutoLoop(2); break;
                case '4': this.app.deckA.buffer && this.app.deckA.bpm && this.app.deckA.setAutoLoop(4); break;
                case '5': this.app.deckA.buffer && this.app.deckA.bpm && this.app.deckA.setAutoLoop(8); break;
                case '6': this.app.deckA.buffer && this.app.deckA.bpm && this.app.deckA.setAutoLoop(16); break;

                // Deck B controls
                case 'u': this.app.deckB.buffer && this.app.deckB.togglePlay(); break;
                case 'i': if (this.app.deckB.buffer) { if (this.app.deckB.isPlaying) { this.app.deckB.pause(); this.app.deckB.setCue(); } else { this.app.deckB.gotoCue(); } } break;
                case 'o': document.getElementById('deck-b-sync')?.click(); break;
                case 'h': this.app.deckB.buffer && this.app.deckB.setHotCue(0); this._updateHotCueButtons('B'); break;
                case 'j': this.app.deckB.buffer && this.app.deckB.setHotCue(1); this._updateHotCueButtons('B'); break;
                case 'k': this.app.deckB.buffer && this.app.deckB.setHotCue(2); this._updateHotCueButtons('B'); break;
                case 'l': this.app.deckB.buffer && this.app.deckB.setHotCue(3); this._updateHotCueButtons('B'); break;
                case 'b': this.app.deckB.buffer && this.app.deckB.setHotCue(4); this._updateHotCueButtons('B'); break;
                case 'n': this.app.deckB.buffer && this.app.deckB.setHotCue(5); this._updateHotCueButtons('B'); break;
                case 'm': this.app.deckB.buffer && this.app.deckB.setHotCue(6); this._updateHotCueButtons('B'); break;
                case ',': this.app.deckB.buffer && this.app.deckB.setHotCue(7); this._updateHotCueButtons('B'); break;
                case 'y': if (this.app.deckB.buffer) this.app.deckB.setLoopIn(); break;
                case 'p': if (this.app.deckB.buffer) this.app.deckB.setLoopOut(); break;
                // Deck B loop auto: keys 7-0
                case '7': this.app.deckB.buffer && this.app.deckB.bpm && this.app.deckB.setAutoLoop(0.5); break;
                case '8': this.app.deckB.buffer && this.app.deckB.bpm && this.app.deckB.setAutoLoop(1); break;
                case '9': this.app.deckB.buffer && this.app.deckB.bpm && this.app.deckB.setAutoLoop(2); break;
                case '0': this.app.deckB.buffer && this.app.deckB.bpm && this.app.deckB.setAutoLoop(4); break;

                // General
                case ' ':
                    e.preventDefault();
                    const cf = document.getElementById('crossfader');
                    if (cf) { cf.value = 50; this.app.mixer.setCrossfader(50); }
                    break;
                case 'arrowleft':
                    e.preventDefault();
                    const cfL = document.getElementById('crossfader');
                    if (cfL) { cfL.value = Math.max(0, parseInt(cfL.value) - 5); this.app.mixer.setCrossfader(parseInt(cfL.value)); }
                    break;
                case 'arrowright':
                    e.preventDefault();
                    const cfR = document.getElementById('crossfader');
                    if (cfR) { cfR.value = Math.min(100, parseInt(cfR.value) + 5); this.app.mixer.setCrossfader(parseInt(cfR.value)); }
                    break;
                case 'tab':
                    e.preventDefault();
                    document.getElementById('btn-mode-toggle')?.click();
                    break;
                case '?':
                    document.getElementById('shortcuts-overlay')?.classList.toggle('hidden');
                    break;
            }
        });
    }

    // ============================================================
    // KNOB VISUALS
    // ============================================================
    _initKnobVisuals() {
        document.querySelectorAll('.knob-visual').forEach(knob => {
            const inputId = knob.dataset.for;
            if (inputId) {
                const input = document.getElementById(inputId);
                if (input) {
                    this._updateKnobVisual(inputId, parseFloat(input.value), parseFloat(input.min), parseFloat(input.max));
                }
            }
        });
    }

    _updateKnobVisual(inputId, value, min, max) {
        const knobVisual = document.querySelector(`.knob-visual[data-for="${inputId}"]`);
        if (!knobVisual) return;
        const indicator = knobVisual.querySelector('.knob-indicator');
        if (!indicator) return;
        // Map value to rotation: -135deg to +135deg
        const normalized = (value - min) / (max - min); // 0 to 1
        const rotation = -135 + normalized * 270; // -135 to +135
        indicator.style.transform = `translateX(-50%) rotate(${rotation}deg)`;
    }

    _bindKnobDrag() {
        const sensitivity = 150;

        const setValueFromDrag = (input, startVal, deltaY) => {
            const min = parseFloat(input.min);
            const max = parseFloat(input.max);
            const step = parseFloat(input.step) || 1;
            const range = max - min;
            let newVal = startVal + (deltaY / sensitivity) * range;
            newVal = Math.min(max, Math.max(min, newVal));
            if (step >= 1) {
                newVal = Math.round(newVal / step) * step;
            } else {
                newVal = Math.round(newVal / step) * step;
                newVal = parseFloat(newVal.toFixed(1));
            }
            input.value = newVal;
            input.dispatchEvent(new Event('input', { bubbles: true }));
        };

        document.querySelectorAll('.knob-visual').forEach((knob) => {
            const inputId = knob.dataset.for;
            const input = inputId ? document.getElementById(inputId) : null;
            if (!input) return;

            let dragging = false;
            let startY = 0;
            let startVal = 0;

            const onMove = (e) => {
                if (!dragging) return;
                const clientY = e.clientY ?? e.touches?.[0]?.clientY;
                if (clientY == null) return;
                setValueFromDrag(input, startVal, startY - clientY);
            };

            const endDrag = () => {
                if (!dragging) return;
                dragging = false;
                knob.classList.remove('knob-dragging');
                window.removeEventListener('mousemove', onMove);
                window.removeEventListener('mouseup', endDrag);
                window.removeEventListener('touchmove', onMove);
                window.removeEventListener('touchend', endDrag);
            };

            const startDrag = (e) => {
                dragging = true;
                startY = e.clientY ?? e.touches[0].clientY;
                startVal = parseFloat(input.value);
                knob.classList.add('knob-dragging');
                e.preventDefault();
                window.addEventListener('mousemove', onMove);
                window.addEventListener('mouseup', endDrag);
                window.addEventListener('touchmove', onMove, { passive: false });
                window.addEventListener('touchend', endDrag);
            };

            knob.addEventListener('mousedown', startDrag);
            knob.addEventListener('touchstart', startDrag, { passive: false });
            knob.addEventListener('dblclick', () => {
                const defaultVal = input.id.includes('eq') || input.id.includes('filter')
                    ? 0
                    : input.id === 'master-volume'
                        ? 80
                        : 100;
                input.value = defaultVal;
                input.dispatchEvent(new Event('input', { bubbles: true }));
            });
        });
    }

    // ============================================================
    // VU METERS
    // ============================================================
    _startVUMeters() {
        const vuA = document.getElementById('vu-meter-a');
        const vuB = document.getElementById('vu-meter-b');
        const vuMaster = document.getElementById('vu-meter-master');
        const clipA = document.getElementById('clip-indicator-a');
        const clipB = document.getElementById('clip-indicator-b');

        const drawVU = () => {
            // Deck A VU
            if (vuA && this.app.deckA) {
                const level = this.app.deckA.getLevel();
                this._renderVUMeter(vuA, level, '#00d4ff');
                if (clipA) clipA.classList.toggle('active', level.isClipping);
            }
            // Deck B VU
            if (vuB && this.app.deckB) {
                const level = this.app.deckB.getLevel();
                this._renderVUMeter(vuB, level, '#ff006e');
                if (clipB) clipB.classList.toggle('active', level.isClipping);
            }
            // Master VU
            if (vuMaster && this.app.engine) {
                const level = this.app.engine.getMasterLevel();
                this._renderHorizontalVU(vuMaster, level);
            }

            this.vuAnimationId = requestAnimationFrame(drawVU);
        };
        drawVU();
    }

    _renderVUMeter(canvas, level, color) {
        const ctx = canvas.getContext('2d');
        const w = canvas.width;
        const h = canvas.height;
        ctx.clearRect(0, 0, w, h);

        const segmentCount = 20;
        const segmentHeight = (h - segmentCount) / segmentCount;
        const rmsSegments = Math.floor(level.rms * segmentCount);
        const peakSegment = Math.floor(level.peak * segmentCount);

        for (let i = 0; i < segmentCount; i++) {
            const y = h - (i + 1) * (segmentHeight + 1);
            const ratio = i / segmentCount;

            if (i < rmsSegments) {
                if (ratio > 0.85) ctx.fillStyle = '#ff2d55'; // Vermelho
                else if (ratio > 0.7) ctx.fillStyle = '#ff8c00'; // Laranja
                else ctx.fillStyle = color;
            } else {
                ctx.fillStyle = 'rgba(255,255,255,0.06)';
            }

            ctx.fillRect(2, y, w - 4, segmentHeight);

            // Peak hold
            if (i === peakSegment && level.peak > 0.05) {
                ctx.fillStyle = '#ffffff';
                ctx.fillRect(2, y, w - 4, 2);
            }
        }
    }

    _renderHorizontalVU(canvas, level) {
        const ctx = canvas.getContext('2d');
        const w = canvas.width;
        const h = canvas.height;
        ctx.clearRect(0, 0, w, h);

        // Background
        ctx.fillStyle = 'rgba(255,255,255,0.05)';
        ctx.fillRect(0, 0, w, h);

        // Level bar
        const levelWidth = level.rms * w;
        const gradient = ctx.createLinearGradient(0, 0, w, 0);
        gradient.addColorStop(0, '#00ff88');
        gradient.addColorStop(0.7, '#ffd60a');
        gradient.addColorStop(0.9, '#ff8c00');
        gradient.addColorStop(1, '#ff2d55');
        ctx.fillStyle = gradient;
        ctx.fillRect(0, 2, levelWidth, h - 4);

        // Peak marker
        const peakX = level.peak * w;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(peakX - 1, 0, 2, h);
    }

    // ============================================================
    // JOG WHEEL ANIMATION
    // ============================================================
    _startJogWheelAnimation() {
        let rotation = { A: 0, B: 0 };

        const animateJogs = () => {
            ['A', 'B'].forEach(deckId => {
                const deck = deckId === 'A' ? this.app.deckA : this.app.deckB;
                const jogInner = document.querySelector(`#jog-wheel-${deckId.toLowerCase()} .jog-wheel-inner`);
                const progressCircle = document.getElementById(`jog-progress-${deckId.toLowerCase()}`);

                if (deck && deck.isPlaying && jogInner) {
                    rotation[deckId] += 1.5 * deck.playbackRate;
                    jogInner.style.transform = `rotate(${rotation[deckId]}deg)`;
                }

                // Atualizar arco de progresso
                if (progressCircle && deck && deck.buffer) {
                    const progress = deck.getProgress();
                    const circumference = 2 * Math.PI * 95; // r=95
                    const offset = circumference * (1 - progress);
                    progressCircle.setAttribute('stroke-dashoffset', offset);
                }
            });

            requestAnimationFrame(animateJogs);
        };
        animateJogs();
    }

    // ============================================================
    // PERIODIC UI UPDATES
    // ============================================================
    startUpdateLoop() {
        const update = () => {
            this._updateTimeDisplays('A');
            this._updateTimeDisplays('B');
            this._updateBPMDisplays();
            this._updateNowPlaying();

            // Notificar IA
            if (this.app.assistant) {
                this.app.assistant.update();
            }

            requestAnimationFrame(update);
        };
        update();
    }

    _updateNowPlaying() {
        const deckA = this.app.deckA;
        const deckB = this.app.deckB;
        if (!deckA || !deckB) return;

        let liveId = null;
        let prepId = null;

        if (deckA.isPlaying && deckB.isPlaying) {
            liveId = 'A';
            prepId = 'B';
        } else if (deckA.isPlaying) {
            liveId = 'A';
            prepId = deckB.buffer ? 'B' : null;
        } else if (deckB.isPlaying) {
            liveId = 'B';
            prepId = deckA.buffer ? 'A' : null;
        } else {
            if (deckA.buffer) prepId = 'A';
            if (deckB.buffer) prepId = 'B';
        }

        const fillCard = (deckId, prefix, isLive) => {
            const card = document.getElementById(`np-card-${prefix}`);
            const deckEl = document.getElementById(`np-deck-${prefix}`);
            const trackEl = document.getElementById(`np-track-${prefix}`);
            const metaEl = document.getElementById(`np-meta-${prefix}`);

            if (!deckId) {
                if (card) card.classList.remove('is-active');
                if (deckEl) deckEl.textContent = 'Deck —';
                if (trackEl) {
                    trackEl.textContent = isLive
                        ? 'Nenhuma música tocando'
                        : 'Carregue uma faixa no outro canal';
                }
                if (metaEl) metaEl.textContent = '';
                if (isLive) {
                    const progressEl = document.getElementById('np-progress-live');
                    const timeEl = document.getElementById('np-time-live');
                    if (progressEl) progressEl.style.width = '0%';
                    if (timeEl) timeEl.textContent = '0:00 / 0:00';
                }
                return;
            }

            const deck = deckId === 'A' ? deckA : deckB;

            if (card) card.classList.toggle('is-active', !!deck.buffer || (isLive && deck.isPlaying));
            if (deckEl) deckEl.textContent = `Deck ${deckId}`;

            if (trackEl) {
                trackEl.textContent = deck.buffer
                    ? (deck.fileName || 'Faixa carregada')
                    : (isLive ? 'Nenhuma música tocando' : 'Canal livre — clique em CARREGAR');
            }

            if (metaEl) {
                const bpm = deck.bpm ? `${deck.getEffectiveBPM().toFixed(1)} BPM` : '';
                const key = deck.key && deck.key !== '--' ? deck.key : '';
                metaEl.textContent = deck.buffer ? [bpm, key].filter(Boolean).join(' · ') : '';
            }

            if (isLive && deck.buffer) {
                const progressEl = document.getElementById('np-progress-live');
                const timeEl = document.getElementById('np-time-live');
                const pct = deck.getProgress() * 100;
                if (progressEl) progressEl.style.width = `${pct}%`;
                if (timeEl) {
                    timeEl.textContent = `${MixMaster.Utils.formatTime(deck.getCurrentTime())} / ${MixMaster.Utils.formatTime(deck.duration)}`;
                }
            }
        };

        fillCard(liveId, 'live', true);
        fillCard(prepId, 'prep', false);

        ['A', 'B'].forEach((id) => {
            const d = id.toLowerCase();
            const deck = id === 'A' ? deckA : deckB;
            const roleEl = document.getElementById(`deck-${d}-role`);
            const container = document.getElementById(`waveform-container-${d}`);
            const isLive = id === liveId && deck.isPlaying;
            const isPrep = id === prepId && deck.buffer && !isLive;

            if (roleEl) {
                if (isLive) roleEl.textContent = 'NO AR';
                else if (isPrep) roleEl.textContent = 'PREPARO';
                else roleEl.textContent = `Deck ${id}`;
            }
            if (container) {
                container.classList.toggle('is-live', isLive);
                container.classList.toggle('is-prep', isPrep);
            }
        });
    }

    _updateTimeDisplays(deckId) {
        const d = deckId.toLowerCase();
        const deck = deckId === 'A' ? this.app.deckA : this.app.deckB;
        if (!deck || !deck.buffer) return;

        const currentTime = deck.getCurrentTime();
        const duration = deck.duration;
        const remaining = duration - currentTime;

        const elapsedEl = document.getElementById(`deck-${d}-time-elapsed`);
        const totalEl = document.getElementById(`deck-${d}-time-total`);
        const remainEl = document.getElementById(`deck-${d}-time-remain`);

        if (elapsedEl) elapsedEl.textContent = MixMaster.Utils.formatTime(currentTime);
        if (totalEl) totalEl.textContent = MixMaster.Utils.formatTime(duration);
        if (remainEl) remainEl.textContent = '-' + MixMaster.Utils.formatTime(remaining);

        // Alerta quando falta pouco tempo (menos de 30s)
        if (remainEl) {
            remainEl.classList.toggle('warning', remaining < 30 && remaining > 0 && deck.isPlaying);
        }
    }

    _updateBPMDisplays() {
        const bpmA = document.getElementById('deck-a-bpm');
        const bpmB = document.getElementById('deck-b-bpm');
        const keyA = document.getElementById('deck-a-key');
        const keyB = document.getElementById('deck-b-key');
        const masterBpm = document.getElementById('master-bpm');

        if (bpmA && this.app.deckA.bpm) bpmA.textContent = this.app.deckA.getEffectiveBPM().toFixed(1);
        if (bpmB && this.app.deckB.bpm) bpmB.textContent = this.app.deckB.getEffectiveBPM().toFixed(1);
        if (keyA) keyA.textContent = this.app.deckA.key || '--';
        if (keyB) keyB.textContent = this.app.deckB.key || '--';

        // Master BPM: show playing deck's BPM, or average if both playing
        if (masterBpm) {
            if (this.app.deckA.isPlaying && this.app.deckB.isPlaying) {
                const avg = (this.app.deckA.getEffectiveBPM() + this.app.deckB.getEffectiveBPM()) / 2;
                masterBpm.textContent = avg.toFixed(1);
            } else if (this.app.deckA.isPlaying) {
                masterBpm.textContent = this.app.deckA.getEffectiveBPM().toFixed(1);
            } else if (this.app.deckB.isPlaying) {
                masterBpm.textContent = this.app.deckB.getEffectiveBPM().toFixed(1);
            } else {
                masterBpm.textContent = '---';
            }
        }
    }

    _updateDeckInfo(deckId) {
        const d = deckId.toLowerCase();
        const deck = deckId === 'A' ? this.app.deckA : this.app.deckB;

        const nameEl = document.getElementById(`deck-${d}-track-name`);
        if (nameEl) nameEl.textContent = deck.fileName || 'Sem música carregada';
    }

    _updateHotCueButtons(deckId) {
        const deck = deckId === 'A' ? this.app.deckA : this.app.deckB;
        document.querySelectorAll(`.btn-hot-cue[data-deck="${deckId}"]`).forEach(btn => {
            const idx = parseInt(btn.dataset.cue) - 1;
            btn.classList.toggle('set', deck.hotCues[idx] !== null);
        });
    }

    _updateLoopButtons(deckId) {
        const d = deckId.toLowerCase();
        const deck = deckId === 'A' ? this.app.deckA : this.app.deckB;
        const loopToggle = document.getElementById(`deck-${d}-loop-toggle`);
        if (loopToggle) loopToggle.classList.toggle('active', deck.loopActive);
    }

    // Cleanup
    destroy() {
        if (this.vuAnimationId) cancelAnimationFrame(this.vuAnimationId);
    }
};
// ============================================================
// CORREÇÃO DO MOUSE (SCROLL) NOS SLIDERS/KNOBS
// ============================================================

/**
 * Função para evitar que o scroll da página trave quando o mouse 
 * passa por cima de elementos <input type="range"> (como o Master Volume).
 */
function consertarScrollDoMouse() {
    // 1. Selecionamos todos os inputs do tipo "range" na página.
    // Isso inclui o volume master, pitch, crossfader e EQs.
    const inputsDeVolume = document.querySelectorAll('input[type="range"]');

    // 2. Passamos por cada um desses elementos
    inputsDeVolume.forEach(function(input) {
        
        // 3. Adicionamos um "ouvinte" para o evento 'wheel' (rodinha do mouse)
        input.addEventListener('wheel', function(evento) {
            
            // 4. O comando blur() tira o "foco" do elemento atual.
            // Ao perder o foco, o navegador entende que deve continuar
            // rolando a tela para baixo ou para cima, em vez de alterar o valor.
            this.blur();
            
        }, { passive: true }); // O 'passive: true' avisa o navegador que não vamos travar a tela, melhorando a performance.
    });
}

// 5. Executamos a função assim que a página terminar de carregar os elementos
document.addEventListener('DOMContentLoaded', consertarScrollDoMouse);