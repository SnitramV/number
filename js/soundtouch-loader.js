/**
 * Carrega SoundTouchJS (vendorizado localmente via node_modules) e expõe
 * globalmente para os decks (Key Lock / Master Tempo).
 *
 * Antes disto apontava para a CDN jsdelivr presa em @soundtouchjs/audio-worklet
 * 0.2.1 — uma versão antiga que NÃO exporta a classe `SoundTouchNode` (só
 * registra o AudioWorkletProcessor cru) e cujo dist/soundtouch-processor.js
 * nem existe nesse pacote (404). O resto do app (audio-engine.js, deck.js) já
 * era escrito contra a API de `SoundTouchNode`/`.register()` da versão 2.x —
 * ou seja, Key Lock nunca funcionava, com ou sem internet. Trocado pro pacote
 * local (package.json → dependencies, versão 2.1.1) que realmente tem essa API.
 */
const SOUNDTOUCH_PROCESSOR = 'node_modules/@soundtouchjs/audio-worklet/.dist/soundtouch-processor.js';

(async () => {
    try {
        const { SoundTouchNode } = await import(
            '../node_modules/@soundtouchjs/audio-worklet/.dist/index.js'
        );
        window.SoundTouchNode = SoundTouchNode;
        window.__soundTouchProcessorUrl = SOUNDTOUCH_PROCESSOR;
        window.dispatchEvent(new Event('soundtouch-ready'));
    } catch (err) {
        console.warn('SoundTouchJS não carregou — Key Lock indisponível:', err);
    }
})();
