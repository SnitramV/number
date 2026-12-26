// Windows can hold a freshly modified executable while scanning it. Retry
// only failed opens; never skip resource editing, integrity metadata or signing.
module.exports = async function beforePack(context) {
    if (context.electronPlatformName !== 'win32') return;
    const editor = require('app-builder-lib/out/util/resEdit');
    if (editor.mixmasterRetryInstalled) return;
    editor.mixmasterRetryInstalled = true;
    const edit = editor.editWindowsResources;
    editor.editWindowsResources = async options => {
        for (let attempt = 0; ; attempt++) {
            try { return await edit(options); }
            catch (error) {
                if (attempt >= 20 || error.syscall !== 'open' || !['EBUSY', 'EACCES', 'EPERM'].includes(error.code)) throw error;
                if (attempt === 0) console.log('Aguardando o Windows liberar o executável para atualizar os recursos…');
                await new Promise(resolve => setTimeout(resolve, Math.min(1000, 250 * (attempt + 1))));
            }
        }
    };
};
