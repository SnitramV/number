// ============================================================
// MixMaster DJ — Editor de Playlist (playlist-editor.js)
// Modal que edita metadados de uma playlist local/mixada: nome, capa
// (imagem customizada) e a ordem das faixas. Toda alteração é aplicada
// imediatamente no PlaylistManager (mesmo padrão do mix-editor.js) —
// o botão "Salvar" só confirma e fecha o modal.
// ============================================================
window.MixMaster = window.MixMaster || {};

MixMaster.PlaylistEditor = class PlaylistEditor {
    constructor(app) {
        this.app = app;
        this.playlistId = null;
        this._dragIndex = null;

        this._el = document.getElementById('playlist-editor-modal');
        this._nameInput = document.getElementById('playlist-editor-name');
        this._trackCount = document.getElementById('playlist-editor-track-count');
        this._trackList = document.getElementById('playlist-editor-track-list');
        this._coverPreview = document.getElementById('playlist-editor-cover-preview');
        this._coverInput = document.getElementById('playlist-editor-cover-input');
        this._coverUploadBtn = document.getElementById('playlist-editor-cover-upload');
        this._coverRemoveBtn = document.getElementById('playlist-editor-cover-remove');

        this._closeBtn = document.getElementById('playlist-editor-close');
        this._cancelBtn = document.getElementById('playlist-editor-cancel');
        this._saveBtn = document.getElementById('playlist-editor-save');

        this._bindStaticEvents();
    }

    _bindStaticEvents() {
        this._closeBtn?.addEventListener('click', () => this.close());
        this._cancelBtn?.addEventListener('click', () => this.close());
        this._saveBtn?.addEventListener('click', () => {
            MixMaster.Utils.showNotification('Playlist atualizada', 'success', 1500);
            this.close();
        });
        this._el?.addEventListener('click', (e) => {
            if (e.target === this._el) this.close(); // clique fora do painel
        });

        // Renomeia em tempo real — mas nunca salva um nome vazio (o usuário
        // pode estar no meio de apagar tudo pra digitar de novo).
        this._nameInput?.addEventListener('input', () => {
            if (!this.playlistId) return;
            const val = this._nameInput.value;
            if (!val.trim()) return;
            this.app.playlists.renamePlaylist(this.playlistId, val);
        });
        // Se o campo ficar vazio ao perder o foco, devolve o nome salvo em
        // vez de deixar a playlist sem nome.
        this._nameInput?.addEventListener('blur', () => {
            const pl = this._playlist();
            if (pl && !this._nameInput.value.trim()) this._nameInput.value = pl.name;
        });

        this._coverUploadBtn?.addEventListener('click', () => this._coverInput?.click());
        this._coverInput?.addEventListener('change', async (e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (!file || !this.playlistId) return;
            try {
                const dataUrl = await this._resizeImageToDataUrl(file, 400);
                this.app.playlists.setPlaylistCover(this.playlistId, dataUrl);
                this._renderCover();
            } catch (err) {
                MixMaster.Logger?.warn('playlist-editor', 'Falha ao processar imagem de capa', err);
                MixMaster.Utils.showNotification('Não foi possível usar essa imagem', 'error', 2500);
            }
        });
        this._coverRemoveBtn?.addEventListener('click', () => {
            if (!this.playlistId) return;
            this.app.playlists.removePlaylistCover(this.playlistId);
            this._renderCover();
        });
    }

    // Abre o editor pra playlist `playlistId`. Playlists do Spotify não são
    // editáveis (mesma regra do rename/reorder que já existia) — o botão
    // que chama open() já fica escondido nesse caso (ver playlists.js).
    open(playlistId) {
        if (!this._el) return;
        const pl = this.app.playlists.playlists.find(p => p.id === playlistId);
        if (!pl) return;

        this.playlistId = playlistId;
        this._nameInput.value = pl.name;
        this._renderCover();
        this._renderTrackList();

        this._el.classList.remove('hidden');
        this._nameInput?.focus();
    }

    close() {
        this._el?.classList.add('hidden');
        this.playlistId = null;
    }

    _playlist() {
        return this.app.playlists.playlists.find(p => p.id === this.playlistId);
    }

    _renderCover() {
        const pl = this._playlist();
        if (!pl || !this._coverPreview) return;
        if (pl.coverUrl) {
            const image = document.createElement('img');
            image.src = pl.coverUrl; image.alt = '';
            this._coverPreview.replaceChildren(image);
            this._coverRemoveBtn?.classList.remove('hidden');
        } else {
            this._coverPreview.innerHTML = MixMaster.Utils.iconHtml('image', 'icon icon-lg');
            this._coverRemoveBtn?.classList.add('hidden');
        }
    }

    _renderTrackList() {
        const pl = this._playlist();
        if (!pl || !this._trackList) return;

        const tracks = pl.trackIds.map(tid => this.app.playlists._resolveTrack(tid)).filter(Boolean);
        if (this._trackCount) {
            this._trackCount.textContent = `${tracks.length} faixa${tracks.length !== 1 ? 's' : ''}`;
        }

        if (!tracks.length) {
            this._trackList.innerHTML = `<li class="playlist-editor-empty">Nenhuma faixa nesta playlist ainda</li>`;
            return;
        }

        this._trackList.innerHTML = tracks.map((track, index) => {
            const name = track._displayName || track.name || 'Faixa desconhecida';
            const artist = track.artists?.length ? track.artists.join(', ') : '';
            const thumb = track.imageUrl
                ? `<img class="playlist-editor-track-thumb" src="${track.imageUrl}" alt="">`
                : `<div class="playlist-editor-track-thumb playlist-editor-track-thumb-empty">${MixMaster.Utils.iconHtml('music', 'icon icon-xs')}</div>`;
            return `
                <li class="playlist-editor-track-row" draggable="true" data-index="${index}">
                    <span class="playlist-editor-drag-handle" title="Arraste para reordenar">
                        ${MixMaster.Utils.iconHtml('grip', 'icon icon-sm')}
                    </span>
                    <span class="playlist-editor-track-num">${index + 1}</span>
                    ${thumb}
                    <span class="playlist-editor-track-info">
                        <span class="playlist-editor-track-name">${this.app.playlists._escape(name)}</span>
                        ${artist ? `<span class="playlist-editor-track-artist">${this.app.playlists._escape(artist)}</span>` : ''}
                    </span>
                </li>`;
        }).join('');

        this._bindDragReorder();
    }

    // Drag-and-drop próprio da lista do modal — reaproveita
    // PlaylistManager.reorderTrack() (mesma função usada pelo arrasto da
    // tabela principal da playlist), só que aqui aplicado a uma lista mais
    // compacta pensada só pra reordenar.
    _bindDragReorder() {
        const list = this._trackList;
        this._dragIndex = null;

        list.querySelectorAll('.playlist-editor-track-row').forEach(row => {
            row.addEventListener('dragstart', (e) => {
                this._dragIndex = parseInt(row.dataset.index, 10);
                row.classList.add('dragging');
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', String(this._dragIndex));
            });

            row.addEventListener('dragend', () => {
                row.classList.remove('dragging');
                list.querySelectorAll('.playlist-editor-track-row').forEach(r => r.classList.remove('drag-over'));
                this._dragIndex = null;
            });

            row.addEventListener('dragover', (e) => {
                if (this._dragIndex === null) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                row.classList.add('drag-over');
            });

            row.addEventListener('dragleave', () => row.classList.remove('drag-over'));

            row.addEventListener('drop', (e) => {
                e.preventDefault();
                row.classList.remove('drag-over');
                const toIndex = parseInt(row.dataset.index, 10);
                const fromIndex = this._dragIndex;
                this._dragIndex = null;
                if (fromIndex === null || Number.isNaN(toIndex) || fromIndex === toIndex) return;
                this.app.playlists.reorderTrack(this.playlistId, fromIndex, toIndex);
                this._renderTrackList();
            });
        });
    }

    // Redimensiona a imagem escolhida (via <canvas>) antes de guardar como
    // data URL — evita salvar fotos de câmera em resolução total só pra usar
    // como thumbnail de ~56px na sidebar/modal.
    _resizeImageToDataUrl(file, maxSize = 400) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onerror = () => reject(reader.error || new Error('Erro ao ler arquivo'));
            reader.onload = () => {
                const img = new Image();
                img.onerror = () => reject(new Error('Arquivo não é uma imagem válida'));
                img.onload = () => {
                    const scale = Math.min(1, maxSize / Math.max(img.width, img.height));
                    const w = Math.max(1, Math.round(img.width * scale));
                    const h = Math.max(1, Math.round(img.height * scale));
                    const canvas = document.createElement('canvas');
                    canvas.width = w;
                    canvas.height = h;
                    canvas.getContext('2d').drawImage(img, 0, 0, w, h);
                    resolve(canvas.toDataURL('image/jpeg', 0.85));
                };
                img.src = reader.result;
            };
            reader.readAsDataURL(file);
        });
    }
};
