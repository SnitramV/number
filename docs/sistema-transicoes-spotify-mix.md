# Documentação: Sistema de Transições do Spotify Mix

## Visão Geral da Interface

A tela de edição de transições possui 5 dropdowns/categorias principais, navegáveis por swipe (indicado pelos pontos de paginação na parte inferior): **Volume**, **EQ**, **Filtrar**, **Efeitos** e **Loop**. Cada transição pré-definida (Predefinições) combina configurações específicas dessas 5 categorias, com o toggle **Match de beats** sempre ativo.

---

## 1. Categoria: VOLUME (ícone azul)

### Opções disponíveis no dropdown

| Opção | Descrição visual |
|---|---|
| Corte central | Corte abrupto no meio da transição |
| Transição gradual | Fade suave e contínuo |
| Fade in com saída rápida | Entrada suave, saída abrupta |
| Fade in de 1 compasso com corte na saída | Fade in delimitado a 1 compasso |
| Sobreposição de 1 compasso com corte na saída | Overlap de 1 compasso |
| Sobrepor | Sobreposição total das faixas |
| Fade in fade out | Entrada e saída suaves |
| Corte na entrada com fade out | Entrada abrupta, saída suave |
| Fade in com corte na saída | Entrada suave, corte abrupto na saída |

---

## 2. Categoria: EQ (ícone amarelo)

### Opções disponíveis no dropdown

| Opção | Descrição visual |
|---|---|
| Troca de grave central | Troca do grave no ponto central |
| Fim da troca de graves | Grave finaliza a troca |
| Início da troca de graves | Grave inicia a troca |
| Transição de 3 bandas | Curva em 3 estágios de frequência |
| Corte rápido de graves | Corte abrupto dos graves |
| Corte longo de graves | Corte gradual e estendido |
| Fade out de graves | Graves diminuem suavemente |
| Nenhum | Sem processamento de EQ |

---

## 3. Categoria: FILTRAR (ícone rosa/magenta)

### Opções disponíveis no dropdown

| Opção | Descrição visual |
|---|---|
| Nenhum | Sem filtro aplicado |
| Filtro passa-baixa na saída | Low-pass aplicado à faixa de saída |
| Filtro passa-baixa na entrada | Low-pass aplicado à faixa de entrada |
| Filtro passa-baixa na entrada, filtro passa-baixa na saída | Low-pass em ambas |
| Filtro passa-baixa na entrada, filtro passa-alta na saída | Combinação low-pass/high-pass |
| Filtro passa-alta na saída | High-pass na saída |
| Filtro passa-alta na entrada | High-pass na entrada |
| Filtro passa-alta na entrada, filtro passa-alta na saída | High-pass em ambas |
| Filtro passa-alta na entrada, filtro passa-baixa na saída | Combinação high-pass/low-pass |
| Filtro passa-alta na metade da saída | High-pass parcial na saída |
| Saída de ruído final | Efeito de ruído na finalização |

---

## 4. Categoria: EFEITOS (ícone cinza)

### Subcategoria: Eco/Delay

| Opção | Descrição |
|---|---|
| Saída ¾ com eco final | Eco aplicado nos últimos 3/4 da saída |
| 1 corte com eco final | Corte completo com eco |
| 1 saída com eco final | Saída completa com eco |
| ½ saída com eco final | Eco em metade da saída |
| Corte ¾ com eco final | Corte em 3/4 com eco |
| ½ corte com atraso final | Delay em metade do corte |
| Corte ¾ com atraso final | Delay em 3/4 do corte |
| ½ corte com eco final | Eco em metade do corte |

### Subcategoria: Reverb

| Opção | Descrição |
|---|---|
| Saída de reverb central | Reverb no ponto central da saída |
| Corte de reverb final | Reverb aplicado ao corte final |
| Saída de reverb final | Reverb na saída final |

### Sem efeito

| Opção | Descrição |
|---|---|
| Nenhum | Sem efeitos aplicados |

---

## 5. Categoria: LOOP (ícone laranja)

### Opções disponíveis no dropdown

| Opção | Descrição |
|---|---|
| Nenhum | Sem loop |
| Loop de 1 batida | Repete 1 beat |
| Loop de 2 batidas | Repete 2 beats |
| Loop de 4 batidas | Repete 4 beats |
| Loop de 8 batidas | Repete 8 beats |
| Loop de 16 batidas | Repete 16 beats |

---

## 6. Predefinições (Presets) — Combinações Completas

Cada preset combina uma configuração específica das 5 categorias acima.

### 🔹 Corte seco

| Categoria | Valor selecionado |
|---|---|
| Volume | Corte central |
| EQ | Nenhum |
| Filtrar | Nenhum |
| Efeitos | Nenhum |
| Loop | Nenhum |
| Match de beats | Ativado |

### 🔹 Surgir

| Categoria | Valor selecionado |
|---|---|
| Volume | Fade in com corte na saída |
| EQ | Fim da troca de graves |
| Filtrar | Filtro passa-alta na metade da saída |
| Efeitos | Saída de reverb final |
| Loop | Nenhum |
| Match de beats | Ativado |

### 🔹 Dissolver

| Categoria | Valor selecionado |
|---|---|
| Volume | Fade in com corte na saída |
| EQ | Fim da troca de graves |
| Filtrar | Filtro passa-alta na metade da saída |
| Efeitos | ½ saída com eco final |
| Loop | Nenhum |
| Match de beats | Ativado |

### 🔹 Mistura suave

| Categoria | Valor selecionado |
|---|---|
| Volume | Sobrepor |
| EQ | Transição de 3 bandas |
| Filtrar | Nenhum |
| Efeitos | Nenhum |
| Loop | Nenhum |
| Match de beats | Ativado |

### 🔹 Onda grave

| Categoria | Valor selecionado |
|---|---|
| Volume | Sobrepor |
| EQ | Troca de grave central |
| Filtrar | Filtro passa-baixa na entrada, filtro... (texto truncado na tela) |
| Efeitos | Nenhum |
| Loop | Nenhum |
| Match de beats | Ativado |

### 🔹 Mescla gradual

| Categoria | Valor selecionado |
|---|---|
| Volume | Fade in fade out |
| EQ | Troca de grave central |
| Filtrar | Filtro passa-alta na entrada, filtro... (texto truncado na tela) |
| Efeitos | Nenhum |
| Loop | Nenhum |
| Match de beats | Ativado |

### 🔹 Crossfade

| Categoria | Valor selecionado |
|---|---|
| Volume | Transição gradual |
| EQ | Troca de grave central |
| Filtrar | Nenhum |
| Efeitos | Nenhum |
| Loop | Nenhum |
| Match de beats | Ativado |

### 🔹 Crescendo

| Categoria | Valor selecionado |
|---|---|
| Volume | Sobrepor |
| EQ | Fim da troca de graves |
| Filtrar | Filtro passa-baixa na entrada, filtro... (texto truncado na tela) |
| Efeitos | Nenhum |
| Loop | Nenhum |
| Match de beats | Ativado |

### 🔹 Automático

| Categoria | Valor selecionado |
|---|---|
| Configuração | Definida automaticamente pelo app (não detalhada nas capturas de tela) |

---

## 7. Elementos Fixos da Interface

- **Botão "Beta"**: indica que o recurso está em fase de testes
- **Menu de três pontos (⋮)**: opções adicionais
- **Botão "Salvar"** (verde): confirma a transição
- **Linha verde vertical**: marcador de posição/beat de referência
- **"2 compassos"**: duração da transição (dropdown editável)
- **Match de beats**: toggle verde que sincroniza o BPM entre as faixas
- **Linhas coloridas no waveform**: representam visualmente a curva de cada parâmetro
  - Azul = Volume
  - Amarelo = EQ
  - Rosa/Magenta = Filtro
  - Cinza = Efeitos
