// YAMNet inference runs in a worker with the local TensorFlow.js WASM runtime.
// Runtime packages are installed by npm ci; models/yamnet is bundled with the app.
// npm run setup:model restores the official model with SHA-256 verification.
// External sources below are recovery fallbacks when a local asset is missing.
const localUrl = path => new URL(path, self.location.href).href;
const LOCAL_TFJS_SCRIPTS = [localUrl('../node_modules/@tensorflow/tfjs/dist/tf.min.js'), localUrl('../node_modules/@tensorflow/tfjs-backend-wasm/dist/tf-backend-wasm.min.js')];
const CDN_TFJS_SCRIPTS = [
    'https://cdn.jsdelivr.net/npm/@tensorflow/tfjs@4.22.0/dist/tf.min.js',
    'https://cdn.jsdelivr.net/npm/@tensorflow/tfjs-backend-wasm@4.22.0/dist/tf-backend-wasm.min.js'
];
const LOCAL_WASM_BASE = localUrl('../node_modules/@tensorflow/tfjs-backend-wasm/dist/');
const CDN_WASM_BASE = 'https://cdn.jsdelivr.net/npm/@tensorflow/tfjs-backend-wasm@4.22.0/dist/';
// Versão TF.js (GraphModel) do YAMNet publicada pelo Google no TF Hub.
// Apache 2.0, ~3.7M parâmetros, ~15MB, roda bem em CPU comum.
const LOCAL_MODEL_URL = localUrl('../models/yamnet/model.json');
const CDN_MODEL_URL = 'https://tfhub.dev/google/tfjs-model/yamnet/tfjs/1';
const EMBEDDING_DIM = 1024;
// YAMNet exige no mínimo ~0.975s (15600 amostras a 16kHz) de entrada.
const MIN_SAMPLES = 15600;

// importScripts é síncrono e lança se algum arquivo não existir/404 —
// isso é o que permite tentar o bundle local e cair pro CDN em caso de
// falha, sem precisar checar existência antes com fetch.
let usingLocalTfjs = false;
try {
    importScripts(...LOCAL_TFJS_SCRIPTS);
    usingLocalTfjs = true;
} catch (err) {
    importScripts(...CDN_TFJS_SCRIPTS);
}

let modelPromise = null;

// Confirma se o model.json local existe de fato antes de apontar o
// carregador do modelo pra ele — differente do importScripts acima,
// tf.loadGraphModel só falha "dentro" da promise (mais tarde, já com
// self.postMessage({type:'model-loading'}) disparado), então checar aqui
// evita mostrar "carregando" e falhar minutos depois por um 404 óbvio.
async function resolveModelSource() {
    if (usingLocalTfjs) {
        try {
            const res = await fetch(LOCAL_MODEL_URL, { method: 'HEAD' });
            if (res.ok) return { wasmBase: LOCAL_WASM_BASE, modelUrl: LOCAL_MODEL_URL, fromTFHub: false };
        } catch (err) {
            // segue pro CDN
        }
    }
    return { wasmBase: CDN_WASM_BASE, modelUrl: CDN_MODEL_URL, fromTFHub: true };
}

async function ensureModel() {
    if (modelPromise) return modelPromise;
    modelPromise = (async () => {
        self.postMessage({ type: 'model-loading' });
        const { wasmBase, modelUrl, fromTFHub } = await resolveModelSource();
        tf.wasm.setWasmPaths(wasmBase);
        tf.env().set('WASM_HAS_MULTITHREAD_SUPPORT', false);
        tf.wasm.setThreadsCount(1);
        if (!await tf.setBackend('wasm')) throw new Error('Backend WASM indisponível');
        await tf.ready();
        const model = await tf.loadGraphModel(modelUrl, { fromTFHub });
        // "Aquece" o modelo com uma entrada zerada — evita que a primeira
        // faixa real pague o custo de compilação dos kernels.
        tf.tidy(() => {
            const warm = model.predict(tf.zeros([MIN_SAMPLES]));
            (Array.isArray(warm) ? warm : [warm]).forEach(t => t.dispose());
        });
        self.postMessage({ type: 'model-ready', threads: tf.wasm.getThreadsCount() });
        return model;
    })().catch(err => {
        // Não deixa a falha "grudada" — a próxima faixa pode tentar de novo
        // (ex: CDN temporariamente indisponível).
        modelPromise = null;
        throw err;
    });
    return modelPromise;
}

// Calcula o embedding médio (pooled no tempo) de UMA janela de áudio.
function embedWindow(model, windowFloat32) {
    return tf.tidy(() => {
        let input = windowFloat32;
        if (input.length < MIN_SAMPLES) {
            const padded = new Float32Array(MIN_SAMPLES);
            padded.set(input);
            input = padded;
        }
        const waveform = tf.tensor1d(input);
        const output = model.predict(waveform);
        // YAMNet retorna [scores, embeddings, spectrogram]; usamos só o
        // embedding (1024-D por patch de ~0.96s) e fazemos mean-pooling
        // no eixo do tempo pra virar um único vetor por janela.
        const embeddings = Array.isArray(output) ? output[1] : output;
        const pooled = embeddings.mean(0);
        // Official YAMNet class indices: Speech (0), Singing..Humming
        // (24..32). Reuse this inference; never run an extra vocal model.
        // https://github.com/tensorflow/models/blob/master/research/audioset/yamnet/yamnet_class_map.csv
        const scores = Array.isArray(output) ? output[0].mean(0).arraySync() : [];
        const vocalScore = Math.max(0, ...[0,24,25,26,27,28,29,30,31,32].map(i=>scores[i] || 0));
        return { embedding: pooled.arraySync(), vocalScore };
    });
}

self.onmessage = async (e) => {
    const { id, windows, mode } = e.data;
    try {
        if (!Array.isArray(windows) || windows.length !== 1) throw new Error('Envie somente um trecho de áudio por vez');
        const model = await ensureModel();
        const observations = windows.map(w => embedWindow(model, w));
        const vectors = observations.map(value=>value.embedding);

        // mode 'sequence': usado pra detecção de estrutura (novelty curve) —
        // precisa do embedding de CADA janela, em ordem, não da média. A
        // média (comportamento padrão abaixo) só serve pra similaridade de
        // vibe entre faixas inteiras, onde um único vetor por faixa basta.
        if (mode === 'sequence') {
            self.postMessage({ type: 'result', id, ok: true, embeddings: vectors,
                vocalScores: observations.map(value=>value.vocalScore) });
            return;
        }

        const dim = vectors[0]?.length || EMBEDDING_DIM;
        const avg = new Float32Array(dim);
        for (const v of vectors) {
            for (let i = 0; i < dim; i++) avg[i] += v[i] / vectors.length;
        }
        self.postMessage({ type: 'result', id, ok: true, embedding: avg }, [avg.buffer]);
    } catch (err) {
        self.postMessage({ type: 'result', id, ok: false, error: err?.message || String(err) });
    }
};
