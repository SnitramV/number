# 🎧 MixMaster DJ

Mesa de DJ profissional para desktop, com automix inteligente, playlists,
integração com Spotify e modo de aprendizado. Este guia cobre **tudo que dá
pra fazer no app**, além dos comandos para executar, testar e gerar o instalador.

## Executar, testar e empacotar

Use Node.js 22 ou superior. Na pasta do projeto:

```powershell
npm ci
npm start
```

O TensorFlow.js, o SoundTouch e o modelo YAMNet ficam locais. A análise de
vibe funciona sem internet desde a primeira execução. Para recuperar os arquivos
do modelo, use `npm run setup:model`; o download verifica a versão por SHA-256.

A análise de vibe e estrutura só trabalha com os dois decks parados. Ao dar
play, uma inferência em andamento é interrompida e a fila aguarda a reprodução
parar. O processamento usa uma thread WASM, trechos de até três segundos e
pausas entre inferências. A preparação dos trechos também é serializada, sem
reamostrar ou copiar a faixa inteira. Os embeddings já salvos são reaproveitados.
Em Configurações → Análise de áudio, desative **Analisar vibe em segundo plano**
para cancelar a fila e reduzir o consumo. Ao reativar, as faixas pendentes da
biblioteca voltam à fila; as já analisadas mantêm seu cache.

A análise estrutural adicional em Python é opcional. Para ativá-la no projeto,
instale Python 3.11 a 3.13 e execute `npm run setup:ai`. Esse comando cria um
ambiente `.venv` separado. O aplicativo o encontra automaticamente. Para usar
outro ambiente, defina `MIXMASTER_PYTHON` com o caminho do executável Python.
O instalador não inclui esse ambiente: em outra máquina, use um Python com as
dependências de `ai_engine/requirements.txt` instaladas e configure esse caminho.
Sem Python, as transições continuam usando a análise local; a disponibilidade
de cada recurso aparece em Configurações → Análise de áudio.

```powershell
npm test                 # Regressões de reprodução, backup, storage e transições
npm run test:electron    # Integração em perfil temporário com áudio sintético
npm run test:automix     # Fila contínua, A/B, pitch, preload lento e transições
npm run test:ai          # Analisador Python, após setup:ai
npm audit               # Dependências conhecidas como vulneráveis
npm run build           # Instalador Windows e executável portátil em dist/
```

O teste Electron usa um perfil temporário, bloqueia a rede durante a inferência
YAMNet e verifica importação, persistência, pitch, loops, Key Lock, gapless,
automix, restauração de backup, reinicialização e janelas destacadas. Ele não
substitui testes de escuta em equipamentos físicos.

O empacotamento inclui somente os arquivos necessários ao aplicativo. `.env`,
ambientes Python locais, testes, caches e documentos de desenvolvimento ficam fora.

O Spotify pode negar Audio Analysis/Audio Features conforme as permissões do
aplicativo conectado. O app informa essa restrição e usa a análise local, sem
repetir as chamadas negadas durante a sessão.

---

## Visão geral da tela

O app se divide em três grandes áreas:

- **Topo**: "Em reprodução" (com o assistente de IA embutido — seção 14) e os
  dois decks (A e B) — carregamento, transporte, hot cues, loop, pitch/BPM,
  waveform.
- **Centro**: o mixer — crossfader, ganho, EQ de 3 bandas, filtro, cue de fone.
- **Parte de baixo**: Fila, Playlists, Biblioteca (com abas Faixas / Biblioteca
  / Histórico / Sugestões) e busca.

Cada uma dessas três áreas pode ser destacada pra uma janela própria (útil com
mais de um monitor) — veja a seção 15.

---

## 1. Biblioteca de músicas

É onde toda música importada fica disponível pro app inteiro (decks,
playlists, fila).

- **Importar**: arraste arquivos de áudio pra dentro da janela, ou use os
  botões **Adicionar** / **Pasta** (importação em lote de uma pasta inteira).
- Cada faixa importada passa por uma análise automática (via Web Worker, não
  trava a interface) que detecta **BPM**, **tom** (notação Camelot, ex: `8A`),
  **energia**, gera a **forma de onda** e — em segundo plano, pode levar
  alguns segundos a mais — um **embedding de áudio** (via um modelo YAMNet
  rodando localmente no navegador com TensorFlow.js) usado pra aproximar
  faixas com timbre/gênero parecido, mesmo sem BPM/tom idênticos.
- **Buscar**: campo de busca no topo filtra a lista por título em tempo real.
- **Remover**: passe o mouse sobre uma linha da tabela pra ver os botões de
  ação — inclui excluir a faixa da biblioteca inteira (com confirmação).
- **Carregar num deck**: clique nos botões `A`/`B` de cada linha pra mandar a
  faixa direto pro deck correspondente.
- **Ordenação Inteligente** (aba Biblioteca): reordena a lista por um destes
  critérios (escolha no seletor ao lado do botão):
  - **Umbra** (padrão) — combina BPM, tom (Camelot) e energia, mais o
    embedding de "vibe" acima (peso ajustável nas Configurações, seção 16).
  - **BPM** — só andamento, ignora tom/energia/vibe.
  - **Tipo** — agrupa por tonalidade (Camelot) primeiro; BPM desempata dentro/entre
    grupos.

### Sugestões da IA (aba "Sugestões")
Enquanto uma faixa toca num deck, essa aba mostra as próximas músicas da
biblioteca mais compatíveis com o que está tocando — comparando o **fim** da
faixa atual com o **início** de cada candidata (não a média da faixa
inteira), pra sugerir transições que realmente soam bem. Cada sugestão mostra
um percentual de compatibilidade.

### Histórico (aba "Histórico")
Lista as últimas faixas que você tocou nos decks, na ordem em que rodaram.

---

## 2. Playlists

- **Criar**: botão `+` ao lado de "PLAYLISTS". Dá pra ter várias, e uma fica
  marcada como "Ativa" por vez.
- **Editar**: renomear, adicionar/remover faixas (aba "Faixas" mostra o
  conteúdo da playlist ativa, com os mesmos botões de ação de linha da
  Biblioteca — inclusive remover a faixa só daquela playlist, sem apagar da
  biblioteca).
- **Ordenação Inteligente**: mesmos três critérios da Biblioteca (Umbra / BPM
  / Tipo — ver seção 1), mas aplicada só à playlist ativa — reordena as
  faixas em cadeia, sempre escolhendo como "próxima" a mais compatível com o
  fim da anterior, pra montar uma sequência de mix coerente do início ao fim.
- **Carregar na fila**: botão "Carregar" no painel de Fila importa todas as
  faixas da playlist ativa pra fila de reprodução.
- **Mix entre faixas**: toggle que habilita, para aquela playlist, configurar
  manualmente como a transição entre cada par específico de faixas vai soar
  — ver seção 4.
- **Playlists do Spotify** são somente-leitura (não dá pra adicionar/remover
  faixa manualmente nelas — são um espelho do que está sincronizado).

---

## 3. Fila & Automix

O coração do modo "deixa tocando" do app, no painel **Controles de
streaming**.

- **Fila**: lista de próximas faixas. Reordene arrastando as linhas
  (drag-and-drop). Botões de transporte: **Carregar** (playlist → fila),
  **◀ anterior**, **▶ próxima**, **🗑 limpar fila**.
- **Clique direito** numa faixa (biblioteca ou playlist) abre um menu de
  contexto: **"Tocar a seguir"** ou **"Adicionar à fila"**.

Cinco controles ficam lado a lado nesse painel, mas **não se somam** — pra
avançar de uma faixa pra outra, o app sempre usa só o mais forte desta lista,
nesta ordem de prioridade:

1. **Automix** ligado (ou "Mix entre faixas" ligado na playlist ativa, ou uma
   transição manual salva pra este par específico — seção 4): mixagem
   automática — escolhe os pontos e a duração conforme o par de músicas.
   Sincroniza o BPM preservando o tom quando o ritmo é confiável e o ajuste
   cabe em 8% (ou no limite menor do deck). Ritmos incertos ou muito diferentes
   recebem uma passagem curta. **Só neste modo o BPM é alterado automaticamente.**
2. **Reprodução sem pausas (Gapless)**: sem Automix/Mix ativo, corta pra
   próxima faixa sem nenhum espaço em branco nem crossfade.
3. **Transição gradual**: sem os dois anteriores, usa o slider de 0 a 12
   segundos pra um crossfade simples entre as duas faixas.
4. Nenhum dos três ligados → corte seco na hora que a faixa termina.

Como só um desses vale por vez, a interface apaga (e explica no tooltip) o
slider de "Transição gradual" sempre que ele não vai ter efeito nenhum —
por exemplo, com "Reprodução sem pausas" ligado.

- **Autoplay**: quando a última faixa da fila está terminando e não há
  próxima, injeta automaticamente até 8 faixas compatíveis (BPM/tom/energia/
  vibe) pra continuar tocando sem parar. Busca primeiro dentro da **playlist
  ativa**; só considera a biblioteca inteira se você estiver tocando sem
  nenhuma playlist ativa. Se não achar nenhuma faixa realmente compatível,
  não injeta nada (não inventa faixa aleatória só pra preencher a fila).
- **Aleatório**: embaralha imediatamente as faixas da fila que ainda não
  tocaram, preservando a atual e o histórico já passado — inclusive se
  ligado no meio da reprodução. Desligar não desfaz o embaralhamento (a
  ordem original da playlist só volta a valer se você carregar a playlist
  na fila de novo).
- **Repetir**: `desligado` / `repetir tudo` / `repetir uma faixa`.
- **Resetar BPM**: cada deck tem um botão dedicado (ícone de refresh, do lado
  do SYNC) que devolve o pitch/BPM da faixa ao valor original — útil depois
  que o Automix ajustou o tempo automaticamente e você quer desfazer isso. O
  mesmo efeito também acontece clicando no display de porcentagem do pitch,
  ou dando duplo-clique no próprio fader de pitch.

### Critérios musicais do Automix (2.1)

- A grade local considera os ataques reais e o BPM fracionário. A confiança
  compara até três regiões de 20 segundos, com amostragem reduzida. Silêncio,
  pulsações irregulares e discordância entre regiões reduzem a confiança.
- Com acentuação suficiente, o app estima compassos em 4/4 e favorece pontos
  de frase a cada oito compassos. Compassos confiáveis já disponíveis na
  análise Spotify também podem orientar os pontos. Essa estimativa não é
  uma identificação garantida da estrutura musical ou de outros compassos.
- Pares compatíveis usam sobreposições de até 16 segundos; tom desconhecido
  limita a oito, tons distantes a quatro e ritmo incerto a 2,5 segundos.
  O áudio restante pode reduzir esses valores. Relações de metade/dobro do
  BPM são consideradas sem forçar uma alteração extrema de velocidade.
- O modo automático prioriza fades suaves e troca moderada de graves, sem
  acrescentar loops, filtros ou ecos. Os graves de saída só são restaurados
  depois de o fade terminar; médios e agudos não são reduzidos automaticamente.
- As mesmas 12 janelas curtas da análise estrutural YAMNet agora guardam
  indícios de voz/canto. O planejador penaliza sobreposição de vocais
  observados e encurta o mix quando não encontra alternativa. Os intervalos
  entre janelas permanecem desconhecidos: não há separação de stems nem
  detecção vocal contínua. A análise continua suspensa durante a reprodução.
- Transições manuais salvas e a duração de exemplos exatos aprendidos mantêm
  prioridade. Um ajuste de pitch feito pelo Automix não é herdado pela próxima
  música carregada no mesmo deck; ajustes manuais do usuário são preservados.

O painel explica a escolha em **Mix estimado**. Os testes incluem ataques
sintéticos deslocados, ritmos variáveis, alinhamento dos decks em reprodução
e renderização offline do áudio do crossfade para verificar continuidade e
potência. A qualidade musical com gravações reais ainda precisa de avaliação
por escuta; não há garantia de equivalência ao algoritmo proprietário do Spotify.

---

## 4. Mixagem manual entre um par de faixas

O painel de streaming mostra o **Mix estimado**: o instante de saída da faixa
atual, o ponto de entrada da próxima, a duração da sobreposição e a base usada
para escolher esses pontos. O planejamento considera a grade de batidas,
mudanças de energia e os dados estruturais já disponíveis. A duração respeita
o pitch e o áudio restante dos dois decks. São estimativas: confira a prévia
para avaliar o resultado musical, especialmente com vocais ou ritmos irregulares.
Carregamentos de modelos e chamadas de rede ficam fora do agendamento em tempo
real. A fila avança após a conclusão da transição; **Próxima** inicia a troca
imediatamente, e alterações de modo cancelam e recalculam o agendamento.

Além do Automix genérico da seção 3, dá pra configurar manualmente **como**
a transição entre duas faixas específicas de uma playlist vai soar —
equivalente ao recurso de mixagem do Spotify.

- Ligue **"Mix entre faixas"** na playlist ativa (aba Faixas) pra habilitar.
- Um chip **🎚** aparece entre cada par de faixas consecutivas da lista —
  clique nele pra abrir o editor.
- No editor: 12 presets prontos (Automático, Crossfade, Crescendo, Mistura
  suave, Onda grave, Mescla gradual, Corte seco, Dissolver, Surgir,
  Afterglow, Sem transição, Personalizado), duração em compassos (mostrada
  também em segundos, calculada a partir do BPM), e controles independentes
  de **Volume** (9 estilos), **EQ** (7 estilos), **Filtro** (9 estilos),
  **Efeitos** (13 variações de reverb/eco/atraso) e **Loop** (nenhum a 16
  batidas), além de um toggle de beatmatch automático.
- Botão **"Ouvir prévia da transição"** toca só o trecho configurado, sem
  precisar rodar a fila inteira até chegar lá.
- Uma transição salva para um par específico tem prioridade sobre o Automix
  genérico, sobre "Reprodução sem pausas" e sobre o slider de crossfade —
  ela sempre é usada quando esse par toca em sequência, mesmo com os outros
  toggles desligados.

---

## 5. Controles de Deck

Cada deck (A e B) tem:

- **Transporte**: Play/Pause, Cue (volta e toca a partir do ponto de cue).
- **Hot Cues**: 8 marcadores por faixa — clique num slot vazio pra gravar a
  posição atual, clique de novo pra pular direto pra ele. Ficam salvos por
  faixa (veja seção de Marcadores mais abaixo).
- **Loop**: `Loop In` / `Loop Out` manuais, ou loops automáticos por
  batida (0.5, 1, 2, 4, 8, 16 beats), calculados a partir do BPM detectado.
- **Beat Jump**: pula um número fixo de batidas pra frente/trás sem sair do
  play.
- **Pitch/Tempo**: fader de -8%/-16%/-50% a +8%/+16%/+50% (faixa
  configurável), com display numérico.
- **SYNC**: ajusta o BPM do deck pro BPM do outro deck manualmente (fora do
  Automix).
- **Resetar BPM**: ver seção 3.
- **Master Tempo / Key Lock**: mantém o tom original da música mesmo
  ajustando o pitch/velocidade (usa processamento via SoundTouchJS,
  instalado localmente com o aplicativo).
- **Waveform**: visão geral da faixa inteira (overview) e uma visão em
  detalhe (zoom) próxima ao ponto de reprodução atual, com o playhead se
  movendo em tempo real.

---

## 6. Mixer

Painel central entre os dois decks:

- **Crossfader**: controla a mixagem entre A e B, com curva de potência
  igual (equal-power) pra não perder volume percebido no meio do curso.
- **Ganho (Gain)** por canal: ajuste de nível de entrada de cada deck, em dB.
- **EQ de 3 bandas (isolator)**: graves, médios e agudos por deck — no
  mínimo do slider, a banda praticamente silencia (~-60dB), como um
  isolador de DJ de verdade, não só um EQ comum.
- **Filtro**: um único knob por deck que vai de passa-baixa (filtra agudos,
  girando pra esquerda) a passa-alta (filtra graves, girando pra direita),
  com o centro sem filtragem nenhuma.
- **Cue/PFL (pré-escuta)**: manda o sinal de um deck só pro fone, sem afetar
  o que está indo pro master, pra você preparar a próxima faixa sem o
  público ouvir.
- **Volume Master**: volume geral de saída.

---

## 7. Efeitos

Cada deck tem 5 efeitos independentes, todos como envio paralelo (o som seco
continua tocando normal enquanto o efeito é misturado por cima):

| Efeito | O que faz |
|---|---|
| **Echo** | Eco clássico com repetições que vão ficando mais graves a cada volta |
| **Reverb** | Ambiência/sala, via resposta de impulso sintética |
| **Delay** | Repetição única mais "seca" que o eco, timing diferente |
| **Flanger** | Efeito de "varredura"/whoosh, via LFO modulando um delay bem curto |
| **Phaser** | Efeito de fase, cascata de filtros modulados por LFO |

Ative/desative cada um individualmente por deck e controle o **mix**
(quantidade do efeito, 0 a 100%). Existe ainda uma "cauda de efeito"
automática (FX tail) que o próprio Automix aciona em cortes secos, pra
suavizar o fim de uma faixa com um resquício de reverb/delay em vez de
cortar abruptamente.

---

## 8. Editor de Transição (visualização de automação)

Acessível pelo ícone de sliders (🎚) na barra de ferramentas. Substitui
temporariamente a visão de decks/waveform/efeitos por um painel cheio,
mostrando as formas de onda dos dois decks empilhadas (Deck A saindo em
cima, Deck B entrando embaixo) e alinhadas no tempo — com o grid de batidas
e a curva de automação de volume/troca de graves sobreposta — pra você ver
exatamente onde e como a próxima transição automática vai acontecer, com a
duração (em compassos) que escolher no seletor do próprio painel.

É uma tela de **conferência/visualização** do que o motor vai executar — pra
configurar manualmente como uma transição específica vai soar, use o editor
de mixagem manual (seção 4).

---

## 9. Integração com Spotify

- **Conectar**: botão "Conectar Spotify" nas configurações — autentica sua
  conta.
- **Sincronizar playlists**: escolha quais playlists do Spotify (incluindo
  "Liked Songs") importar. O app tenta casar cada faixa do Spotify com um
  arquivo local já existente na sua biblioteca (por nome/metadados).
- **Análise de áudio do Spotify**: quando uma faixa está com match confirmado,
  quando a API permite, o app busca a análise oficial do Spotify (tempo, seções da música) pra
  enriquecer o automix.
- **Faixas do Spotify sem arquivo local**: ficam num modal separado — dá pra
  ver quais estão "pendentes" e adicionar manualmente as que você já tem o
  arquivo, movendo pra uma playlist local.
- Playlists sincronizadas do Spotify são somente-leitura no app (não dá pra
  editar a lista de faixas manualmente, já que ela reflete o Spotify).

---

## 10. Atalhos de teclado

Vá em Configurações → Atalhos pra ver/editar todos. Clique num atalho e
aperte a nova tecla pra remapear (o app avisa se der conflito com outro
atalho já em uso). Padrões de fábrica:

**Deck A**
| Ação | Tecla |
|---|---|
| Play/Pause | `Q` |
| Cue | `W` |
| Sync | `E` |
| Hot Cues 1–8 | `A S D F Z X C V` |
| Loop In / Out | `R` / `T` |
| Loop 0.5/1/2/4/8/16 beats | `1 2 3 4 5 6` |

**Deck B**
| Ação | Tecla |
|---|---|
| Play/Pause | `U` |
| Cue | `I` |
| Sync | `O` |
| Hot Cues 1–8 | `H J K L B N M ,` |
| Loop In / Out | `Y` / `P` |
| Loop 0.5/1/2/4/8/16 beats | `7 8 9 0 - =` |

**Geral**
| Ação | Tecla |
|---|---|
| Play/Pause do deck ativo | `Espaço` |
| Crossfader pro centro | `Home` |
| Crossfader esquerda/direita | `←` / `→` |
| Alternar modo | `Tab` |
| Mostrar atalhos | `?` |

Existe também um **atalho global** (funciona mesmo com o app em segundo
plano, na versão desktop) pra Play/Pause do deck ativo — pode ser
ativado/desativado nas configurações.

---

## 11. Modo de Aprendizado

Uma seção separada com aulas curtas e desafios práticos pra quem está
aprendendo a mixar:

- **Lições**: Introdução ao DJ, Beatmatching, Transições, Equalização,
  Efeitos, e uma seção de Desafios.
- **Desafios interativos**: desafio de beatmatch (casar o BPM de ouvido),
  desafio de transição, e desafio de EQ — cada um pontua (usando a mesma
  lógica de avaliação de mixagem do Assistente de IA, seção 14) e contribui
  pro seu progresso geral, que fica salvo entre sessões.

---

## 12. Backup e Restauração

Em Configurações → Backup:

- **Exportar**: gera um arquivo `.json` com playlists, faixas, cache do
  Spotify, histórico, marcadores (hot cues/loops), atalhos personalizados e
  progresso do modo de aprendizado — tudo num arquivo só, com nome contendo
  a data.
- **Importar**: ao escolher um arquivo de backup, o app pergunta se você
  quer **substituir tudo** ou **mesclar** (nesse caso, playlists novas são
  adicionadas e faixas repetidas — mesmo nome de arquivo — são ignoradas
  pra não duplicar). Antes de substituir tudo, o app guarda automaticamente
  uma cópia de segurança do estado atual, por precaução.

---

## 13. Marcadores por faixa (persistência automática)

Hot cues, loops e ponto de cue de cada música ficam salvos automaticamente
por faixa (usando o caminho do arquivo, ou o nome como alternativa) — ou
seja, da próxima vez que você carregar aquela mesma música num deck, seus
hot cues e loops já aparecem prontos, sem precisar refazer.

---

## 14. Assistente de IA

Um "co-piloto" no card "Em reprodução" (topo da tela) que analisa os dois
decks a cada segundo e mostra indicadores coloridos + uma mensagem central:

- **BPM**: avisa quando os decks estão desalinhados (por %), sugerindo usar
  o SYNC; marca "BPM perfeito" quando estão praticamente idênticos.
- **Tonalidade (Camelot)**: indica se as tonalidades dos dois decks tocando
  são harmonicamente compatíveis.
- **Clipping**: alerta se o nível de algum deck está distorcendo.
- **Tempo restante**: avisa com antecedência (60s, 30s, 10s) quando a faixa
  que está tocando está terminando e o outro deck ainda não foi preparado
  pra transição.
- **Conflito de graves**: sugere cortar o grave de um dos decks quando os
  dois estão tocando com graves altos ao mesmo tempo.
- Sem nada relevante pra avisar, mostra uma dica rotativa de DJ (atalhos,
  teoria musical, técnica de mixagem).

Ajustável nas Configurações (seção 16) em quatro níveis — **Detalhado**
(mensagens extras, ex: sobre tonalidades incompatíveis), **Normal**
(padrão), **Mínimo** (sem as dicas rotativas) e **Desligado**. É um
assistente baseado em regras — compara valores já calculados (BPM, tom,
energia, nível de áudio) contra limites fixos — não um modelo generativo
conversando com você.

---

## 15. Múltiplas janelas (multi-monitor)

Pelo botão dedicado na barra de ferramentas dá pra "destacar" até 3 grandes
seções da interface em janelas separadas do sistema operacional — cada uma
pode ir pra um monitor diferente — e reunir tudo de volta a qualquer
momento:

- **Visualização**: "Em reprodução" + as waveforms dos dois decks.
- **Decks, Mixer & Efeitos**: os controles dos decks A/B, o mixer central e
  o rack de efeitos.
- **Biblioteca, Playlist & Fila**: fila de reprodução, playlists e
  biblioteca (incluindo os modais que abrem a partir dela — nova playlist,
  importar do Spotify, editor de mixagem manual, editor de playlist).

As janelas destacadas continuam totalmente funcionais (sliders, botões,
atalhos de teclado, waveforms em tempo real) porque as seções de verdade são
movidas pra lá, não copiadas. Dá também pra reordenar, na janela principal,
quais seções ficam em qual posição quando nada está destacado.

---

## 16. Configurações gerais

- **Quantização**: alinhamento de ações (loop, cue) ao grid de batidas.
- **Nível da IA**: Detalhado / Normal / Mínimo / Desligado — ver seção 14.
- **Transição padrão**: valor inicial do crossfade (sincronizado com o
  slider da Fila — seção 3).
- **Normalização de volume**: nivela automaticamente o volume entre faixas
  com masters muito diferentes.
- **Peso da "vibe" na ordenação**: o quanto o embedding de áudio (YAMNet,
  seção 1) pesa na Ordenação Inteligente. Só faz efeito com o critério
  "Umbra" escolhido na Biblioteca ou nas Faixas da playlist — o slider fica
  esmaecido quando nenhum dos dois está nesse critério.
- **Atalho global**: liga/desliga o atalho de Play/Pause que funciona fora
  da janela do app.
