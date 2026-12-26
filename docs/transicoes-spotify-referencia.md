# Referência: Sistema de Transições do Spotify (Beta) — Base para correção do seu projeto

## 1. Estrutura geral da funcionalidade

O Spotify organiza a transição em **6 parâmetros independentes**, cada um com um dropdown de opções pré-definidas (não são valores livres, são combinações fixas por preset):

| Parâmetro | O que controla |
|---|---|
| **Volume** | Curva de fade/corte do volume entre as duas faixas |
| **EQ** | Como os graves/médios/agudos são trocados durante a transição |
| **Filtro** | Aplicação de filtro passa-alta / passa-baixa na entrada e/ou saída |
| **Efeitos** | Reverb/eco aplicado no fim da faixa que está saindo |
| **Loop** | Repetição de trechos (batidas) durante a transição |
| **Duração da transição** | Medida em **compassos** (não em segundos fixos) — 1 compasso ≈ 1.7s, 2 compassos etc. O tempo em segundos varia conforme o BPM da faixa |
| **Match de beats** | Toggle separado — ajusta o BPM automaticamente para alinhar as batidas |

⚠️ **Ponto crítico**: no seu print (Imagem 1), a duração está fixa em "1 compasso" e os dropdowns mostram apenas texto truncado sem os presets nomeados (Automático, Crossfade, etc.) nem os campos **Efeitos** e **Loop** com opções reais — isso indica que seu sistema ainda não implementa a lógica de presets combinados, só os campos soltos.

---

## 2. Os 11 Presets + Personalizado

Cada preset é uma **combinação fixa** de Volume + EQ + Filtro (Efeitos e Loop geralmente ficam "Nenhum" nos presets padrão, sendo mais usados no modo Personalizado):

| Preset | Volume | EQ | Filtro |
|---|---|---|---|
| **Automático** | Sobrepor | Troca de grave central | Passa-baixa na entrada / passa-alta na saída |
| **Crossfade** | Transição gradual | Troca de grave central | Nenhum |
| **Crescendo** | Sobrepor | Fim da troca de graves | Passa-baixa na entrada / passa-alta na saída |
| **Mistura suave** | Sobrepor | Transição de 3 bandas | Nenhum |
| **Onda grave** | Sobrepor | Troca de grave central | Passa-baixa na entrada / passa-alta na saída |
| **Mescla gradual** | Fade in / fade out | Troca de grave central | Passa-alta na entrada / passa-alta na saída |
| **Corte seco** | Corte central | Nenhum | Nenhum |
| **Dissolver** | Fade in com corte na saída | Fim da troca de graves | Passa-alta na metade da saída |
| **Surgir** | Fade in com corte na saída | Fim da troca de graves | Passa-alta na metade da saída |
| **Afterglow** | Transição gradual | Troca de grave central | Nenhum |
| **Sem transição** | Nenhum | Nenhum | Nenhum |
| **Personalizado** | (livre — usuário escolhe qualquer combinação abaixo) | | |

> Observação: "Dissolver" e "Surgir" têm a mesma combinação técnica nos meus prints — a diferença visual entre eles provavelmente está em detalhes de curva (ease-in vs ease-out) que não aparecem no texto, só no gráfico.

---

## 3. Todas as opções de cada dropdown (modo Personalizado)

### Volume
- Corte central
- Transição gradual
- Fade in com saída rápida
- Fade in de 1 compasso com corte na saída
- Sobreposição de 1 compasso com corte na saída
- Sobrepor (fade suave)
- Fade in / fade out
- Fade in com corte na saída
- Nenhum

### EQ
- Transição de 3 bandas
- Corte rápido de graves
- Corte longo de graves
- Fade out de graves
- Troca de grave central
- Fim da troca de graves
- Nenhum

### Filtro
- Filtro passa-alta na entrada, filtro passa-alta na saída
- Filtro passa-alta na entrada, filtro passa-baixa na saída
- Filtro passa-alta na metade da saída
- Saída de ruído final
- Passa-baixa na entrada / passa-alta na saída
- Nenhum

### Efeitos
- Nenhum
- Saída de reverb central
- Corte de reverb final
- Saída de reverb final
- ½ corte com eco final

### Loop
- Nenhum
- Loop de 1 batida
- Loop de 2 batidas
- Loop de 4 batidas
- Loop de 8 batidas

### Duração da transição
- Medida em compassos (ex: 1, 2 compassos), com conversão automática para segundos baseada no BPM

### Match de beats
- Toggle on/off, independente dos presets — ajusta o BPM da faixa de entrada para casar com a de saída

---

## 4. Prompt de correção pronto para usar no seu projeto

Copie e adapte o texto abaixo para seu time/IA/dev que está implementando o sistema:

> Meu sistema de transição automática de faixas está estruturalmente incompleto comparado à referência (Spotify Beta). Preciso corrigir o seguinte:
>
> 1. **Implementar os 11 presets fixos + modo Personalizado**: Automático, Crossfade, Crescendo, Mistura suave, Onda grave, Mescla gradual, Corte seco, Dissolver, Surgir, Afterglow, Sem transição. Cada preset deve aplicar automaticamente uma combinação pré-definida de Volume + EQ + Filtro (não deixar os 3 campos vazios/genéricos como está agora).
> 2. **Adicionar os campos Efeitos e Loop**, que hoje aparecem no meu app mas sem opções reais. Efeitos deve ter: Nenhum, Saída de reverb central, Corte de reverb final, Saída de reverb final, ½ corte com eco final. Loop deve ter: Nenhum, Loop de 1/2/4/8 batidas.
> 3. **Corrigir os textos e opções de cada dropdown** para bater com as listas completas de Volume, EQ e Filtro (ver documento anexo), em vez dos valores genéricos atuais.
> 4. **Duração da transição** deve ser calculada em compassos (não segundos fixos), convertendo para segundos com base no BPM da faixa (ex: 1 compasso a 130 BPM ≈ 1.85s).
> 5. **Match de beats** deve ser um toggle independente dos presets, que ajusta o BPM da faixa de entrada para alinhar com a de saída quando ativado.
> 6. Ao trocar de preset, os campos Volume/EQ/Filtro devem mudar automaticamente para os valores da tabela de referência; ao editar manualmente qualquer campo, o sistema deve mudar para "Personalizado".

---

## 5. Limitação importante

Alguns valores de Filtro nos meus prints aparecem truncados na tela ("Filtro passa-alta na entrada, filtro ..."), então para os presets **Dissolver**, **Surgir**, **Mescla gradual** e **Personalizado**, o texto completo da terceira opção não pôde ser confirmado 100% — vale revisar direto no app caso precise de precisão total nesses casos específicos.
