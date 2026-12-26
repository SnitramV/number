// ============================================================
// MixMaster DJ — Library Manager (library.js)
// Gerencia a biblioteca de músicas, drag & drop, histórico
// ============================================================
window.MixMaster = window.MixMaster || {};

MixMaster.Library = class Library {
    // Score mínimo (de 0 a ~105) pra uma faixa aparecer nas sugestões da IA.
    // Abaixo disso ela não tem compatibilidade real de BPM/tom/energia.
    static MIN_SUGGESTION_SCORE = 15;


    constructor(app) {
        this.app = app;
        this.tracks = [];       // Lista de tracks: {id, name, bpm, key, duration, energy, file, audioBuffer}
        this.history = [];      // Histórico de reprodução: {name, bpm, key, time}
        this.nextId = 1;
        this._revision = 0;
        // Correções manuais de tom/BPM (ver _promptKeyEdit/_promptBpmEdit),
        // indexadas por caminho/nome de arquivo — carregadas do IndexedDB
        // antes de qualquer importação poder rodar (ver init()).
        this.manualOverrides = {};
        // Ordenação simples por campo (Título/BPM/Duração/Energia) — separada
        // da "Ordenação Inteligente" (cadeia de compatibilidade) abaixo.
        // Direção persistida em localStorage só por conveniência de UI, como
        // outras preferências de interface do app (ver workspace-windows.js).
        this.sortField = 'none';
        this.sortDir = localStorage.getItem('mixmaster_library_sort_dir') === 'desc' ? 'desc' : 'asc';
    }

    async init() {
        try {
            this.manualOverrides = await MixMaster.Storage.getManualTrackOverrides();
        } catch (err) {
            MixMaster.Logger?.warn('library', 'Não foi possível carregar correções manuais salvas', err);
            this.manualOverrides = {};
        }
        this._bindDropZone();
        this._bindAddButton();
        this._bindSearch();
        this._bindSmartSort();
        this._bindFieldSort();
        this._bindClearLibrary();
        try { this.history = await MixMaster.Storage.getHistory(); this._renderHistory(); }
        catch (error) { MixMaster.Logger.warn('library', 'Não foi possível carregar histórico', error); }
    }

    _bindClearLibrary() {
        const btn = document.getElementById('btn-clear-library');
        if (btn) btn.addEventListener('click', () => this.clearLibrary());
    }

    // ============================================================
    // ORDENAÇÃO INTELIGENTE (mesmo algoritmo do vizinho mais próximo
    // usado em playlists.js, aplicado aqui à biblioteca inteira)
    // ============================================================
    _bindSmartSort() {
        const btn = document.getElementById('btn-smart-sort-library');
        const criteriaSelect = document.getElementById('library-sort-criteria');
        if (btn) {
            btn.addEventListener('click', () => {
                this.smartSortLibrary(criteriaSelect?.value || 'umbra');
            });
        }
    }

    // ============================================================
    // ORDENAÇÃO SIMPLES POR CAMPO (Título/BPM/Duração/Energia) — mesmo
    // conjunto de campos e mesmo botão de direção (crescente/decrescente)
    // usados na Fila (automix.js#sortQueue) e nas Faixas (playlists.js#
    // setSortMode), pras três sessões seguirem o mesmo padrão visual.
    // ============================================================
    _bindFieldSort() {
        const fieldSelect = document.getElementById('library-sort-field');
        const dirBtn = document.getElementById('btn-library-sort-dir');

        if (dirBtn) dirBtn.dataset.dir = this.sortDir;

        if (fieldSelect) {
            fieldSelect.addEventListener('change', () => {
                this.sortField = fieldSelect.value;
                this.sortByField(this.sortField, this.sortDir);
            });
        }
        if (dirBtn) {
            dirBtn.addEventListener('click', () => {
                this.sortDir = this.sortDir === 'desc' ? 'asc' : 'desc';
                dirBtn.dataset.dir = this.sortDir;
                try { localStorage.setItem('mixmaster_library_sort_dir', this.sortDir); } catch (err) { /* localStorage indisponível */ }
                if (this.sortField && this.sortField !== 'none') {
                    this.sortByField(this.sortField, this.sortDir);
                }
            });
        }
    }

    static FIELD_SORT_COMPARATORS = {
        title: (a, b) => (a.name || '').localeCompare(b.name || '', 'pt-BR', { sensitivity: 'base' }),
        bpm: (a, b) => (a.bpm || 0) - (b.bpm || 0),
        duration: (a, b) => (a.duration || 0) - (b.duration || 0),
        energy: (a, b) => (a.energy ?? 0) - (b.energy ?? 0)
    };

    // 'none' restaura a ordem de importação (a mesma que fica gravada e é
    // restaurada em playlists.js#_reloadAudioFromDisk).
    sortByField(field, dir = 'asc') {
        this.sortField = field;
        this.sortDir = dir === 'desc' ? 'desc' : 'asc';

        if (field === 'none' || !MixMaster.Library.FIELD_SORT_COMPARATORS[field]) {
            this._renderTrackList();
            return;
        }

        const cmp = MixMaster.Library.FIELD_SORT_COMPARATORS[field];
        const dirMul = this.sortDir === 'desc' ? -1 : 1;
        this.tracks.sort((a, b) => dirMul * cmp(a, b));

        const search = document.getElementById('library-search')?.value?.toLowerCase().trim() || '';
        this._renderTrackList(search);
    }

    _getLibrarySortMeta(track) {
        const key = track.key && track.key !== '--' ? track.key : null;
        return {
            bpm: track.bpm || 0,
            key,
            energy: track.energy ?? 0.5,
            introEnergy: track.introEnergy ?? track.energy ?? 0.5,
            outroEnergy: track.outroEnergy ?? track.energy ?? 0.5,
            introBpm: track.introBpm || track.bpm || 0,
            outroBpm: track.outroBpm || track.bpm || 0,
            // Confiança (0-1) da detecção de tom local — mesmo campo que gera
            // o aviso "⚠ baixa confiança" nas linhas da tabela (ver
            // _renderKeyBadge). Sem isto aqui, o score de ordenação tratava
            // um tom incerto exatamente como um dado confiável/real.
            keyConfidence: track.keyConfidence,
            // Vetor de "vibe" (embedding de áudio, ex: YAMNet) — pode ser
            // null se ainda não foi calculado; tratado à parte no score.
            embedding: track.embedding || null
        };
    }

    // Fator de confiança (0-1) pro bônus de tom — mesma lógica de
    // playlists.js#_keyMatchTrust (mantidas em sincronia de propósito: é o
    // mesmo algoritmo, só que aplicado à biblioteca inteira em vez de a uma
    // playlist). keyConfidence null (Spotify — dado real) ou ausente (import
    // antigo, sem esse campo) valem confiança máxima; abaixo de 0.5 de
    // correlação começa a atenuar linearmente até 0 — sem isto, um tom
    // detectado com baixa confiança local (o mesmo que gera o aviso "⚠" na
    // tabela, ver _renderKeyBadge) pontuava o bônus de harmonia cheio, como
    // se fosse um dado confiável.
    _keyMatchTrust(current, candidate) {
        const trustOf = (conf) => (conf == null) ? 1 : MixMaster.Utils.clamp(conf / 0.5, 0, 1);
        return Math.min(trustOf(current.keyConfidence), trustOf(candidate.keyConfidence));
    }

    // criteria: 'umbra' (padrão — BPM+tom+energia no ponto de corte),
    // 'bpm' (só andamento) ou 'type' (agrupa por gênero, BPM como desempate)
    _scoreLibraryCompatibility(current, candidate, criteria = 'umbra') {
        const curBpm = current.outroBpm || current.bpm;
        const candBpm = candidate.introBpm || candidate.bpm;
        let bpmScore = 0;
        if (curBpm > 0 && candBpm > 0) {
            const bpmDiff = Math.abs(candBpm - curBpm);
            const bpmRatio = candBpm / curBpm;
            if (bpmDiff < curBpm * 0.03) bpmScore += 40;
            else if (bpmDiff < curBpm * 0.06) bpmScore += 25;
            else if (bpmDiff < curBpm * 0.10) bpmScore += 10;
            if (Math.abs(bpmRatio - 2) < 0.05 || Math.abs(bpmRatio - 0.5) < 0.05) bpmScore += 20;

            // Tiebreaker contínuo — mesma correção de playlists.js: fora dos
            // degraus de 10%, todo par "longe" empatava em 0 e a ordenação
            // inteligente da biblioteca caía de volta pra ordem de inserção
            // original em coleções com BPM muito variado. Teto (9) abaixo do
            // menor degrau (10), só desempata sem inverter a prioridade deles.
            const bpmRelDiff = Math.min(1, bpmDiff / curBpm);
            bpmScore += 9 * (1 - bpmRelDiff);
        }

        if (criteria === 'bpm') return bpmScore;

        if (criteria === 'type') {
            // "Tipo" = tipo/código de tom em notação Camelot (ex: 8A, 4B) —
            // não confundir com gênero musical. Mesmo tom pontua alto,
            // tom harmonicamente compatível (roda Camelot) pontua bem,
            // BPM entra só como desempate.
            let score = 0;
            if (current.key && candidate.key) {
                const trust = this._keyMatchTrust(current, candidate);
                if (current.key === candidate.key) score += 60 * trust;
                else if (MixMaster.Utils.areKeysCompatible(current.key, candidate.key)) score += 45 * trust;
            }
            score += bpmScore * 0.5;
            return score;
        }

        // 'umbra' — comportamento original (BPM + tom + energia no ponto de corte)
        let score = bpmScore;
        if (current.key && candidate.key) {
            const trust = this._keyMatchTrust(current, candidate);
            if (current.key === candidate.key) score += 35 * trust;
            else if (MixMaster.Utils.areKeysCompatible(current.key, candidate.key)) score += 30 * trust;
        }
        const curEnergy = current.outroEnergy ?? current.energy;
        const candEnergy = candidate.introEnergy ?? candidate.energy;
        if (curEnergy != null && candEnergy != null) {
            const energyDiff = Math.abs(curEnergy - candEnergy);
            if (energyDiff < 0.15) score += 15;
            else if (energyDiff < 0.3) score += 8;
            // Mesmo raciocínio do tiebreaker de BPM acima. Teto (7) abaixo
            // do menor degrau (8).
            score += 7 * (1 - Math.min(1, energyDiff));
        }

        // Vibe (embedding de áudio) — combina/pondera com o que já existe,
        // sem substituir nada. Se uma das duas faixas ainda não tem
        // embedding calculado, cosineSimilarity devolve null e o score
        // cai de volta pro BPM+tom+energia de sempre (degradação segura).
        const vibeSim = MixMaster.Utils.cosineSimilarity(current.embedding, candidate.embedding);
        if (vibeSim !== null) {
            const vibeWeight = this.app.playlists?.vibeWeight ?? MixMaster.PlaylistManager.DEFAULT_VIBE_WEIGHT;
            score += Math.max(0, vibeSim) * vibeWeight;
        }

        return score;
    }

    // --------------------------------------------------------
    // Refinamento 2-opt sobre o resultado do guloso — mesma lógica de
    // playlists.js (_twoOptImprove), aplicada aqui à biblioteca inteira.
    // O guloso decide olhando só o próximo passo; o 2-opt varre pares de
    // "arestas" do caminho inteiro e inverte trechos quando isso melhora
    // a soma das pontuações. Sem isto a biblioteca ficava com um passo de
    // refinamento a menos que as playlists, mesmo usando o mesmo algoritmo.
    // --------------------------------------------------------
    _twoOptImproveLibrary(order, metaMap, criteria) {
        const n = order.length;
        if (n < 4) return order;

        const maxPasses = n > 150 ? 6 : 25;
        const scoreEdge = (a, b) => this._scoreLibraryCompatibility(metaMap.get(a), metaMap.get(b), criteria);

        let improved = true;
        let passes = 0;
        while (improved && passes < maxPasses) {
            improved = false;
            passes++;
            for (let i = 0; i < n - 2; i++) {
                for (let j = i + 2; j < n - 1; j++) {
                    const currentSum = scoreEdge(order[i], order[i + 1]) + scoreEdge(order[j], order[j + 1]);
                    const swappedSum = scoreEdge(order[i], order[j]) + scoreEdge(order[i + 1], order[j + 1]);
                    if (swappedSum > currentSum + 0.01) {
                        let lo = i + 1, hi = j;
                        while (lo < hi) {
                            [order[lo], order[hi]] = [order[hi], order[lo]];
                            lo++; hi--;
                        }
                        improved = true;
                    }
                }
            }
        }
        return order;
    }

    smartSortLibrary(criteria = 'umbra') {
        if (this.tracks.length < 2) {
            MixMaster.Utils.showNotification('Precisa de pelo menos 2 faixas para ordenar', 'warning');
            return false;
        }

        const byId = new Map(this.tracks.map(t => [t.id, t]));
        const metaMap = new Map(this.tracks.map(t => [t.id, this._getLibrarySortMeta(t)]));
        const remaining = new Set(this.tracks.map(t => t.id));

        const firstId = this.tracks[0].id;
        remaining.delete(firstId);
        const sortedIds = [firstId];

        while (remaining.size > 0) {
            const current = metaMap.get(sortedIds[sortedIds.length - 1]);
            let bestId = null;
            let bestScore = -1;

            for (const id of remaining) {
                const score = this._scoreLibraryCompatibility(current, metaMap.get(id), criteria);
                if (score > bestScore) {
                    bestScore = score;
                    bestId = id;
                }
            }

            sortedIds.push(bestId);
            remaining.delete(bestId);
        }

        const refinedIds = this._twoOptImproveLibrary(sortedIds, metaMap, criteria);
        this.tracks = refinedIds.map(id => byId.get(id));

        const search = document.getElementById('library-search')?.value?.toLowerCase().trim() || '';
        this._renderTrackList(search);

        const messages = {
            umbra: 'Biblioteca organizada — transições suaves por BPM, tom e energia',
            bpm: 'Biblioteca organizada por proximidade de BPM',
            type: 'Biblioteca organizada por tonalidade (Camelot)'
        };
        MixMaster.Utils.showNotification(messages[criteria] || messages.umbra, 'success');
        return true;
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
                await this.addTrack(this._attachElectronPath(file), { skipRematch: true });
            }
            this._rematchSpotifyOnce();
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
                    await this.addTrack(this._attachElectronPath(file), { skipRematch: true });
                }
                this._rematchSpotifyOnce();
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
    /**
     * Garante que this.nextId nunca fique "atrás" do contador de IDs de
     * playlists.js (usado também para faixas do Spotify no trackRegistry).
     * Os dois módulos usam contadores independentes, mas como ambos os tipos
     * de faixa acabam salvos no MESMO Map (trackRegistry), sem essa sincronia
     * uma faixa local e uma faixa do Spotify podiam receber o mesmo ID
     * numérico e uma sobrescrever a outra silenciosamente no registro.
     */
    _claimNextId() {
        const pmNextId = this.app.playlists?.nextId;
        if (pmNextId != null && pmNextId > this.nextId) {
            this.nextId = pmNextId;
        }
        return this.nextId++;
    }

    // Preenche file._electronPath (usado por addTrack/_findDuplicateTrack/
    // _findCachedEmbedding) pra arquivos que chegam sem ele — drag-and-drop
    // e o <input type="file"> do botão "Adicionar" nunca setavam isso (só
    // a importação de pasta, via fs:readFolderAudio, e o reload interno já
    // vinham com o caminho pronto). No Electron 32+ com contextIsolation
    // ligado (ver main.js), `File.path` foi removido — webUtils.getPathForFile
    // é o substituto oficial, exposto via preload. Sem caminho nenhum, a
    // faixa nunca tinha `filePath`, então _reloadAudioFromDisk pulava ela
    // pra sempre na próxima abertura do app (`if (!filePath) continue`) —
    // ela sumia da biblioteca sozinha e, ao reimportar manualmente, toda a
    // análise (BPM/tom/energia/vibe/estrutura) tinha que rodar de novo, já
    // que o cache de embedding também depende desse mesmo caminho.
    _attachElectronPath(file) {
        if (file._electronPath || !window.electronAPI?.getPathForFile) return file;
        try {
            const resolved = window.electronAPI.getPathForFile(file);
            if (resolved) file._electronPath = resolved;
        } catch (_) { /* arquivo sem caminho real (ex: só em memória) — segue sem */ }
        return file;
    }

    _findDuplicateTrack(file) {
        const path = file._electronPath || null;
        const name = file.name;
        return this.tracks.find(t =>
            path && t.filePath ? t.filePath === path : t.fullName === name
        ) || null;
    }




    // Procura, no registro de faixas já persistido (playlists.js), um
    // embedding calculado anteriormente pra esse MESMO arquivo — evita
    // recalcular do zero em toda recarga (ex: _reloadAudioFromDisk no
    // Electron). Só reaproveita se for da mesma versão de modelo.
    _findCachedEmbedding(file) {
        const registry = this.app.playlists?.trackRegistry;
        if (!registry || !MixMaster.EmbeddingEngine) return null;
        const path = file._electronPath || null;
        for (const entry of registry.values()) {
            if (!entry.embedding || entry.embeddingModel !== MixMaster.EmbeddingEngine.MODEL_VERSION) continue;
            const sameFile = path && entry.filePath ? entry.filePath === path : entry.fullName === file.name;
            if (sameFile) return entry;
        }
        return null;
    }

    // Mesma ideia do cache de embedding acima, mas pras fronteiras de
    // intro/outro detectadas via curva de novidade (ver
    // embedding-engine.js#computeStructureBoundaries) — usadas pelo
    // automix.js no navegador, onde não existe a API nativa do Electron.
    _findCachedBoundaries(file) {
        const registry = this.app.playlists?.trackRegistry;
        if (!registry || !MixMaster.EmbeddingEngine) return null;
        const path = file._electronPath || null;
        for (const entry of registry.values()) {
            if (!entry.aiBoundaries || entry.aiBoundariesModel !== MixMaster.EmbeddingEngine.BOUNDARY_MODEL_VERSION) continue;
            const sameFile = path && entry.filePath ? entry.filePath === path : entry.fullName === file.name;
            if (sameFile) return entry;
        }
        return null;
    }

    async addTrack(file, options = {}) {
        const { skipRematch = false, trackId = null } = options;
        const revision = this._revision;
        try {
            const existing = this._findDuplicateTrack(file);
            if (existing) {
                MixMaster.Utils.showNotification(`"${existing.name}" já está na biblioteca`, 'warning');
                return existing;
            }

            const arrayBuffer = await file.arrayBuffer();
            const audioBuffer = await this.app.engine.decodeAudio(arrayBuffer);
            const analysis = await MixMaster.audioAnalysis.analyze(audioBuffer);
            if (revision !== this._revision) return null;
            // Look up cached metadata before replacing its registry entry.
            const cachedEmbedding = this._findCachedEmbedding(file);
            const cachedBoundaries = this._findCachedBoundaries(file);

            const track = {
                id: trackId ?? this._claimNextId(),
                name: file.name.replace(/\.[^.]+$/, ''),
                fullName: file.name,
                bpm: analysis.bpm,
                key: analysis.key,
                // Confiança (0-1) da detecção de tom local via chromagram.
                // null só depois de casar com o Spotify (dado real, sem
                // necessidade de score — ver spotify-matcher.js:applyMatch).
                keyConfidence: analysis.keyConfidence ?? 0,
                duration: audioBuffer.duration,
                energy: analysis.energy || 0.5,
                // Início/fim específicos, pra ordenação por playlist casar o
                // final da faixa atual com o começo da próxima (ver playlists.js).
                introEnergy: analysis.introEnergy ?? analysis.energy ?? 0.5,
                outroEnergy: analysis.outroEnergy ?? analysis.energy ?? 0.5,
                introBpm: analysis.introBpm || analysis.bpm,
                outroBpm: analysis.outroBpm || analysis.bpm,
                audioBuffer: audioBuffer,
                file: file,
                filePath: file._electronPath || null,
                analysis,
                embedding: null,
                embeddingModel: null,
                // Fronteiras de intro/outro detectadas via YAMNet (ver
                // computeStructureBoundaries) — fica null até o cálculo em
                // background terminar; até lá, automix.js usa o cálculo
                // simples (_mockAIAnalysis) como já fazia antes.
                aiBoundaries: null,
                aiBoundariesModel: null
            };

            // Reaplica uma correção manual salva anteriormente pra esta MESMA
            // faixa (identificada por caminho/nome de arquivo — track.id é
            // reatribuído a cada sessão, não dá pra usar como chave estável
            // entre importações). Sem isto, a correção do usuário se perderia
            // toda vez que a biblioteca fosse recarregada.
            const overrideKey = this._trackOverrideKey(track);
            const override = overrideKey ? this.manualOverrides[overrideKey] : null;
            if (override) {
                if (Number.isFinite(override.bpm)) {
                    track.bpm = override.bpm;
                    track.introBpm = override.bpm;
                    track.outroBpm = override.bpm;
                    track.manualBpm = true;
                }
                if (override.key) {
                    track.key = override.key;
                    track.keyConfidence = null; // confiança máxima, mesmo tratamento de um dado real
                    track.manualKey = true;
                }
            }

            this.tracks.push(track);
            this._renderTrackList();

            if (this.app.playlists) {
                this.app.playlists._registerTrack(track);
            }

            this._queueTrackAnalysis(track, revision, cachedEmbedding, cachedBoundaries);

            // rematchAll varre a biblioteca inteira — ao importar vários arquivos de
            // uma vez, quem chama o loop passa skipRematch:true e dispara um único
            // rematchAll() no final (ver _bindDropZone / _bindAddButton).
            if (!skipRematch && this.app.spotify && MixMaster.SpotifyMatcher) {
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

    _queueTrackAnalysis(track, revision = this._revision, cachedEmbedding = null, cachedBoundaries = null) {
        if (cachedEmbedding) {
            track.embedding = cachedEmbedding.embedding;
            track.embeddingModel = cachedEmbedding.embeddingModel;
        }
        if (cachedBoundaries) {
            track.aiBoundaries = cachedBoundaries.aiBoundaries;
            track.aiBoundariesModel = cachedBoundaries.aiBoundariesModel;
        }
        const engine = MixMaster.embeddingEngine;
        if (!engine?.enabled || !track.audioBuffer) return;
        const apply = (value, fields) => {
            if (!value || revision !== this._revision || !this.tracks.includes(track)) return;
            Object.assign(track, fields(value));
            this.app.playlists?._registerTrack(track);
        };
        if (!track.embedding || track.embeddingModel !== MixMaster.EmbeddingEngine.MODEL_VERSION) {
            engine.computeEmbedding(track.audioBuffer).then(value => apply(value, embedding => ({
                embedding, embeddingModel: MixMaster.EmbeddingEngine.MODEL_VERSION
            }))).catch(error => MixMaster.Logger?.warn('embedding', 'Falha ao analisar vibe', error));
        }
        if (!track.aiBoundaries || track.aiBoundariesModel !== MixMaster.EmbeddingEngine.BOUNDARY_MODEL_VERSION) {
            engine.computeStructureBoundaries(track.audioBuffer).then(value => apply(value, aiBoundaries => ({
                aiBoundaries, aiBoundariesModel: MixMaster.EmbeddingEngine.BOUNDARY_MODEL_VERSION
            }))).catch(error => MixMaster.Logger?.warn('embedding', 'Falha ao analisar estrutura', error));
        }
    }

    analyzePendingVibes() {
        for (const track of this.tracks) this._queueTrackAnalysis(track);
    }

    _rematchSpotifyOnce() {
        if (this.app.spotify && MixMaster.SpotifyMatcher) {
            const matched = MixMaster.SpotifyMatcher.rematchAll(this.app);
            if (matched > 0) {
                MixMaster.Utils.showNotification(`${matched} faixa(s) Spotify casada(s) com arquivo local`, 'success');
            }
        }
    }

    // Adicionar track a partir de um deck que já analisou o áudio
    addTrackFromDeck(fileName, deck) {
        // Verificar se já existe
        if (this.tracks.find(t => deck.filePath && t.filePath ? t.filePath === deck.filePath : t.fullName === fileName)) return;

        const track = {
            id: this._claimNextId(),
            name: fileName.replace(/\.[^.]+$/, ''),
            fullName: fileName,
            bpm: deck.bpm,
            key: deck.key,
            keyConfidence: deck.keyConfidence,
            duration: deck.duration,
            energy: deck.energy || 0.5,
            // deck.js guarda esses campos direto na instância (não em deck.analysis,
            // que nunca existiu — era uma suposição errada da correção anterior).
            introEnergy: deck.introEnergy ?? deck.energy ?? 0.5,
            outroEnergy: deck.outroEnergy ?? deck.energy ?? 0.5,
            introBpm: deck.introBpm || deck.bpm,
            outroBpm: deck.outroBpm || deck.bpm,
            audioBuffer: deck.buffer,
            file: null,
            // Sem esses dois campos, o automix não consegue rodar a análise de IA local
            // (_fetchAIAnalysis usa filePath) nem casar a faixa com o Spotify.
            filePath: deck.filePath || deck.fileHandle?.path || null,
            analysis: deck.analysis || { bpm: deck.bpm, key: deck.key, energy: deck.energy || 0.5 }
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
    // Limiar de confiança (correlação de Pearson do chromagram) abaixo do
    // qual avisamos visualmente que o tom pode estar errado. Só se aplica a
    // faixas com detecção LOCAL (keyConfidence numérica) — faixas casadas
    // com o Spotify têm keyConfidence null (dado real, sem aviso) e faixas
    // de import antigo sem o campo (undefined) também não são marcadas, pra
    // não sinalizar incerteza retroativamente em dado que nunca teve esse
    // score calculado.
    static KEY_LOW_CONFIDENCE_THRESHOLD = 0.3;

    _renderKeyBadge(track) {
        const label = track.key || '--';
        const isLowConfidence = typeof track.keyConfidence === 'number'
            && track.keyConfidence < MixMaster.Library.KEY_LOW_CONFIDENCE_THRESHOLD;
        if (!isLowConfidence) {
            return `<span class="key-badge-small">${label}</span>`;
        }
        return `<span class="key-badge-small" style="border-bottom:2px dotted #ff8c00" title="Tom com baixa confiança (detecção automática) — confira manualmente">${label} ⚠</span>`;
    }

    // ============================================================
    // CORREÇÃO MANUAL DE TOM/BPM
    // ============================================================
    // Chave de identidade ESTÁVEL entre importações — track.id é reatribuído
    // a cada sessão (_claimNextId), então não serve pra "lembrar" de uma
    // correção entre um reload e outro. Mesma estratégia já usada em
    // _findCachedBoundaries/_findCachedEmbedding: caminho do arquivo no
    // desktop (Electron), nome do arquivo na versão web.
    _trackOverrideKey(track) {
        return track.filePath || track.fullName || null;
    }

    async _saveManualOverride(track, fields) {
        const key = this._trackOverrideKey(track);
        if (!key) {
            MixMaster.Utils.showNotification(
                'Não foi possível salvar a correção — faixa sem identidade estável.', 'warning', 3000
            );
            return;
        }
        this.manualOverrides[key] = { ...(this.manualOverrides[key] || {}), ...fields };
        try {
            await MixMaster.Storage.saveManualTrackOverrides(this.manualOverrides);
        } catch (err) {
            MixMaster.Logger?.warn('library', 'Falha ao salvar correção manual', err);
            MixMaster.Utils.showNotification('Correção aplicada, mas não foi salva pra próxima sessão.', 'warning', 4000);
        }
    }

    _promptBpmEdit(track) {
        const current = track.bpm > 0 ? track.bpm.toFixed(1) : '';
        const input = prompt('Corrigir BPM manualmente:', current);
        if (input == null) return; // cancelado
        const value = parseFloat(String(input).replace(',', '.'));
        if (!Number.isFinite(value) || value < 40 || value > 220) {
            MixMaster.Utils.showNotification('BPM inválido — use um número entre 40 e 220.', 'error', 3000);
            return;
        }
        track.bpm = value;
        // Uma correção manual vale pra faixa inteira — substitui também os
        // BPMs de borda (intro/outro) usados no ponto de corte da transição
        // (ver playlists.js/automix.js), senão ficariam desalinhados com o
        // valor que o usuário acabou de confirmar.
        track.introBpm = value;
        track.outroBpm = value;
        track.manualBpm = true;
        this._saveManualOverride(track, { bpm: value });
        this._renderTrackList(this._currentSearchFilter());
        MixMaster.Utils.showNotification(`BPM de "${track.name}" corrigido para ${value}`, 'success', 2000);
    }

    _promptKeyEdit(track) {
        const current = track.key && track.key !== '--' ? track.key : '';
        const input = prompt('Corrigir tom manualmente (notação Camelot, ex: 8A, 4B):', current);
        if (input == null) return;
        const normalized = String(input).trim().toUpperCase();
        if (!/^(1[0-2]|[1-9])[AB]$/.test(normalized)) {
            MixMaster.Utils.showNotification('Tom inválido — use notação Camelot, ex: 8A ou 4B.', 'error', 3000);
            return;
        }
        track.key = normalized;
        // Correção manual = confiança máxima, mesmo tratamento que um dado
        // real vindo do Spotify (ver _keyMatchTrust em playlists.js/automix.js
        // e applyMatch em spotify-matcher.js).
        track.keyConfidence = null;
        track.manualKey = true;
        this._saveManualOverride(track, { key: normalized });
        this._renderTrackList(this._currentSearchFilter());
        MixMaster.Utils.showNotification(`Tom de "${track.name}" corrigido para ${normalized}`, 'success', 2000);
    }

    _currentSearchFilter() {
        return document.getElementById('library-search')?.value.toLowerCase().trim() || '';
    }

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
            tr.dataset.index = index;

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
                <td class="col-bpm" title="Duplo clique para corrigir manualmente" style="cursor:text">${track.bpm > 0 ? track.bpm.toFixed(1) : '---'}</td>
                <td class="col-key" title="Duplo clique para corrigir manualmente" style="cursor:text">${this._renderKeyBadge(track)}</td>
                <td class="col-duration">${MixMaster.Utils.formatTime(track.duration)}</td>
                <td class="col-energy">
                    <div class="energy-bar">
                        <div class="energy-fill" style="width:${energyWidth}%; background:${energyColor}"></div>
                    </div>
                </td>
                <td class="col-actions">
                    <button class="btn-load-deck" data-deck="A" data-track-id="${track.id}" title="Carregar no Deck A">A</button>
                    <button class="btn-load-deck" data-deck="B" data-track-id="${track.id}" title="Carregar no Deck B">B</button>
                    <button class="btn-play-next" data-track-id="${track.id}" title="Tocar a seguir na fila">Seguinte</button>
                    <button class="btn-delete-track btn-icon-only" data-track-id="${track.id}" title="Excluir da biblioteca">
                        <svg class="icon icon-sm"><use href="#icon-trash"/></svg>
                    </button>
                </td>
            `;

            // Eventos de carregar nos decks
            tr.querySelectorAll('.btn-load-deck').forEach(btn => {
                btn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    this._loadTrackToDeck(track, btn.dataset.deck);
                });
            });

            tr.querySelector('.btn-delete-track')?.addEventListener('click', (e) => {
                e.stopPropagation();
                this.deleteTrack(track.id);
            });

            // Correção manual de BPM/tom — dblclick nas células específicas,
            // separado do dblclick da linha (que carrega a faixa no deck).
            tr.querySelector('.col-bpm')?.addEventListener('dblclick', (e) => {
                e.stopPropagation();
                this._promptBpmEdit(track);
            });
            tr.querySelector('.col-key')?.addEventListener('dblclick', (e) => {
                e.stopPropagation();
                this._promptKeyEdit(track);
            });

            tr.querySelector('.btn-play-next')?.addEventListener('click', (e) => {
                e.stopPropagation();
                if (this.app.automix) {
                    this.app.automix.playNext(track, { force: e.shiftKey });
                }
            });

            // Double-click: toca no deck ativo
            tr.addEventListener('dblclick', () => {
                const deckId = this.app.automix?.activeDeck || 'A';
                this._loadTrackToDeck(track, deckId, { autoPlay: true });
                if (this.app.mixer) {
                    this.app.mixer.setCrossfader(deckId === 'A' ? 0 : 100);
                    const crossfaderEl = document.getElementById('crossfader');
                    if (crossfaderEl) crossfaderEl.value = deckId === 'A' ? 0 : 100;
                }
            });

            tr.addEventListener('dragstart', (e) => {
                MixMaster.UI.setTrackDragData(e.dataTransfer, track.id);
                tr.classList.add('dragging');
                MixMaster.UI.notifyTrackDragStart(track.id);
                tbody.dataset.dragIndex = index;
            });

            tr.addEventListener('dragend', () => {
                tr.classList.remove('dragging');
                delete tbody.dataset.dragIndex;
                tbody.querySelectorAll('.library-row').forEach(r => r.classList.remove('drag-over'));
            });

            tbody.appendChild(tr);
        });

        this._bindLibraryReorder(tbody, filteredTracks);
    }

    _bindLibraryReorder(tbody, visibleTracks) {
        tbody.querySelectorAll('.library-row').forEach(row => {
            row.addEventListener('dragover', (e) => {
                if (tbody.dataset.dragIndex == null) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                row.classList.add('drag-over');
            });

            row.addEventListener('dragleave', () => row.classList.remove('drag-over'));

            row.addEventListener('drop', (e) => {
                e.preventDefault();
                row.classList.remove('drag-over');
                const dragIndex = parseInt(tbody.dataset.dragIndex, 10);
                const toVisible = parseInt(row.dataset.index, 10);
                if (Number.isNaN(dragIndex) || dragIndex === toVisible) return;

                const fromTrack = visibleTracks[dragIndex];
                const toTrack = visibleTracks[toVisible];
                if (!fromTrack || !toTrack) return;

                const fromIdx = this.tracks.indexOf(fromTrack);
                const toIdx = this.tracks.indexOf(toTrack);
                if (fromIdx === -1 || toIdx === -1) return;

                const [item] = this.tracks.splice(fromIdx, 1);
                this.tracks.splice(toIdx, 0, item);
                const search = document.getElementById('library-search')?.value?.toLowerCase() || '';
                this._renderTrackList(search);
            });
        });
    }

    deleteTrack(trackId) {
        const idx = this.tracks.findIndex(t => t.id === trackId);
        if (idx === -1) return;

        const track = this.tracks[idx];
        if (!confirm(`Tem certeza que deseja excluir "${track.name}" da biblioteca?`)) return;

        this.tracks.splice(idx, 1);

        if (this.app.playlists) {
            const pm = this.app.playlists;
            pm.playlists.forEach(pl => {
                pl.trackIds = pl.trackIds.filter(id => id !== trackId);
                if (pl.defaultOrder) pl.defaultOrder = pl.defaultOrder.filter(id => id !== trackId);
                if (pl.addedAt) delete pl.addedAt[trackId];
                for (const key of Object.keys(pl.transitions || {})) if (key.split('::').map(Number).includes(trackId)) delete pl.transitions[key];
            });
            pm.trackRegistry.delete(trackId);
            for (const [id, entry] of pm.trackRegistry.entries()) {
                if (entry.localTrackId === trackId) {
                    entry.matchStatus = 'missing';
                    entry.localTrackId = null;
                }
            }
            pm._saveToStorage();
            if (pm.activePlaylistId) pm._renderActivePlaylist();
        }

        const dropZone = document.getElementById('drop-zone');
        if (dropZone && this.tracks.length === 0) {
            dropZone.style.display = '';
        }

        const search = document.getElementById('library-search')?.value?.toLowerCase().trim() || '';
        this._renderTrackList(search);
        MixMaster.Utils.showNotification(`"${track.name}" removida da biblioteca`, 'info');
    }

    // Mesma limpeza do deleteTrack() acima, só que pra biblioteca inteira de
    // uma vez — uma confirmação só (não uma por faixa), e um único save/
    // re-render no final em vez de repetir isso N vezes.
    clearLibrary() {
        const count = this.tracks.length;
        if (count === 0) return;

        if (!confirm(`Tem certeza que deseja excluir todas as ${count} faixas da biblioteca? Elas também serão removidas de qualquer playlist que as use. Essa ação não pode ser desfeita.`)) {
            return;
        }

        const removedIds = new Set(this.tracks.map(t => t.id));
        MixMaster.embeddingEngine?.cancelPending?.();
        this._revision++;
        this.tracks = [];

        if (this.app.playlists) {
            const pm = this.app.playlists;
            pm.playlists.forEach(pl => {
                pl.trackIds = pl.trackIds.filter(id => !removedIds.has(id));
                if (pl.defaultOrder) pl.defaultOrder = pl.defaultOrder.filter(id => !removedIds.has(id));
                for (const id of removedIds) if (pl.addedAt) delete pl.addedAt[id];
                for (const key of Object.keys(pl.transitions || {})) if (key.split('::').map(Number).some(id => removedIds.has(id))) delete pl.transitions[key];
            });
            removedIds.forEach(id => pm.trackRegistry.delete(id));
            for (const [, entry] of pm.trackRegistry.entries()) {
                if (entry.localTrackId != null && removedIds.has(entry.localTrackId)) {
                    entry.matchStatus = 'missing';
                    entry.localTrackId = null;
                }
            }
            pm._saveToStorage();
            pm._renderSidebar();
            if (pm.activePlaylistId) pm._renderActivePlaylist();
        }

        const dropZone = document.getElementById('drop-zone');
        if (dropZone) dropZone.style.display = '';

        this._renderTrackList();
        MixMaster.Utils.showNotification(`Biblioteca limpa — ${count} faixa${count === 1 ? '' : 's'} removida${count === 1 ? '' : 's'}`, 'info');
    }

    // ============================================================
    // LOAD TRACK TO DECK
    // ============================================================
    async _loadTrackToDeck(track, deckId, options = {}) {
        const { autoPlay = false } = options;
        const deck = deckId === 'A' ? this.app.deckA : this.app.deckB;
        if (!deck) return false;

        try {
            if (deck.isPlaying) deck.pause();

            if (this.app.trackMarkers && deck.buffer && deck.fileName) {
                this.app.trackMarkers.saveFromDeck(deck);
            }

            // track.analysis é o snapshot da análise LOCAL feita na
            // importação (addTrack). Se a faixa foi casada com o Spotify
            // depois (spotify-matcher.js:applyMatch, rodado por
            // _tryMatch/rematchAll), track.bpm/key/energy são corrigidos
            // ali — mas o objeto track.analysis nunca é atualizado junto.
            // Sem isto, o deck carregava o BPM/tom/energia antigos (da
            // análise local, ex.: o hash de tom antes de casar com o
            // Spotify) mesmo depois da faixa já mostrar o valor corrigido
            // em qualquer lugar que leia track.key/bpm/energy diretamente
            // (tabela da biblioteca, sugestões, etc.) — os dois ficavam
            // dessincronizados. Mesclamos os valores atuais por cima do
            // snapshot só nesses três campos; o resto (waveform, beatGrid,
            // introBpm/outroBpm) continua vindo da análise local, que é a
            // única fonte pra eles.
            const analysis = track.analysis
                ? { ...track.analysis, bpm: track.bpm, key: track.key, keyConfidence: track.keyConfidence, energy: track.energy }
                : null;

            const loaded = await deck.loadTrack(track.audioBuffer, track.fullName, analysis, {
                trackId: track.id,
                spotifyId: track.spotifyId || track._spotifyEntry?.spotifyId || null,
                spotifyAnalysis: track.spotifyAnalysis || null,
                filePath: track.filePath || null
            });
            if (loaded === false) return false;
            if (!track.analysis?.rhythm && deck.analysis?.rhythm) {
                track.analysis = { ...(track.analysis || deck.analysis), rhythm: deck.analysis.rhythm, beatGrid: deck.beatGrid };
                this.app.playlists?._registerTrack?.(track);
                this.app.playlists?._saveToStorage?.();
            }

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

            if (this.app.engine) {
                this.app.engine.applyNormalizationToDeck(deckId, deck, this.app.mixer);
            }

            if (autoPlay) {
                deck.play();
            }

            MixMaster.Utils.showNotification(
                autoPlay
                    ? `"${track.name}" tocando no Deck ${deckId}`
                    : `"${track.name}" carregado no Deck ${deckId} — use Espaço para tocar`,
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
        MixMaster.Storage.saveHistory(this.history).catch(error => MixMaster.Logger.warn('library', 'Não foi possível salvar histórico', error));

        this._renderHistory();
    }

    _renderHistory() {
        const historyList = document.getElementById('history-list');
        if (!historyList) return;

        if (this.history.length === 0) {
            historyList.innerHTML = `<div class="empty-state">${MixMaster.Utils.iconHtml('queue', 'icon icon-lg')}<p>Nenhuma música tocada ainda</p></div>`;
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
        // Antes exigia currentDeck.bpm truthy: se a análise de BPM falhasse (0/undefined),
        // a lista zerava mesmo havendo faixas compatíveis por tom/energia. Agora só a
        // pontuação de BPM fica de fora quando ele não está disponível.
        if (!currentDeck) return [];

        return this.tracks
            .filter(t => t.audioBuffer !== currentDeck.buffer)
            .map(track => {
                let score = 0;

                // Compatibilidade de BPM — compara o FIM da faixa que está tocando
                // (outroBpm do deck) com o INÍCIO da candidata (introBpm), não a
                // média da faixa inteira. Cai pro bpm normal se o deck ainda não
                // tiver esses campos (ex: análise antiga sem introBpm/outroBpm).
                const curBpm = currentDeck.outroBpm || currentDeck.bpm;
                const candBpm = track.introBpm || track.bpm;
                if (curBpm && candBpm) {
                    const bpmDiff = Math.abs(candBpm - curBpm);
                    const bpmRatio = candBpm / curBpm;
                    // BPM dentro de 5% = ótimo
                    if (bpmDiff < curBpm * 0.03) score += 40;
                    else if (bpmDiff < curBpm * 0.06) score += 25;
                    else if (bpmDiff < curBpm * 0.10) score += 10;
                    // Double/half time
                    if (Math.abs(bpmRatio - 2) < 0.05 || Math.abs(bpmRatio - 0.5) < 0.05) score += 20;

                    // Tiebreaker contínuo — mesma correção aplicada em playlists.js/
                    // library.js: sem isto, toda faixa "longe" em BPM empatava
                    // exatamente em 0 nesse termo, e o corte MIN_SUGGESTION_SCORE
                    // (15) dependia só de tom/energia pra decidir quem aparece.
                    const bpmRelDiff = Math.min(1, bpmDiff / curBpm);
                    score += 9 * (1 - bpmRelDiff);
                }

                // Compatibilidade de tonalidade (Camelot) — segue sendo por faixa
                // inteira, já que não existe detecção de tom por trecho.
                if (track.key && currentDeck.key) {
                    if (MixMaster.Utils.areKeysCompatible(track.key, currentDeck.key)) {
                        score += 30;
                    }
                }

                // Energia — mesma lógica: fim da atual vs. começo da candidata.
                const curEnergy = currentDeck.outroEnergy ?? currentDeck.energy;
                const candEnergy = track.introEnergy ?? track.energy;
                if (curEnergy != null && candEnergy != null) {
                    const energyDiff = Math.abs(candEnergy - curEnergy);
                    if (energyDiff < 0.2) score += 15;
                    else if (energyDiff < 0.4) score += 8;
                    // Idem — teto abaixo do menor degrau (8), só desempata.
                    score += 7 * (1 - Math.min(1, energyDiff));
                }

                // Vibe (embedding de áudio) — mesmo termo usado na ordenação
                // inteligente de playlists/biblioteca, agora também nas
                // sugestões de faixa da IA. Antes as sugestões ignoravam
                // completamente a "vibe" (timbre/gênero) — uma faixa com BPM/
                // tom/energia meio fora mas com o MESMO clima sonoro da que
                // está tocando nunca aparecia. Sem embedding calculado ainda,
                // cosineSimilarity devolve null e o termo simplesmente não soma.
                const vibeSim = MixMaster.Utils.cosineSimilarity(currentDeck.embedding, track.embedding);
                if (vibeSim !== null) {
                    const vibeWeight = this.app.playlists?.vibeWeight ?? MixMaster.PlaylistManager.DEFAULT_VIBE_WEIGHT;
                    score += Math.max(0, vibeSim) * vibeWeight;
                }

                return { ...track, compatibilityScore: score };
            })
            // Sem piso, um score 0 (nenhuma compatibilidade de BPM/tom/energia) ainda
            // aparecia entre os top 5 e podia ser injetado pelo autoplay. Exige um
            // mínimo de compatibilidade real antes de sugerir a faixa.
            .filter(t => t.compatibilityScore >= MixMaster.Library.MIN_SUGGESTION_SCORE)
            .sort((a, b) => b.compatibilityScore - a.compatibilityScore)
            .slice(0, 5);
    }

    renderSuggestions(currentDeck) {
        const suggestionsEl = document.getElementById('suggestions-list');
        if (!suggestionsEl) return;

        const suggestions = this.getSuggestedTracks(currentDeck);

        if (suggestions.length === 0) {
            const hasOtherTracks = this.tracks.some(t => t.audioBuffer !== currentDeck?.buffer);
            const message = hasOtherTracks
                ? 'Nenhuma faixa compatível o suficiente na biblioteca ainda'
                : 'Carregue mais músicas para receber sugestões';
            suggestionsEl.innerHTML = `<div class="empty-state suggestions-empty">${MixMaster.Utils.iconHtml('lightbulb', 'icon')}<p>${message}</p></div>`;
            return;
        }

        suggestionsEl.innerHTML = suggestions.map(track => {
            const scoreColor = track.compatibilityScore > 50 ? '#00ff88' :
                              track.compatibilityScore > 25 ? '#ffd60a' : '#ff8c00';
            const deckId = this.app.automix?.activeDeck || 'A';
            return `
                <div class="suggestion-item" data-track-id="${track.id}">
                    <div class="suggestion-score" style="color:${scoreColor}">${Math.min(100, Math.round(track.compatibilityScore))}%</div>
                    <div class="suggestion-info">
                        <span class="suggestion-name">${this._escapeHtml(track.name)}</span>
                        <span class="suggestion-meta">${track.bpm ? track.bpm.toFixed(0) + ' BPM' : ''} · ${track.key || '--'}</span>
                    </div>
                    <button class="btn-suggestion-play" data-track-id="${track.id}" title="Tocar no deck ${deckId}">▶</button>
                </div>
            `;
        }).join('');

        suggestionsEl.querySelectorAll('.suggestion-item').forEach(item => {
            item.addEventListener('dblclick', () => {
                const trackId = parseInt(item.dataset.trackId, 10);
                const track = this.tracks.find(t => t.id === trackId);
                if (!track) return;
                const deckId = this.app.automix?.activeDeck || 'A';
                this._loadTrackToDeck(track, deckId, { autoPlay: true });
            });
        });

        suggestionsEl.querySelectorAll('.btn-suggestion-play').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const trackId = parseInt(btn.dataset.trackId, 10);
                const track = this.tracks.find(t => t.id === trackId);
                if (!track) return;
                const deckId = this.app.automix?.activeDeck || 'A';
                this._loadTrackToDeck(track, deckId, { autoPlay: true });
            });
        });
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
