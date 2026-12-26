window.MixMaster = window.MixMaster || {};

// Classe EventEmitter simples para comunicação desacoplada
MixMaster.EventEmitter = class EventEmitter {
    constructor() {
        this._events = {};
    }

    on(event, fn) {
        if (!this._events[event]) {
            this._events[event] = [];
        }
        this._events[event].push(fn);
    }

    off(event, fn) {
        if (this._events[event]) {
            this._events[event] = this._events[event].filter(cb => cb !== fn);
        }
    }

    emit(event, ...args) {
        if (this._events[event]) {
            this._events[event].forEach(fn => fn(...args));
        }
    }
};

// Funções utilitárias
MixMaster.Utils = {
    // Formata segundos para o formato 'M:SS'
    formatTime(seconds) {
        if (isNaN(seconds)) return '0:00';
        const m = Math.floor(seconds / 60);
        const s = Math.floor(seconds % 60);
        return `${m}:${s.toString().padStart(2, '0')}`;
    },

    // Converte decibéis para ganho linear
    dbToGain(db) {
        return Math.pow(10, db / 20);
    },

    // Converte ganho linear para decibéis
    gainToDb(gain) {
        return 20 * Math.log10(Math.max(gain, 0.00001));
    },

    // Limita um valor entre um mínimo e um máximo
    clamp(value, min, max) {
        return Math.min(Math.max(value, min), max);
    },

    // Interpolação linear
    lerp(a, b, t) {
        return a + (b - a) * t;
    },

    // Mapeia um valor de um intervalo para outro
    mapRange(value, inMin, inMax, outMin, outMax) {
        return outMin + ((value - inMin) / (inMax - inMin)) * (outMax - outMin);
    },

    // Gera uma string de ID aleatória
    generateId() {
        return Math.random().toString(36).substring(2, 9);
    },

    // Mostra uma notificação na tela
    showNotification(message, type = 'info', duration = 3000) {
        const container = document.getElementById('notifications');
        if (!container) return;
        const notif = document.createElement('div');
        notif.className = `notification notification-${type}`;
        notif.innerText = message;
        container.appendChild(notif);
        setTimeout(() => {
            if (notif.parentNode) notif.parentNode.removeChild(notif);
        }, duration);
    },

    iconHtml(name, className = 'icon icon-sm') {
        return `<svg class="${className}" aria-hidden="true"><use href="#icon-${name}"/></svg>`;
    },

    setPlayButtonState(btn, playing) {
        if (!btn) return;
        btn.classList.toggle('is-playing', !!playing);
        btn.setAttribute('aria-label', playing ? 'Pausar' : 'Tocar');
    },

    isTypingTarget(el) {
        if (!el) return false;
        const tag = el.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
        return el.isContentEditable;
    },

    isSpaceKey(e) {
        return e.key === ' ' || e.key === 'Spacebar' || e.code === 'Space';
    },

    // Roda de Camelot para compatibilidade de tons
    CAMELOT_WHEEL: {
        '8B': 'C', '3B': 'Db', '10B': 'D', '5B': 'Eb', '12B': 'E', '7B': 'F',
        '2B': 'F#', '9B': 'G', '4B': 'Ab', '11B': 'A', '6B': 'Bb', '1B': 'B',
        '5A': 'Cm', '12A': 'C#m', '7A': 'Dm', '2A': 'Ebm', '9A': 'Em', '4A': 'Fm',
        '11A': 'F#m', '6A': 'Gm', '1A': 'G#m', '8A': 'Am', '3A': 'Bbm', '10A': 'Bm'
    },

    // Verifica se dois tons são harmonicamente compatíveis
    areKeysCompatible(key1, key2) {
        if (!key1 || !key2) return false;
        if (key1 === key2) return true;
        
        const parseKey = (k) => ({ num: parseInt(k), letter: k.slice(-1) });
        const k1 = parseKey(key1);
        const k2 = parseKey(key2);
        
        if (isNaN(k1.num) || isNaN(k2.num)) return false;

        const diff = Math.abs(k1.num - k2.num);
        const isNeighbor = diff === 1 || diff === 11;
        const isSameMode = k1.letter === k2.letter;
        const isRelative = (k1.num === k2.num) && (k1.letter !== k2.letter);

        return (isNeighbor && isSameMode) || isRelative;
    },

    // Retorna uma cor para o tom
    getKeyColor(key) {
        const colors = {
            '1': '#00ffd5', '2': '#00ff44', '3': '#7bff00', '4': '#eeff00',
            '5': '#ffbb00', '6': '#ff6600', '7': '#ff0000', '8': '#ff0077',
            '9': '#ff00cc', '10': '#aa00ff', '11': '#2200ff', '12': '#0088ff'
        };
        const num = parseInt(key);
        return colors[num] || '#ffffff';
    },

    // Similaridade de cosseno entre dois vetores de embedding (ex: YAMNet).
    // Retorna null se qualquer um dos dois faltar ou tiver dimensão diferente
    // — quem chama trata null como "sem dado de vibe, não soma nada ao score".
    cosineSimilarity(a, b) {
        if (!a || !b || a.length !== b.length) return null;
        let dot = 0, normA = 0, normB = 0;
        for (let i = 0; i < a.length; i++) {
            dot += a[i] * b[i];
            normA += a[i] * a[i];
            normB += b[i] * b[i];
        }
        if (normA === 0 || normB === 0) return null;
        return dot / (Math.sqrt(normA) * Math.sqrt(normB));
    },

    updateSpotifyRangeProgress(slider) {
        if (!slider) return;
        const min = parseFloat(slider.min) || 0;
        const max = parseFloat(slider.max) || 100;
        const val = parseFloat(slider.value);
        const pct = max === min ? 0 : ((val - min) / (max - min)) * 100;
        slider.style.setProperty('--range-progress', `${pct}%`);
    }
};

// Logging centralizado — evita erros silenciosos
MixMaster.Logger = {
    _emit(level, module, message, err) {
        const tag = `[MixMaster:${module}]`;
        if (err !== undefined) {
            console[level](tag, message, err);
        } else {
            console[level](tag, message);
        }
    },

    debug(module, message, err) {
        this._emit('debug', module, message, err);
    },

    info(module, message, err) {
        this._emit('info', module, message, err);
    },

    warn(module, message, err, notify = false) {
        this._emit('warn', module, message, err);
        if (notify) MixMaster.Utils.showNotification(message, 'warning');
    },

    error(module, message, err, notify = false) {
        this._emit('error', module, message, err);
        if (notify) MixMaster.Utils.showNotification(message, 'error');
    }
};
