// ============================================================
// MixMaster DJ — Automix OSD (debug visual de Pre-Scheduling)
// ============================================================
window.MixMaster = window.MixMaster || {};

MixMaster.AutomixOSD = class AutomixOSD {
    constructor() {
        this._el = document.getElementById('automix-osd');
        this._statusEl = document.getElementById('automix-osd-status');
        this._tickId = null;
        this._state = null;
        this._hideTimer = null;

        this._fields = {
            outroStart: document.getElementById('osd-outro-start'),
            introStart: document.getElementById('osd-intro-start'),
            currentPlayable: document.getElementById('osd-current-playable'),
            timeUntilMs: document.getElementById('osd-time-until-ms'),
            scheduleAt: document.getElementById('osd-schedule-at'),
            ctxNow: document.getElementById('osd-ctx-now'),
            transitionDuration: document.getElementById('osd-transition-duration'),
            playbackRate: document.getElementById('osd-playback-rate'),
            crossfadeEndAt: document.getElementById('osd-crossfade-end'),
            driftMs: document.getElementById('osd-drift-ms')
        };

        this._el?.querySelector('.automix-osd-close')?.addEventListener('click', () => this.hide());
    }

    showSchedule(payload) {
        if (!this._el) return;

        clearTimeout(this._hideTimer);
        this._state = payload;
        this._setStatus(payload.immediate ? 'FIRING' : 'SCHEDULED');
        this._el.classList.remove('hidden');
        this._render();
        this._startTick();
    }

    setStatus(status) {
        this._setStatus(status);
    }

    hide() {
        this._stopTick();
        clearTimeout(this._hideTimer);
        this._state = null;
        this._el?.classList.add('hidden');
        this._setStatus('IDLE');
    }

    hideAfter(ms = 4000) {
        clearTimeout(this._hideTimer);
        this._hideTimer = setTimeout(() => this.hide(), ms);
    }

    _setStatus(status) {
        if (!this._statusEl) return;
        this._statusEl.textContent = status;
        this._statusEl.dataset.status = status;
    }

    _startTick() {
        this._stopTick();
        const tick = () => {
            if (!this._state) return;
            this._render();
            this._tickId = requestAnimationFrame(tick);
        };
        this._tickId = requestAnimationFrame(tick);
    }

    _stopTick() {
        if (this._tickId != null) {
            cancelAnimationFrame(this._tickId);
            this._tickId = null;
        }
    }

    _fmtSec(value, digits = 4) {
        if (value == null || Number.isNaN(value)) return '—';
        return `${Number(value).toFixed(digits)}s`;
    }

    _fmtMs(value) {
        if (value == null || Number.isNaN(value)) return '—';
        return `${Number(value).toFixed(2)} ms`;
    }

    _setField(key, text, highlight = false) {
        const el = this._fields[key];
        if (!el) return;
        el.textContent = text;
        el.classList.toggle('osd-highlight', highlight);
    }

    _render() {
        const s = this._state;
        if (!s) return;

        const outDeck = s.outDeck;
        const engine = s.engine;
        const ctxNow = engine?.currentTime ?? 0;
        const currentPlayable = outDeck?.getCurrentTime?.() ?? 0;
        const rate = s.rate || 1;

        let timeUntilSec = (s.outroStart - currentPlayable) / Math.max(rate, 0.01);
        if (timeUntilSec < 0) timeUntilSec = 0;
        const timeUntilMs = timeUntilSec * 1000;

        const expectedCtxNow = s.ctxNowAtSchedule + (s.initialTimeUntilSec - timeUntilSec);
        const driftMs = (ctxNow - expectedCtxNow) * 1000;

        this._setField('outroStart', this._fmtSec(s.outroStart));
        this._setField('introStart', this._fmtSec(s.introStart));
        this._setField('currentPlayable', this._fmtSec(currentPlayable));
        this._setField('timeUntilMs', this._fmtMs(timeUntilMs), timeUntilMs <= 500);
        this._setField('scheduleAt', this._fmtSec(s.scheduleAt));
        this._setField('ctxNow', this._fmtSec(ctxNow));
        this._setField('transitionDuration', this._fmtSec(s.duration));
        this._setField('playbackRate', Number(rate).toFixed(4));
        this._setField('crossfadeEndAt', this._fmtSec(s.endAt));
        this._setField('driftMs', this._fmtMs(driftMs));

        if (timeUntilMs <= 0 && this._statusEl?.dataset.status === 'SCHEDULED') {
            this._setStatus('FIRING');
        }
    }
};
