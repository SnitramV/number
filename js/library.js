// ============================================================
// MixMaster DJ — Library Manager (library.js)
// Gerencia a biblioteca de músicas, drag & drop, histórico
// ============================================================
window.MixMaster = window.MixMaster || {};

MixMaster.Library = class Library {
    constructor(app) {
        this.app = app;
        this.tracks = [];       // Lista de tracks: {id, name, bpm, key, duration, energy, file, audioBuffer}
        this.history = [];      // Histórico de reprodução: {name, bpm, key, time}
        this.nextId = 1;
    }

    init() {
        this._bindDropZone();
        this._bindAddButton();
        this._bindSearch();
    }

    // ============================================================
    // DRAG & DROP
    // ============================================================
    _bindDropZone() {
        const dropZone = document.getElementById('drop-zone');
        const librarySection = document.getElementById('library-section');

        if (!librarySection) return;

        // Prevenir comportamento padrão do browser
        ['dragenter', 'dragover', 'dragleave', 'drop'].forEach(evt => {
            librarySection.addEventListener(evt, (e) => { e.preventDefault(); e.stopPropagation(); });
        });

        // Destacar visualmente ao arrastar sobre
        ['dragenter', 'dragover'].forEach(evt => {
            librarySection.addEventListener(evt, () => {
                if (dropZone) dropZone.classList.add('drag-over');
                librarySection.classList.add('drag-over');
            });
        });

        ['dragleave', 'drop'].forEach(evt => {
            librarySection.addEventListener(evt, () => {
                if (dropZone) dropZone.classList.remove('drag-over');
                librarySection.classList.remove('drag-over');
            });
        });

        // Processar arquivos arrastados
        librarySection.addEventListener('drop', async (e) => {
            const files = Array.from(e.dataTransfer.files).filter(f => f.type.startsWith('audio/'));
            if (files.length === 0) {
                MixMaster.Utils.showNotification('Nenhum arquivo de áudio encontrado', 'warning');
                return;
            }
            for (const file of files) {
                await this.addTrack(file);
            }
            MixMaster.Utils.showNotification(`${files.length} música(s) adicionada(s) à biblioteca`, 'success');
        });
    }

    // ============================================================
    // ADD BUTTON
    // ============================================================
    _bindAddButton() {
        const addBtn = document.getElementById('btn-add-files');
        const fileInput = document.getElementById('library-file-input');

        if (addBtn && fileInput) {
            addBtn.addEventListener('click', () => fileInput.click());
            fileInput.addEventListener('change', async (e) => {
                const files = Array.from(e.target.files);
                for (const file of files) {
                    await this.addTrack(file);
                }
                if (files.length > 0) {
                    MixMaster.Utils.showNotification(`${files.length} música(s) adicionada(s)`, 'success');
                }
                fileInput.value = '';
            });
        }
    }

    // ============================================================
    // SEARCH
    // ============================================================
    _bindSearch() {
        const searchInput = document.getElementById('library-search');
        if (searchInput) {
            searchInput.addEventListener('input', () => {
                const query = searchInput.value.toLowerCase().trim();
                this._renderTrackList(query);
            });
        }
    }

    // ============================================================
    // ADD TRACK TO LIBRARY
    // ============================================================
    async addTrack(file) {
        try {
            const arrayBuffer = await file.arrayBuffer();
            const audioBuffer = await this.app.engine.decodeAudio(arrayBuffer);
            const analysis = await MixMaster.audioAnalysis.analyze(audioBuffer);

            const track = {
                id: this.nextId++,
                name: file.name.replace(/\.[^.]+$/, ''),
                fullName: file.name,
                bpm: analysis.bpm,
                key: analysis.key,
                duration: audioBuffer.duration,
                energy: analysis.energy || 0.5,
                audioBuffer: audioBuffer,
                file: file,
                filePath: file._electronPath || null,
                analysis
            };

            this.tracks.push(track);
            this._renderTrackList();

            if (this.app.playlists) {
                this.app.playlists._registerTrack(track);
            }

            if (this.app.spotify && MixMaster.SpotifyMatcher) {
                const matched = MixMaster.SpotifyMatcher.rematchAll(this.app);
                if (matched > 0) {
                    MixMaster.Utils.showNotification(`${matched} faixa(s) Spotify casada(s) com arquivo local`, 'success');
                }
            }

            // Ocultar drop zone se há tracks
            const dropZone = document.getElementById('drop-zone');
            if (dropZone && this.tracks.length > 0) {
                dropZone.style.display = 'none';
            }

            return track;
        } catch (err) {
            console.error('Erro ao adicionar track:', err);
            MixMaster.Utils.showNotification(`Erro ao processar: ${file.name}`, 'error');
            return null;
        }
    }

    // Adicionar track a partir de um deck que já analisou o áudio
    addTrackFromDeck(fileName, deck) {
        // Verificar se já existe
        if (this.tracks.find(t => t.fullName === fileName)) return;

        const track = {
            id: this.nextId++,
            name: fileName.replace(/\.[^.]+$/, ''),
            fullName: fileName,
            bpm: deck.bpm,
            key: deck.key,
            duration: deck.duration,
            energy: deck.energy || 0.5,
            audioBuffer: deck.buffer,
            file: null
        };

        this.tracks.push(track);
        this._renderTrackList();

        if (this.app.playlists) {
            this.app.playlists._registerTrack(track);
        }

        const dropZone = document.getElementById('drop-zone');
        if (dropZone && this.tracks.length > 0) {
            dropZone.style.display = 'none';
        }
    }

    // ============================================================
    // RENDER TRACK LIST
    // ============================================================
    _renderTrackList(filter = '') {
        const tbody = document.getElementById('library-table-body');
        if (!tbody) return;

        const filteredTracks = filter
            ? this.tracks.filter(t => t.name.toLowerCase().includes(filter))
            : this.tracks;

        tbody.innerHTML = '';

        filteredTracks.forEach((track, index) => {
            const tr = document.createElement('tr');
            tr.className = 'library-row';
            tr.dataset.trackId = track.id;
            tr.draggable = true;

            // Cor de energia
            const energyColor = track.energy > 0.7 ? '#ff2d55' :
                                track.energy > 0.4 ? '#ff8c00' : '#00ff88';

            // Barra de energia visual
            const energyWidth = Math.round(track.energy * 100);

            tr.innerHTML = `
                <td class="col-num">${index + 1}</td>
                <td class="col-title">
                    <span class="track-title">${this._escapeHtml(track.name)}</span>
                </td>
                <td class="col-bpm">${track.bpm > 0 ? track.bpm.toFixed(1) : '---'}</td>
                <td class="col-key"><span class="key-badge-small">${track.key || '--'}</span></td>
                <td class="col-duration">${MixMaster.Utils.formatTime(track.duration)}</td>
                <td class="col-energy">
                    <div class="energy-bar">
                        <div class="energy-fill" style="width:${energyWidth}%; background:${energyColor}"></div>
                    </div>
                </td>
                <td class="col-actions">
                    <button class="btn-load-deck" data-deck="A" data-track-id="${track.id}" title="Carregar no Deck A">A</button>
                    <button class="btn-load-deck" data-deck="B" data-track-id="${track.id}" title="Carregar no Deck B">B</button>
                </td>
            `;

            // Eventos de carregar nos decks
            tr.querySelectorAll('.btn-load-deck').forEach(btn => {
                btn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    this._loadTrackToDeck(track, btn.dataset.deck);
                });
            });

            // Double-click carrega no deck A
            tr.addEventListener('dblclick', () => {
                this._loadTrackToDeck(track, 'A');
            });

            tr.addEventListener('dragstart', (e) => {
                MixMaster.UI.setTrackDragData(e.dataTransfer, track.id);
                tr.classList.add('dragging');
                MixMaster.UI.notifyTrackDragStart(track.id);
            });

            tr.addEventListener('dragend', () => {
                tr.classList.remove('dragging');
            });

            tbody.appendChild(tr);
        });
    }

    // ============================================================
    // LOAD TRACK TO DECK
    // ============================================================
    async _loadTrackToDeck(track, deckId, options = {}) {
        const { autoPlay = false } = options;
        const deck = deckId === 'A' ? this.app.deckA : this.app.deckB;
        if (!deck) return false;

        try {
            // Garante que qualquer reprodução anterior neste deck pare antes de carregar
            if (deck.isPlaying) deck.stop();

            if (this.app.trackMarkers && deck.buffer && deck.fileName) {
                this.app.trackMarkers.saveFromDeck(deck);
            }

            await deck.loadTrack(track.audioBuffer, track.fullName, track.analysis);

            if (this.app.trackMarkers) {
                this.app.trackMarkers.restoreToDeck(deck, deckId);
            }

            this.app.waveform.setDeck(deckId, deck);
            this.app.waveform.renderOverview(deckId);
            this.addToHistory(track);

            const d = deckId.toLowerCase();
            const nameEl = document.getElementById(`deck-${d}-track-name`);
            if (nameEl) nameEl.textContent = track.name;

            if (this.app.ui) {
                this.app.ui._updateDeckInfo(deckId);
            }

            if (autoPlay) {
                deck.play();
            }

            MixMaster.Utils.showNotification(
                autoPlay
                    ? `"${track.name}" tocando no Deck ${deckId}`
                    : `"${track.name}" carregado no Deck ${deckId} — use ▶ para tocar`,
                'success'
            );

            if (this.app.assistant) {
                this.app.assistant.updateSuggestions();
            }
            return true;
        } catch (err) {
            MixMaster.Utils.showNotification(`Erro ao carregar: ${err.message}`, 'error');
            return false;
        }
    }

    // ============================================================
    // HISTORY
    // ============================================================
    addToHistory(track) {
        this.history.unshift({
            name: track.name,
            bpm: track.bpm,
            key: track.key,
            time: new Date().toLocaleTimeString('pt-BR')
        });

        // Manter máximo de 50 items
        if (this.history.length > 50) this.history.pop();

        this._renderHistory();
    }

    _renderHistory() {
        const historyList = document.getElementById('history-list');
        if (!historyList) return;

        if (this.history.length === 0) {
            historyList.innerHTML = '<div class="empty-state"><span>📜</span><p>Nenhuma música tocada ainda</p></div>';
            return;
        }

        historyList.innerHTML = this.history.map((item, i) => `
            <div class="history-item">
                <span class="history-num">${i + 1}</span>
                <span class="history-time">${item.time}</span>
                <span class="history-name">${this._escapeHtml(item.name)}</span>
                <span class="history-bpm">${item.bpm ? item.bpm.toFixed(0) + ' BPM' : ''}</span>
                <span class="history-key">${item.key || ''}</span>
            </div>
        `).join('');
    }

    // ============================================================
    // SUGGESTIONS (para a IA)
    // ============================================================
    getSuggestedTracks(currentDeck) {
        if (!currentDeck || !currentDeck.bpm) return [];

        return this.tracks
            .filter(t => t.audioBuffer !== currentDeck.buffer)
            .map(track => {
                let score = 0;

                // Compatibilidade de BPM (quanto mais próximo, melhor)
                if (track.bpm && currentDeck.bpm) {
                    const bpmDiff = Math.abs(track.bpm - currentDeck.bpm);
                    const bpmRatio = track.bpm / currentDeck.bpm;
                    // BPM dentro de 5% = ótimo
                    if (bpmDiff < currentDeck.bpm * 0.03) score += 40;
                    else if (bpmDiff < currentDeck.bpm * 0.06) score += 25;
                    else if (bpmDiff < currentDeck.bpm * 0.10) score += 10;
                    // Double/half time
                    if (Math.abs(bpmRatio - 2) < 0.05 || Math.abs(bpmRatio - 0.5) < 0.05) score += 20;
                }

                // Compatibilidade de tonalidade (Camelot)
                if (track.key && currentDeck.key) {
                    if (MixMaster.Utils.areKeysCompatible(track.key, currentDeck.key)) {
                        score += 30;
                    }
                }

                // Energia similar
                if (track.energy && currentDeck.energy) {
                    const energyDiff = Math.abs(track.energy - currentDeck.energy);
                    if (energyDiff < 0.2) score += 15;
                    else if (energyDiff < 0.4) score += 8;
                }

                return { ...track, compatibilityScore: score };
            })
            .sort((a, b) => b.compatibilityScore - a.compatibilityScore)
            .slice(0, 10);
    }

    renderSuggestions(currentDeck) {
        const suggestionsEl = document.getElementById('suggestions-list');
        if (!suggestionsEl) return;

        const suggestions = this.getSuggestedTracks(currentDeck);

        if (suggestions.length === 0) {
            suggestionsEl.innerHTML = '<div class="empty-state"><span>💡</span><p>Carregue mais músicas para receber sugestões</p></div>';
            return;
        }

        suggestionsEl.innerHTML = suggestions.map(track => {
            const scoreColor = track.compatibilityScore > 50 ? '#00ff88' :
                              track.compatibilityScore > 25 ? '#ffd60a' : '#ff8c00';
            return `
                <div class="suggestion-item">
                    <div class="suggestion-score" style="color:${scoreColor}">${track.compatibilityScore}%</div>
                    <div class="suggestion-info">
                        <span class="suggestion-name">${this._escapeHtml(track.name)}</span>
                        <span class="suggestion-meta">${track.bpm ? track.bpm.toFixed(0) + ' BPM' : ''} | ${track.key || '--'}</span>
                    </div>
                    <div class="suggestion-actions">
                        <button class="btn-load-deck" onclick="window.MixMaster.app?.library._loadTrackToDeck(window.MixMaster.app.library.tracks.find(t=>t.id===${track.id}), 'A')">▶A</button>
                        <button class="btn-load-deck" onclick="window.MixMaster.app?.library._loadTrackToDeck(window.MixMaster.app.library.tracks.find(t=>t.id===${track.id}), 'B')">▶B</button>
                    </div>
                </div>
            `;
        }).join('');
    }

    // ============================================================
    // UTILS
    // ============================================================
    _escapeHtml(text) {
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }

    getTracks() { return this.tracks; }
    getHistory() { return this.history; }
};
