const { spawnSync } = require('node:child_process');
const path = require('node:path');
const root = path.join(__dirname, '..');
const python = process.env.MIXMASTER_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
const local = path.join(root, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
function run(command, args) {
    const result = spawnSync(command, args, { cwd: root, stdio: 'inherit', windowsHide: true });
    if (result.error) console.error(result.error.message);
    if (result.status !== 0) process.exit(result.status || 1);
}
run(python, ['-m', 'venv', path.join(root, '.venv')]);
run(local, ['-m', 'pip', 'install', '-r', path.join(root, 'ai_engine', 'requirements.txt')]);
run(local, [path.join(root, 'ai_engine', 'analyzer.py'), '--check']);
