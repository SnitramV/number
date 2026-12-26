// ============================================================
// MixMaster DJ — Separar em Janelas (workspace-windows.js)
// Permite "destacar" 3 sessões da interface (Visualização,
// Decks+Mixer+Efeitos, Biblioteca/Playlist/Fila) em janelas
// independentes do navegador — cada uma pode ir para um monitor
// diferente — e reunir tudo de volta a qualquer momento. Também
// permite escolher a ordem das seções que continuam na janela
// principal.
//
// Como funciona por baixo dos panos:
// - As seções reais do DOM (com todos os listeners e canvases já
//   vinculados a elas) são fisicamente movidas para o document da
//   nova janela via appendChild — não são clonadas. Isso é o que
//   garante que sliders, botões e waveforms continuem funcionando
//   sem reescrever nada em outros arquivos.
// - Como algumas partes do código consultam document.getElementById
//   repetidamente (ex: crossfader, VU meters, lista da fila), este
//   módulo instala um pequeno fallback: se o elemento não estiver
//   no documento principal, ele procura nas janelas destacadas.
// - Atalhos de teclado são encaminhados da janela destacada para a
//   principal, para continuarem funcionando com o foco em qualquer
//   janela.
// ============================================================
window.MixMaster = window.MixMaster || {};

MixMaster.WorkspaceWindows = class WorkspaceWindows {
    static GROUPS = [
        {
            id: 'visual',
            title: 'Visualização (No Ar + Waveforms)',
            hint: 'Música no ar/em preparo e as ondas sonoras dos dois decks.',
            elementIds: ['now-playing', 'waveform-section']
        },
        {
            id: 'decks',
            title: 'Decks, Mixer, Hot Cues & Efeitos',
            hint: 'Controles dos decks A/B (hot cues, loops, pitch), o mixer central e o rack de efeitos.',
            elementIds: ['decks-section', 'effects-section']
        },
        {
            id: 'library',
            title: 'Biblioteca, Playlist & Fila',
            hint: 'Fila de reprodução, playlists e biblioteca de faixas.',
            // Os modais abertos a partir desta sessão (nova playlist, importar
            // do Spotify, editor de transição, editor de playlist) precisam viajar junto com o
            // bottom-dock: sem isto, eles continuavam morando no document da
            // janela principal e abriam "atrás" da janela destacada em vez de
            // dentro dela.
            elementIds: [
                'bottom-dock',
                'playlist-name-modal',
                'spotify-playlist-modal',
                'spotify-tracks-modal',
                'transition-editor-modal',
                'playlist-editor-modal'
            ]
        }
    ];

    constructor(app) {
        this.app = app;
        this.windows = {}; // groupId -> referência da window aberta (ou null)
        this.order = this._loadOrder();

        this._installLookupFallback();
        this._wrapGroups();
        this._buildButtonAndModal();
        this._applyOrder();

        window.addEventListener('beforeunload', () => this._closeAllPopped());
    }

    // --------------------------------------------------------
    // Fallback de busca — deixa document.getElementById/querySelector
    // também enxergarem elementos que foram movidos para janelas
    // destacadas, sem precisar alterar cada arquivo que os consulta.
    // --------------------------------------------------------
    _installLookupFallback() {
        // Guardadas numa propriedade estática da classe (não só como
        // variáveis locais deste método) para que outros pontos do código —
        // como _buildPopoutDocument, que monta o <head> de uma NOVA janela
        // destacada — consigam consultar o document principal "de verdade"
        // sem cair no merge do querySelectorAll patcheado logo abaixo. Sem
        // isto, montar a 2ª ou 3ª janela destacada simultânea coletava
        // <link>/<symbol> duplicados vindos das janelas já abertas, porque
        // o próprio código deste arquivo usava o querySelectorAll já
        // patcheado (que mescla resultados de todas as janelas "vivas") pra
        // montar o conteúdo de mais uma janela.
        if (Document.prototype.__mixmasterWorkspacePatched) return;
        const nativeGetById = Document.prototype.getElementById;
        const nativeQuerySelector = Document.prototype.querySelector;
        const self = this;

        Document.prototype.getElementById = function (id) {
            const found = nativeGetById.call(this, id);
            if (found || this !== document) return found;
            for (const win of self._livingWindows()) {
                const el = nativeGetById.call(win.document, id);
                if (el) return el;
            }
            return null;
        };

        Document.prototype.querySelector = function (selector) {
            const found = nativeQuerySelector.call(this, selector);
            if (found || this !== document) return found;
            for (const win of self._livingWindows()) {
                try {
                    const el = nativeQuerySelector.call(win.document, selector);
                    if (el) return el;
                } catch (err) { /* seletor não aplicável ao outro documento */ }
            }
            return null;
        };

        // Mesmo problema do getElementById/querySelector acima, mas para
        // querySelectorAll: handlers como o das abas Faixas/Biblioteca/
        // Histórico/Sugestões (ui.js) fazem document.querySelectorAll(...)
        // pra pegar TODAS as abas/listas irmãs e alternar a classe "active"
        // entre elas. Sem isto, depois que a sessão "Biblioteca" é destacada,
        // esses elementos saem fisicamente do document principal — a busca
        // no document principal volta vazia, o clique parece "morto" e as
        // abas nunca trocam de conteúdo. Aqui juntamos os resultados do
        // document principal com os das janelas destacadas, num único array
        // (compatível com .forEach/.length/[i], que é como o app consome
        // o retorno em todos os lugares).
        const nativeQuerySelectorAll = Document.prototype.querySelectorAll;
        Document.prototype.querySelectorAll = function (selector) {
            const found = nativeQuerySelectorAll.call(this, selector);
            if (this !== document) return found;
            const livingWindows = self._livingWindows();
            if (livingWindows.length === 0) return found;

            const merged = Array.from(found);
            for (const win of livingWindows) {
                try {
                    merged.push(...nativeQuerySelectorAll.call(win.document, selector));
                } catch (err) { /* seletor não aplicável ao outro documento */ }
            }
            return merged;
        };

        MixMaster.WorkspaceWindows._native = { getElementById: nativeGetById, querySelector: nativeQuerySelector, querySelectorAll: nativeQuerySelectorAll };
        Document.prototype.__mixmasterWorkspacePatched = true;
    }

    _livingWindows() {
        return Object.values(this.windows).filter(w => w && !w.closed);
    }

    _getGroup(groupId) {
        return MixMaster.WorkspaceWindows.GROUPS.find(g => g.id === groupId);
    }

    // --------------------------------------------------------
    // Envolve cada uma das 3 sessões num wrapper próprio, para que
    // possam ser reordenadas e destacadas como um bloco só.
    // --------------------------------------------------------
    _wrapGroups() {
        const workspace = document.getElementById('workspace');
        if (!workspace) return;

        MixMaster.WorkspaceWindows.GROUPS.forEach(group => {
            const firstEl = document.getElementById(group.elementIds[0]);
            if (!firstEl) return;
            const wrapper = document.createElement('div');
            wrapper.className = 'workspace-group';
            wrapper.dataset.group = group.id;
            firstEl.parentNode.insertBefore(wrapper, firstEl);
            group.elementIds.forEach(id => {
                const el = document.getElementById(id);
                if (el) wrapper.appendChild(el);
            });
            group.wrapperEl = wrapper;
        });
    }

    // --------------------------------------------------------
    // Botão na barra superior + modal de gerenciamento
    // --------------------------------------------------------
    _buildButtonAndModal() {
        const btn = document.createElement('button');
        btn.id = 'btn-workspace-split';
        btn.className = 'btn-toolbar';
        btn.title = 'Separar em janelas';
        btn.innerHTML = '<svg class="icon icon-sm" aria-hidden="true"><use href="#icon-layout-split"/></svg>';

        const settingsBtn = document.getElementById('btn-settings');
        if (settingsBtn?.parentNode) {
            settingsBtn.parentNode.insertBefore(btn, settingsBtn);
        } else {
            document.body.appendChild(btn);
        }

        const overlay = document.createElement('div');
        overlay.id = 'workspace-split-overlay';
        overlay.className = 'settings-overlay hidden';
        overlay.innerHTML = `
            <div class="settings-panel">
                <div class="settings-header">
                    <h2><svg class="icon icon-sm" aria-hidden="true"><use href="#icon-layout-split"/></svg> Separar em Janelas</h2>
                    <button id="btn-close-workspace-split" class="btn-close" aria-label="Fechar"><svg class="icon icon-sm" aria-hidden="true"><use href="#icon-close"/></svg></button>
                </div>
                <div class="settings-content">
                    <div class="setting-group">
                        <h3>Sessões da interface</h3>
                        <p class="setting-hint-small">
                            Separe até 3 partes do MixMaster em janelas independentes — cada uma pode ficar
                            num monitor diferente. Use ↑/↓ para escolher a ordem das seções que continuam na
                            janela principal, e "Reunir" a qualquer momento para trazer tudo de volta.
                            Se o navegador bloquear a nova janela, permita pop-ups para este site.
                        </p>
                        <div id="workspace-group-list" class="workspace-group-list"></div>
                    </div>
                </div>
            </div>
        `;
        document.body.appendChild(overlay);

        btn.addEventListener('click', () => {
            this._renderModalList();
            overlay.classList.remove('hidden');
        });
        overlay.querySelector('#btn-close-workspace-split').addEventListener('click', () => {
            overlay.classList.add('hidden');
        });
        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) overlay.classList.add('hidden');
        });

        this._overlay = overlay;
        this._listEl = overlay.querySelector('#workspace-group-list');
    }

    _renderModalList() {
        if (!this._listEl) return;
        this._listEl.innerHTML = '';

        this.order.forEach((groupId, idx) => {
            const group = this._getGroup(groupId);
            if (!group) return;
            const popped = !!this.windows[groupId];

            const card = document.createElement('div');
            card.className = 'workspace-group-card' + (popped ? ' is-popped' : '');
            card.innerHTML = `
                <div class="workspace-group-card-info">
                    <strong>${group.title}</strong>
                    <span class="setting-hint-small">${group.hint}${popped ? ' — aberta em outra janela.' : ''}</span>
                </div>
                <div class="workspace-group-card-actions">
                    <button type="button" class="workspace-order-btn" data-dir="up" title="Mover para cima" ${idx === 0 || popped ? 'disabled' : ''}>↑</button>
                    <button type="button" class="workspace-order-btn" data-dir="down" title="Mover para baixo" ${idx === this.order.length - 1 || popped ? 'disabled' : ''}>↓</button>
                    <button type="button" class="btn-secondary workspace-toggle-btn">${popped ? 'Reunir' : 'Abrir em nova janela'}</button>
                </div>
            `;
            card.querySelector('.workspace-toggle-btn').addEventListener('click', () => {
                popped ? this.mergeGroup(groupId) : this.popGroup(groupId);
            });
            card.querySelectorAll('.workspace-order-btn').forEach(b => {
                b.addEventListener('click', () => this._moveOrder(groupId, b.dataset.dir));
            });
            this._listEl.appendChild(card);
        });
    }

    _moveOrder(groupId, dir) {
        const idx = this.order.indexOf(groupId);
        const swapWith = dir === 'up' ? idx - 1 : idx + 1;
        if (swapWith < 0 || swapWith >= this.order.length) return;
        [this.order[idx], this.order[swapWith]] = [this.order[swapWith], this.order[idx]];
        this._applyOrder();
        this._renderModalList();
        this._saveOrder();
    }

    _applyOrder() {
        const workspace = document.getElementById('workspace');
        if (!workspace) return;
        this.order.forEach(groupId => {
            const group = this._getGroup(groupId);
            // appendChild de um filho já existente apenas o reposiciona ao final,
            // então isso reordena os 3 wrappers sem duplicar nada.
            if (group?.wrapperEl) workspace.appendChild(group.wrapperEl);
        });
    }

    _loadOrder() {
        const ids = MixMaster.WorkspaceWindows.GROUPS.map(g => g.id);
        try {
            const saved = JSON.parse(localStorage.getItem('mixmaster_workspace_order') || 'null');
            if (Array.isArray(saved) && saved.length === ids.length && ids.every(id => saved.includes(id))) {
                return saved;
            }
        } catch (err) { /* ignora preferência corrompida */ }
        return ids;
    }

    _saveOrder() {
        try {
            localStorage.setItem('mixmaster_workspace_order', JSON.stringify(this.order));
        } catch (err) { /* localStorage indisponível — segue sem persistir */ }
    }

    // --------------------------------------------------------
    // Abrir uma sessão em nova janela
    // --------------------------------------------------------
    popGroup(groupId) {
        const group = this._getGroup(groupId);
        if (!group || this.windows[groupId]) return;

        // A sessão "library" (Fila + Controles de streaming + Biblioteca) tem uma
        // coluna lateral própria para Fila/Streaming além da Biblioteca — precisa
        // de mais largura que as outras 2 sessões para não colapsar em coluna única.
        const popoutSize = groupId === 'library'
            ? 'width=1280,height=820'
            : 'width=980,height=760';
        const win = window.open('', 'mixmaster_' + groupId, `${popoutSize},menubar=no,toolbar=no,location=no,status=no`);
        if (!win) {
            MixMaster.Utils.showNotification(
                'Não foi possível abrir a janela — verifique o bloqueador de pop-ups do navegador.',
                'error', 5000
            );
            return;
        }
        this.windows[groupId] = win;

        this._buildPopoutDocument(win, group);

        const target = win.document.getElementById('popout-content');
        group.elementIds.forEach(id => {
            const el = document.getElementById(id);
            if (el && target) target.appendChild(el);
        });

        this._renderPlaceholder(group);
        this._bindPopoutForwarding(win);

        win.addEventListener('unload', () => {
            // Se o usuário fechou a janela pelo X do sistema (sem clicar em
            // "Reunir"), traz o conteúdo de volta sozinho pra não perder
            // controles importantes do app.
            if (this.windows[groupId] === win) {
                this.windows[groupId] = null;
                this._reclaimGroup(group, win);
                this._renderModalList();
            }
        });

        this._renderModalList();
    }

    // --------------------------------------------------------
    // Trazer uma sessão de volta para a janela principal
    // --------------------------------------------------------
    mergeGroup(groupId) {
        const group = this._getGroup(groupId);
        const win = this.windows[groupId];
        if (!group || !win) return;

        this.windows[groupId] = null; // evita que o listener de 'unload' reaja de novo
        this._reclaimGroup(group, win);
        if (!win.closed) win.close();

        this._renderModalList();
        MixMaster.Utils.showNotification(`"${group.title}" reunida à janela principal`, 'success', 2000);
    }

    _reclaimGroup(group, win) {
        group.elementIds.forEach(id => {
            const el = (win && !win.closed ? win.document.getElementById(id) : null)
                || document.getElementById(id);
            if (el && group.wrapperEl) group.wrapperEl.appendChild(el);
        });

        this._removePlaceholder(group);
    }

    _renderPlaceholder(group) {
        this._removePlaceholder(group);
        const ph = document.createElement('div');
        ph.className = 'workspace-group-placeholder';
        ph.id = `workspace-placeholder-${group.id}`;
        ph.innerHTML = `
            <p>🪟 <strong>${group.title}</strong> está aberta em outra janela.</p>
            <button type="button" class="btn-secondary workspace-reunir-inline">Reunir aqui</button>
        `;
        ph.querySelector('.workspace-reunir-inline').addEventListener('click', () => this.mergeGroup(group.id));
        group.wrapperEl?.appendChild(ph);
    }

    _removePlaceholder(group) {
        document.getElementById(`workspace-placeholder-${group.id}`)?.remove();
    }

    // --------------------------------------------------------
    // Monta o HTML da janela destacada (CSS, sprite de ícones, header
    // com o botão "Reunir") e devolve o container onde o conteúdo entra.
    // --------------------------------------------------------
    _buildPopoutDocument(win, group) {
        const doc = win.document;
        // Usa querySelectorAll NATIVO (não o patcheado por _installLookupFallback)
        // — o patcheado mescla resultados de todas as janelas destacadas já
        // abertas, e com 2+ janelas simultâneas isso duplicava <link> de CSS e
        // <symbol> de ícones vindos de uma janela dentro da outra.
        const nativeQSA = MixMaster.WorkspaceWindows._native?.querySelectorAll || document.querySelectorAll;
        const styleLinks = Array.from(nativeQSA.call(document, 'link[rel="stylesheet"]'))
            .map(l => `<link rel="stylesheet" href="${l.href}">`).join('\n');
        const iconSymbols = Array.from(nativeQSA.call(document, 'symbol[id^="icon-"]'))
            .map(s => s.outerHTML).join('');
        const bodyClass = document.body.className || '';

        // "Layout compacto" — só faz sentido pra sessão de Decks/Mixer/Efeitos,
        // que é a que costuma exigir rolagem numa janela destacada menor.
        // A preferência fica salva por sessão (grupo) no localStorage.
        const supportsCompact = group.id === 'decks';
        const compactKey = `mixmaster_popout_compact_${group.id}`;
        let compactOn = false;
        if (supportsCompact) {
            try { compactOn = localStorage.getItem(compactKey) === '1'; } catch (err) { /* ignora */ }
        }
        const compactBtnHtml = supportsCompact
            ? `<button type="button" class="popout-compact-btn" id="popout-compact-toggle" aria-pressed="${compactOn}">${compactOn ? '🗜 Compacto: Ligado' : '🗜 Layout compacto'}</button>`
            : '';

        doc.open();
        doc.write(`<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="UTF-8">
<title>MixMaster DJ — ${group.title}</title>
${styleLinks}
<style>
  html, body { margin:0; height:100%; }
  .popout-header {
    display:flex; align-items:center; justify-content:space-between; gap:12px;
    padding:10px 14px; background:var(--glass-bg, #1a1f2e);
    border-bottom:1px solid var(--glass-border, #2a3142); position:sticky; top:0; z-index:50;
  }
  .popout-header h1 { font-size:14px; margin:0; color:var(--text-primary, #fff); flex: 1 1 auto; min-width: 0; }
  .popout-header-actions { display:flex; align-items:center; gap:8px; flex-shrink:0; }
  .popout-reunir-btn {
    background:var(--accent-a, #00d4ff); border:none; color:#08131c; font-weight:600;
    padding:6px 12px; border-radius:6px; cursor:pointer; font-size:12px; white-space:nowrap;
  }
  .popout-compact-btn {
    background:transparent; border:1px solid var(--glass-border, #2a3142); color:var(--text-primary, #fff);
    padding:6px 12px; border-radius:6px; cursor:pointer; font-size:12px; white-space:nowrap;
  }
  .popout-compact-btn[aria-pressed="true"] {
    background:var(--accent-green, #00ff88); border-color:var(--accent-green, #00ff88); color:#08131c; font-weight:600;
  }
  /* Layout genérico do popout (Visualização / Decks) — a Sessão 3
     (Fila+Streaming+Biblioteca) tem seu próprio bloco estrutural logo
     abaixo, então esse aqui é explicitamente excluído com :not() pra
     nunca competir por especificidade com as regras de grid dela. */
  body:not(.popout-library) #popout-content { display:flex; flex-direction:column; gap:8px; padding:10px 12px; min-height:0; }
  main.workspace { overflow:auto; min-height:0; }
  body:not(.popout-library) #popout-content .bottom-dock { min-height:0; }

  /* --------------------------------------------------------------
     Sessão 3 destacada (Fila + Streaming + Biblioteca) — estrutura
     do "novo pai" definida aqui, inline e síncrona, para não depender
     do carregamento (nem da ordem de cascata) do styles.css externo.
     O styles.css ainda cuida da aparência fina dos cards; aqui só
     garantimos que ninguém colapsa numa coluna única espremida.
     -------------------------------------------------------------- */
  body.popout-library #popout-content {
    display: flex;
    flex-direction: column;
    gap: 24px;
    padding: 28px 32px;
    min-height: 0;
    box-sizing: border-box;
  }
  body.popout-library #popout-content .bottom-dock {
    display: grid;
    grid-template-columns: minmax(260px, 38%) 1fr;
    grid-template-rows: minmax(220px, 300px) minmax(0, 1fr);
    grid-template-areas:
      "streaming queue"
      "library   library";
    align-items: stretch;
    gap: 20px;
    min-height: calc(100vh - 132px);
  }
  body.popout-library #popout-content .dock-side-column {
    display: contents;
  }
  body.popout-library #popout-content .streaming-panel { grid-area: streaming; }
  body.popout-library #popout-content .queue-panel { grid-area: queue; }
  body.popout-library #popout-content .library-section { grid-area: library; }
  body.popout-library #popout-content .queue-panel,
  body.popout-library #popout-content .streaming-panel {
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    background: var(--bg-secondary, #171c27);
    border: 1px solid var(--border-color, #2a3142);
    border-radius: 16px;
    box-shadow: 0 14px 36px rgba(0, 0, 0, 0.34);
    overflow: hidden;
  }
  body.popout-library #popout-content .library-section {
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    background: var(--bg-tertiary, #10141c);
    border: 1px solid var(--border-color, #2a3142);
    border-radius: 16px;
    box-shadow: 0 14px 36px rgba(0, 0, 0, 0.34);
    overflow: hidden;
  }
  @media (max-width: 860px) {
    body.popout-library #popout-content .bottom-dock {
      grid-template-columns: 1fr;
      grid-template-rows: auto auto 1fr;
      grid-template-areas:
        "streaming"
        "queue"
        "library";
    }
  }
</style>
</head>
<body class="${bodyClass}${compactOn ? ' popout-compact' : ''}${group.id === 'library' ? ' popout-library' : ''}">
<svg xmlns="http://www.w3.org/2000/svg" style="display:none" aria-hidden="true">${iconSymbols}</svg>
<div class="app">
  <header class="popout-header">
    <h1>🎧 MixMaster DJ — ${group.title}</h1>
    <div class="popout-header-actions">
      ${compactBtnHtml}
      <button type="button" class="popout-reunir-btn" id="popout-reunir">Reunir à janela principal</button>
    </div>
  </header>
  <main class="workspace" style="padding:10px 12px;">
    <div id="popout-content"></div>
  </main>
</div>
<div id="notifications" class="notifications"></div>
</body>
</html>`);
        doc.close();

        doc.getElementById('popout-reunir')?.addEventListener('click', () => this.mergeGroup(group.id));

        if (supportsCompact) {
            const compactBtn = doc.getElementById('popout-compact-toggle');
            compactBtn?.addEventListener('click', () => {
                const active = doc.body.classList.toggle('popout-compact');
                compactBtn.setAttribute('aria-pressed', String(active));
                compactBtn.textContent = active ? '🗜 Compacto: Ligado' : '🗜 Layout compacto';
                try { localStorage.setItem(compactKey, active ? '1' : '0'); } catch (err) { /* localStorage indisponível */ }
            });
        }
    }

    // Encaminha teclado da janela destacada para a principal, para que
    // atalhos (espaço = play/pause, etc.) continuem funcionando com o
    // foco em qualquer uma das janelas.
    _bindPopoutForwarding(win) {
        ['keydown', 'keyup'].forEach(type => {
            win.document.addEventListener(type, (e) => {
                if (MixMaster.Utils.isTypingTarget(e.target)) return;
                const forwarded = new KeyboardEvent(type, {
                    key: e.key, code: e.code, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey,
                    altKey: e.altKey, metaKey: e.metaKey, repeat: e.repeat,
                    bubbles: true, cancelable: true
                });
                document.dispatchEvent(forwarded);
                if (MixMaster.Utils.isSpaceKey(e)) e.preventDefault();
            });
        });
    }

    _closeAllPopped() {
        Object.values(this.windows).forEach(w => {
            try { if (w && !w.closed) w.close(); } catch (err) { /* ignora */ }
        });
    }
};
