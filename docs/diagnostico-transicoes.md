# Diagnóstico do sistema de transições — o que achei e o que corrigi

Li os dois `.md` (o mais recente, `transicoes-spotify-referencia.md`, como base) e cruzei com `playlists.js`, `mix-editor.js`, `automix.js`, `effects.js` e `mixer.js`. Resumo direto:

## 🔴 O bug principal (explica "mexi nos efeitos e não vi diferença")

O modal de transição (chip "🎚 Mix"/"Personalizado" na playlist) salva a configuração certinha em `playlist.transitions[par]` — isso funciona. **O problema é que essa configuração só era lida se o toggle global "Automix" (a IA) estivesse ligado.**

Em `automix.js`, `_executeTransition` tinha:

```js
if (this.enabled) {              // toggle global "Automix"
    await this._runAutomixTransition(...)   // só aqui ele olha pra config manual
} else if (this.crossfadeDuration > 0) {
    await this._transitionBassSwap(...)     // crossfade genérico fixo, ignora tudo do modal
}
```

Ou seja: se você editou a transição de um par específico de faixas mas não ativou o "Automix", **nada do que você configurou (preset, volume, EQ, filtro, efeito, loop, duração em compassos) era usado** — a engine sempre tocava o mesmo crossfade genérico de 8s. É por isso que trocar os efeitos "não parecia causar nada".

**Corrigido**: agora, se existe uma transição salva pro par atual, ela é aplicada independente do toggle "Automix" (usei `_getManualTransitionOverride()` como segunda condição em `_executeTransition`, `_getTransitionLeadTime`, `_getEffectiveRemaining` e no monitor de agendamento).

## 🟡 Opções faltando nos dropdowns (comparado ao Spotify)

Comparado com a lista completa do `transicoes-spotify-referencia.md`:

| Campo | Antes | Agora |
|---|---|---|
| Volume | 6 de 9 opções | 9/9 |
| EQ | 4 de 7 opções | 7/7 |
| Filtro | 5 de 6 opções | 6/6 (mantive "ruído final" mapeado pro estilo de sweep mais próximo — riser de ruído sintetizado não estava implementado, ver limitações abaixo) |
| Efeitos | 5/5 ✅ já estava completo | 5/5 |
| **Loop** | **não existia em `TRANSITION_OPTIONS`** | 5 opções (Nenhum/1/2/4/8 batidas) |

Bônus: o `<select>` de Loop no modal (`mix-editor.js`) **nunca era populado** — `_populateSelectOptions()` só preenchia Volume/EQ/Filtro/Efeitos, esqueceu o Loop. Corrigido.

## 🟡 Presets/opções que soavam todas iguais

`_mapManualConfigToExecution` reduzia 9 opções de Volume + 7 de EQ a só **dois booleans** (`hardCut`, `skipEq`). Na prática, "Crossfade", "Mistura suave" e "Afterglow" (todas com Volume "gradual/sobrepor" e EQ "não-nenhum") executavam **exatamente a mesma curva**. Mesma coisa entre "Troca de grave central", "Fim da troca de graves", "Corte rápido/longo de graves" — todas caíam na mesma rampa linear cobrindo a janela inteira.

**Corrigido**: agora cada opção de EQ tem sua própria janela de tempo dentro da transição (`_eqRampWindow` — central, no fim, rápida no início, esticada), "Transição de 3 bandas" automatiza grave+médio+agudo (antes só grave+médio), e "Sobrepor" agora realmente sobrepõe as duas faixas a 100% de volume sem nenhum fade de ganho (`_scheduleOverlapVolume`), deixando a separação só por conta do EQ/filtro — como no Spotify.

Também achei e corrigi um bug separado: o **catálogo de presets escolhidos automaticamente** (`_getAutomaticPresetCatalog`, usado quando não há config manual) usava chaves diferentes das opções reais (`transicao_gradual` em vez de `gradual`, `transicao_3_bandas` em vez de `tres_bandas`, `fade_in_corte_saida` em vez de `fade_corte`) — então mesmo esses nunca batiam com nada reconhecido pelo executor.

## 🟢 Coisas que JÁ funcionam de verdade (não precisam de API nova)

- **Beatmatching com pitch preservado**: `audio-engine.js` já carrega o SoundTouchJS (AudioWorklet) e faz time-stretch de verdade, não é só mudar `playbackRate` (que desafinaria a música). Certo, igual à recomendação do doc de referência.
- **Reverb**: `ConvolverNode` com impulse response sintética (ruído branco com decaimento exponencial) — implementação real, não simulada.
- **Eco**: `DelayNode` com feedback + filtro de damping nos agudos — também real.
- Ambos tocam automaticamente a "cauda" (`playFxTail`) recortando os últimos segundos do buffer e aplicando decaimento — é exatamente a técnica descrita no doc.

## ❓ "O modo automático usa IA?"

Só parcialmente, e só no app desktop (Electron). Em `automix.js`:

```js
async _fetchAIAnalysis(deck, track) {
    if (filePath && window.electronAPI?.analyzeAudioAI) {
        const result = await window.electronAPI.analyzeAudioAI(filePath);
        ...
    }
    return this._mockAIAnalysis(deck); // fallback
}
```

- Se `window.electronAPI.analyzeAudioAI` existir (implementação nativa fora destes arquivos — não veio no upload, então não consigo confirmar o que ela faz de fato), o app usa essa análise.
- **Se não** (build web comum, ou o handler não existir/falhar), cai num **heurística simples** (`_mockAIAnalysis`): pega o BPM já detectado e calcula `outro_start = fim da faixa − duração da transição`. Isso não é IA, é uma fórmula.
- A escolha do preset automático (Crossfade/Automático/Dissolver/etc.) **é IA no sentido de "regra baseada em score"**: compara BPM, tom (Camelot) e energia de entrada/saída das duas faixas (`_computeTransitionScore`) e escolhe o preset da tabela — não é machine learning, é uma pontuação heurística. Funciona, mas vale saber que não é uma rede neural analisando as faixas (a não ser que a API do Electron faça isso — não tenho esse arquivo pra confirmar).

## 🟡 Pausa entre as músicas mesmo com "reproduzir sem pausa" ligado

Prováveis causas, em ordem de probabilidade:

1. **A causa #1 acima**: sem a config manual sendo aplicada, toda transição caía no crossfade genérico de 8s — se a preparação da próxima faixa (`_ensureIncomingHasTrack`, que decodifica o áudio se ainda não estiver no deck) não terminasse a tempo, o crossfade começava tarde ou depois da faixa atual já ter parado, soando como um corte com silêncio. Com a config manual agora sendo respeitada e pré-agendada (`_scheduleAutomixIfReady`) com antecedência, isso deve suavizar bastante.
2. `gaplessEnabled` (toggle "reproduzir sem pausa") só é usado quando `crossfadeDuration === 0` **e** Automix desligado **e** não há config manual. Ou seja: com o slider de crossfade padrão em 8s, o toggle de gapless fica **sem efeito nenhum** — não é bug, mas é uma armadilha de UI: os dois controles competem e o usuário não tem como saber qual está valendo. Vale considerar deixar isso explícito na interface (ex: desabilitar/esconder o slider de crossfade quando "sem pausa" está ativo).
3. Duração muito curta: no seu print, "1 compasso" ≈ 1.7s é o padrão do modal — bem mais curto que o crossfade genérico de 8s. Se o carregamento/decodificação da próxima faixa não estiver pronta com 1.7s de antecedência, não sobra margem nenhuma e a troca fica seca.

## Arquivos corrigidos (anexados)

- `playlists.js` — opções completas de Volume/EQ/Filtro/Loop, presets com campo `loop`.
- `mix-editor.js` — dropdown de Loop agora populado.
- `automix.js` — config manual passa a valer com ou sem "Automix" ligado; EQ com janela de tempo por estilo; "Sobrepor" sem fade de volume; chaves do catálogo automático corrigidas.

## O que ainda vale investigar (não dava pra confirmar só com estes arquivos)

- **`deck.js`** (não veio no upload) — é ele quem decide se toca via SoundTouch ou cai pro `playbackRate` puro quando o worklet falha ao carregar (ex: sem internet pro CDN do jsDelivr). Se o beatmatching estiver soando "esticado"/desafinado, o problema provavelmente está lá, não no automix.
- **"Saída de ruído final"** (filtro): mapeei pro sweep mais parecido que já existia, mas o riser de ruído filtrado de verdade (buffer de ruído branco/rosa passando por um sweep de frequência, tocado nos últimos instantes) não está implementado — dá pra adicionar reaproveitando o padrão de `playFxTail`.
- Se quiser IA de verdade (não a heurística) rodando também no navegador (não só Electron), isso exigiria uma biblioteca de detecção de seções/estrutura musical rodando no cliente (ou uma API paga tipo a do próprio Spotify/Essentia.js) — não é algo que dá pra "ligar" sem adicionar essa peça.
