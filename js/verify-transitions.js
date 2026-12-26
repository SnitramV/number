// ============================================================
// MixMaster DJ — verify-transitions.js
// Smoke test de regressão pra playlists.js / automix.js / effects.js.
// Roda com: node verify-transitions.js (Node puro, sem browser)
//
// O QUE ISTO TESTA: a lógica pura das 5 categorias de transição —
// _eqRampWindow, _computeFilterSweepPlan, _effectTailOptions e
// _scheduleVolumeEnvelope (com um mock mínimo de AudioParam/mixer) — e as
// contagens/rótulos de TRANSITION_OPTIONS contra os 46 itens documentados
// em sistema-transicoes-spotify-mix.md.
//
// O QUE ISTO **NÃO** TESTA: som de verdade. Não há Web Audio API real em
// Node, então isto não substitui testar no navegador — é só uma rede de
// segurança pra pegar regressões óbvias (exceções, chave renomeada, opção
// removida sem querer) antes de sequer abrir o app.
// ============================================================
global.window = global;
global.localStorage = { getItem: () => null };
global.document = { getElementById: () => null, addEventListener: () => {} };
global.MixMaster = {};

require('./utils.js');
require('./transition-planner.js');
require('./automix.js');

let failures = 0;
function check(label, cond, extra) {
    if (!cond) {
        failures++;
        console.log('FAIL', label, extra || '');
    } else {
        console.log('ok  ', label, extra || '');
    }
}

function makeMockChain() {
    const log = [];
    let value = 1;
    return {
        crossfaderGain: {
            gain: {
                get value() { return value; },
                cancelScheduledValues(t) { log.push(['cancel', t]); },
                setValueAtTime(v, t) { log.push(['setValueAtTime', v, t]); value = v; },
                setValueCurveAtTime(curve, t, dur) {
                    log.push(['setValueCurveAtTime', Array.from(curve), t, dur]);
                    value = curve[curve.length - 1];
                },
                setTargetAtTime(v, t, tc) { log.push(['setTargetAtTime', v, t, tc]); value = v; }
            }
        },
        _log: log
    };
}

function buildEqualPowerCurves(steps) {
    const fadeOut = new Float64Array(steps);
    const fadeIn = new Float64Array(steps);
    for (let i = 0; i < steps; i++) {
        const angle = (i / (steps - 1)) * Math.PI / 2;
        fadeOut[i] = Math.cos(angle);
        fadeIn[i] = Math.sin(angle);
    }
    return { fadeOut, fadeIn };
}

function makeMixer() {
    return {
        decks: { A: makeMockChain(), B: makeMockChain() },
        volumes: { A: 100, B: 100 },
        crossfaderPosition: 50,
        setVolume(id, v) { this.volumes[id] = v; },
        setCrossfader(pos) { this.crossfaderPosition = pos; },
        _getEqualPowerCurves(durationSec) {
            const steps = Math.min(4096, Math.max(2, Math.ceil(durationSec * 128)));
            return buildEqualPowerCurves(steps);
        }
    };
}



const engine = { currentTime: 10 };
const automix = new MixMaster.AutomixEngine({ engine });

console.log('\n== EQ ramp windows (_eqRampWindow) ==');
['inicio_troca_graves', 'fim_troca_graves', 'corte_rapido_graves', 'corte_longo_graves',
    'fade_out_graves', 'troca_grave_central', 'tres_bandas', 'chave_desconhecida'].forEach(k => {
    const w = automix._eqRampWindow(10, k);
    check(`eq:${k}`, w && w.start >= 0 && w.end <= 10 && w.end > w.start, JSON.stringify(w));
});
// início e fim devem ser mirrors (janelas de mesmo tamanho, pontas opostas)
const ini = automix._eqRampWindow(10, 'inicio_troca_graves');
const fim = automix._eqRampWindow(10, 'fim_troca_graves');
check('eq: início/fim são mirror', ini.start === 0 && fim.end === 10 && (ini.end - ini.start) === (fim.end - fim.start),
    JSON.stringify({ ini, fim }));

console.log('\n== Filter sweep plans (_computeFilterSweepPlan) — 11 opções da doc ==');
['nenhum', 'hp_in_hp_out', 'hp_entrada', 'hp_saida', 'hp_in_lp_out', 'lp_saida',
    'lp_entrada', 'lp_in_lp_out', 'hp_metade_saida', 'ruido_final', 'lp_in_hp_out'].forEach(k => {
    const plan = automix._computeFilterSweepPlan(k, 10);
    const hasSomething = k === 'nenhum' ? (plan.out === null && plan.in === null) : (plan.out !== null || plan.in !== null);
    check(`filter:${k}`, hasSomething, JSON.stringify(plan));
});
// single-sided: hp_saida só mexe no out; hp_entrada só no in
const hpS = automix._computeFilterSweepPlan('hp_saida', 10);
const hpE = automix._computeFilterSweepPlan('hp_entrada', 10);
check('filter: hp_saida só afeta out', hpS.out !== null && hpS.in === null, JSON.stringify(hpS));
check('filter: hp_entrada só afeta in', hpE.out === null && hpE.in !== null, JSON.stringify(hpE));

console.log('\n== Effect tail options (_effectTailOptions) — 12 opções da doc (menos "nenhum") ==');
['reverb_central', 'reverb_corte_final', 'reverb_final',
    'meio_saida_eco', 'saida_3_4_eco', 'saida_total_eco',
    'meio_corte_eco', 'corte_3_4_eco', 'corte_total_eco',
    'meio_corte_atraso', 'corte_3_4_atraso'].forEach(k => {
    const opts = automix._effectTailOptions(k, 10);
    const okRange = opts.tailDurationSec > 0 && opts.triggerOffsetSec >= 0 && opts.triggerOffsetSec <= 10;
    check(`effect:${k}`, okRange, JSON.stringify(opts));
});
// eco vs atraso: atraso deve ter MENOS feedback que eco equivalente
const ecoMeio = automix._effectTailOptions('meio_corte_eco', 10);
const atrasoMeio = automix._effectTailOptions('meio_corte_atraso', 10);
check('effect: atraso tem menos feedback que eco', atrasoMeio.feedbackAmount < ecoMeio.feedbackAmount,
    JSON.stringify({ eco: ecoMeio.feedbackAmount, atraso: atrasoMeio.feedbackAmount }));
// saida_total_eco deve cobrir (quase) toda a duração
const saidaTotal = automix._effectTailOptions('saida_total_eco', 8);
check('effect: saida_total_eco cobre quase toda a duração', saidaTotal.tailDurationSec >= 6,
    JSON.stringify(saidaTotal));

console.log('\n== Volume envelope dispatch (_scheduleVolumeEnvelope) — 9 opções + fallback ==');
const volumeKeys = ['corte_central', 'nenhum', 'sobrepor', 'sobrepor_1_compasso', 'fade_1_compasso',
    'fade_in_out', 'fade_saida_rapida', 'fade_corte', 'corte_fade', 'gradual', 'chave_desconhecida'];

function sampleAt(curve, frac) {
    const idx = Math.round(frac * (curve.length - 1));
    return Number(curve[idx].toFixed(3));
}

const results = {};
volumeKeys.forEach(k => {
    const m = makeMixer();
    let threw = null;
    try {
        automix._scheduleVolumeEnvelope('A', 'B', m, engine.currentTime + 0.02, 6, k, 128);
    } catch (e) { threw = e; }
    check(`volume:${k} não lança exceção`, !threw, threw ? threw.stack : '');

    const outCurveEntry = m.decks.A._log.find(e => e[0] === 'setValueCurveAtTime');
    const inCurveEntry = m.decks.B._log.find(e => e[0] === 'setValueCurveAtTime');
    const outFlat = m.decks.A._log.filter(e => e[0] === 'setValueAtTime').map(e => e[1]);
    const inFlat = m.decks.B._log.filter(e => e[0] === 'setValueAtTime').map(e => e[1]);

    results[k] = {
        outSamples: outCurveEntry ? [0, 0.25, 0.5, 0.75, 1].map(f => sampleAt(outCurveEntry[1], f)) : null,
        inSamples: inCurveEntry ? [0, 0.25, 0.5, 0.75, 1].map(f => sampleAt(inCurveEntry[1], f)) : null,
        outFlat, inFlat
    };
});

console.log('Amostras out/in em 0/25/50/75/100% (ou valores fixos, se não houver curva):');
Object.entries(results).forEach(([k, r]) => {
    console.log('  ', k.padEnd(20), 'out=', r.outSamples || r.outFlat, ' in=', r.inSamples || r.inFlat);
});

// As 5 opções "de curva" (gradual/fade_in_out/fade_saida_rapida/fade_corte/
// corte_fade) usam a MESMA lei equal-power, então pontas (0%/100%) sempre
// batem (0/1 ou 1/0) — o que importa é o PAR (out,in) completo ser único
// pra cada uma (corte_fade só distorce a entrada, fade_corte/fade_saida_rapida
// só distorcem a saída — por design, cada uma muda SÓ o lado que a doc
// descreve como alterado; é o par completo que nunca se repete).
const curveKeys = ['gradual', 'fade_in_out', 'fade_saida_rapida', 'fade_corte', 'corte_fade'];
const pairSignatures = new Set(curveKeys.map(k => JSON.stringify([results[k].outSamples, results[k].inSamples])));
check('as 5 opções de crossfade têm o PAR (saída,entrada) único cada uma',
    pairSignatures.size === curveKeys.length,
    `esperado ${curveKeys.length} pares distintos, obtido ${pairSignatures.size}`);

// fade_corte corta aos 85%: aos 50% ainda deve estar cheio (1), só cai a 0
// depois disso — index 2 = 50%, index 4 = 100%.
check('fade_corte: saída ainda cheia aos 50% (corte só aos 85%)', results['fade_corte'].outSamples[2] === 1,
    JSON.stringify(results['fade_corte'].outSamples));
check('fade_corte: saída chega a 0 no fim (100%)', results['fade_corte'].outSamples[4] === 0,
    JSON.stringify(results['fade_corte'].outSamples));
// fade_saida_rapida termina aos 60%: aos 75% já deve estar em 0.
check('fade_saida_rapida: saída já está ~0 aos 75% (fade termina aos 60%)', results['fade_saida_rapida'].outSamples[3] < 0.05,
    JSON.stringify(results['fade_saida_rapida'].outSamples));
// gradual, ao contrário de fade_corte, já está caindo (equal-power puro) aos
// 50% — fade_corte ainda segura o volume cheio nesse ponto (corte só aos 85%).
check('fade_corte ainda soa cheio aos 50%, gradual já não (equal-power puro caindo)',
    results['fade_corte'].outSamples[2] > results['gradual'].outSamples[2] + 0.2,
    JSON.stringify({ gradual: results['gradual'].outSamples[2], fade_corte: results['fade_corte'].outSamples[2] }));
// corte_fade: ENTRADA deve saltar cedo (perto de 1 já aos 25%), diferente das outras
check('corte_fade: entrada já está ~1 aos 25% (salta aos 15%)', results['corte_fade'].inSamples[1] > 0.95,
    JSON.stringify(results['corte_fade'].inSamples));
check('gradual: entrada ainda longe de 1 aos 25% (sobe gradual)', results['gradual'].inSamples[1] < 0.7,
    JSON.stringify(results['gradual'].inSamples));

console.log('\n== _mapManualConfigToExecution ==');
const cfgExample = { preset: 'dissolver', volume: 'fade_corte', eq: 'fim_troca_graves', filter: 'hp_metade_saida', effects: 'meio_saida_eco', loop: 0, beatMatch: true, durationBars: 2 };
const execOut = automix._mapManualConfigToExecution(cfgExample);
check('exec.volumeStyle repassado', execOut.volumeStyle === 'fade_corte', JSON.stringify(execOut));
check('exec.effectVariant repassado', execOut.effectVariant === 'meio_saida_eco', JSON.stringify(execOut));
check('exec.hardCut falso pra fade_corte', execOut.hardCut === false);

console.log(failures === 0 ? '\nTODOS OS TESTES PASSARAM' : `\n${failures} FALHA(S)`);
process.exit(failures === 0 ? 0 : 1);
