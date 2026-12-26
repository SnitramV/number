// ============================================================
// MixMaster DJ — Spotify Track Matcher (spotify-matcher.js)
// Casa faixas Spotify com arquivos locais da biblioteca
// ============================================================
window.MixMaster = window.MixMaster || {};

MixMaster.SpotifyMatcher = {
    CAMELOT_MAJOR: ['8B', '3B', '10B', '5B', '12B', '7B', '2B', '9B', '4B', '11B', '6B', '1B'],
    CAMELOT_MINOR: ['5A', '12A', '7A', '2A', '9A', '4A', '11A', '6A', '1A', '8A', '3A', '10A'],

    spotifyKeyToCamelot(key, mode) {
        if (key == null || key < 0 || mode == null) return null;
        const idx = key % 12;
        return mode === 1 ? this.CAMELOT_MAJOR[idx] : this.CAMELOT_MINOR[idx];
    },

    normalize(str) {
        if (!str) return '';
        return str
            .toLowerCase()
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/\([^)]*\)/g, ' ')
            .replace(/\[[^\]]*\]/g, ' ')
            .replace(/\b(feat\.?|ft\.?|featuring|vs\.?|with)\b.*$/gi, '')
            .replace(/[^\w\s]/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
    },

    parseLocalFilename(name) {
        const base = (name || '').replace(/\.[^.]+$/, '');
        const parts = base.split(/\s[-–—]\s/);
        if (parts.length >= 2) {
            return { artist: this.normalize(parts[0]), title: this.normalize(parts.slice(1).join(' ')) };
        }
        return { artist: '', title: this.normalize(base) };
    },

    scoreMatch(spotifyTrack, localTrack) {
        let score = 0;

        if (spotifyTrack.isrc && localTrack.isrc && spotifyTrack.isrc === localTrack.isrc) {
            return 100;
        }

        const spArtists = (spotifyTrack.artists || []).map(a => this.normalize(a)).filter(Boolean);
        const spTitle = this.normalize(spotifyTrack.name);
        const local = this.parseLocalFilename(localTrack.fullName || localTrack.name);

        if (spTitle && local.title) {
            if (spTitle === local.title) score += 50;
            else if (spTitle.includes(local.title) || local.title.includes(spTitle)) score += 35;
            else {
                const spWords = spTitle.split(' ');
                const localWords = local.title.split(' ');
                const overlap = spWords.filter(w => w.length > 2 && localWords.includes(w)).length;
                score += Math.min(overlap * 8, 30);
            }
        }

        if (spArtists.length && local.artist) {
            for (const artist of spArtists) {
                if (artist === local.artist) { score += 30; break; }
                if (local.artist.includes(artist) || artist.includes(local.artist)) { score += 20; break; }
            }
        }

        if (spotifyTrack.duration && localTrack.duration) {
            const diff = Math.abs(spotifyTrack.duration - localTrack.duration);
            if (diff <= 2) score += 15;
            else if (diff <= 5) score += 8;
        }

        return score;
    },

    findBestMatch(spotifyTrack, libraryTracks, minScore = 55) {
        let best = null;
        let bestScore = 0;

        for (const local of libraryTracks) {
            if (!local.audioBuffer && !local.filePath) continue;
            const score = this.scoreMatch(spotifyTrack, local);
            if (score > bestScore) {
                bestScore = score;
                best = local;
            }
        }

        if (bestScore >= minScore) {
            return { track: best, score: bestScore };
        }
        return null;
    },

    applyMatch(registryEntry, localTrack) {
        registryEntry.matchStatus = 'matched';
        registryEntry.localTrackId = localTrack.id;
        registryEntry.filePath = localTrack.filePath || null;

        if (registryEntry.bpm && registryEntry.bpm > 0) {
            localTrack.bpm = registryEntry.bpm;
        }
        if (registryEntry.key) {
            localTrack.key = registryEntry.key;
            // Dado real da Spotify — não é mais uma estimativa, então não
            // faz sentido carregar a confiança da detecção local antiga.
            localTrack.keyConfidence = null;
        }
        if (registryEntry.energy != null) {
            localTrack.energy = registryEntry.energy;
        }
        localTrack.spotifyId = registryEntry.spotifyId;
        localTrack.spotifyMeta = {
            artists: registryEntry.artists,
            album: registryEntry.album,
            imageUrl: registryEntry.imageUrl
        };
    },

    rematchAll(app) {
        const pm = app.playlists;
        const library = app.library;
        if (!pm || !library) return 0;

        let matched = 0;
        for (const entry of pm.trackRegistry.values()) {
            if (entry.source !== 'spotify' || entry.matchStatus === 'matched') continue;
            const result = this.findBestMatch(entry, library.tracks);
            if (result) {
                this.applyMatch(entry, result.track);
                matched++;
            }
        }

        if (matched > 0) {
            pm._saveToStorage();
            pm._renderSidebar();
            pm._renderActivePlaylist();
        }
        return matched;
    }
};
