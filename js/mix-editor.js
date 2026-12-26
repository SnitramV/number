// ============================================================
// MixMaster DJ — Editor de Mixagem Manual (mix-editor.js)
// Modal que edita a transição salva entre um par de faixas de uma
// playlist (equivalente ao "Mix" do Spotify). Todo o modelo de dados
// e a lógica de presets vivem em playlists.js — este arquivo só cuida
// da interface: abrir/fechar o modal, preencher os campos e refletir
// cada alteração de volta pro PlaylistManager.
// ============================================================
window.MixMaster = window.MixMaster || {};

MixMaster.MixEditor = class MixEditor {
    constructor(app) {
        this.app = app;
        this.playlistId = null;
        this.fromId = null;
        this.toId = null;

        this._el = document.getElementById('transition-editor-modal');
        this._subtitle = document.getElementById('transition-modal-subtitle');
        this._presetList = document.getElementById('transition-preset-list');
        this._durationInput = document.getElementById('transition-duration-bars');
        this._durationSeconds = document.getElementById('transition-duration-seconds');
        this._volumeSelect = document.getElementById('transition-volume');
        this._eqSelect = document.getElementById('transition-eq');
        this._filterSelect = document.getElementById('transition-filter');
        this._effectsSelect = document.getElementById('transition-effects');
        this._loopSelect = document.getElementById('transition-loop');
        this._beatMatchCheckbox = document.getElementById('transition-beatmatch');
        this._previewBtn = document.getElementById('transition-preview-btn');
        this._previewLabel = document.getElementById('transition-preview-label');
        this._previewing = false;

        this._closeBtn = document.getElementById('transition-modal-close');
        this._cancelBtn = document.getElementById('transition-modal-cancel');
        this._saveBtn = document.getElementById('transition-modal-save');

        this._populateSelectOptions();
        this._bindStaticEvents();
    }

    _populateSelectOptions() {
        const fill = (select, options) => {
            if (!select) return;
            select.innerHTML = Object.entries(options)
                .map(([value, label]) => `<option value="${value}">${label}</option>`)
                .join('');
        };
        const OPTS = MixMaster.PlaylistManager.TRANSITION_OPTIONS;
        fill(this._volumeSelect, OPTS.volume);
        fill(this._eqSelect, OPTS.eq);
        fill(this._filterSelect, OPTS.filter);
        fill(this._effectsSelect, OPTS.effects);
        // Antes esta linha não existia: o <select> de Loop ficava no DOM sem
        // nenhuma <option>, então aparecia vazio/travado em "Nenhum" e mudar
        // o loop no modal não tinha efeito nenhum.
        fill(this._loopSelect, OPTS.loop);
    }

    _bindStaticEvents() {
        this._closeBtn?.addEventListener('click', () => this.close());
        this._cancelBtn?.addEventListener('click', () => this.close());
        this._saveBtn?.addEventListener('click', () => {
            MixMaster.Utils.showNotification('Transição salva', 'success', 1500);
            this.close();
        });
        this._el?.addEventListener('click', (e) => {
            if (e.target === this._el) this.close(); // clique fora do painel
        });

        this._durationInput?.addEventListener('input', () => {
            const bars = Math.max(0, parseInt(this._durationInput.value, 10) || 0);
            this._update('durationBars', bars);
            this._refreshDurationLabel();
        });

        this._volumeSelect?.addEventListener('change', () => this._update('volume', this._volumeSelect.value));
        this._eqSelect?.addEventListener('change', () => this._update('eq', this._eqSelect.value));
        this._filterSelect?.addEventListener('change', () => this._update('filter', this._filterSelect.value));
        this._effectsSelect?.addEventListener('change', () => this._update('effects', this._effectsSelect.value));
        this._loopSelect?.addEventListener('change', () => this._update('loop', this._loopSelect.value));
        this._beatMatchCheckbox?.addEventListener('change', () => this._update('beatMatch', this._beatMatchCheckbox.checked));
        this._previewBtn?.addEventListener('click', () => this._togglePreview());
    }

    // Abre o editor pra transição entre a faixa `fromId` e a faixa `toId`
    // dentro da playlist `playlistId`.
    open(playlistId, fromId, toId) {
        if (!this._el) return;
        this.playlistId = playlistId;
        this.fromId = fromId;
        this.toId = toId;

        const pl = this.app.playlists.playlists.find(p => p.id === playlistId);
        const tracks = this.app.playlists.getActiveTracks
            ? this.app.playlists.getActiveTracks()
            : [];
        const fromTrack = tracks.find(t => t.id === fromId) || pl?.trackIds && this.app.playlists._resolveTrack?.(fromId);
        const toTrack = tracks.find(t => t.id === toId) || this.app.playlists._resolveTrack?.(toId);

        if (this._subtitle) {
            const fromName = fromTrack?.name || fromTrack?.fullName || 'Faixa A';
            const toName = toTrack?.name || toTrack?.fullName || 'Faixa B';
            this._subtitle.textContent = `${fromName} → ${toName}`;
        }

        this._bpm = fromTrack?.outroBpm || fromTrack?.bpm || 120;
        // A opção "Loop" (deck.js#setAutoLoop) conta os beats a partir do
        // BPM real da faixa que está saindo — sem BPM detectado, this._bpm
        // acima já cai pro fallback de 120 (só pra não travar duração/preview
        // em segundos), e um loop configurado com essa base ficaria fora de
        // fase com a música de verdade, sem forma de avisar isso na hora do
        // preview. Guarda separado do fallback acima pra poder desativar
        // só a opção de Loop, sem mexer no resto do editor.
        this._hasRealBpm = !!(fromTrack?.outroBpm || fromTrack?.bpm);
        this._renderPresetList();
        this._populateFieldsFromConfig();

        this._el.classList.remove('hidden');
    }

    close() {
        this._stopPreview();
        this._el?.classList.add('hidden');
    }

    // --------------------------------------------------------
    // Prévia da transição — delega a reprodução real para o
    // automix (é ele quem sabe crossfade, EQ, filtro e efeitos).
    // Este arquivo só cuida do botão e do estado visual.
    // --------------------------------------------------------
    async _togglePreview() {
        if (this._previewing) {
            this._stopPreview();
            return;
        }

        if (typeof this.app.automix?.previewTransition !== 'function') {
            MixMaster.Utils.showNotification(
                'Prévia de transição ainda não disponível nesta versão.',
                'warning', 3000
            );
            return;
        }

        this._previewing = true;
        this._setPreviewUI(true);
        try {
            await this.app.automix.previewTransition(
                this.playlistId, this.fromId, this.toId, this._config()
            );
        } catch (err) {
            MixMaster.Logger?.warn('mix-editor', 'Falha ao tocar prévia da transição', err);
            MixMaster.Utils.showNotification('Não foi possível tocar a prévia', 'error', 2500);
        } finally {
            this._previewing = false;
            this._setPreviewUI(false);
        }
    }

    _stopPreview() {
        if (this._previewing) this.app.automix?.stopPreview?.();
        this._previewing = false;
        this._setPreviewUI(false);
    }

    _setPreviewUI(playing) {
        if (this._previewLabel) {
            this._previewLabel.textContent = playing ? 'Tocando prévia… (clique para parar)' : 'Ouvir prévia da transição';
        }
        if (this._previewBtn) {
            this._previewBtn.classList.toggle('is-playing', playing);
            const use = this._previewBtn.querySelector('use');
            if (use) use.setAttribute('href', playing ? '#icon-stop' : '#icon-play');
        }
    }

    _config() {
        return this.app.playlists.getTransitionConfig(this.playlistId, this.fromId, this.toId);
    }

    _renderPresetList() {
        if (!this._presetList) return;
        const config = this._config();
        // 'personalizado' não é uma predefinição de verdade — é só o rótulo
        // que _matchPresetName() devolve quando a combinação atual não bate
        // com nenhum preset conhecido (ver playlists.js). Antes ele aparecia
        // aqui como um chip clicável igual aos outros; clicar nele aplicava
        // a combinação fixa e arbitrária guardada em
        // TRANSITION_PRESETS.personalizado (corte_central/tres_bandas/
        // hp_in_hp_out), sobrescrevendo o que o usuário já tinha ajustado —
        // o oposto do que "Personalizado" deveria significar. Filtrado aqui;
        // quando o estado é personalizado, nenhum chip fica marcado como
        // ativo (correto — nenhuma predefinição real está em uso).
        this._presetList.innerHTML = Object.entries(MixMaster.PlaylistManager.TRANSITION_PRESETS)
            .filter(([name]) => name !== 'personalizado')
            .map(([name, preset]) => `
                <button type="button" class="transition-preset-chip ${config.preset === name ? 'active' : ''}" data-preset="${name}">
                    ${preset.label}
                </button>`)
            .join('');

        this._presetList.querySelectorAll('.transition-preset-chip').forEach(btn => {
            btn.addEventListener('click', () => {
                this.app.playlists.setTransitionPreset(this.playlistId, this.fromId, this.toId, btn.dataset.preset);
                this._renderPresetList();
                this._populateFieldsFromConfig();
                this._refreshChipLabel();
            });
        });
    }

    _populateFieldsFromConfig() {
        const config = this._config();
        if (this._durationInput) this._durationInput.value = config.durationBars ?? 2;
        if (this._volumeSelect) this._volumeSelect.value = config.volume;
        if (this._eqSelect) this._eqSelect.value = config.eq;
        if (this._filterSelect) this._filterSelect.value = config.filter;
        if (this._effectsSelect) this._effectsSelect.value = config.effects;
        if (this._loopSelect) {
            this._loopSelect.value = String(config.loop || 0);
            this._loopSelect.disabled = !this._hasRealBpm;
            this._loopSelect.title = this._hasRealBpm
                ? ''
                : 'Indisponível: o BPM da faixa que está saindo não foi detectado — o Loop conta os beats a partir dele.';
        }
        if (this._beatMatchCheckbox) this._beatMatchCheckbox.checked = config.beatMatch !== false;
        this._refreshDurationLabel();
    }

    _refreshDurationLabel() {
        if (!this._durationSeconds) return;
        const bars = Math.max(0, parseInt(this._durationInput?.value, 10) || 0);
        const sec = this.app.playlists.transitionBarsToSeconds(bars, this._bpm);
        this._durationSeconds.textContent = `≈ ${sec.toFixed(1)}s`;
    }

    _update(field, value) {
        this.app.playlists.updateTransitionParam(this.playlistId, this.fromId, this.toId, field, value);
        // Editar qualquer parâmetro pode ter mudado o preset ativo (ex: virou
        // "Personalizado") — atualiza os chips e o rótulo na tabela da playlist.
        if (['volume', 'eq', 'filter', 'effects', 'loop'].includes(field)) {
            this._renderPresetList();
        }
        this._refreshChipLabel();
    }

    // Re-renderiza só o chip daquele par na tabela (sem redesenhar a playlist
    // inteira) pra refletir o novo preset assim que ele muda.
    _refreshChipLabel() {
        const chip = document.querySelector(
            `.transition-chip[data-from="${this.fromId}"][data-to="${this.toId}"]`
        );
        if (!chip) return;
        const label = MixMaster.PlaylistManager.TRANSITION_PRESETS[this._config().preset]?.label || 'Automático';
        chip.innerHTML = `<svg class="icon icon-xs" aria-hidden="true"><use href="#icon-sliders"/></svg><span>${label}</span>`;
    }
};
