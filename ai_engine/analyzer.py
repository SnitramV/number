import sys
import json
import warnings

# Suprime os avisos chatos do Librosa no terminal para não quebrar o JSON
warnings.filterwarnings('ignore')

try:
    import numpy as np
    import librosa
except ImportError as error:
    print(json.dumps({"ok": False, "error": f"Dependência de análise ausente: {error.name}. Execute npm run setup:ai."}))
    sys.exit(1)


def _estimate_downbeat_phase(y, sr, beat_frames):
    # librosa.beat.beat_track() só acha um pulso consistente — não sabe
    # qual das batidas é o "1" do compasso (isso é detecção de MÉTRICA, uma
    # tarefa de MIR diferente e mais difícil). Estimamos isso votando: em
    # 4/4 (o padrão avassalador em EDM/House/Pop, o público-alvo do app), a
    # batida 1 costuma ter o ataque mais forte (o kick mais pesado das 4
    # batidas do compasso). Comparamos a força média do onset nas 4 fases
    # possíveis (batida 0,1,2,3 mod 4) e escolhemos a mais forte.
    #
    # IMPORTANTE — o que isto resolve e o que NÃO resolve: isto estima em
    # qual das 4 batidas cai o início do COMPASSO (bar), reduzindo o erro de
    # alinhamento de até 3 batidas pra ~0. Não resolve qual dos 8 compassos
    # é o início da FRASE de 32 batidas — isso exigiria detecção de estrutura
    # (onde a música muda de seção), um problema bem maior, já parcialmente
    # tratado do lado JS via embeddings YAMNet (embedding-engine.js). Aqui
    # ficamos só com o alinhamento de compasso, que já é uma melhoria real
    # sobre assumir que beat_frames[0] é sempre a batida 1.
    if len(beat_frames) < 4:
        return 0

    onset_env = librosa.onset.onset_strength(y=y, sr=sr)
    if len(onset_env) == 0:
        return 0

    idx = np.clip(beat_frames, 0, len(onset_env) - 1)
    onset_at_beats = onset_env[idx]

    best_phase, best_score = 0, -np.inf
    for phase in range(4):
        picks = onset_at_beats[phase::4]
        if len(picks) == 0:
            continue
        score = float(np.mean(picks))
        if score > best_score:
            best_score = score
            best_phase = phase
    return best_phase


def analyze_track(file_path):
    try:
        # Carrega a música (sr=22050 processa mais rápido sem perder precisão de tempo)
        y, sr = librosa.load(file_path, sr=22050)
        
        # 1. Detecta o BPM e todos os frames exatos de batidas
        tempo, beat_frames = librosa.beat.beat_track(y=y, sr=sr)
        bpm = float(tempo[0]) if isinstance(tempo, np.ndarray) else float(tempo)
        beat_times = librosa.frames_to_time(beat_frames, sr=sr)
        
        if len(beat_times) < 32:
            raise ValueError("Música muito curta ou sem batidas detectáveis")

        # Estimativa de fase do downbeat — isolada em try/except própria:
        # se algo der errado aqui (ex: faixa atípica que quebra o cálculo de
        # onset strength), caímos de volta no comportamento antigo (fase 0,
        # ou seja, trata a primeira batida detectada como downbeat) em vez
        # de derrubar a análise inteira por causa de uma melhoria opcional.
        try:
            downbeat_phase = _estimate_downbeat_phase(y, sr, beat_frames)
        except Exception:
            downbeat_phase = 0

        downbeat_indices = [i for i in range(len(beat_times)) if (i - downbeat_phase) % 4 == 0]

        # 2. Lógica Profissional de Mixagem DJ:
        # Frase musical padrão no EDM/Funk/Pop tem 32 batidas (8 compassos)
        beats_for_transition = 32
        beat_duration = 60.0 / bpm
        transition_duration = beats_for_transition * beat_duration
        
        # Intro: primeiro DOWNBEAT real da faixa (batida 1 do compasso,
        # estimada acima) — não simplesmente a primeira batida detectada,
        # que podia cair em qualquer uma das 4 posições do compasso.
        intro_start = float(beat_times[downbeat_indices[0]]) if downbeat_indices else float(beat_times[0])
        
        # Outro: o downbeat mais próximo (sem passar) de 32 batidas antes do
        # fim — garante que a transição comece em início de compasso, não no
        # meio de um, mesmo que isso desloque o alvo em até 3 batidas.
        target_index = max(0, len(beat_times) - beats_for_transition)
        outro_candidates = [i for i in downbeat_indices if i <= target_index]
        if outro_candidates:
            outro_index = outro_candidates[-1]
        elif downbeat_indices:
            outro_index = downbeat_indices[-1]
        else:
            outro_index = target_index
        outro_start = float(beat_times[outro_index])
        
        # 3. Empacota a matemática exata num JSON para o JavaScript
        result = {
            "ok": True,
            "bpm": round(bpm, 2),
            "intro_start": round(intro_start, 4),
            "outro_start": round(outro_start, 4),
            "transition_duration": round(transition_duration, 4),
            "first_beat": round(beat_times[0], 4),
            "downbeat_phase": downbeat_phase
        }
        
        print(json.dumps(result))
        
    except Exception as e:
        print(json.dumps({"ok": False, "error": str(e)}))

def analyze_transition_clip(file_path):
    # Diferente de analyze_track(): aqui o arquivo JÁ É só o trechinho da
    # transição (gravado/recortado pelo usuário), não a faixa inteira — não
    # há "intro"/"outro" pra achar, só BPM e a grade de batidas do próprio
    # trecho. Usado por learned-transitions.js pra saber a duração REAL de
    # um exemplo de transição capturado (print + áudio), em vez de estimar.
    try:
        y, sr = librosa.load(file_path, sr=22050)
        duration_sec = float(len(y) / sr)

        tempo, beat_frames = librosa.beat.beat_track(y=y, sr=sr)
        bpm = float(tempo[0]) if isinstance(tempo, np.ndarray) else float(tempo)
        beat_times = librosa.frames_to_time(beat_frames, sr=sr)

        result = {
            "ok": True,
            "bpm": round(bpm, 2) if bpm > 0 else None,
            "duration_sec": round(duration_sec, 4),
            "beat_times": [round(float(t), 4) for t in beat_times],
            "first_beat": round(float(beat_times[0]), 4) if len(beat_times) else None
        }
        print(json.dumps(result))

    except Exception as e:
        print(json.dumps({"ok": False, "error": str(e)}))


if __name__ == "__main__":
    if '--check' in sys.argv:
        print(json.dumps({"ok": True, "librosa": librosa.__version__, "numpy": np.__version__}))
        sys.exit(0)
    if len(sys.argv) < 2:
        print(json.dumps({"ok": False, "error": "Caminho do arquivo não fornecido."}))
        sys.exit(1)

    file_path = sys.argv[1]
    # --mode=transition_clip (ver electron/main.js, IPC "analyze-transition-clip")
    # roda a análise mais simples de trecho avulso em vez da análise completa
    # de faixa (que exige >= 32 batidas e calcula pontos de intro/outro —
    # nem faz sentido pra um clipe que JÁ É a transição inteira).
    mode = next((a.split('=', 1)[1] for a in sys.argv[2:] if a.startswith('--mode=')), 'track')
    if mode == 'transition_clip':
        analyze_transition_clip(file_path)
    else:
        analyze_track(file_path)
