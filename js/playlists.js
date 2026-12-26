// ============================================================
// MixMaster DJ - Playlist Manager (playlists.js)
// Gerencia múltiplas playlists com persistência, edição e ordem
// ============================================================
window.MixMaster = window.MixMaster || {};

MixMaster.PlaylistManager = class PlaylistManager extends MixMaster.EventEmitter {
    // Presets de transição (baseados no editor de Mix do Spotify) — cada um
    // preenche volume/eq/filtro/efeitos com um valor padrão. O usuário pode
    // sobrescrever qualquer parâmetro depois, o que muda o preset ativo pra
    // "personalizado".
    static TRANSITION_PRESETS = {
        automatico:      { label: 'Automático',     volume: 'sobrepor',      eq: 'troca_grave_central', filter: 'lp_in_hp_out',  effects: 'nenhum', loop: 0 },
        crossfade:       { label: 'Crossfade',       volume: 'gradual',       eq: 'troca_grave_central', filter: 'nenhum',        effects: 'nenhum', loop: 0 },
        crescendo:       { label: 'Crescendo',       volume: 'sobrepor',      eq: 'fim_troca_graves',    filter: 'lp_in_hp_out',  effects: 'nenhum', loop: 0 },
        mistura_suave:   { label: 'Mistura suave',   volume: 'sobrepor',      eq: 'tres_bandas',         filter: 'nenhum',        effects: 'nenhum', loop: 0 },
        // 'onda_grave' tinha exatamente os mesmos 5 parâmetros que
        // 'automatico' (mesmo volume/eq/filtro/efeitos/loop) — duas
        // predefinições com nomes diferentes produzindo o MESMO áudio (ver
        // auditoria). _chooseAutomaticPreset() escolhe onda_grave
        // especificamente quando a energia está subindo rumo à próxima
        // faixa; trocar o EQ pra 'inicio_troca_graves' (a troca de grave
        // acontece já no início da transição, não no meio) dá mais tempo
        // pro grave da faixa nova "crescer" — condizente com o nome — e
        // volta a ser uma transição distinguível de 'automatico', tanto no
        // som quanto na detecção de preset (_matchPresetName).
        onda_grave:      { label: 'Onda grave',      volume: 'sobrepor',      eq: 'inicio_troca_graves', filter: 'lp_in_hp_out',  effects: 'nenhum', loop: 0 },
        mescla_gradual:  { label: 'Mescla gradual',  volume: 'fade_in_out',   eq: 'troca_grave_central', filter: 'hp_in_hp_out',  effects: 'nenhum', loop: 0 },
        corte_seco:      { label: 'Corte seco',      volume: 'corte_central', eq: 'nenhum',              filter: 'nenhum',        effects: 'nenhum', loop: 0 },
        dissolver:       { label: 'Dissolver',       volume: 'fade_corte',    eq: 'fim_troca_graves',    filter: 'hp_metade_saida', effects: 'meio_saida_eco', loop: 0 },
        surgir:          { label: 'Surgir',          volume: 'fade_corte',    eq: 'fim_troca_graves',    filter: 'hp_metade_saida', effects: 'reverb_final', loop: 0 },
        afterglow:       { label: 'Afterglow',       volume: 'gradual',       eq: 'troca_grave_central', filter: 'nenhum',        effects: 'reverb_central', loop: 0 },
        sem_transicao:   { label: 'Sem transição',   volume: 'nenhum',        eq: 'nenhum',              filter: 'nenhum',        effects: 'nenhum', loop: 0 },
        personalizado:   { label: 'Personalizado',   volume: 'corte_central', eq: 'tres_bandas',         filter: 'hp_in_hp_out',  effects: 'nenhum', loop: 0 }
    };

    // Opções de cada parâmetro (usadas nos <select> do editor). Lista completa,
    // alinhada com o levantamento em sistema-transicoes-spotify-mix.md — as 46
    // opções documentadas nas 5 categorias agora têm TODAS uma chave aqui (antes
    // 15 delas não existiam: 1 em Volume, 1 em EQ, 5 em Filtro, 7 em Efeitos e 1
    // em Loop — ver auditoria). Cada chave nova também tem execução real em
    // automix.js (_eqRampWindow, _computeFilterSweepPlan, _effectTailOptions,
    // _computeVolumeEnvelopePlan) — não é só rótulo de dropdown.
    static TRANSITION_OPTIONS = {
        volume: {
            corte_central: 'Corte central',
            gradual: 'Transição gradual',
            fade_saida_rapida: 'Fade in com saída rápida',
            fade_1_compasso: 'Fade in de 1 compasso com corte na saída',
            sobrepor_1_compasso: 'Sobreposição de 1 compasso com corte na saída',
            sobrepor: 'Sobrepor (fade suave)',
            fade_in_out: 'Fade in / fade out',
            fade_corte: 'Fade in com corte na saída',
            // Antes não existia — era o único item do dropdown de Volume da doc
            // sem chave nenhuma aqui. Mirror de 'fade_corte': lá o corte é NA
            // SAÍDA (entrada suave); aqui o corte é NA ENTRADA (saída suave).
            corte_fade: 'Corte na entrada com fade out',
            nenhum: 'Nenhum'
        },
        eq: {
            tres_bandas: 'Transição de 3 bandas',
            corte_rapido_graves: 'Corte rápido de graves',
            corte_longo_graves: 'Corte longo de graves',
            fade_out_graves: 'Fade out de graves',
            // Antes não existia — mirror de 'fim_troca_graves' (janela no fim
            // da transição); esta atua na janela do INÍCIO.
            inicio_troca_graves: 'Início da troca de graves',
            troca_grave_central: 'Troca de grave central',
            fim_troca_graves: 'Fim da troca de graves',
            nenhum: 'Nenhum (flat)'
        },
        filter: {
            hp_in_hp_out: 'Passa-alta na entrada / passa-alta na saída',
            hp_in_lp_out: 'Passa-alta na entrada / passa-baixa na saída',
            // 4 chaves novas: antes só as combinações "dos dois lados ao mesmo
            // tempo" existiam — as variantes de UM lado só (metade dos 11 itens
            // documentados) não tinham opção nenhuma.
            hp_entrada: 'Passa-alta na entrada',
            hp_saida: 'Passa-alta na saída',
            hp_metade_saida: 'Passa-alta na metade da saída',
            ruido_final: 'Saída de ruído final',
            lp_in_hp_out: 'Passa-baixa na entrada / passa-alta na saída',
            lp_in_lp_out: 'Passa-baixa na entrada / passa-baixa na saída',
            lp_entrada: 'Passa-baixa na entrada',
            lp_saida: 'Passa-baixa na saída',
            nenhum: 'Nenhum'
        },
        effects: {
            nenhum: 'Nenhum',
            reverb_central: 'Saída de reverb central',
            reverb_corte_final: 'Corte de reverb final',
            reverb_final: 'Saída de reverb final',
            // 7 variantes de Eco/Delay novas — antes só '½ corte com eco final'
            // existia; as outras 7/8 da subcategoria Eco/Delay não tinham
            // execução (nem em _effectTailOptions, nem chave aqui). Precisou
            // também de um parâmetro de "densidade" no efeito de eco em
            // effects.js pra 'atraso' soar como um slapback (poucos repiques)
            // e não como 'eco' (repiques densos) — ver playFxTail.
            saida_total_eco: '1 saída com eco final',
            saida_3_4_eco: 'Saída ¾ com eco final',
            meio_saida_eco: '½ saída com eco final',
            corte_total_eco: '1 corte com eco final',
            corte_3_4_eco: 'Corte ¾ com eco final',
            meio_corte_eco: '½ corte com eco final',
            corte_3_4_atraso: 'Corte ¾ com atraso final',
            meio_corte_atraso: '½ corte com atraso final'
        },
        loop: {
            0: 'Nenhum', 1: 'Loop de 1 batida', 2: 'Loop de 2 batidas',
            4: 'Loop de 4 batidas', 8: 'Loop de 8 batidas', 16: 'Loop de 16 batidas'
        }
    };

    // Peso do termo de "vibe" (embedding de áudio) dentro do score 'umbra'.
    // Escala pensada pra ficar no mesmo patamar dos outros termos (BPM até
    // 60, tom até 35, energia até 15) sem dominar sozinho — mas ainda decide
    // empates entre faixas com BPM/tom/energia parecidos. Ajustável nas
    // configurações (setting-vibe-weight); persiste em localStorage porque
    // é preferência de UI, não dado de faixa (não faz sentido no IndexedDB
    // junto com playlists/tracks).
    static DEFAULT_VIBE_WEIGHT = 20;

    constructor(app) {
        super();
        this.app = app;
        this.playlists = [];       // Array de playlists: { id, name, trackIds[], createdAt, color, transitions }
        this.activePlaylistId = null;
        this.nextId = 1;
        this.trackRegistry = new Map(); // trackId -> metadados da faixa (para persistência)
        this._saveTimer = null;
        this._uiBound = false;
        const rawVibeWeight = localStorage.getItem('mixmaster_vibe_weight');
        const savedVibeWeight = rawVibeWeight == null ? NaN : Number(rawVibeWeight);
        this.vibeWeight = Number.isFinite(savedVibeWeight) && savedVibeWeight >= 0
            ? savedVibeWeight
            : MixMaster.PlaylistManager.DEFAULT_VIBE_WEIGHT;
    }

    async init() {
        this._bindUI();
        try {
            await this._loadMetadataFromStorage();
        } catch (err) {
            MixMaster.Logger?.error?.('playlists', 'Erro ao ler storage de playlists', err, true)
                || console.warn('Playlists storage:', err);
        }
        this._renderSidebar();
        this._renderActivePlaylist();
        // Recarregar áudio em background sem bloquear a interface
        this._reloadAudioFromDisk().catch(err => console.warn('Reload áudio:', err));
    }

    // ============================================================
    // CRUD PLAYLISTS (Criar, Ler, Atualizar, Excluir)
    // ============================================================

    createPlaylist(name = null) {
        const id = this.nextId++;
        const playlist = {
            id,
            name: name || `Playlist ${this.playlists.length + 1}`,
            trackIds: [],
            createdAt: Date.now(),
            color: this._randomColor(),
            coverUrl: null,            // capa customizada (data URL) — ver setPlaylistCover()
            source: 'local',
            // Ordem de inserção original — usada como base pelos demais modos.
            defaultOrder: [],
            sortMode: 'custom',        // 'custom' | 'smart' | 'title' | 'artist' | 'album' | 'added_recent' | 'duration'
            smartCriteria: 'umbra',    // 'umbra' | 'bpm' | 'type'
            transitions: {},           // mixagem manual por par de faixas — ver getTransitionConfig()
            mixEnabled: false,         // só mostra o chip "🎚 Mix" entre faixas se o usuário ativar
            addedAt: {}                // trackId -> timestamp de quando entrou na playlist (ordenação "Adicionado recentemente")
        };
        this.playlists.push(playlist);
        this.activePlaylistId = id;
        this._saveToStorage();
        this._renderSidebar();
        this._renderActivePlaylist();
        this.emit('playlistCreated', playlist);
        MixMaster.Utils.showNotification(`Playlist "${playlist.name}" criada`, 'success');
        return playlist;
    }

    createMixedPlaylist(name = null) {
        const id = this.nextId++;
        const playlist = {
            id,
            name: name || `Mixada ${this.playlists.filter(p => p.source === 'mixed').length + 1}`,
            trackIds: [],
            createdAt: Date.now(),
            color: '#00d4ff',
            coverUrl: null,
            source: 'mixed',
            defaultOrder: [],
            sortMode: 'custom',
            smartCriteria: 'umbra',
            transitions: {},
            mixEnabled: false,
            addedAt: {}
        };
        this.playlists.push(playlist);
        this.activePlaylistId = id;
        this._saveToStorage();
        this._renderSidebar();
        this._renderActivePlaylist();
        this.emit('playlistCreated', playlist);
        MixMaster.Utils.showNotification(
            `Playlist mixada "${playlist.name}" criada — adicione faixas locais e do Spotify`,
            'success'
        );
        return playlist;
    }

    isEditablePlaylist(playlist) {
        return playlist && playlist.source !== 'spotify';
    }

    deletePlaylist(id) {
        const idx = this.playlists.findIndex(p => p.id === id);
        if (idx === -1) return;
        if (!confirm('Tem certeza que deseja excluir esta playlist?')) return;
        const playlist = this.playlists[idx];
        const name = playlist.name;
        const wasSpotify = playlist.source === 'spotify';
        this.playlists.splice(idx, 1);
        if (this.activePlaylistId === id) {
            this.activePlaylistId = this.playlists.length > 0 ? this.playlists[0].id : null;
        }
        this._saveToStorage();
        if (wasSpotify && this.app.spotify) {
            this.app.spotify._saveCache(this).catch(() => {});
        }
        this._renderSidebar();
        this._renderActivePlaylist();
        MixMaster.Utils.showNotification(`Playlist "${name}" removida`, 'info');
    }

    renamePlaylist(id, newName) {
        const pl = this.playlists.find(p => p.id === id);
        if (!pl || !newName.trim()) return;
        pl.name = newName.trim();
        this._saveToStorage();
        this._renderSidebar();
        this.emit('playlistRenamed', pl);
    }

    // dataUrl: string base64 (já redimensionada pelo playlist-editor.js) ou
    // null para remover a capa e voltar ao quadradinho colorido padrão.
    setPlaylistCover(id, dataUrl) {
        const pl = this.playlists.find(p => p.id === id);
        if (!pl) return;
        pl.coverUrl = dataUrl || null;
        this._saveToStorage();
        this._renderSidebar();
        this.emit('playlistCoverChanged', pl);
    }

    removePlaylistCover(id) {
        this.setPlaylistCover(id, null);
    }

    setActivePlaylist(id) {
        this.activePlaylistId = id;
        this._renderSidebar();
        this._renderActivePlaylist();
        this.emit('activePlaylistChanged', this.getActivePlaylist());
    }

    getActivePlaylist() {
        return this.playlists.find(p => p.id === this.activePlaylistId) || null;
    }

    // Soma a duração (em segundos) de todas as faixas resolvíveis da
    // playlist. Faixas do Spotify ainda não casadas com um arquivo local
    // não têm buffer de áudio carregado, mas o registro guarda a duração
    // vinda da API, então entram na soma normalmente.
    getPlaylistDuration(pl) {
        if (!pl) return 0;
        return pl.trackIds.reduce((sum, tid) => {
            const track = this._resolveTrack(tid);
            const dur = track?.duration || this.trackRegistry.get(tid)?.duration || 0;
            return sum + dur;
        }, 0);
    }

    // Formata segundos totais como "1h 24min", "45 min" etc. Retorna string
    // vazia para playlists sem faixas/duração conhecida (esconde o "· 0 min").
    formatPlaylistDuration(totalSeconds) {
        const totalMin = Math.round((totalSeconds || 0) / 60);
        if (totalMin <= 0) return '';
        const h = Math.floor(totalMin / 60);
        const m = totalMin % 60;
        if (h > 0) return m > 0 ? `${h}h ${m}min` : `${h}h`;
        return `${m} min`;
    }

    getActiveTracks() {
        const pl = this.getActivePlaylist();
        if (!pl || !this.app.library) return [];
        return pl.trackIds
            .map(tid => this._resolveTrack(tid))
            .filter(Boolean);
    }

    _resolveTrack(trackId) {
        const registry = this.trackRegistry.get(trackId);
        if (registry?.source === 'spotify') {
            if (registry.matchStatus === 'matched' && registry.localTrackId) {
                const local = this.app.library.tracks.find(t => t.id === registry.localTrackId);
                if (local) {
                    return {
                        ...local,
                        _spotifyEntry: registry,
                        _displayName: registry.fullName || registry.name,
                        _playable: true
                    };
                }
            }
            return {
                id: trackId,
                name: registry.name,
                fullName: registry.fullName || registry.name,
                artists: registry.artists,
                bpm: registry.bpm || 0,
                key: registry.key || '--',
                duration: registry.duration || 0,
                energy: registry.energy ?? 0.5,
                imageUrl: registry.imageUrl,
                matchStatus: registry.matchStatus || 'missing',
                _spotifyEntry: registry,
                _displayName: registry.fullName || registry.name,
                _playable: false
            };
        }
        const local = this.app.library.tracks.find(t => t.id === trackId);
        if (local) return { ...local, _playable: true, _displayName: local.name };
        if (registry) return { ...registry, _playable: !!registry.filePath, _displayName: registry.name };
        return null;
    }

    isSpotifyPlaylist(playlistId) {
        const pl = this.playlists.find(p => p.id === playlistId);
        return pl?.source === 'spotify';
    }

    // --------------------------------------------------------
    // Metadados usados pelos novos modos de ordenação (Título / Artista /
    // Álbum). Faixas locais puras não têm artista/álbum próprios — nesse
    // caso tentamos extrair do nome do arquivo ("Artista - Título.mp3"),
    // mesmo parser usado pelo casamento com Spotify.
    // --------------------------------------------------------
    _sortMetaFor(trackId) {
        const track = this._resolveTrack(trackId);
        if (!track) return { title: '', artist: '', album: '' };

        const rawTitle = track._displayName || track.name || track.fullName || '';
        let artist = (track.artists && track.artists[0])
            || (track.spotifyMeta?.artists && track.spotifyMeta.artists[0])
            || '';
        let album = track.album || track.spotifyMeta?.album || '';
        let title = rawTitle;

        if (!artist && MixMaster.SpotifyMatcher) {
            const parsed = MixMaster.SpotifyMatcher.parseLocalFilename(track.fullName || track.name || '');
            if (parsed.artist) artist = parsed.artist;
            if (!title && parsed.title) title = parsed.title;
        }

        return { title: title.toLowerCase(), artist: artist.toLowerCase(), album: album.toLowerCase() };
    }

    getSpotifyMatchStats(playlist) {
        if (!playlist || playlist.source !== 'spotify') return null;
        let matched = 0;
        for (const tid of playlist.trackIds) {
            const entry = this.trackRegistry.get(tid);
            if (entry?.matchStatus === 'matched') matched++;
        }
        const total = playlist.trackIds.length;
        return { matched, total, percent: total ? Math.round((matched / total) * 100) : 0 };
    }

    // ============================================================
    // GESTÃO DE FAIXAS DENTRO DAS PLAYLISTS
    // ============================================================

    addTrackToPlaylist(playlistId, track) {
        const pl = this.playlists.find(p => p.id === playlistId);
        if (!pl || pl.source === 'spotify') {
            if (pl?.source === 'spotify') {
                MixMaster.Utils.showNotification('Playlists Spotify são atualizadas via Sincronizar', 'info');
            }
            return false;
        }
        const trackId = track.id;
        if (pl.trackIds.includes(trackId)) {
            return false;
        }
        const isDuplicate = pl.trackIds.some(tid => {
            const entry = this.trackRegistry.get(tid);
            if (!entry) return false;
            return (track.filePath && entry.filePath && track.filePath === entry.filePath)
                || (track.fullName && entry.fullName && track.fullName === entry.fullName);
        });
        if (isDuplicate) {
            return false;
        }
        pl.trackIds.push(trackId);
        if (!pl.defaultOrder) pl.defaultOrder = [...pl.trackIds];
        else if (!pl.defaultOrder.includes(trackId)) pl.defaultOrder.push(trackId);
        if (!pl.addedAt) pl.addedAt = {};
        pl.addedAt[trackId] = Date.now();
        this._registerTrack(track);
        this._saveToStorage();
        if (playlistId === this.activePlaylistId) this._renderActivePlaylist();
        this.emit('trackAdded', { playlistId, track });
        return true;
    }

    addTracksToActivePlaylist(tracks) {
        const pl = this.getActivePlaylist();
        if (!pl) {
            const newPl = this.createPlaylist();
            tracks.forEach(t => this.addTrackToPlaylist(newPl.id, t));
            return;
        }
        tracks.forEach(t => this.addTrackToPlaylist(pl.id, t));
        this._renderActivePlaylist();
    }

    removeTrackFromPlaylist(playlistId, trackId) {
        const pl = this.playlists.find(p => p.id === playlistId);
        if (!pl) return;
        if (pl.source === 'spotify') {
            MixMaster.Utils.showNotification('Playlists Spotify são atualizadas via Sincronizar', 'info');
            return;
        }
        pl.trackIds = pl.trackIds.filter(id => id !== trackId);
        if (pl.defaultOrder) pl.defaultOrder = pl.defaultOrder.filter(id => id !== trackId);
        if (pl.addedAt) delete pl.addedAt[trackId];
        if (pl.transitions) {
            Object.keys(pl.transitions).forEach(key => {
                const [fromId, toId] = key.split('::').map(Number);
                if (fromId === trackId || toId === trackId) delete pl.transitions[key];
            });
        }
        this._saveToStorage();
        if (playlistId === this.activePlaylistId) this._renderActivePlaylist();
    }

    // ============================================================
    // ORDENAÇÃO INTELIGENTE (Algoritmo do Vizinho Mais Próximo)
    // ============================================================

    _getSortMeta(trackId) {
        const track = this._resolveTrack(trackId);
        if (!track) {
            return {
                id: trackId, bpm: 0, key: null, energy: 0.5,
                introEnergy: 0.5, outroEnergy: 0.5, introBpm: 0, outroBpm: 0,
                embedding: null, name: ''
            };
        }
        const key = track.key && track.key !== '--' ? track.key : null;
        return {
            id: trackId,
            bpm: track.bpm || 0,
            key,
            energy: track.energy ?? 0.5,
            // Início/fim específicos da faixa — o que realmente soa na
            // transição, em vez da média da faixa inteira.
            introEnergy: track.introEnergy ?? track.energy ?? 0.5,
            outroEnergy: track.outroEnergy ?? track.energy ?? 0.5,
            introBpm: track.introBpm || track.bpm || 0,
            outroBpm: track.outroBpm || track.bpm || 0,
            // Vetor de "vibe" (embedding de áudio, ex: YAMNet). Pode ser
            // null — faixas ainda sem embedding calculado simplesmente não
            // contribuem esse termo no score (ver _scoreTrackCompatibility).
            embedding: track.embedding || null,
            name: track.name || track.fullName || ''
        };
    }

    // criteria:
    //  - 'umbra' (padrão): o método original — casa o FINAL (outro) da faixa
    //    atual com o COMEÇO (intro) da candidata, por BPM + tom + energia.
    //  - 'bpm': só andamento, ignora tom/energia.
    //  - 'type': agrupa por gênero (mesmo tipo pontua alto), BPM só como
    //    critério de desempate dentro/entre os grupos.
    // Fator de confiança (0-1) pra aplicar ao bônus de harmonia. keyConfidence
    // null (Spotify — dado real) ou faixa sem esse campo (import antigo)
    // valem confiança máxima; abaixo de 0.5 de correlação começa a atenuar
    // linearmente até 0 — evita que uma detecção local duvidosa (chromagram
    // com pouco conteúdo tonal claro) pese no score tanto quanto uma
    // detecção confiável ou um dado real. Usa o MENOR dos dois lados do
    // par: uma detecção ruim de qualquer um dos dois já compromete o bônus.
    _keyMatchTrust(current, candidate) {
        const trustOf = (conf) => (conf == null) ? 1 : MixMaster.Utils.clamp(conf / 0.5, 0, 1);
        return Math.min(trustOf(current.keyConfidence), trustOf(candidate.keyConfidence));
    }

    _scoreTrackCompatibility(current, candidate, criteria = 'umbra') {
        // Compara o FIM da faixa atual (outro) com o INÍCIO da candidata
        // (intro) — antes comparava a média de BPM da faixa inteira, que não
        // reflete o que realmente toca no momento da troca.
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

            // Tiebreaker contínuo: os degraus acima só pontuam dentro de 10% de
            // diferença — fora disso, TODA faixa "longe" empatava em 0. Numa
            // playlist com BPMs bem variados isso fazia o guloso do vizinho mais
            // próximo nunca ter motivo pra preferir uma faixa a outra, e ele
            // acabava preservando a ordem de inserção original — a "ordenação
            // inteligente" rodava, mostrava sucesso, mas não reordenava nada de
            // verdade. O teto (9) fica abaixo do menor degrau (10) de propósito,
            // pra nunca inverter a prioridade dos degraus — só desempata dentro
            // de cada faixa "longe".
            const bpmRelDiff = Math.min(1, bpmDiff / curBpm);
            bpmScore += 9 * (1 - bpmRelDiff);
        }

        if (criteria === 'bpm') return bpmScore;

        if (criteria === 'type') {
            // "Tipo" = tipo/código de tom em notação Camelot (ex: 8A, 4B) —
            // não é gênero musical. Mesmo tom pontua alto, tom harmonicamente
            // compatível (roda Camelot) pontua bem, BPM só como desempate.
            let score = 0;
            if (current.key && candidate.key) {
                const trust = this._keyMatchTrust(current, candidate);
                if (current.key === candidate.key) score += 60 * trust;
                else if (MixMaster.Utils.areKeysCompatible(current.key, candidate.key)) score += 45 * trust;
            }
            score += bpmScore * 0.5;
            return score;
        }

        // 'umbra' — BPM + tom + energia no ponto de corte (comportamento original)
        let score = bpmScore;
        if (current.key && candidate.key) {
            const trust = this._keyMatchTrust(current, candidate);
            if (current.key === candidate.key) score += 35 * trust;
            else if (MixMaster.Utils.areKeysCompatible(current.key, candidate.key)) score += 30 * trust;
        }

        // Mesma lógica pra energia: fim da atual vs. começo da próxima.
        const curEnergy = current.outroEnergy ?? current.energy;
        const candEnergy = candidate.introEnergy ?? candidate.energy;
        if (curEnergy != null && candEnergy != null) {
            const energyDiff = Math.abs(curEnergy - candEnergy);
            if (energyDiff < 0.15) score += 15;
            else if (energyDiff < 0.3) score += 8;
            // Mesmo raciocínio do tiebreaker de BPM acima: sem isto, qualquer
            // par com energyDiff >= 0.3 empatava em 0 neste termo. Teto (7)
            // abaixo do menor degrau (8), só desempata sem inverter prioridade.
            score += 7 * (1 - Math.min(1, energyDiff));
        }

        // Vibe (embedding de áudio, ex: YAMNet) — timbre/gênero que vai
        // além de BPM/tom/energia. É um TERMO ADICIONAL: soma-se ao score
        // que já existe, ponderado por this.vibeWeight (configurável nas
        // configurações). Faixas ainda sem embedding (import antigo, ou
        // cálculo em background que não terminou) fazem cosineSimilarity
        // devolver null — o score cai de volta pro comportamento de hoje,
        // sem quebrar nada.
        const vibeSim = MixMaster.Utils.cosineSimilarity(current.embedding, candidate.embedding);
        if (vibeSim !== null) {
            // Clampa negativos a 0 — "nada parecido" não deveria PENALIZAR
            // além do que BPM/tom/energia já penalizam por conta própria.
            score += Math.max(0, vibeSim) * this.vibeWeight;
        }

        return score;
    }

    _nearestNeighborOrder(trackIds, criteria) {
        const metaMap = new Map(trackIds.map(id => [id, this._getSortMeta(id)]));
        const sorted = [trackIds[0]];
        const remaining = new Set(trackIds.slice(1));

        while (remaining.size > 0) {
            const current = metaMap.get(sorted[sorted.length - 1]);
            let bestId = null;
            let bestScore = -1;

            for (const id of remaining) {
                const score = this._scoreTrackCompatibility(current, metaMap.get(id), criteria);
                if (score > bestScore) {
                    bestScore = score;
                    bestId = id;
                }
            }

            sorted.push(bestId);
            remaining.delete(bestId);
        }

        return this._twoOptImprove(sorted, metaMap, criteria);
    }

    // --------------------------------------------------------
    // Refinamento 2-opt sobre o resultado do guloso.
    //
    // O guloso decide olhando só o próximo passo — isso pode empurrar duas
    // faixas incompatíveis pro final do caminho, mesmo quando trocar a ordem
    // de dois trechos já escolhidos resolveria. O 2-opt varre pares de
    // "arestas" (i,i+1) e (j,j+1) do caminho inteiro e testa inverter o
    // trecho entre elas: se a soma das duas novas arestas — (i,j) e
    // (i+1,j+1) — for maior que a soma das duas antigas, a troca vale a
    // pena e é aplicada. Repete em passadas até não achar mais melhoria (ou
    // até o teto de passadas, pra playlists muito grandes não travarem a UI
    // — o custo é O(n²) por passada).
    // --------------------------------------------------------
    _twoOptImprove(order, metaMap, criteria) {
        const n = order.length;
        if (n < 4) return order; // não há "meio" de caminho pra reorganizar

        const maxPasses = n > 150 ? 6 : 25; // limita o custo em playlists enormes
        const scoreEdge = (a, b) => this._scoreTrackCompatibility(metaMap.get(a), metaMap.get(b), criteria);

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
                        // Inverte o trecho (i+1..j) no lugar, sem alocar array novo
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

    smartSortPlaylist(playlistId = null, criteria = null) {
        const pl = playlistId
            ? this.playlists.find(p => p.id === playlistId)
            : this.getActivePlaylist();

        if (!pl) {
            MixMaster.Utils.showNotification('Selecione uma playlist primeiro', 'warning');
            return false;
        }

        if (pl.trackIds.length < 2) {
            MixMaster.Utils.showNotification('Precisa de pelo menos 2 faixas para ordenar', 'warning');
            return false;
        }

        const finalCriteria = criteria || pl.smartCriteria || 'umbra';
        const previousOrder = pl.trackIds;
        pl.trackIds = this._nearestNeighborOrder(pl.trackIds, finalCriteria);
        pl.smartCriteria = finalCriteria;
        pl.sortMode = 'smart';
        pl.smartSortedAt = Date.now();
        this._saveToStorage();

        if (pl.id === this.activePlaylistId) {
            this._renderActivePlaylist();
        }
        this._renderSidebar();

        this.emit('playlistSmartSorted', pl);
        const messages = {
            umbra: `"${pl.name}" organizada — transições suaves por BPM, tom e energia`,
            bpm: `"${pl.name}" organizada por proximidade de BPM`,
            type: `"${pl.name}" organizada por tonalidade (Camelot)`
        };
        // Ordem idêntica à anterior costuma significar "já estava ótima" —
        // mas também pode significar "sem BPM/tom/energia suficientes pra
        // decidir nada". Como o tiebreaker contínuo acima já elimina o caso
        // de empate puro, isto agora só dispara quando o resultado é
        // legitimamente o melhor caminho encontrado, então avisamos sem
        // soar como se nada tivesse rodado.
        const unchanged = previousOrder.length === pl.trackIds.length &&
            previousOrder.every((id, i) => id === pl.trackIds[i]);
        if (unchanged && pl.trackIds.length > 2) {
            MixMaster.Utils.showNotification(`"${pl.name}" já estava na melhor ordem para esse critério`, 'info');
        } else {
            MixMaster.Utils.showNotification(messages[finalCriteria] || messages.umbra, 'success');
        }
        return true;
    }

    // Shuffle "seguro": embaralha, mas evita deixar lado a lado duas faixas
    // com salto de BPM muito grande — corrige isso trocando com um vizinho
    // próximo em vez de aceitar qualquer par aleatório.
    mixedSortPlaylist(playlistId = null) {
        const pl = playlistId
            ? this.playlists.find(p => p.id === playlistId)
            : this.getActivePlaylist();

        if (!pl) {
            MixMaster.Utils.showNotification('Selecione uma playlist primeiro', 'warning');
            return false;
        }
        if (pl.trackIds.length < 2) {
            MixMaster.Utils.showNotification('Precisa de pelo menos 2 faixas para ordenar', 'warning');
            return false;
        }

        const ids = [...pl.trackIds];
        for (let i = ids.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [ids[i], ids[j]] = [ids[j], ids[i]];
        }

        const metaMap = new Map(ids.map(id => [id, this._getSortMeta(id)]));
        const bpmOf = (id) => metaMap.get(id)?.bpm || 0;
        const WINDOW = 3;
        for (let i = 0; i < ids.length - 1; i++) {
            const curBpm = bpmOf(ids[i]);
            const nextBpm = bpmOf(ids[i + 1]);
            if (!curBpm || !nextBpm) continue;
            const jumpRatio = Math.abs(nextBpm - curBpm) / curBpm;
            if (jumpRatio <= 0.35) continue; // salto aceitável

            // procura, dentro de uma janela à frente, alguém mais próximo em BPM
            let bestJ = -1, bestDiff = jumpRatio;
            for (let j = i + 2; j < Math.min(ids.length, i + 2 + WINDOW); j++) {
                const candBpm = bpmOf(ids[j]);
                if (!candBpm) continue;
                const diff = Math.abs(candBpm - curBpm) / curBpm;
                if (diff < bestDiff) { bestDiff = diff; bestJ = j; }
            }
            if (bestJ > -1) [ids[i + 1], ids[bestJ]] = [ids[bestJ], ids[i + 1]];
        }

        pl.trackIds = ids;
        pl.sortMode = 'mixed';
        this._saveToStorage();

        if (pl.id === this.activePlaylistId) this._renderActivePlaylist();
        this._renderSidebar();

        this.emit('playlistMixedSorted', pl);
        MixMaster.Utils.showNotification(`"${pl.name}" embaralhada (evitando saltos bruscos de BPM)`, 'success');
        return true;
    }

    // Aplica um dos modos de ordenação: 'custom' | 'smart' | 'title' | 'artist'
    // | 'album' | 'added_recent' | 'duration'. `dir` ('asc'|'desc') só se
    // aplica aos modos de campo abaixo — 'custom' (arrasto manual) e 'smart'
    // (cadeia de compatibilidade, não um valor escalar) ignoram. Quando
    // omitido, mantém a direção já salva na playlist (troca só de MODO pelo
    // dropdown não deveria resetar a direção que o usuário já tinha escolhido).
    setSortMode(playlistId, mode, criteria = null, dir = null) {
        const pl = this.playlists.find(p => p.id === playlistId);
        if (!pl) return false;

        if (mode === 'smart') return this.smartSortPlaylist(playlistId, criteria);

        if (mode === 'custom') {
            // 'custom' só marca o modo; a ordem em si é definida pelo arrasto manual
            pl.sortMode = 'custom';
            this._saveToStorage();
            this._renderSidebar();
            return true;
        }

        const collator = new Intl.Collator('pt-BR', { sensitivity: 'base' });
        const comparators = {
            title: (a, b) => collator.compare(this._sortMetaFor(a).title, this._sortMetaFor(b).title),
            artist: (a, b) => collator.compare(this._sortMetaFor(a).artist, this._sortMetaFor(b).artist),
            album: (a, b) => collator.compare(this._sortMetaFor(a).album, this._sortMetaFor(b).album),
            duration: (a, b) => (this._resolveTrack(a)?.duration || 0) - (this._resolveTrack(b)?.duration || 0),
            // Mais recente primeiro — esta é a direção "asc" (padrão) de
            // propósito, pra não mudar o comportamento de quem já tinha essa
            // playlist salva sem um sortDir definido.
            added_recent: (a, b) => (pl.addedAt?.[b] ?? 0) - (pl.addedAt?.[a] ?? 0)
        };

        const cmp = comparators[mode];
        if (!cmp) return false;

        const sortDir = dir || pl.sortDir || 'asc';
        const dirMul = sortDir === 'desc' ? -1 : 1;
        pl.trackIds = [...pl.trackIds].sort((a, b) => dirMul * cmp(a, b));
        pl.sortMode = mode;
        pl.sortDir = sortDir;
        this._saveToStorage();
        if (pl.id === this.activePlaylistId) this._renderActivePlaylist();
        this._renderSidebar();

        const labels = {
            title: 'título', artist: 'artista', album: 'álbum',
            duration: 'duração', added_recent: 'adição recente'
        };
        const dirLabel = sortDir === 'desc' ? 'decrescente' : 'crescente';
        MixMaster.Utils.showNotification(`"${pl.name}" ordenada por ${labels[mode] || mode} (${dirLabel})`, 'success');
        return true;
    }

    // ============================================================
    // MIXAGEM MANUAL — transição configurável entre cada par de faixas
    // consecutivas da playlist (equivalente ao "Mix" do Spotify).
    // ============================================================
    _transitionKey(fromId, toId) {
        return `${fromId}::${toId}`;
    }

    // Retorna a config salva do par, ou um clone do preset "Automático" se
    // ainda não houver nada configurado (mesmo comportamento do Spotify —
    // toda transição começa com o preset padrão até o usuário mexer).
    getTransitionConfig(playlistId, fromId, toId) {
        const pl = this.playlists.find(p => p.id === playlistId);
        const saved = pl?.transitions?.[this._transitionKey(fromId, toId)];
        if (saved) return saved;

        const base = MixMaster.PlaylistManager.TRANSITION_PRESETS.automatico;
        return { preset: 'automatico', durationBars: 2, beatMatch: true, loop: 0, ...base };
    }

    // Verifica se a combinação atual de parâmetros bate com algum preset
    // conhecido — se não bater com nenhum, o preset ativo vira "personalizado".
    _matchPresetName(config) {
        for (const [name, preset] of Object.entries(MixMaster.PlaylistManager.TRANSITION_PRESETS)) {
            if (name === 'personalizado') continue;
            // Loop agora entra na comparação — antes era ignorado aqui, então
            // dois presets que diferissem só pelo loop (ou uma edição manual
            // que só mudasse o loop) eram indistinguíveis por esta função.
            // Não muda a detecção de nenhum preset já existente (todos usam
            // loop: 0 hoje), só evita a mesma ambiguidade se algum preset
            // futuro vier a diferenciar-se só pelo loop.
            if (preset.volume === config.volume && preset.eq === config.eq
                && preset.filter === config.filter && preset.effects === config.effects
                && (preset.loop || 0) === (config.loop || 0)) {
                return name;
            }
        }
        return 'personalizado';
    }

    setTransitionPreset(playlistId, fromId, toId, presetName) {
        const pl = this.playlists.find(p => p.id === playlistId);
        const preset = MixMaster.PlaylistManager.TRANSITION_PRESETS[presetName];
        if (!pl || !preset) return null;

        const current = this.getTransitionConfig(playlistId, fromId, toId);
        const config = {
            preset: presetName,
            durationBars: presetName === 'sem_transicao' ? 0 : (current.durationBars || 2),
            beatMatch: presetName === 'sem_transicao' ? false : current.beatMatch,
            loop: current.loop || 0,
            volume: preset.volume, eq: preset.eq, filter: preset.filter, effects: preset.effects
        };

        if (!pl.transitions) pl.transitions = {};
        pl.transitions[this._transitionKey(fromId, toId)] = config;
        this._saveToStorage();
        this._invalidateCurrentTransition(playlistId, fromId, toId);
        return config;
    }

    // Atualiza um único parâmetro (chamado pelos <select> do editor). Recalcula
    // o preset ativo automaticamente — editar qualquer valor manualmente vira
    // "Personalizado", a menos que a nova combinação coincida com outro preset.
    updateTransitionParam(playlistId, fromId, toId, field, value) {
        const pl = this.playlists.find(p => p.id === playlistId);
        if (!pl) return null;

        const config = { ...this.getTransitionConfig(playlistId, fromId, toId) };
        config[field] = field === 'durationBars' ? Math.max(0, parseInt(value, 10) || 0)
            : field === 'beatMatch' ? !!value
            : field === 'loop' ? parseInt(value, 10) || 0
            : value;

        if (['volume', 'eq', 'filter', 'effects', 'loop'].includes(field)) {
            config.preset = this._matchPresetName(config);
        }

        if (!pl.transitions) pl.transitions = {};
        pl.transitions[this._transitionKey(fromId, toId)] = config;
        this._saveToStorage();
        this._invalidateCurrentTransition(playlistId, fromId, toId);
        return config;
    }

    _invalidateCurrentTransition(playlistId, fromId, toId) {
        const automix = this.app.automix;
        if (playlistId === this.activePlaylistId && automix?.queue[automix.queueIndex]?.id === fromId &&
            automix.queue[automix._getNextQueueIndex()]?.id === toId) automix.invalidatePlan();
    }

    // Converte compassos -> segundos, igual à fórmula do Spotify:
    // duração = compassos × tempos_por_compasso × (60 / bpm)
    transitionBarsToSeconds(bars, bpm, beatsPerBar = 4) {
        const safeBpm = bpm > 0 ? bpm : 120;
        return Math.max(0, bars) * beatsPerBar * (60 / safeBpm);
    }
    reorderTrack(playlistId, fromIndex, toIndex) {
        const pl = this.playlists.find(p => p.id === playlistId);
        if (!pl || pl.source === 'spotify') return;
        const [item] = pl.trackIds.splice(fromIndex, 1);
        pl.trackIds.splice(toIndex, 0, item);
        // Reordenar manualmente sempre transforma a playlist em "Personalizada"
        pl.sortMode = 'custom';
        this._saveToStorage();
        this._renderActivePlaylist();
        this._renderSidebar();
    }

    async importFilesToActivePlaylist(files) {
        const library = this.app.library;
        const added = [];
        for (const file of files) {
            // Sem isto, arquivo importado por aqui também nascia sem
            // filePath — ver comentário em library.js#_attachElectronPath.
            const track = await library.addTrack(library._attachElectronPath(file));
            if (track) {
                const plId = this.activePlaylistId || this.createPlaylist().id;
                if (this.addTrackToPlaylist(plId, track)) {
                    added.push(track);
                }
            }
        }
        return added;
    }

    async importFromPaths(filePaths) {
        const library = this.app.library;
        const added = [];
        for (const filePath of filePaths) {
            try {
                const result = await window.electronAPI.readAudioFile(filePath);
                if (!result.ok) continue;
                const blob = new Blob([new Uint8Array(result.data)]);
                const file = new File([blob], result.name, { type: 'audio/mpeg' });
                file._electronPath = result.path;
                const track = await library.addTrack(file);
                if (track) {
                    track.filePath = result.path;
                    this._ensureLocalActivePlaylist('Minha Playlist');
                    if (this.addTrackToPlaylist(this.activePlaylistId, track)) {
                        added.push(track);
                    }
                }
            } catch (err) {
                console.error('Erro ao importar:', filePath, err);
            }
        }
        if (added.length > 0) {
            MixMaster.Utils.showNotification(`${added.length} música(s) adicionada(s) à playlist`, 'success');
            this._renderActivePlaylist();
        } else if (filePaths.length > 0) {
            MixMaster.Utils.showNotification('Nenhuma faixa nova adicionada (já existem na playlist ou biblioteca)', 'warning');
        }
        return added;
    }

    async _handleAddFilesToPlaylist() {
        try {
            if (window.electronAPI?.isDesktop) {
                const paths = await window.electronAPI.openAudioFiles();
                if (!paths?.length) return;
                this._ensureLocalActivePlaylist();
                await this.importFromPaths(paths);
                return;
            }
            this._ensureLocalActivePlaylist();
            document.getElementById('playlist-file-input')?.click();
        } catch (err) {
            console.error('Adicionar à playlist:', err);
            MixMaster.Utils.showNotification('Erro ao adicionar músicas à playlist', 'error');
        }
    }

    async _handleImportFolder() {
        try {
            if (!window.electronAPI?.isDesktop) {
                MixMaster.Utils.showNotification('Importar pasta disponível apenas no app desktop', 'warning');
                return;
            }
            const folder = await window.electronAPI.openFolder();
            if (!folder) return;
            const result = await window.electronAPI.readFolderAudio(folder);
            if (result.ok && result.files.length > 0) {
                this._ensureLocalActivePlaylist(folder.split(/[/\\]/).pop());
                await this.importFromPaths(result.files);
            } else {
                MixMaster.Utils.showNotification('Nenhum arquivo de áudio encontrado na pasta', 'warning');
            }
        } catch (err) {
            console.error('Importar pasta:', err);
            MixMaster.Utils.showNotification('Erro ao importar pasta', 'error');
        }
    }

    _ensureLocalActivePlaylist(name = 'Minha Playlist') {
        const pl = this.getActivePlaylist();
        if (!pl || pl.source === 'spotify') {
            if (pl?.source === 'spotify') {
                MixMaster.Utils.showNotification('Playlist Spotify é só leitura — usando nova playlist local', 'info');
            }
            this.createPlaylist(name);
        }
    }

    // ============================================================
    // CONEXÃO COM A INTERFACE (UI)
    // ============================================================

    async _handleNewPlaylistClick(mixed) {
        const defaultName = mixed
            ? `Mixada ${this.playlists.filter(p => p.source === 'mixed').length + 1}`
            : `Playlist ${this.playlists.length + 1}`;
        const title = mixed ? 'Nova playlist mixada' : 'Nova playlist';

        try {
            const name = await this._promptPlaylistName(title, defaultName);
            if (name === null) return;
            if (mixed) this.createMixedPlaylist(name);
            else this.createPlaylist(name);
        } catch (err) {
            console.warn('Modal playlist:', err);
            if (mixed) this.createMixedPlaylist(defaultName);
            else this.createPlaylist(defaultName);
        }
    }

    _promptPlaylistName(title, defaultName) {
        return new Promise((resolve) => {
            const modal = document.getElementById('playlist-name-modal');
            const input = document.getElementById('playlist-name-input');
            const titleEl = document.getElementById('playlist-name-modal-title');
            const btnOk = document.getElementById('playlist-name-confirm');
            const btnCancel = document.getElementById('playlist-name-cancel');
            const btnClose = document.getElementById('playlist-name-modal-close');
            const panel = modal?.querySelector('.modal-panel');

            if (!modal || !input) {
                resolve(defaultName);
                return;
            }

            if (modal.parentElement !== document.body) {
                document.body.appendChild(modal);
            }

            if (titleEl) titleEl.textContent = title;
            input.value = defaultName;
            modal.classList.remove('hidden');
            modal.setAttribute('aria-hidden', 'false');

            requestAnimationFrame(() => {
                input.focus();
                input.select();
            });

            const cleanup = () => {
                modal.classList.add('hidden');
                modal.setAttribute('aria-hidden', 'true');
                if (btnOk) btnOk.onclick = null;
                if (btnCancel) btnCancel.onclick = null;
                if (btnClose) btnClose.onclick = null;
                modal.onclick = null;
                input.onkeydown = null;
            };

            const confirm = () => {
                const val = input.value.trim();
                cleanup();
                resolve(val || defaultName);
            };
            const cancel = () => {
                cleanup();
                resolve(null);
            };

            if (btnOk) btnOk.onclick = confirm;
            if (btnCancel) btnCancel.onclick = cancel;
            if (btnClose) btnClose.onclick = cancel;

            modal.onclick = (e) => {
                if (e.target === modal) cancel();
            };
            if (panel) {
                panel.onclick = (e) => e.stopPropagation();
            }

            input.onkeydown = (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    confirm();
                }
                if (e.key === 'Escape') cancel();
            };
        });
    }

    _bindUI() {
        if (this._uiBound) return;
        this._uiBound = true;
        const btnNew = document.getElementById('btn-new-playlist');
        const btnAddToPl = document.getElementById('btn-add-to-playlist');
        const btnImportFolder = document.getElementById('btn-import-folder');

        if (btnNew) {
            btnNew.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                try {
                    this._handleNewPlaylistClick(false);
                } catch (err) {
                    // Antes essa falha ficava totalmente silenciosa — o clique
                    // simplesmente não fazia nada e não sobrava nenhuma pista.
                    console.error('Nova playlist:', err);
                    MixMaster.Utils.showNotification('Erro ao criar playlist: ' + err.message, 'error');
                }
            });
        }

        if (btnAddToPl) {
            btnAddToPl.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                this._handleAddFilesToPlaylist();
            });
        }

        const playlistFileInput = document.getElementById('playlist-file-input');
        if (playlistFileInput) {
            playlistFileInput.addEventListener('change', async (e) => {
                const files = Array.from(e.target.files || []);
                if (!files.length) return;
                this._ensureLocalActivePlaylist('Minha Playlist');
                await this.importFilesToActivePlaylist(files);
                playlistFileInput.value = '';
            });
        }

        if (btnImportFolder) {
            if (!window.electronAPI?.isDesktop) {
                btnImportFolder.style.display = 'none';
            } else {
                btnImportFolder.addEventListener('click', (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    this._handleImportFolder();
                });
            }
        }

        // Integração com menus nativos no Electron
        if (window.electronAPI?.isDesktop) {
            window.electronAPI.onMenuNewPlaylist(() => this.createPlaylist());
            window.electronAPI.onMenuAddFiles(async () => {
                const paths = await window.electronAPI.openAudioFiles();
                if (paths.length > 0) {
                    if (!this.activePlaylistId) this.createPlaylist('Minha Playlist');
                    await this.importFromPaths(paths);
                }
            });
        }

        const sortModeSelect = document.getElementById('playlist-sort-mode');
        const sortCriteriaSelect = document.getElementById('playlist-sort-criteria');

        if (sortModeSelect) {
            sortModeSelect.addEventListener('change', () => {
                const pl = this.getActivePlaylist();
                if (!pl) return;
                this.setSortMode(pl.id, sortModeSelect.value, sortCriteriaSelect?.value);
            });
        }
        if (sortCriteriaSelect) {
            sortCriteriaSelect.addEventListener('change', () => {
                const pl = this.getActivePlaylist();
                if (!pl) return;
                // Só reordena na hora se já estiver em modo Inteligente
                if (sortModeSelect?.value === 'smart') {
                    this.smartSortPlaylist(pl.id, sortCriteriaSelect.value);
                } else {
                    pl.smartCriteria = sortCriteriaSelect.value;
                    this._saveToStorage();
                }
            });
        }

        const btnSortDir = document.getElementById('btn-playlist-sort-dir');
        if (btnSortDir) {
            btnSortDir.addEventListener('click', () => {
                const pl = this.getActivePlaylist();
                if (!pl || btnSortDir.disabled) return;
                const nextDir = (pl.sortDir === 'desc') ? 'asc' : 'desc';
                this.setSortMode(pl.id, pl.sortMode || 'title', pl.smartCriteria, nextDir);
            });
        }
    }

    _renderSidebar() {
        const sidebar = document.getElementById('playlist-sidebar-list');
        if (!sidebar) return;

        if (this.playlists.length === 0) {
            sidebar.innerHTML = `
                <div class="playlist-empty-hint">
                    ${MixMaster.Utils.iconHtml('music', 'icon icon-lg')}
                    <p>Nenhuma playlist ainda</p>
                    <p class="hint-small">Use + para criar</p>
                </div>`;
            return;
        }

        sidebar.innerHTML = this.playlists.map(pl => {
            const trackCount = pl.trackIds.length;
            const durationLabel = this.formatPlaylistDuration(this.getPlaylistDuration(pl));
            const isActive = pl.id === this.activePlaylistId;
            const isSpotify = pl.source === 'spotify';
            const isMixed = pl.source === 'mixed';
            const matchStats = isSpotify ? this.getSpotifyMatchStats(pl) : null;
            const spotifyBadge = isSpotify
                ? `<span class="playlist-spotify-badge" title="Spotify">${matchStats ? `${matchStats.percent}% local` : 'Spotify'}</span>`
                : '';
            const mixedBadge = isMixed
                ? '<span class="playlist-mixed-badge" title="Playlist mixada">Mixada</span>'
                : '';
            const displayName = pl.spotifyId === '__liked_songs__'
                ? `${MixMaster.Utils.iconHtml('heart', 'icon icon-xs liked-icon')} ${this._escape(pl.name)}`
                : this._escape(pl.name);
            const coverHtml = pl.coverUrl
                ? `<img class="playlist-item-color playlist-item-cover" src="${this._escape(pl.coverUrl).replace(/"/g, '&quot;')}" alt="">`
                : `<div class="playlist-item-color" style="background:${pl.color}"></div>`;
            return `
                <div class="playlist-sidebar-item ${isActive ? 'active' : ''} ${isSpotify ? 'spotify-playlist' : ''} ${isMixed ? 'mixed-playlist' : ''}" data-playlist-id="${pl.id}" data-spotify-id="${pl.spotifyId || ''}">
                    ${coverHtml}
                    <div class="playlist-item-info">
                        <span class="playlist-item-name" title="Clique duas vezes para renomear">${displayName}${spotifyBadge}${mixedBadge}</span>
                        <span class="playlist-item-count">${trackCount} faixa${trackCount !== 1 ? 's' : ''}${durationLabel ? ` · ${durationLabel}` : ''}${matchStats ? ` · ${matchStats.matched} tocáveis` : ''}</span>
                    </div>
                    ${isSpotify ? `<button class="btn-playlist-sync btn-icon-only" data-spotify-id="${pl.spotifyId || ''}" title="Sincronizar esta playlist">${MixMaster.Utils.iconHtml('refresh')}</button>` : ''}
                    <button class="btn-playlist-delete btn-icon-only" data-playlist-id="${pl.id}" title="Excluir playlist">${MixMaster.Utils.iconHtml('trash')}</button>
                </div>`;
        }).join('');

        sidebar.querySelectorAll('.playlist-sidebar-item').forEach(el => {
            // Clique simples para ativar
            el.addEventListener('click', (e) => {
                if (e.target.closest('.btn-playlist-delete')) return;
                this.setActivePlaylist(parseInt(el.dataset.playlistId));
            });

            // Duplo clique para RENOMEAR a playlist
            el.addEventListener('dblclick', (e) => {
                if (e.target.closest('.btn-playlist-delete') || e.target.closest('.btn-playlist-sync')) return;
                const id = parseInt(el.dataset.playlistId);
                const playlist = this.playlists.find(p => p.id === id);
                if (playlist?.source === 'spotify') return;
                if (playlist) {
                    const novoNome = prompt('Digite o novo nome para a playlist:', playlist.name);
                    if (novoNome && novoNome.trim() !== '') {
                        this.renamePlaylist(id, novoNome);
                    }
                }
            });
        });

        sidebar.querySelectorAll('.btn-playlist-sync').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const spotifyId = btn.dataset.spotifyId;
                if (spotifyId) {
                    this.app.spotify?.syncPlaylistBySpotifyId(spotifyId);
                }
            });
        });

        sidebar.querySelectorAll('.btn-playlist-delete').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                this.deletePlaylist(parseInt(btn.dataset.playlistId));
            });
        });
    }

    _renderTransitionChipRow(playlistId, fromId, toId) {
        const config = this.getTransitionConfig(playlistId, fromId, toId);
        const label = MixMaster.PlaylistManager.TRANSITION_PRESETS[config.preset]?.label || 'Automático';
        return `
                <tr class="transition-row">
                    <td colspan="7">
                        <button type="button" class="transition-chip" data-from="${fromId}" data-to="${toId}" title="Editar transição entre estas duas faixas">
                            <svg class="icon icon-xs" aria-hidden="true"><use href="#icon-sliders"/></svg>
                            <span>${this._escape(label)}</span>
                        </button>
                    </td>
                </tr>`;
    }

    _bindTransitionChips(tbody, playlistId) {
        tbody.querySelectorAll('.transition-chip').forEach(chip => {
            chip.addEventListener('click', (e) => {
                e.stopPropagation();
                const fromId = parseInt(chip.dataset.from, 10);
                const toId = parseInt(chip.dataset.to, 10);
                MixMaster.mixEditor?.open(playlistId, fromId, toId);
            });
        });
    }

    _renderActivePlaylist() {
        const tbody = document.getElementById('playlist-tracks-body');
        const titleEl = document.getElementById('active-playlist-name');
        const toolbar = document.getElementById('playlist-active-toolbar');
        const sortModeSelect = document.getElementById('playlist-sort-mode');
        const sortCriteriaSelect = document.getElementById('playlist-sort-criteria');
        const btnSortDir = document.getElementById('btn-playlist-sort-dir');
        const btnAddSpotify = document.getElementById('btn-add-spotify-to-mixed');
        const btnPlayMixed = document.getElementById('btn-play-mixed-playlist');
        const pl = this.getActivePlaylist();

        if (titleEl) {
            if (pl) {
                let suffix = '';
                if (pl.source === 'spotify') suffix = ' (Spotify)';
                else if (pl.source === 'mixed') suffix = ' (Mixada)';
                titleEl.textContent = pl.name + suffix;
            } else {
                titleEl.textContent = 'Nenhuma';
            }
        }

        const btnEditPlaylist = document.getElementById('btn-edit-active-playlist');
        if (btnEditPlaylist) {
            btnEditPlaylist.classList.toggle('hidden', !pl || !this.isEditablePlaylist(pl));
            if (!btnEditPlaylist._bound) {
                btnEditPlaylist._bound = true;
                btnEditPlaylist.addEventListener('click', () => {
                    const active = this.getActivePlaylist();
                    if (active) MixMaster.playlistEditor?.open(active.id);
                });
            }
        }

        if (toolbar) {
            const showToolbar = pl && (pl.trackIds.length >= 2 || pl.source === 'mixed');
            toolbar.classList.toggle('hidden', !showToolbar);
        }
        if (sortModeSelect) {
            sortModeSelect.value = pl?.sortMode || 'custom';
            sortModeSelect.disabled = !pl || pl.trackIds.length < 2;
        }
        if (sortCriteriaSelect) {
            sortCriteriaSelect.value = pl?.smartCriteria || 'umbra';
            sortCriteriaSelect.classList.toggle('hidden', sortModeSelect?.value !== 'smart');
        }
        if (btnSortDir) {
            const mode = pl?.sortMode || 'custom';
            // "Personalizada" (arrasto manual) e "Inteligente" (cadeia de
            // compatibilidade, não um valor escalar) não têm um sentido
            // direto de crescente/decrescente — só os modos de campo (título,
            // artista, álbum, duração, adicionado) têm.
            const directional = mode !== 'custom' && mode !== 'smart';
            btnSortDir.disabled = !directional;
            btnSortDir.dataset.dir = (pl?.sortDir === 'desc') ? 'desc' : 'asc';
            btnSortDir.title = directional
                ? 'Inverter ordem (crescente/decrescente)'
                : 'Direção não se aplica a este modo de ordenação';
        }
        if (btnAddSpotify) {
            const showSpotifyBtn = pl?.source === 'mixed';
            btnAddSpotify.classList.toggle('hidden', !showSpotifyBtn);
        }
        if (btnPlayMixed) {
            const showPlayMixed = pl?.source === 'mixed' && pl.trackIds.length > 0;
            btnPlayMixed.classList.toggle('hidden', !showPlayMixed);
        }

        const mixToggle = document.getElementById('playlist-mix-toggle');
        if (mixToggle && !mixToggle._bound) {
            mixToggle._bound = true;
            mixToggle.addEventListener('change', () => {
                const active = this.getActivePlaylist();
                if (!active) return;
                active.mixEnabled = mixToggle.checked;
                this.app.automix?.invalidatePlan();
                this._saveToStorage();
                this._renderActivePlaylist();
                // `mixEnabled` da playlist também conta pra
                // _isMixIntelligenceEnabled() em automix.js — sem isto, o
                // indicador do slider "Transição gradual" (dimmed/title) só
                // atualizava ao mexer no toggle global "Automix", nunca ao
                // ligar/desligar o "Mix" aqui na playlist.
                this.app.automix?._updateStatusUI?.();
                MixMaster.Utils.showNotification(
                    active.mixEnabled ? 'Mix entre faixas ativado' : 'Mix entre faixas desativado',
                    'info'
                );
            });
        }
        if (mixToggle) {
            mixToggle.checked = !!pl?.mixEnabled;
            mixToggle.disabled = !pl || !this.isEditablePlaylist(pl);
        }

        if (!tbody) return;

        if (!pl || pl.trackIds.length === 0) {
            tbody.innerHTML = `
                <tr class="empty-row">
                    <td colspan="7">
                        <div class="empty-state-inline">
                            ${MixMaster.Utils.iconHtml('music', 'icon icon-lg')}
                            <p>Adicione músicas com o botão Adicionar</p>
                        </div>
                    </td>
                </tr>`;
            return;
        }

        const tracks = this.getActiveTracks();
        const isSpotifyPl = pl.source === 'spotify';
        const isEditable = this.isEditablePlaylist(pl);
        tbody.innerHTML = tracks.map((track, index) => {
            const playable = MixMaster.UI.isTrackPlayable(track);
            const energyColor = track.energy > 0.7 ? '#ff2d55' : track.energy > 0.4 ? '#ff8c00' : '#00ff88';
            const energyWidth = Math.round((track.energy || 0) * 100);
            const displayName = track._displayName || track.name;
            const artistLine = track.artists?.length ? `<span class="track-artist">${this._escape(track.artists.join(', '))}</span>` : '';
            const thumb = track.imageUrl ? `<img class="track-thumb" src="${track.imageUrl}" alt="" loading="lazy">` : '';
            const statusBadge = (isSpotifyPl || MixMaster.UI.getTrackMatchStatus(track))
                ? MixMaster.UI.getPlaylistTrackStatusBadge(track)
                : '';
            const deckBtnClass = playable ? 'btn-pl-deck' : 'btn-pl-deck btn-deck-disabled';
            const deckDisabledAttr = playable ? '' : ' disabled';
            const queueDisabledAttr = playable ? '' : ' disabled';
            return `
                <tr class="playlist-track-row ${playable ? '' : 'track-unavailable'}" data-track-id="${track.id}" data-index="${index}" data-match-status="${MixMaster.UI.getTrackMatchStatus(track) || 'local'}" draggable="${isEditable}">
                    <td class="col-num">${index + 1}</td>
                    <td class="col-title">
                        <div class="track-title-cell">${thumb}<div><span class="track-title">${this._escape(displayName)}</span>${artistLine}${statusBadge}</div></div>
                    </td>
                    <td class="col-bpm">${track.bpm > 0 ? track.bpm.toFixed(1) : '---'}</td>
                    <td class="col-key"><span class="key-badge-small">${track.key || '--'}</span></td>
                    <td class="col-duration">${MixMaster.Utils.formatTime(track.duration)}</td>
                    <td class="col-energy">
                        <div class="energy-bar"><div class="energy-fill" style="width:${energyWidth}%;background:${energyColor}"></div></div>
                    </td>
                    <td class="col-actions">
                        <button class="btn-load-deck ${deckBtnClass}" data-deck="A" data-track-id="${track.id}" title="${playable ? 'Deck A' : 'Adicione o MP3 na biblioteca'}"${deckDisabledAttr}>A</button>
                        <button class="btn-load-deck ${deckBtnClass}" data-deck="B" data-track-id="${track.id}" title="${playable ? 'Deck B' : 'Adicione o MP3 na biblioteca'}"${deckDisabledAttr}>B</button>
                        <button class="btn-play-queue" data-track-id="${track.id}" title="Carregar na fila e no deck"${queueDisabledAttr}>Fila</button>
                        <button class="btn-play-next" data-track-id="${track.id}" title="Tocar a seguir na fila"${queueDisabledAttr}>Seguinte</button>
                        ${isEditable ? `<button class="btn-delete-track btn-icon-only" data-track-id="${track.id}" title="Excluir da playlist"><svg class="icon icon-sm"><use href="#icon-trash"/></svg></button>` : ''}
                    </td>
                </tr>${(isEditable && pl.mixEnabled && index < tracks.length - 1) ? this._renderTransitionChipRow(pl.id, track.id, tracks[index + 1].id) : ''}`;
        }).join('');

        this._bindTransitionChips(tbody, pl.id);

        tbody.querySelectorAll('.btn-pl-deck').forEach(btn => {
            const trackId = parseInt(btn.dataset.trackId);
            const track = tracks.find(t => t.id === trackId);
            MixMaster.UI.applyDeckButtonState(btn, MixMaster.UI.isTrackPlayable(track));

            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                if (btn.disabled || !MixMaster.UI.isTrackPlayable(track)) return;
                const libraryTrack = track.audioBuffer
                    ? track
                    : this.app.library.tracks.find(t => t.id === track._spotifyEntry?.localTrackId);
                if (libraryTrack) this.app.library._loadTrackToDeck(libraryTrack, btn.dataset.deck);
            });
        });

        tbody.querySelectorAll('.btn-play-queue').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const trackId = parseInt(btn.dataset.trackId);
                const track = tracks.find(t => t.id === trackId);
                if (!MixMaster.UI.isTrackPlayable(track)) return;
                const playableTracks = tracks.filter(t => MixMaster.UI.isTrackPlayable(t))
                    .map(t => t.audioBuffer ? t : this.app.library.tracks.find(lt => lt.id === t._spotifyEntry?.localTrackId))
                    .filter(Boolean);
                const idx = playableTracks.findIndex(t => t.id === trackId || t.id === track?._spotifyEntry?.localTrackId);
                if (idx >= 0 && this.app.automix) {
                    const am = this.app.automix;
                    am.loadPlaylistToQueue(playableTracks, idx, {
                        append: am.queue.length > 0,
                        autoPlay: true
                    });
                }
            });
        });

        tbody.querySelectorAll('.btn-play-next').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                if (btn.disabled) return;
                const trackId = parseInt(btn.dataset.trackId, 10);
                const track = tracks.find(t => t.id === trackId);
                if (!track || !MixMaster.UI.isTrackPlayable(track)) return;
                const libraryTrack = track.audioBuffer
                    ? track
                    : this.app.library.tracks.find(t => t.id === track._spotifyEntry?.localTrackId);
                if (libraryTrack && this.app.automix) {
                    this.app.automix.playNext(libraryTrack, { force: e.shiftKey });
                }
            });
        });

        tbody.querySelectorAll('.btn-delete-track').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const trackId = parseInt(btn.dataset.trackId, 10);
                const track = tracks.find(t => t.id === trackId);
                const name = track?._displayName || track?.name || 'esta faixa';
                if (confirm(`Tem certeza que deseja excluir "${name}" desta playlist?`)) {
                    this.removeTrackFromPlaylist(pl.id, trackId);
                }
            });
        });

        tbody.querySelectorAll('.playlist-track-row').forEach(row => {
            row.addEventListener('dblclick', (e) => {
                if (e.target.closest('button')) return;
                const trackId = parseInt(row.dataset.trackId, 10);
                const track = tracks.find(t => t.id === trackId);
                if (!track || !MixMaster.UI.isTrackPlayable(track)) return;
                const libraryTrack = track.audioBuffer
                    ? track
                    : this.app.library.tracks.find(t => t.id === track._spotifyEntry?.localTrackId);
                if (!libraryTrack) return;

                // ANTES: isto chamava library._loadTrackToDeck() direto, sem nunca
                // passar pela fila do automix (this.app.automix.queue continuava
                // vazia). Com a fila vazia, _shouldAutoAdvance() do automix.js
                // retorna false incondicionalmente — repeat, automix e gapless
                // nunca engatam, mesmo ativados. Resultado: ao terminar a faixa
                // tocada por duplo-clique, nada acontece (nem repetição, nem
                // qualquer recuperação) — silêncio permanente.
                // Igual ao botão "▶" da playlist (.btn-play-queue acima), agora
                // passamos pela fila de verdade via loadPlaylistToQueue.
                const playableTracks = tracks.filter(t => MixMaster.UI.isTrackPlayable(t))
                    .map(t => t.audioBuffer ? t : this.app.library.tracks.find(lt => lt.id === t._spotifyEntry?.localTrackId))
                    .filter(Boolean);
                const idx = playableTracks.findIndex(t => t.id === trackId || t.id === track?._spotifyEntry?.localTrackId);

                if (idx >= 0 && this.app.automix) {
                    const am = this.app.automix;
                    am.loadPlaylistToQueue(playableTracks, idx, {
                        append: am.queue.length > 0,
                        autoPlay: true
                    });
                    return;
                }

                // Fallback (sem automix disponível): comportamento antigo.
                const deckId = this.app.automix?.activeDeck || 'A';
                this.app.library._loadTrackToDeck(libraryTrack, deckId, { autoPlay: true });
                if (this.app.mixer) {
                    this.app.mixer.setCrossfader(deckId === 'A' ? 0 : 100);
                    const crossfaderEl = document.getElementById('crossfader');
                    if (crossfaderEl) crossfaderEl.value = deckId === 'A' ? 0 : 100;
                }
            });
        });

        if (!isEditable) return;

        this._bindDragReorder(tbody, pl);
    }

    _bindDragReorder(tbody, pl) {
        tbody.querySelectorAll('.playlist-track-row').forEach(row => {
            row.addEventListener('dragstart', (e) => {
                if (e.target.closest('button')) {
                    e.preventDefault();
                    return;
                }
                const dragIndex = parseInt(row.dataset.index, 10);
                row.classList.add('dragging');
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', String(dragIndex));
                tbody.dataset.dragIndex = dragIndex;
                const trackId = parseInt(row.dataset.trackId, 10);
                MixMaster.UI.setTrackDragData(e.dataTransfer, trackId);
                MixMaster.UI.notifyTrackDragStart(trackId);
            });

            row.addEventListener('dragend', () => {
                row.classList.remove('dragging');
                delete tbody.dataset.dragIndex;
                tbody.querySelectorAll('.playlist-track-row').forEach(r => r.classList.remove('drag-over'));
            });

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
                const toIndex = parseInt(row.dataset.index, 10);
                if (Number.isNaN(dragIndex) || Number.isNaN(toIndex) || dragIndex === toIndex) return;

                const [item] = pl.trackIds.splice(dragIndex, 1);
                pl.trackIds.splice(toIndex, 0, item);
                // Arrasto manual = ordem Personalizada
                pl.sortMode = 'custom';
                this._saveToStorage();
                this._renderActivePlaylist();
                this._renderSidebar();
            });
        });
    }

    // ============================================================
    // PERSISTÊNCIA (IndexedDB via MixMaster.Storage)
    // ============================================================

    // trackRegistry é um Map indexado por id — sua ordem de iteração é a de
    // inserção (primeiro import) e NUNCA muda depois disso, mesmo que
    // library.tracks seja reordenado (drag manual ou "Ordenação
    // Inteligente"). Sem isto, salvar sempre gravava a ordem de importação
    // original: ordenar a Biblioteca e reabrir o app trazia as faixas de
    // volta certinho (via _reloadAudioFromDisk, que preserva a ordem do
    // array salvo), mas sempre na ordem de import — como se a Ordenação
    // Inteligente nunca tivesse rodado. Aqui a ordem salva passa a refletir
    // a ordem ATUAL de library.tracks; entradas do registry que não estão
    // nela (ex: faixa do Spotify ainda não casada com um arquivo local) vão
    // no final, na ordem antiga, pra não sumir do backup/restore.
    _orderedRegistryIds() {
        const ids = [];
        const seen = new Set();
        for (const t of (this.app.library?.tracks || [])) {
            if (this.trackRegistry.has(t.id)) {
                ids.push(t.id);
                seen.add(t.id);
            }
        }
        for (const id of this.trackRegistry.keys()) {
            if (!seen.has(id)) ids.push(id);
        }
        return ids;
    }

    _buildStoragePayload() {
        return {
            playlists: this.playlists,
            activePlaylistId: this.activePlaylistId,
            nextId: this.nextId,
            tracks: this._orderedRegistryIds().map(id => this.trackRegistry.get(id)).map(t => ({
                id: t.id,
                name: t.name,
                fullName: t.fullName,
                bpm: t.bpm,
                key: t.key,
                keyConfidence: t.keyConfidence,
                manualBpm: t.manualBpm || false,
                manualKey: t.manualKey || false,
                duration: t.duration,
                energy: t.energy,
                // Estes quatro faltavam aqui — ficavam só na memória e
                // desapareciam a cada reload, mesmo já sendo usados pelo
                // score de ordenação (curBpm/candBpm em _scoreTrackCompatibility
                // caíam sempre no fallback `|| t.bpm` depois de recarregar).
                introEnergy: t.introEnergy ?? t.energy,
                outroEnergy: t.outroEnergy ?? t.energy,
                introBpm: t.introBpm ?? t.bpm,
                outroBpm: t.outroBpm ?? t.bpm,
                // Vetor de vibe — gravado como array simples (não Float32Array)
                // de propósito: assim sobrevive tanto ao clone estruturado do
                // IndexedDB quanto a um JSON.stringify (export de backup).
                embedding: t.embedding ? Array.from(t.embedding) : null,
                embeddingModel: t.embeddingModel || null,
                aiBoundaries: t.aiBoundaries || null,
                aiBoundariesModel: t.aiBoundariesModel || null,
                filePath: t.filePath || null,
                source: t.source || null,
                spotifyId: t.spotifyId || null,
                spotifyUri: t.spotifyUri || null,
                isrc: t.isrc || null,
                artists: t.artists || null,
                album: t.album || null,
                imageUrl: t.imageUrl || null,
                matchStatus: t.matchStatus || null,
                localTrackId: t.localTrackId || null
            }))
        };
    }

    _saveToStorage() {
        clearTimeout(this._saveTimer);
        this._saveTimer = setTimeout(() => {
            this._persistToStorage().catch(err => {
                MixMaster.Logger?.error?.('playlists', 'Erro ao salvar playlists', err, true)
                    || console.error('Salvar playlists:', err);
            });
        }, 150);
    }

    async flushStorage() {
        clearTimeout(this._saveTimer);
        await this._persistToStorage();
    }

    async _persistToStorage() {
        const data = this._buildStoragePayload();
        await MixMaster.Storage.savePlaylistsData(data);
    }

    async _loadMetadataFromStorage() {
        try {
            const data = await MixMaster.Storage.getPlaylistsData();
            if (!data) return;
            this.trackRegistry.clear();
            this.playlists = data.playlists || [];
            // Compatibilidade com playlists salvas antes dos modos de ordenação
            this.playlists.forEach(pl => {
                if (!pl.sortMode) pl.sortMode = 'default';
                if (!pl.smartCriteria) pl.smartCriteria = 'umbra';
                if (!pl.defaultOrder || !pl.defaultOrder.length) pl.defaultOrder = [...pl.trackIds];
                if (!pl.transitions) pl.transitions = {};
                if (pl.coverUrl === undefined) pl.coverUrl = null;
                // Playlists antigas não tinham addedAt — aproxima usando a ordem
                // atual das faixas (mais à frente = adicionada há mais tempo).
                if (!pl.addedAt) {
                    pl.addedAt = {};
                    pl.trackIds.forEach((tid, i) => { pl.addedAt[tid] = i; });
                }
                // Modos de ordenação antigos (Ordem padrão / Mixada) não existem
                // mais no menu — playlists salvas com eles caem em "Personalizada"
                // (a ordem das faixas continua a mesma, só muda o rótulo do modo).
                if (pl.sortMode === 'default' || pl.sortMode === 'mixed') pl.sortMode = 'custom';
            });
            this.activePlaylistId = data.activePlaylistId || null;
            this.nextId = data.nextId || 1;
            const tracks = data.tracks || [];
            tracks.forEach(t => {
                // Volta pra Float32Array em memória — foi salvo como array
                // simples pra sobreviver ao JSON do backup (ver _buildStoragePayload).
                if (t.embedding) t.embedding = Float32Array.from(t.embedding);
                this._setRegistryEntry(t.id, t);
            });
        } catch (err) {
            MixMaster.Logger?.error?.('playlists', 'Erro ao ler storage de playlists', err, true)
                || console.error('Ler storage de playlists:', err);
        }
    }

    async _reloadAudioFromDisk() {
        if (!window.electronAPI?.isDesktop || !this.app.library) return;
        const generation = this._reloadGeneration = (this._reloadGeneration || 0) + 1;
        this._reloadingAudio = true;
        const reloadedIds = new Set();
        try {
        // Iterating a live Map while addTrack registers entries can grow it indefinitely.
        for (const meta of Array.from(this.trackRegistry.values())) {
            if (generation !== this._reloadGeneration) return;
            let targetId = meta.id;
            let filePath = meta.filePath;

            if (meta.source === 'spotify' && meta.localTrackId) {
                targetId = meta.localTrackId;
                if (reloadedIds.has(targetId)) continue;
            } else if (meta.source === 'spotify') {
                continue;
            }

            if (!filePath) continue;
            if (reloadedIds.has(targetId)) continue;

            try {
                const res = await window.electronAPI.readAudioFile(filePath);
                if (generation !== this._reloadGeneration) return;
                if (!res.ok) continue;
                const blob = new Blob([new Uint8Array(res.data)]);
                const file = new File([blob], res.name, { type: 'audio/mpeg' });
                file._electronPath = res.path;
                const track = await this.app.library.addTrack(file, { trackId: targetId, skipRematch: true });
                if (generation !== this._reloadGeneration) return;
                if (track) {
                    track.id = targetId;
                    track.filePath = res.path;
                    this._setRegistryEntry(track.id, track);
                    reloadedIds.add(targetId);
                }
            } catch (err) {
                console.warn('Falha ao recarregar faixa:', filePath, err);
            }
        }
        if (MixMaster.SpotifyMatcher) {
            MixMaster.SpotifyMatcher.rematchAll(this.app);
        }
        this._renderActivePlaylist();
        } finally {
            if (generation === this._reloadGeneration) {
                this._reloadingAudio = false;
                this._saveToStorage();
            }
        }
    }

    /**
     * Ponto único de escrita no trackRegistry. Além de gravar a entrada,
     * garante que os IDs de faixas locais (library.js) e de faixas do
     * Spotify nunca se sobreponham — os dois módulos usam contadores
     * independentes, mas dividem o mesmo Map. Sem essa sincronia, uma
     * faixa local e uma faixa do Spotify podiam nascer com o mesmo ID
     * numérico e uma sobrescrever a outra silenciosamente no registro.
     */
    _setRegistryEntry(id, entry) {
        this.trackRegistry.set(id, entry);
        if (id >= this.nextId) this.nextId = id + 1;
        if (this.app.library && id >= this.app.library.nextId) {
            this.app.library.nextId = id + 1;
        }
    }

    _registerTrack(track) {
        this._setRegistryEntry(track.id, track);
        if (!this._reloadingAudio) this._saveToStorage();
    }

    _randomColor() {
        const cores = ['#ff2d55', '#ff8c00', '#ffd60a', '#00ff88', '#00d4ff', '#5e5ce6', '#bf5af2', '#ff375f'];
        return cores[Math.floor(Math.random() * cores.length)];
    }

    _escape(str) {
        const div = document.createElement('div');
        div.textContent = str;
        return div.innerHTML;
    }
};
