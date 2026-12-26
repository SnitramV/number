const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const root = path.join(__dirname, '..');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'mixmaster-test-'));
const env = { ...process.env, MIXMASTER_TEST_PROFILE: profile };
if (process.argv.includes('--automix')) env.MIXMASTER_TEST_SUITE = 'automix';
delete env.ELECTRON_RUN_AS_NODE;
const result = spawnSync(require('electron'), [path.join(__dirname, 'electron-smoke.cjs')], {
    cwd: root, env, encoding: 'utf8', timeout: 180000, windowsHide: true
});
if (result.stdout) process.stdout.write(result.stdout);
if (result.stderr) process.stderr.write(result.stderr);
if (result.error) console.error(result.error.message);
if (path.dirname(profile) === os.tmpdir() && path.basename(profile).startsWith('mixmaster-test-')) {
    try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
    catch (error) { console.warn('Perfil temporário preservado:', error.message); }
}
process.exitCode = result.status ?? 1;
