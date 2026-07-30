const SPOTIFY_API = 'https://api.spotify.com/v1';

class SpotifyApi {
    constructor(auth) {
        this.auth = auth;
    }

    async request(path, options = {}) {
        const token = await this.auth.getAccessToken();
        const url = path.startsWith('http')
            ? path
            : `${SPOTIFY_API}${path.startsWith('/') ? path : `/${path}`}`;
        const res = await fetch(url, {
            method: options.method || 'GET',
            headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/json',
                ...(options.headers || {})
            },
            body: options.body ? JSON.stringify(options.body) : undefined
        });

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
            if (Array.isArray(data[key])) {
                items.push(...data[key]);
            } else if (Array.isArray(data.items)) {
                items.push(...data.items);
            }

            url = data.next;
            page++;
        }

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
