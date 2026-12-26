// ============================================================
// MixMaster DJ — Tela de Transições Aprendidas (learned-transitions-ui.js)
//
// Modal (aba Configurações → "Transições aprendidas") pra ensinar o Automix
// com um exemplo real: escolhe as duas faixas, solta o print do editor de
// crossfade (extraído automaticamente por
// js/transition-image-extractor.js — sem recorte manual) e/ou um trechinho
// de áudio (analisado via Python — ver ai_engine/analyzer.py
// #analyze_transition_clip), confere a curva detectada no desenho de
// prévia, e salva como uma entry de js/learned-transitions.js.
//
// Só a UI mora aqui — o modelo de dados e a lógica de busca/generalização
// vivem em learned-transitions.js (mesma separação de responsabilidade que
// mix-editor.js/playlists.js já usam).
// ============================================================
window.MixMaster = window.MixMaster || {};

MixMaster.LearnedTransitionsUI = class LearnedTransitionsUI {
    constructor(app) {
        this.app = app;

        this._imageFile = null;
        this._imageExtraction = null; // { out, in, coverage, matchedColor, ... } — ver transition-image-extractor.js
        this._audioFile = null;
        this._audioAnalysis = null;   // { bpm, duration_sec, beat_times } — ver analyzer.py#analyze_transition_clip
        this._durationTouchedByUser = false;

        this._el = document.getElementById('learned-transition-modal');
        this._fromSelect = document.getElementById('learned-from-track');
        this._toSelect = document.getElementById('learned-to-track');
        this._imageDrop = document.getElementById('learned-image-drop');
        this._imageInput = document.getElementById('learned-image-input');
        this._imageDropLabel = document.getElementById('learned-image-drop-label');
        this._audioDrop = document.getElementById('learned-audio-drop');
        this._audioInput = document.getElementById('learned-audio-input');
        this._audioDropLabel = document.getElementById('learned-audio-drop-label');
        this._statusEl = document.getElementById('learned-extraction-status');
        this._curveCanvas = document.getElementById('learned-curve-preview');
        this._durationInput = document.getElementById('learned-duration');
        this._labelInput = document.getElementById('learned-label');
        this._closeBtn = document.getElementById('learned-transition-modal-close');
        this._cancelBtn = document.getElementById('learned-transition-modal-cancel');
        this._saveBtn = document.getElementById('learned-transition-modal-save');
        this._addBtn = document.getElementById('btn-add-learned-transition');
        this._listEl = document.getElementById('learned-transitions-list');
    }

    init() {
        this._bindStaticEvents();
        this._renderList();
    }

    _bindStaticEvents() {
        this._addBtn?.addEventListener('click', () => this.open());
        this._closeBtn?.addEventListener('click', () => this.close());
        this._cancelBtn?.addEventListener('click', () => this.close());
        this._el?.addEventListener('click', (e) => {
            if (e.target === this._el) this.close(); // clique fora do painel
        });

        this._imageDrop?.addEventListener('click', () => this._imageInput?.click());
        this._audioDrop?.addEventListener('click', () => this._audioInput?.click());
        this._bindDropZone(this._imageDrop, 'image/', (file) => this._handleImageFile(file));
        this._bindDropZone(this._audioDrop, 'audio/', (file) => this._handleAudioFile(file));

        this._imageInput?.addEventListener('change', (e) => {
            const file = e.target.files?.[0];
            if (file) this._handleImageFile(file);
            this._imageInput.value = '';
        });
        this._audioInput?.addEventListener('change', (e) => {
            const file = e.target.files?.[0];
            if (file) this._handleAudioFile(file);
            this._audioInput.value = '';
        });

        // Se o usuário mexer na duração à mão, para de sobrescrever com o
        // valor detectado no áudio (ver _handleAudioFile).
        this._durationInput?.addEventListener('input', () => { this._durationTouchedByUser = true; });

        this._saveBtn?.addEventListener('click', () => this._save());
    }

    _bindDropZone(zoneEl, acceptPrefix, onFile) {
        if (!zoneEl) return;
        ['dragenter', 'dragover', 'dragleave', 'drop'].forEach((evt) => {
            zoneEl.addEventListener(evt, (e) => { e.preventDefault(); e.stopPropagation(); });
        });
        ['dragenter', 'dragover'].forEach((evt) => zoneEl.addEventListener(evt, () => zoneEl.classList.add('drag-over')));
        ['dragleave', 'drop'].forEach((evt) => zoneEl.addEventListener(evt, () => zoneEl.classList.remove('drag-over')));
        zoneEl.addEventListener('drop', (e) => {
            const file = Array.from(e.dataTransfer?.files || []).find((f) => f.type.startsWith(acceptPrefix));
            if (file) onFile(file);
            else MixMaster.Utils.showNotification('Arquivo não reconhecido', 'warning');
        });
    }

    open() {
        if (!this._el) return;
        this._reset();
        this._populateTrackSelects();
        this._el.classList.remove('hidden');
    }

    close() {
        this._el?.classList.add('hidden');
    }

    _reset() {
        this._imageFile = null;
        this._imageExtraction = null;
        this._audioFile = null;
        this._audioAnalysis = null;
        this._durationTouchedByUser = false;
        if (this._durationInput) this._durationInput.value = 8;
        if (this._labelInput) this._labelInput.value = '';
        if (this._imageDropLabel) this._imageDropLabel.textContent = '🖼️ Solte o print aqui (ou clique)';
        if (this._audioDropLabel) this._audioDropLabel.textContent = '🎧 Solte o trecho de áudio aqui (ou clique)';
        this._imageDrop?.classList.remove('learned-drop-filled');
        this._audioDrop?.classList.remove('learned-drop-filled');
        this._setStatus(null);
        this._clearCurvePreview();
    }

    _populateTrackSelects() {
        const tracks = this.app.library?.tracks || [];
        const placeholder = '<option value="" disabled selected>Selecione uma faixa…</option>';
        const options = tracks.map((t, i) => `<option value="${i}">${this._escapeHtml(t.fullName || t.name || 'Sem nome')}</option>`).join('');
        if (this._fromSelect) this._fromSelect.innerHTML = placeholder + options;
        if (this._toSelect) this._toSelect.innerHTML = placeholder + options;
    }

    _selectedTrack(selectEl) {
        const tracks = this.app.library?.tracks || [];
        const idx = selectEl?.value;
        if (idx === '' || idx == null) return null;
        return tracks[Number(idx)] || null;
    }

    async _handleImageFile(file) {
        this._imageFile = file;
        if (this._imageDropLabel) this._imageDropLabel.textContent = `🖼️ ${file.name}`;
        this._imageDrop?.classList.add('learned-drop-filled');
        this._setStatus('Analisando print…', 'info');

        try {
            const imageData = await MixMaster.TransitionImageExtractor.loadImageData(file);
            const extraction = MixMaster.TransitionImageExtractor.extractVolumeCurve(imageData);
            this._imageExtraction = extraction;

            if (!extraction.out || !extraction.in) {
                this._setStatus(
                    'Não encontrei uma curva de Volume clara nesse print (nenhuma cor cobriu a largura toda com confiança suficiente). Ainda dá pra salvar só com o áudio, ou tente outro print.',
                    'warn'
                );
                this._clearCurvePreview();
            } else {
                const pct = Math.round(extraction.coverage * 100);
                const level = extraction.coverage >= 0.6 ? 'ok' : 'warn';
                this._setStatus(`Curva de Volume detectada automaticamente (cobertura ${pct}%). Confira o desenho abaixo antes de salvar.`, level);
                this._drawCurvePreview(extraction);
            }
        } catch (err) {
            MixMaster.Logger?.error?.('learned-transitions-ui', 'Falha ao extrair curva do print', err, true);
            this._setStatus('Não consegui ler esse print. Tente outra imagem.', 'error');
            this._imageExtraction = null;
            this._clearCurvePreview();
        }
    }

    async _handleAudioFile(file) {
        this._audioFile = file;
        if (this._audioDropLabel) this._audioDropLabel.textContent = `🎧 ${file.name}`;
        this._audioDrop?.classList.add('learned-drop-filled');

        if (!window.electronAPI?.analyzeTransitionClip) {
            MixMaster.Utils.showNotification('Análise de áudio só funciona na versão desktop', 'warning');
            return;
        }

        const path = this._resolveElectronPath(file);
        if (!path) {
            MixMaster.Utils.showNotification('Não consegui achar o caminho real desse arquivo de áudio', 'warning');
            return;
        }

        this._setStatus('Analisando áudio (BPM/duração)…', 'info');
        try {
            const result = await window.electronAPI.analyzeTransitionClip(path);
            if (!result?.ok) {
                this._setStatus(`Falha ao analisar o áudio: ${result?.error || 'erro desconhecido'}`, 'error');
                return;
            }
            this._audioAnalysis = result.data;
            if (!this._durationTouchedByUser && this._durationInput && result.data.duration_sec > 0) {
                this._durationInput.value = result.data.duration_sec.toFixed(1);
            }
            const bpmTxt = result.data.bpm ? `${result.data.bpm} BPM` : 'BPM não detectado';
            this._setStatus(`Áudio analisado: ${bpmTxt}, ${result.data.duration_sec.toFixed(1)}s.`, 'ok');
        } catch (err) {
            this._setStatus('Falha ao analisar o áudio.', 'error');
        }
    }

    // Mesma bridge de library.js#_attachElectronPath (webUtils.getPathForFile
    // via preload) — precisa do caminho real no disco pra passar pro
    // processo Python, que roda no main process, não no renderer.
    _resolveElectronPath(file) {
        if (file._electronPath) return file._electronPath;
        if (window.electronAPI?.getPathForFile) {
            try {
                const p = window.electronAPI.getPathForFile(file);
                if (p) { file._electronPath = p; return p; }
            } catch (_) { /* arquivo sem caminho real (ex: só em memória) */ }
        }
        return null;
    }

    _setStatus(text, level) {
        if (!this._statusEl) return;
        if (!text) {
            this._statusEl.classList.add('hidden');
            return;
        }
        this._statusEl.textContent = text;
        this._statusEl.className = 'learned-extraction-status' + (level ? ` status-${level}` : '');
        this._statusEl.classList.remove('hidden');
    }

    _clearCurvePreview() {
        if (!this._curveCanvas) return;
        this._curveCanvas.classList.add('hidden');
        const ctx = this._curveCanvas.getContext('2d');
        ctx?.clearRect(0, 0, this._curveCanvas.width, this._curveCanvas.height);
    }

    // Desenho simples (duas polilinhas) só pra CONFERÊNCIA visual — não é o
    // painel de prévia completo do mix-editor (waveform.js), que reproduz
    // áudio de verdade; aqui é só "isto que eu detectei bate com o que você
    // via no print?", já que não há calibração manual como rede de
    // segurança nesta extração automática.
    _drawCurvePreview(extraction) {
        if (!this._curveCanvas) return;
        this._curveCanvas.classList.remove('hidden');
        const ctx = this._curveCanvas.getContext('2d');
        const w = this._curveCanvas.width, h = this._curveCanvas.height;
        ctx.clearRect(0, 0, w, h);

        const drawLine = (points, color) => {
            if (!points || points.length < 2) return;
            ctx.beginPath();
            ctx.strokeStyle = color;
            ctx.lineWidth = 2;
            points.forEach((v, i) => {
                const x = (i / (points.length - 1)) * w;
                const y = h - v * (h - 10) - 5;
                if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
            });
            ctx.stroke();
        };
        drawLine(extraction.out, '#00d4ff');
        drawLine(extraction.in, '#1ED760');

        ctx.font = '11px sans-serif';
        ctx.fillStyle = '#00d4ff';
        ctx.fillText('Saindo', 6, 14);
        ctx.fillStyle = '#1ED760';
        ctx.fillText('Entrando', 6, 28);
    }

    async _save() {
        const fromTrack = this._selectedTrack(this._fromSelect);
        const toTrack = this._selectedTrack(this._toSelect);
        if (!fromTrack || !toTrack) {
            MixMaster.Utils.showNotification('Escolha as duas faixas', 'warning');
            return;
        }
        if (fromTrack === toTrack) {
            MixMaster.Utils.showNotification('Escolha duas faixas diferentes', 'warning');
            return;
        }

        const durationSec = Math.max(0.5, Number(this._durationInput?.value) || 8);
        const hasCurve = !!(this._imageExtraction?.out && this._imageExtraction?.in);

        const entry = {
            fromTrack: {
                overrideKey: MixMaster.LearnedTransitions.overrideKey(fromTrack),
                fullName: fromTrack.fullName || fromTrack.name
            },
            toTrack: {
                overrideKey: MixMaster.LearnedTransitions.overrideKey(toTrack),
                fullName: toTrack.fullName || toTrack.name
            },
            pairFeatures: MixMaster.LearnedTransitions.toPairFeatures(fromTrack, toTrack),
            curves: { volume: hasCurve ? { out: this._imageExtraction.out, in: this._imageExtraction.in } : null },
            durationSec,
            matchedPreset: null,
            label: this._labelInput?.value.trim() || null,
            source: this._imageFile && this._audioFile ? 'both' : this._imageFile ? 'image' : this._audioFile ? 'audio' : 'manual',
            extractionCoverage: this._imageExtraction?.coverage ?? null
        };

        await MixMaster.LearnedTransitions.saveEntry(entry);
        MixMaster.Utils.showNotification('Transição aprendida salva — o Automix já pode usar esse par (ou pares parecidos)', 'success');
        this.close();
        this._renderList();
    }

    _renderList() {
        if (!this._listEl) return;
        const entries = MixMaster.LearnedTransitions.listEntries();
        if (entries.length === 0) {
            this._listEl.innerHTML = '<p class="learned-transitions-empty-hint">Nenhuma transição aprendida ainda.</p>';
            return;
        }

        this._listEl.innerHTML = entries.map((entry) => {
            const title = `${this._escapeHtml(entry.fromTrack?.fullName || '?')} → ${this._escapeHtml(entry.toTrack?.fullName || '?')}`;
            const meta = [
                entry.label ? this._escapeHtml(entry.label) : null,
                `${Number(entry.durationSec || 0).toFixed(1)}s`,
                entry.curves?.volume ? 'curva de Volume' : 'sem curva de imagem',
                entry.createdAt ? new Date(entry.createdAt).toLocaleDateString() : null
            ].filter(Boolean).join(' · ');
            return `
                <div class="learned-transition-row" data-id="${entry.id}">
                    <div class="learned-row-info">
                        <span class="learned-row-title">${title}</span>
                        <span class="learned-row-meta">${meta}</span>
                    </div>
                    <button type="button" class="learned-row-delete" data-id="${entry.id}" aria-label="Remover" title="Remover">✕</button>
                </div>
            `;
        }).join('');

        this._listEl.querySelectorAll('.learned-row-delete').forEach((btn) => {
            btn.addEventListener('click', async () => {
                await MixMaster.LearnedTransitions.deleteEntry(btn.dataset.id);
                MixMaster.Utils.showNotification('Transição aprendida removida', 'success', 1500);
                this._renderList();
            });
        });
    }

    _escapeHtml(text) {
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }
};
