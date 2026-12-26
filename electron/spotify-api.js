const SPOTIFY_API = 'https://api.spotify.com/v1';

// Hosts pra onde é seguro anexar o Bearer token do usuário. `getAllPages`
// usa `data.next` — uma URL COMPLETA que a própria Spotify devolve pra
// paginação — por isso `request()` precisa aceitar URL completa às vezes,
// não só path relativo. Mas aceitar QUALQUER URL completa sem checar o host
// significava que, se algo no processo renderer fosse comprometido por
// qualquer outra via (dependência maliciosa, etc.), esse bridge deixaria
// vazar o token de acesso do usuário pra um servidor arbitrário — bastava
// pedir pra "spotify:request" buscar uma URL de fora. Isso fecha essa porta
// sem quebrar a paginação legítima.
const SPOTIFY_ALLOWED_HOSTS = new Set(['api.spotify.com']);
const SPOTIFY_MAX_RETRIES = 3;

function isAllowedSpotifyUrl(urlStr) {
    try {
        const u = new URL(urlStr);
        return u.protocol === 'https:' && SPOTIFY_ALLOWED_HOSTS.has(u.hostname);
    } catch {
        return false;
    }
}

class SpotifyApi {
    constructor(auth) {
        this.auth = auth;
    }

    async request(path, options = {}, _retryCount = 0) {
        try { return await this._request(path, options, _retryCount); }
        catch (error) {
            return { ok: false, error: error.name === 'TimeoutError' ? 'Spotify não respondeu a tempo. Tente novamente.' : error.message };
        }
    }

    async _request(path, options = {}, _retryCount = 0) {
        if (typeof path !== 'string' || !path) return { ok: false, error: 'Caminho da API inválido' };
        const token = await this.auth.getAccessToken();
        let url;
        if (path.startsWith('http')) {
            if (!isAllowedSpotifyUrl(path)) {
                return { ok: false, error: 'URL de destino não permitida (fora de api.spotify.com).' };
            }
            url = path;
        } else {
            url = `${SPOTIFY_API}${path.startsWith('/') ? path : `/${path}`}`;
        }
        const res = await fetch(url, {
            signal: AbortSignal.timeout(20000),
            redirect: 'error',
            method: options.method || 'GET',
            headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/json',
                ...(options.headers || {})
            },
            body: options.body ? JSON.stringify(options.body) : undefined
        });

        // Rate limit: a Spotify manda 429 com um header Retry-After (em
        // segundos) quando o app pede rápido demais — comum ao importar uma
        // biblioteca/playlist grande (getAllPages pagina até 100 vezes).
        // Sem isto, uma dessas chamadas no meio de uma importação grande
        // falhava silenciosamente e interrompia o resto da importação.
        if (res.status === 429 && _retryCount < SPOTIFY_MAX_RETRIES) {
            const retryAfterHeader = parseInt(res.headers.get('retry-after'), 10);
            const waitSeconds = Number.isFinite(retryAfterHeader) ? Math.min(retryAfterHeader, 30) : 2 ** _retryCount;
            await new Promise(resolve => setTimeout(resolve, waitSeconds * 1000));
            return this.request(path, options, _retryCount + 1);
        }

        if (res.status === 204) return { ok: true, data: null };

        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            return {
                ok: false,
                status: res.status,
                error: data.error?.message || `Erro HTTP ${res.status}`
            };
        }
        return { ok: true, data };
    }

    async getAllPages(path, key = 'items') {
        const items = [];
        let url = path;
        let page = 0;

        while (url && page < 100) {
            const result = await this.request(url);
            if (!result.ok) return result;

            const data = result.data;
            if (!data || typeof data !== 'object') return { ok: false, error: 'Resposta de paginação inválida do Spotify' };
            if (Array.isArray(data[key])) {
                items.push(...data[key]);
            } else if (Array.isArray(data.items)) {
                items.push(...data.items);
            }

            url = data.next;
            page++;
        }

        if (url) return { ok: false, error: 'Limite de paginação do Spotify atingido. Nenhuma importação parcial foi aplicada.' };
        return { ok: true, data: items };
    }

    async getUserPlaylists() {
        return this.getAllPages('/me/playlists?limit=50');
    }

    async getPlaylistTracks(playlistId) {
        return this.getAllPages(`/playlists/${playlistId}/tracks?limit=100&additional_types=track`);
    }

    async getLikedTracks() {
        return this.getAllPages('/me/tracks?limit=50');
    }

    async getAudioAnalysis(trackId) {
        return this.request(`/audio-analysis/${trackId}`);
    }

    async getAudioFeatures(trackIds) {
        const features = [];
        const chunks = [];
        for (let i = 0; i < trackIds.length; i += 100) {
            chunks.push(trackIds.slice(i, i + 100));
        }

        for (const chunk of chunks) {
            if (chunk.length === 0) continue;
            const ids = chunk.join(',');
            const result = await this.request(`/audio-features?ids=${ids}`);
            if (!result.ok) return result;
            if (result.data?.audio_features) {
                features.push(...result.data.audio_features.filter(Boolean));
            }
        }

        return { ok: true, data: features };
    }
}

module.exports = { SpotifyApi };
