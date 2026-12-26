# Análise do Mixer / Editor de Transições do Spotify

Este documento descreve, com base nas telas analisadas, como funciona o recurso de mixagem automática entre faixas do Spotify (a funcionalidade "Beta" de transições/DJ mode). A ideia é servir de referência para replicar a lógica no seu próprio app.

---

## 1. Contexto: a tela da playlist

Antes de entrar no editor, a playlist ("Festa 0") já mostra, para cada faixa:

- **Nome da faixa e artistas**
- **BPM** (ex: 65 bpm, 130 bpm) — usado para o beatmatching automático
- **Tonalidade em notação Camelot** (ex: 4B, 11B, 8A, 4A, 10A) — usada para saber quais faixas são harmonicamente compatíveis
- **Duração** da faixa
- Um botão/chip **"Personalizado"** abaixo de cada faixa — indica que existe uma transição configurada entre aquela faixa e a próxima, e que o modo atual dela é "Personalizado" (poderia ser outro preset). Tocar nesse chip abre o editor de transição daquele par de faixas.
- Na parte inferior, a barra do player mostra a faixa atual/próxima, com ícones de dispositivo, adicionar (+) e play.

Ou seja: a transição não é global — **cada par de faixas consecutivas tem sua própria configuração de transição**, e a playlist lista o preset ativo de cada uma.

---

## 2. Estrutura do editor de transição

Ao abrir uma transição, a tela é dividida em blocos fixos:

### Cabeçalho
- **X** — fechar/cancelar
- Tag **"Beta"** — indica que o recurso é experimental
- Ícone de **menu (⋮)** — opções extras
- Botão **"Salvar"** (verde) — confirma a configuração daquela transição

### Área de forma de onda (waveform)
- Mostra as duas faixas empilhadas: a que está terminando (linha de cima) e a que está começando (linha de baixo).
- A região de sobreposição (onde as duas tocam ao mesmo tempo) fica destacada em um retângulo com cantos arredondados.
- Dentro dessa região, aparecem **curvas coloridas** representando os automations de cada parâmetro ao longo do tempo:
  - **Azul** → curva de **Volume**
  - **Amarelo** → curva de **EQ**
  - **Rosa/magenta** → curva de **Filtro**
  - **Cinza/branco** → curva de **Efeitos** (reverb/eco), quando ativo
- Uma **linha verde vertical** marca a posição de reprodução (playhead) durante a pré-visualização.
- Um botão de **play/stop** central permite ouvir a transição antes de salvar.

### Seletor de duração
- **"2 compassos"** (com seta para expandir) — define o comprimento da transição em número de compassos/batidas. É o "quanto tempo antes do fim da música A a transição começa".

### Predefinições (Presets)
Uma lista horizontal rolável de **presets prontos**, cada um pré-configurando os três (ou quatro) parâmetros abaixo. Ao escolher um preset, os valores de Volume/EQ/Filtro mudam automaticamente e a curva na waveform se redesenha. Se o usuário alterar manualmente qualquer parâmetro depois, o preset muda para **"Personalizado"**.

### Parâmetros (cada um com um resumo + toque para abrir opções em bottom sheet)
- **Volume** (barra azul)
- **EQ** (barra amarela)
- **Filtrar** (barra rosa)
- **Efeitos** (aparece em outra aba/scroll do menu de parâmetros)
- **Loop** (idem)

### Banner promocional
- "Novos efeitos aqui" com botão "Experimente" — divulga novidades do recurso (não é parte da lógica da transição em si).

### Match de beats
- Toggle (liga/desliga) no rodapé — ativa o **beatmatching automático**, ajustando o tempo (BPM) de uma faixa à outra durante a transição.

---

## 3. Os presets e o que cada um configura

Cada preset é essencialmente uma combinação pré-definida de Volume + EQ + Filtro (e às vezes Efeitos). Veja o que foi identificado:

| Preset | Volume | EQ | Filtro |
|---|---|---|---|
| **Automático** | Sobrepor | Troca de grave central | Filtro passa-baixa na entrada / passa-alta na saída |
| **Personalizado** | Corte central | Transição de 3 bandas | Filtro passa-alta na entrada / passa-alta (ou passa-baixa) na saída |
| **Crossfade** | Transição gradual | Troca de grave central | Nenhum |
| **Crescendo** | Sobrepor | Fim da troca de graves | Filtro passa-baixa na entrada / filtro... |
| **Mistura suave** | Sobrepor | Transição de 3 bandas | Nenhum |
| **Onda grave** | Sobrepor | Troca de grave central | Filtro passa-baixa na entrada / filtro... |
| **Mescla gradual** | Fade in / fade out | Troca de grave central | Filtro passa-alta na entrada / filtro... |
| **Corte seco** | Corte central | Nenhum | Nenhum |
| **Dissolver** | Fade in com corte na saída | Fim da troca de graves | Filtro passa-alta na metade da saída |
| **Surgir** | Fade in com corte na saída | Fim da troca de graves | Filtro passa-alta na metade da saída |
| **Afterglow** | Transição gradual | Troca de grave central | Nenhum |
| **Sem transição** | Nenhum | Nenhum | Nenhum |

Observações:
- **"Corte seco"** e **"Sem transição"** são os extremos "sem mixagem": a diferença é que "Corte seco" ainda aplica um corte de volume centralizado (um leve crossfade instantâneo), enquanto "Sem transição" zera tudo — a faixa nova simplesmente começa quando a antiga termina, sem sobreposição nem curvas.
- **"Dissolver"** e **"Surgir"** compartilham os mesmos valores de Volume/EQ/Filtro na configuração-base, mas o formato exato da curva (a "personalidade" do fade) muda sutilmente entre eles — provavelmente diferem na curvatura (linear vs. exponencial) aplicada internamente, não apenas no valor do parâmetro.
- Presets como **Crossfade**, **Mistura suave** e **Afterglow** não usam filtro nenhum — dependem só de volume e EQ para fazer a troca soar suave.
- Presets "com groove" (Automático, Crescendo, Onda grave) usam **filtros passa-baixa/passa-alta** para "abrir espaço" de frequência antes da troca, típico de transições eletrônicas/DJ.

---

## 4. Detalhamento técnico e aprofundado de cada parâmetro

Antes de entrar em cada um, um princípio geral que dá pra ver nas telas: **todo parâmetro é, na prática, uma curva de automação ao longo do tempo (envelope)**, desenhada sobre a janela de transição (os "2 compassos"). O eixo X da curva é o tempo (em compassos/batidas, não em segundos — por isso o BPM importa), e o eixo Y é o valor do parâmetro (ganho, frequência de corte, gain de banda, etc). Trocar de preset = trocar o *shape* dessa curva e onde ela começa/termina.

Isso também explica por que existe o seletor **"2 compassos"**: a duração real em segundos da transição é derivada do BPM da faixa, não é um valor fixo:

```
duração_segundos = compassos × tempos_por_compasso × (60 / bpm)
// ex: 2 compassos, 4/4, 130 bpm → 2 × 4 × (60/130) ≈ 3,7s
```

Isso garante que a transição sempre "cai no tempo" da música, independente do andamento.

---

### 🔵 Volume — envelope de ganho (a curva azul)

É o parâmetro mais simples e mais impactante: controla o **ganho (ganho linear ou em dB)** de cada uma das duas faixas ao longo da janela de transição. Na prática são **duas curvas simultâneas**: uma de fade-out (faixa que sai) e uma de fade-in (faixa que entra) — é isso que aparece espelhado no waveform (curva descendo em cima, subindo embaixo).

Tipos de curva por trás de cada opção:
- **Corte central** — as duas curvas ficam "no talo" (100%) até o meio exato da janela, e então trocam abruptamente (step function). Sensação: quase um corte seco, mas ainda dá pra ouvir 1 instante das duas juntas.
- **Transição gradual** — crossfade contínuo do início ao fim da janela. Aqui é importante escolher a *lei* da curva:
  - **Linear** (`gain = t`) — soa como um "buraco" no meio (a soma das duas amplitudes cai abaixo de 100% na metade), porque ouvido humano percebe volume de forma logarítmica.
  - **Equal power / potência constante** (`gainA = cos(t·π/2)`, `gainB = sin(t·π/2)`) — mantém a energia percebida constante durante toda a transição; é o padrão usado por praticamente todo mixer de DJ profissional.
  - Recomendo implementar equal-power como padrão e usar linear só onde o preset pedir um efeito mais "cru".
- **Sobrepor** — as duas faixas tocam em **100% de volume ao mesmo tempo**, sem fade nenhum de volume. A separação entre elas fica por conta do EQ/Filtro (bem típico de mixagem eletrônica, onde o DJ deixa os graves cortados de uma faixa pra evitar que as duas "brigem" nas frequências baixas).
- **Fade in com saída rápida** — a curva de entrada é uma rampa lenta (ex: `t²` ou ease-in), enquanto a de saída é uma queda rápida (ex: `1 - t^0.3`, cai quase imediatamente).
- **Fade in de 1 compasso com corte na saída** — a faixa entrante sobe ao longo de exatamente 1 compasso (independente da duração total configurada), e a que sai simplesmente é cortada (step) num ponto fixo.
- **Sobreposição de 1 compasso com corte na saída** — as duas tocam a 100% por 1 compasso completo, depois a que sai é cortada abruptamente.
- **Fade in fade out** — clássico crossfade simétrico com curva suave nas duas pontas (ease-in-out), como um "S" (sigmoide).
- **Fade in com corte na saída** (Dissolver/Surgir) — a entrante sobe suavemente (sigmoide) mas a que sai desaparece de forma abrupta perto do fim, não gradual.

**Implementação (Web Audio API, por ex.):**
```js
gainNodeA.gain.setValueCurveAtTime(curveOut, startTime, duration); // fade-out
gainNodeB.gain.setValueCurveAtTime(curveIn, startTime, duration);  // fade-in
```
Onde `curveOut`/`curveIn` são `Float32Array`s calculadas a partir da fórmula da curva escolhida (linear, equal-power, ease-in/out, step).

---

### 🟡 EQ — automação de bandas de frequência (a curva amarela)

Diferente do Filtro (que faz um *sweep* amplo de frequência), o EQ aqui atua tipicamente com **3 bandas fixas** (graves / médios / agudos), cada uma com seu próprio ganho, e o que muda entre as opções é **qual banda é automatizada, quando, e com que velocidade** — quase sempre focado nos **graves**, porque é ali que duas faixas "brigam" mais quando tocam juntas (o famoso "bass clash").

- **Transição de 3 bandas** — todas as três bandas (baixo/médio/alto) fazem um crossfade completo e simultâneo entre as duas faixas, de forma proporcional ao tempo.
- **Troca de grave central** — só a banda de **graves** é automatizada: os graves da faixa que sai vão a zero exatamente no meio da janela, e os graves da faixa que entra sobem a partir desse ponto. É a técnica clássica de "bass swap" de DJ — evita que os dois kicks/graves toquem juntos e "lambam" a mixagem.
- **Fim da troca de graves** — o swap de graves acontece só perto do **final** da janela (não no meio), deixando mais tempo com os graves da faixa antiga presentes antes da troca.
- **Corte rápido de graves** — os graves da faixa que sai caem a zero rapidamente logo no começo da transição (curva íngreme).
- **Corte longo de graves** — mesmo corte, mas com uma curva mais suave/extensa, ocupando quase toda a janela.
- **Fade out de graves** — os graves somem de forma gradual e linear até o fim, sem um ponto de corte específico.
- **Nenhum** — nenhuma banda é automatizada; o EQ das faixas permanece como está (flat).

**Implementação:** três filtros em série por faixa — **low-shelf** (graves), **peaking** (médios) e **high-shelf** (agudos) — com o `gain` de cada um automatizado ao longo do tempo:
```js
lowShelfA.gain.linearRampToValueAtTime(-24, midPointTime); // corta graves da faixa A
lowShelfB.gain.linearRampToValueAtTime(0, midPointTime + 0.1); // sobe graves da faixa B
```
O valor típico de corte é algo entre -12dB e -24dB (não precisa ir a -∞, só reduzir energia suficiente pra não colidir).

---

### 🟣 Filtro — sweep de frequência de corte (a curva rosa)

Enquanto o EQ ajusta o *ganho* de bandas fixas, o Filtro varre a **frequência de corte** de um filtro passa-alta (high-pass) e/ou passa-baixa (low-pass) ao longo do tempo — é o efeito clássico de "abrir/fechar" o filtro que se ouve em builds e breakdowns eletrônicos.

- **Passa-alta (high-pass)**: corta frequências abaixo do cutoff — deixa o som "fino", sem grave. Automatizar o cutoff subindo cria a sensação de "esvaziamento" progressivo (efeito de build-up/riser).
- **Passa-baixa (low-pass)**: corta frequências acima do cutoff — deixa o som "abafado". Automatizar o cutoff descendo cria a sensação de "afundamento"/breakdown.

Opções vistas:
- **Filtro passa-alta na entrada, filtro passa-alta na saída** — as duas faixas recebem o mesmo tipo de sweep (cutoff subindo) em momentos diferentes da janela — cria uma textura consistente de "abertura" na troca toda.
- **Filtro passa-alta na entrada, filtro passa-baixa na saída** — a faixa que entra ganha um sweep de abertura (fica fina no início e "abre" — cutoff descendo até liberar o sinal), enquanto a que sai ganha um sweep de fechamento (fica abafada até sumir).
- **Filtro passa-baixa na entrada, filtro [passa-alta] na saída** *(usado em Automático/Crescendo/Onda grave)* — o inverso: a que sai é filtrada progressivamente até ficar abafada (low-pass fechando), a que entra recebe um leve high-pass no começo pra depois abrir totalmente.
- **Filtro passa-alta na metade da saída** — o sweep só começa a ser aplicado na metade final da janela, não do início.
- **Saída de ruído final** — nos últimos instantes, mistura um ruído filtrado (branco/rosa, também passando por um sweep de cutoff) como "riser" antes do corte, comum em transições eletrônicas mais dramáticas.
- **Nenhum** — sem automação de filtro.

**Implementação:** um `BiquadFilterNode` (tipo `highpass` e/ou `lowpass`) por faixa, automatizando `frequency` — e aqui é importante usar `exponentialRampToValueAtTime` em vez de linear, porque a percepção de frequência (Hz) é logarítmica (uma oitava é sempre "dobrar" o Hz):
```js
highpassB.frequency.exponentialRampToValueAtTime(20000, tStart); // fecha "por cima"
highpassB.frequency.exponentialRampToValueAtTime(20, tEnd);      // reabre no fim
```

---

### ⚪ Efeitos — cauda sonora (reverb/eco)

Camada adicional, aplicada normalmente **só na faixa que está saindo**, para que ela não termine "seca" — em vez disso, deixa uma cauda de reverb ou eco que se dissolve por cima da faixa nova.

- **Nenhum** — sem efeito de cauda.
- **Saída de reverb central** — o *send* de reverb da faixa que sai é ativado no meio da transição (não no início), criando a cauda a partir desse ponto.
- **Corte de reverb final** — a faixa seca (dry) é cortada normalmente, mas a cauda de reverb é interrompida abruptamente também, sem deixar decair.
- **Saída de reverb final** — o sinal seco é cortado, mas a cauda de reverb continua tocando e decaindo naturalmente por cima da faixa nova.
- **½ corte com eco final** — o sinal seco é cortado pela metade (reduzido, não zerado) enquanto um eco/delay (repetições discretas, não uma cauda contínua) continua ecoando por mais um tempo, sincronizado à batida.

**Implementação:** um `ConvolverNode` (reverb via impulse response) ou reverb algorítmico + um `DelayNode` com feedback (pra eco), conectados via um *send* cujo `gain` é automatizado independentemente do volume principal da faixa:
```js
reverbSendA.gain.setValueAtTime(0, tStart);
reverbSendA.gain.linearRampToValueAtTime(0.6, tMid); // ativa a cauda no meio
dryGainA.gain.setValueAtTime(0, tEnd); // corta o sinal seco, cauda continua tocando
```
O tempo de delay do eco deve ser sincronizado ao BPM (ex: 1/4 ou 1/8 de batida) pra soar musical, não aleatório.

---

### 🟠 Loop — repetição sincronizada de trecho

Permite travar a reprodução em um ciclo de N batidas, repetindo o mesmo trecho continuamente — útil pra "ganhar tempo" (esticar uma introdução instrumental ou um trecho neutro) até o ponto ideal de mixagem, sem alterar o andamento.

- **Nenhum** — reprodução linear normal, sem repetição.
- **Loop de 1 / 2 / 4 / 8 batidas** — o player define um ponto de início e fim (múltiplo de batida, detectado a partir do BPM/beat grid da faixa) e volta pro início sempre que alcança o fim, quantas vezes forem necessárias, até o loop ser desativado (geralmente de forma automática quando a transição de fato começa).

Os valores em potências de 2 (1/2/4/8) seguem a lógica de frases musicais — quase toda música popular é estruturada em blocos de 4 ou 8 compassos/batidas, então o loop sempre soa "no lugar certo".

**Implementação:** trecho de áudio pré-recortado nos pontos exatos do beat grid (usando os timestamps de batida detectados na análise da faixa), reproduzido com `loop = true`, `loopStart` e `loopEnd` setados nesses pontos:
```js
sourceNode.loop = true;
sourceNode.loopStart = beatGrid[beatIndex];
sourceNode.loopEnd = beatGrid[beatIndex + loopLengthInBeats];
```

---

### Match de beats (toggle) — beatmatching / time-stretch

Esse é o parâmetro "mestre" que faz o BPM de uma faixa se ajustar ao da outra durante a janela de transição (e opcionalmente continuar ajustado depois, dependendo do design). Ele depende de duas coisas:

1. **Detecção prévia de BPM e beat grid** de cada faixa (é por isso que a playlist já mostra o BPM de cada uma antes de qualquer transição ser configurada).
2. **Time-stretching** (esticar/comprimir o áudio no tempo **sem alterar a altura/pitch**) — normalmente via:
   - **Phase Vocoder** (FFT + reconstrução de fase) — mais qualidade, mais custo de processamento.
   - **WSOLA** (Waveform Similarity Overlap-Add) — mais leve, ótimo para tempo real, é o que a maioria dos apps de DJ mobile usa.
3. Opcionalmente, **alinhamento de fase (downbeat alignment)**: não basta igualar o BPM, é preciso também alinhar *onde* cada batida cai no tempo, usando os beat grids detectados, pra que as batidas das duas faixas coincidam de fato (não só tenham a mesma velocidade).

Quando o toggle está **desligado**, a transição roda com os dois BPMs originais, mesmo que fiquem "fora de tempo" um do outro (aceitável pra transições curtas ou faixas de gêneros/andamentos muito diferentes, tipo a "2026" a 65 bpm nas suas imagens vs. as faixas de 130 bpm).

**Implementação:** bibliotecas como **SoundTouch** (WSOLA, usada em várias libs JS/mobile) ou implementações próprias de phase vocoder; no fluxo, o playbackRate "efetivo" de uma das faixas é ajustado gradualmente até casar com o BPM alvo, mantendo o pitch original (diferente de simplesmente mudar `playbackRate`, que alteraria o pitch também).

---

## 5. Resumo da lógica de dados

Para reproduzir esse sistema, cada **transição entre duas faixas** precisaria armazenar:

```
transicao = {
  faixa_origem_id,
  faixa_destino_id,
  duracao_compassos: 2,          // "2 compassos"
  preset: "Personalizado" | "Automático" | "Crossfade" | ... | "Sem transição",
  volume: { curva: "Corte central" | ... },
  eq: { curva: "Transição de 3 bandas" | ... },
  filtro: { curva: "Filtro passa-alta na entrada, filtro passa-alta na saída" | ... },
  efeitos: { tipo: "Nenhum" | "Saída de reverb central" | ... },
  loop: { tipo: "Nenhum" | "Loop de 2 batidas" | ... },
  match_de_beats: true | false
}
```

E cada **preset** é apenas um "template" que preenche `volume`, `eq`, `filtro` (e às vezes `efeitos`) com valores padrão — o usuário pode depois sobrescrever qualquer um deles manualmente, o que muda o preset ativo para "Personalizado".
