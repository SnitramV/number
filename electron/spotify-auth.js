const crypto = require('crypto');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { shell, safeStorage } = require('electron');

const REDIRECT_URI = 'http://127.0.0.1:4387/callback';
const AUTH_URL = 'https://accounts.spotify.com/authorize';
const TOKEN_URL = 'https://accounts.spotify.com/api/token';
const SCOPES = [
    'playlist-read-private',
    'playlist-read-collaborative',
    'user-library-read'
].join(' ');

class SpotifyAuth {
    constructor(userDataPath) {
        this.userDataPath = userDataPath;
        this.clientIdPath = path.join(userDataPath, 'spotify-client-id.json');
        this.authPath = path.join(userDataPath, 'spotify-auth.json');
        this.clientId = null;
        this.tokens = null;
        this._loadClientId();
        this._loadTokens();
    }

    _loadClientId() {
        try {
            if (fs.existsSync(this.clientIdPath)) {
                const data = JSON.parse(fs.readFileSync(this.clientIdPath, 'utf8'));
                this.clientId = data.clientId || null;
            }
        } catch (err) {
            console.warn('Spotify client ID load:', err.message);
        }
        if (!this.clientId && process.env.SPOTIFY_CLIENT_ID) {
            this.clientId = process.env.SPOTIFY_CLIENT_ID;
        }
    }

    setClientId(clientId) {
        this.clientId = (clientId || '').trim() || null;
        try {
            if (this.clientId) {
                fs.writeFileSync(this.clientIdPath, JSON.stringify({ clientId: this.clientId }), 'utf8');
            } else if (fs.existsSync(this.clientIdPath)) {
                fs.unlinkSync(this.clientIdPath);
            }
        } catch (err) {
            console.warn('Spotify client ID save:', err.message);
        }
        return { ok: true };
    }

    getClientId() {
        return this.clientId;
    }

    _fallbackKeyPath() {
        return path.join(this.userDataPath, 'spotify-key.bin');
    }

    // Chave local só usada quando o Electron safeStorage não está
    // disponível (comum em Linux sem keyring/libsecret configurado).
    // Gerada uma vez e salva com permissão restrita ao dono do arquivo
    // (0600) — não é tão forte quanto a criptografia integrada ao SO
    // (Keychain/DPAPI/libsecret), já que a chave fica no disco ao lado do
    // dado cifrado, mas é estritamente melhor que o Base64 puro de antes,
    // que não era criptografia nenhuma: qualquer um que abrisse o arquivo
    // lia o refresh token direto em texto.
    _getOrCreateFallbackKey() {
        const keyPath = this._fallbackKeyPath();
        try {
            if (fs.existsSync(keyPath)) {
                return fs.readFileSync(keyPath);
            }
        } catch (err) {
            console.warn('Spotify fallback key load:', err.message);
        }
        const key = crypto.randomBytes(32);
        try {
            fs.writeFileSync(keyPath, key, { mode: 0o600 });
        } catch (err) {
            console.warn('Spotify fallback key save:', err.message);
        }
        return key;
    }

    _encryptFallback(value) {
        const key = this._getOrCreateFallbackKey();
        const iv = crypto.randomBytes(12);
        const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
        const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
        const authTag = cipher.getAuthTag();
        const packed = Buffer.concat([iv, authTag, ciphertext]).toString('base64');
        return { encrypted: 'aes-fallback', data: packed };
    }

    _decryptFallback(packedBase64) {
        const key = this._getOrCreateFallbackKey();
        const packed = Buffer.from(packedBase64, 'base64');
        const iv = packed.subarray(0, 12);
        const authTag = packed.subarray(12, 28);
        const ciphertext = packed.subarray(28);
        const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
        decipher.setAuthTag(authTag);
        return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    }

    _encrypt(value) {
        if (safeStorage.isEncryptionAvailable()) {
            return { encrypted: true, data: safeStorage.encryptString(value).toString('base64') };
        }
        // Sem criptografia do SO disponível — usa o fallback local com
        // AES-256-GCM em vez de só Base64 (que não protege nada contra
        // alguém lendo o arquivo diretamente).
        console.warn('Spotify: safeStorage indisponível neste sistema — usando criptografia local de fallback (menos forte que a do SO, mas real).');
        try {
            return this._encryptFallback(value);
        } catch (err) {
            console.warn('Spotify: fallback de criptografia falhou, salvando sem criptografar:', err.message);
            return { encrypted: false, data: Buffer.from(value, 'utf8').toString('base64') };
        }
    }

    _decrypt(stored) {
        if (!stored?.data) return null;

        if (stored.encrypted === true) {
            if (!safeStorage.isEncryptionAvailable()) {
                // Token foi salvo com criptografia do SO, mas o SO não
                // consegue mais decifrar (ex: ambiente/keyring mudou desde
                // então). Não existe forma de reverter isso sem a API do
                // SO — melhor forçar reconexão do que devolver lixo.
                console.warn('Spotify: token criptografado pelo SO, mas safeStorage não está mais disponível — será preciso reconectar.');
                return null;
            }
            return safeStorage.decryptString(Buffer.from(stored.data, 'base64'));
        }

        if (stored.encrypted === 'aes-fallback') {
            try {
                return this._decryptFallback(stored.data);
            } catch (err) {
                console.warn('Spotify: falha ao decifrar com a chave de fallback:', err.message);
                return null;
            }
        }

        // stored.encrypted === false: dado legado de versões anteriores a
        // esta correção, salvo só em Base64 sem nenhuma criptografia real.
        // Mantido pra não deslogar quem já tinha conectado antes.
        try {
            return Buffer.from(stored.data, 'base64').toString('utf8');
        } catch (err) {
            return null;
        }
    }

    _loadTokens() {
        try {
            if (!fs.existsSync(this.authPath)) return;
            const raw = JSON.parse(fs.readFileSync(this.authPath, 'utf8'));
            const refreshToken = this._decrypt(raw.refreshToken);
            const accessToken = raw.accessToken ? this._decrypt(raw.accessToken) : null;
            if (refreshToken) {
                this.tokens = {
                    refreshToken,
                    accessToken,
                    expiresAt: raw.expiresAt || 0,
                    displayName: raw.displayName || null,
                    userId: raw.userId || null
                };
            }
        } catch (err) {
            console.warn('Spotify tokens load:', err.message);
        }
    }

    _saveTokens() {
        if (!this.tokens?.refreshToken) {
            if (fs.existsSync(this.authPath)) fs.unlinkSync(this.authPath);
            return;
        }
        const payload = {
            refreshToken: this._encrypt(this.tokens.refreshToken),
            accessToken: this.tokens.accessToken ? this._encrypt(this.tokens.accessToken) : null,
            expiresAt: this.tokens.expiresAt,
            displayName: this.tokens.displayName,
            userId: this.tokens.userId
        };
        fs.writeFileSync(this.authPath, JSON.stringify(payload), 'utf8');
    }

    getStatus() {
        return {
            connected: !!this.tokens?.refreshToken,
            displayName: this.tokens?.displayName || null,
            userId: this.tokens?.userId || null,
            hasClientId: !!this.clientId
        };
    }

    logout() {
        this.tokens = null;
        try {
            if (fs.existsSync(this.authPath)) fs.unlinkSync(this.authPath);
        } catch (err) { /* ignore */ }
        return { ok: true };
    }

    _generateVerifier() {
        return crypto.randomBytes(64).toString('base64url');
    }

    _challengeFromVerifier(verifier) {
        return crypto.createHash('sha256').update(verifier).digest('base64url');
    }

    async startAuth() {
        if (!this.clientId) {
            return { ok: false, error: 'Configure o Client ID do Spotify nas configurações.' };
        }

        const codeVerifier = this._generateVerifier();
        const codeChallenge = this._challengeFromVerifier(codeVerifier);

        return new Promise((resolve) => {
            let settled = false;
            const finish = (result) => {
                if (settled) return;
                settled = true;
                clearTimeout(timeout);
                server.close();
                resolve(result);
            };

            const server = http.createServer(async (req, res) => {
                if (!req.url?.startsWith('/callback')) {
                    res.writeHead(404);
                    res.end();
                    return;
                }

                const url = new URL(req.url, REDIRECT_URI);
                const code = url.searchParams.get('code');
                const error = url.searchParams.get('error');

                if (error) {
                    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
                    res.end('<html><body><h2>Erro ao conectar Spotify</h2><p>Pode fechar esta janela.</p></body></html>');
                    finish({ ok: false, error: `Autorização negada: ${error}` });
                    return;
                }

                if (!code) {
                    res.writeHead(400);
                    res.end('Código ausente');
                    finish({ ok: false, error: 'Código de autorização ausente' });
                    return;
                }

                try {
                    const tokenResult = await this._exchangeCode(code, codeVerifier);
                    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
                    res.end('<html><body><h2>Spotify conectado!</h2><p>Pode fechar esta janela e voltar ao MixMaster.</p></body></html>');
                    finish(tokenResult);
                } catch (err) {
                    res.writeHead(500);
                    res.end('Erro interno');
                    finish({ ok: false, error: err.message });
                }
            });

            server.on('error', (err) => {
                if (err.code === 'EADDRINUSE') {
                    finish({
                        ok: false,
                        error: 'Porta 4387 em uso. Feche outros apps e tente novamente.'
                    });
                } else {
                    finish({ ok: false, error: `Servidor OAuth: ${err.message}` });
                }
            });

            server.listen(4387, '127.0.0.1', () => {
                const params = new URLSearchParams({
                    client_id: this.clientId,
                    response_type: 'code',
                    redirect_uri: REDIRECT_URI,
                    scope: SCOPES,
                    code_challenge_method: 'S256',
                    code_challenge: codeChallenge
                });
                shell.openExternal(`${AUTH_URL}?${params.toString()}`);
            });

            const timeout = setTimeout(() => {
                finish({ ok: false, error: 'Tempo esgotado. Tente conectar novamente.' });
            }, 120000);
        });
    }

    async _exchangeCode(code, codeVerifier) {
        const body = new URLSearchParams({
            client_id: this.clientId,
            grant_type: 'authorization_code',
            code,
            redirect_uri: REDIRECT_URI,
            code_verifier: codeVerifier
        });

        const res = await fetch(TOKEN_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: body.toString()
        });

        const data = await res.json();
        if (!res.ok) {
            throw new Error(data.error_description || data.error || 'Falha ao obter tokens');
        }

        this.tokens = {
            refreshToken: data.refresh_token,
            accessToken: data.access_token,
            expiresAt: Date.now() + (data.expires_in - 60) * 1000
        };

        await this._fetchProfile();
        this._saveTokens();
        return { ok: true, displayName: this.tokens.displayName };
    }

    async _refreshAccessToken() {
        if (!this.tokens?.refreshToken || !this.clientId) {
            throw new Error('Não conectado ao Spotify');
        }

        const body = new URLSearchParams({
            client_id: this.clientId,
            grant_type: 'refresh_token',
            refresh_token: this.tokens.refreshToken
        });

        const res = await fetch(TOKEN_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: body.toString()
        });

        const data = await res.json();
        if (!res.ok) {
            if (data.error === 'invalid_grant') {
                this.logout();
            }
            throw new Error(data.error_description || data.error || 'Falha ao renovar token');
        }

        this.tokens.accessToken = data.access_token;
        this.tokens.expiresAt = Date.now() + (data.expires_in - 60) * 1000;
        if (data.refresh_token) {
            this.tokens.refreshToken = data.refresh_token;
        }
        this._saveTokens();
        return this.tokens.accessToken;
    }

    async _fetchProfile() {
        const token = this.tokens.accessToken;
        const res = await fetch('https://api.spotify.com/v1/me', {
            headers: { Authorization: `Bearer ${token}` }
        });
        if (!res.ok) return;
        const profile = await res.json();
        this.tokens.displayName = profile.display_name || profile.id;
        this.tokens.userId = profile.id;
    }

    async getAccessToken() {
        if (!this.tokens?.refreshToken) {
            throw new Error('Não conectado ao Spotify');
        }
        if (!this.tokens.accessToken || Date.now() >= this.tokens.expiresAt) {
            return this._refreshAccessToken();
        }
        return this.tokens.accessToken;
    }
}

module.exports = { SpotifyAuth, REDIRECT_URI };
