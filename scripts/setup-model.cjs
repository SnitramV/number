const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const tar = require('tar');

(async () => {
    const url = 'https://www.kaggle.com/api/v1/models/google/yamnet/tfJs/tfjs/1/download';
    const response = await fetch(url, { signal: AbortSignal.timeout(120000) });
    if (!response.ok) throw new Error(`Download YAMNet: HTTP ${response.status}`);
    const data = Buffer.from(await response.arrayBuffer());
    const expected = '604467f7ce0900a27a05f274c7e7a46effbb936788a7cee84648238de5c97c82';
    if (createHash('sha256').update(data).digest('hex') !== expected) throw new Error('O checksum do modelo YAMNet não corresponde à versão validada');
    const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'mixmaster-model-'));
    const archive = path.join(temp, 'model.tar.gz');
    const destination = path.join(__dirname, '..', 'models', 'yamnet');
    try {
        await fs.writeFile(archive, data); await fs.mkdir(destination, { recursive: true });
        const allowed = new Set(['model.json', ...Array.from({ length: 4 }, (_, i) => `group1-shard${i + 1}of4.bin`)]);
        await tar.x({ file: archive, cwd: destination, filter: (name, entry) => allowed.has(name) && entry.type === 'File' });
        for (const file of allowed) await fs.access(path.join(destination, file));
        console.log('Modelo YAMNet local instalado e verificado.');
    } finally { await fs.rm(temp, { recursive: true, force: true }); }
})().catch(error => { console.error(error.message); process.exitCode = 1; });
