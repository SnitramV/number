window.MixMaster = window.MixMaster || {};

// Motor de áudio principal gerenciando o AudioContext
MixMaster.AudioEngine = class AudioEngine extends MixMaster.EventEmitter {
    constructor() {
        super();
        this.ctx = null; 
        this.masterGain = null;
        this.masterAnalyser = null;
        this.masterLimiter = null; 
        this.isReady = false;
    }
    
    // Inicializa o AudioContext (deve ser chamado a partir de uma interação do usuário)
    async init() {
        if (this.isReady) return;
        
        this.ctx = new (window.AudioContext || window.webkitAudioContext)({
            latencyHint: 'interactive',
            sampleRate: 44100
        });
        
        // Cria a cadeia master: masterGain -> masterLimiter -> masterAnalyser -> destination
        this.masterGain = this.ctx.createGain();
        this.masterLimiter = this.ctx.createDynamicsCompressor();
        
        // Configura o limitador: threshold -1dB, ratio 20:1, ataque rápido
        this.masterLimiter.threshold.value = -1;
        this.masterLimiter.knee.value = 0;
        this.masterLimiter.ratio.value = 20;
        this.masterLimiter.attack.value = 0.005;
        this.masterLimiter.release.value = 0.050;
        
        this.masterAnalyser = this.ctx.createAnalyser();
        this.masterAnalyser.fftSize = 2048;
        this.masterAnalyser.smoothingTimeConstant = 0.8;
        
        // Conecta a cadeia
        this.masterGain.connect(this.masterLimiter);
        this.masterLimiter.connect(this.masterAnalyser);
        this.masterAnalyser.connect(this.ctx.destination);
        
        // Inicia o ganho master
        this.setMasterVolume(80);
        
        this.isReady = true;
        this.emit('ready');
    }
    
    // Retoma o contexto se estiver suspenso
    async resume() { 
        if (this.ctx && this.ctx.state === 'suspended') {
            await this.ctx.resume(); 
        }
    }
    
    // Cria uma cadeia completa de nós de áudio para um deck
    createDeckChain() {
        if (!this.ctx) throw new Error("AudioContext não inicializado");
        
        const gainNode = this.ctx.createGain();
        const eqHigh = this.ctx.createBiquadFilter();
        const eqMid = this.ctx.createBiquadFilter();
        const eqLow = this.ctx.createBiquadFilter();
        const filterNode = this.ctx.createBiquadFilter();
        const volumeNode = this.ctx.createGain();
        const analyserNode = this.ctx.createAnalyser();
        const crossfaderGain = this.ctx.createGain();
        
        // Configuração de EQs
        eqHigh.type = 'highshelf';
        eqHigh.frequency.value = 3000;
        
        eqMid.type = 'peaking';
        eqMid.frequency.value = 1000;
        eqMid.Q.value = 1;
        
        eqLow.type = 'lowshelf';
        eqLow.frequency.value = 250;
        
        // Configuração do Filtro
        filterNode.type = 'lowpass';
        filterNode.frequency.value = 20000; 
        
        // Analyser
        analyserNode.fftSize = 2048;
        
        // Conecta a cadeia
        gainNode.connect(eqHigh);
        eqHigh.connect(eqMid);
        eqMid.connect(eqLow);
        eqLow.connect(filterNode);
        filterNode.connect(volumeNode);
        volumeNode.connect(analyserNode);
        analyserNode.connect(crossfaderGain);
        
        return {
            gainNode,
            eqHigh,
            eqMid,
            eqLow,
            filterNode,
            volumeNode,
            analyserNode,
            crossfaderGain,
            input: gainNode,
            output: crossfaderGain
        };
    }
    
    // Decodifica um arquivo de áudio
    async decodeAudio(arrayBuffer) {
        if (!this.ctx) throw new Error("AudioContext não inicializado");
        return await this.ctx.decodeAudioData(arrayBuffer);
    }
    
    // Retorna o tempo atual do contexto
    get currentTime() { 
        return this.ctx ? this.ctx.currentTime : 0; 
    }
    
    // Define o volume master (0-150 map to gain)
    setMasterVolume(value) {
        if (!this.masterGain) return;
        const gain = value / 100;
        this.masterGain.gain.setTargetAtTime(gain, this.currentTime, 0.01);
    }
    
    // Obtém dados de nível master
    getMasterLevel() {
        if (!this.masterAnalyser) return { rms: 0, peak: 0, isClipping: false };
        
        const dataArray = new Uint8Array(this.masterAnalyser.frequencyBinCount);
        this.masterAnalyser.getByteTimeDomainData(dataArray);
        
        let sum = 0;
        let peak = 0;
        for (let i = 0; i < dataArray.length; i++) {
            const val = (dataArray[i] - 128) / 128;
            const absVal = Math.abs(val);
            sum += absVal * absVal;
            if (absVal > peak) peak = absVal;
        }
        
        const rms = Math.sqrt(sum / dataArray.length);
        return { rms, peak, isClipping: peak > 0.99 };
    }
};
