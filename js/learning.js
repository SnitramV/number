// ============================================================
// MixMaster DJ — Learning Mode (learning.js)
// Sistema de aprendizado interativo com tutoriais e desafios
// ============================================================
window.MixMaster = window.MixMaster || {};

MixMaster.LearningMode = class LearningMode {
    constructor(app) {
        this.app = app;
        this.isOpen = false;
        this.currentLesson = 'intro';
        this.progress = {};
        this.score = 0;
        this.challengeActive = false;
        this.challengeTimer = null;
        this._saveTimer = null;

        // Progresso das lições
        this.lessons = {
            intro: { title: 'Introdução ao DJ', completed: false, score: 0 },
            beatmatch: { title: 'Beatmatching', completed: false, score: 0 },
            transition: { title: 'Transições', completed: false, score: 0 },
            eq: { title: 'Equalização', completed: false, score: 0 },
            effects: { title: 'Efeitos', completed: false, score: 0 },
            challenge: { title: 'Desafios', completed: false, score: 0 }
        };
    }

    async init() {
        this._bindNavigation();
        await this._loadProgress();
    }

    open() {
        this.isOpen = true;
        this.loadLesson(this.currentLesson);
        this._updateProgress();
    }

    close() {
        this.isOpen = false;
        this._stopChallenge();
        this._saveProgress();
    }

    // ============================================================
    // NAVEGAÇÃO
    // ============================================================
    _bindNavigation() {
        document.querySelectorAll('.learning-nav-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                const lesson = btn.dataset.lesson;
                document.querySelectorAll('.learning-nav-btn').forEach(b => b.classList.toggle('active', b === btn));
                this.loadLesson(lesson);
            });
        });
    }

    // ============================================================
    // CARREGAR LIÇÃO
    // ============================================================
    loadLesson(lessonId) {
        this.currentLesson = lessonId;
        const body = document.getElementById('learning-body');
        if (!body) return;

        const content = this._getLessonContent(lessonId);
        body.innerHTML = content;

        // Bind botões interativos da lição
        this._bindLessonInteractions(lessonId);
    }

    _getLessonContent(lessonId) {
        const lessons = {
            intro: `
                <div class="lesson">
                    <h3>Bem-vindo ao MixMaster DJ!</h3>
                    <p>Aqui você vai aprender os fundamentos de DJ, desde o básico até técnicas avançadas.</p>
                    
                    <div class="lesson-section">
                        <h4>O que é DJing?</h4>
                        <p>DJing é a arte de mixar músicas de forma contínua, criando uma experiência musical fluida. O DJ seleciona, combina e transiciona entre faixas usando técnicas como:</p>
                        <ul>
                            <li><strong>Beatmatching:</strong> Alinhar o tempo (BPM) de duas músicas</li>
                            <li><strong>Mixagem com EQ:</strong> Ajustar frequências para transições suaves</li>
                            <li><strong>Efeitos:</strong> Adicionar texturas sonoras criativas</li>
                            <li><strong>Seleção musical:</strong> Escolher músicas que combinam em energia e tonalidade</li>
                        </ul>
                    </div>

                    <div class="lesson-section">
                        <h4>Conheça a Interface</h4>
                        <div class="lesson-steps">
                            <div class="lesson-step">
                                <span class="step-number">1</span>
                                <div>
                                    <strong>Decks A e B:</strong> São os dois "toca-discos" virtuais. Cada um toca uma música independente.
                                </div>
                            </div>
                            <div class="lesson-step">
                                <span class="step-number">2</span>
                                <div>
                                    <strong>Mixer Central:</strong> Controla o volume, EQ (grave/médio/agudo) e o crossfader entre os decks.
                                </div>
                            </div>
                            <div class="lesson-step">
                                <span class="step-number">3</span>
                                <div>
                                    <strong>Waveform:</strong> A representação visual do som. Permite ver a estrutura da música.
                                </div>
                            </div>
                            <div class="lesson-step">
                                <span class="step-number">4</span>
                                <div>
                                    <strong>Efeitos (FX):</strong> Echo, Reverb, Flanger, Phaser — adicione criatividade à sua mixagem.
                                </div>
                            </div>
                        </div>
                    </div>

                    <div class="lesson-action">
                        <button class="btn-lesson-action" onclick="window.MixMaster.app?.learning.completeLesson('intro')">
                            Entendi — Próxima lição
                        </button>
                    </div>
                </div>
            `,

            beatmatch: `
                <div class="lesson">
                    <h3>Beatmatching — Alinhando o Tempo</h3>
                    <p>Beatmatching é a habilidade fundamental de todo DJ: sincronizar o BPM de duas músicas.</p>

                    <div class="lesson-section">
                        <h4>O que é BPM?</h4>
                        <p><strong>BPM (Beats Per Minute)</strong> é a velocidade da música. Quanto maior o BPM, mais rápida a música.</p>
                        <div class="bpm-examples">
                            <div class="bpm-example"><span>70-90</span> Hip-Hop, R&B</div>
                            <div class="bpm-example"><span>100-115</span> Reggaeton, Afro</div>
                            <div class="bpm-example"><span>120-130</span> House, Deep House</div>
                            <div class="bpm-example"><span>126-132</span> Tech House, Techno</div>
                            <div class="bpm-example"><span>138-150</span> Trance, Hardstyle</div>
                            <div class="bpm-example"><span>170-180</span> Drum & Bass</div>
                        </div>
                    </div>

                    <div class="lesson-section">
                        <h4>Como fazer Beatmatching</h4>
                        <div class="lesson-steps">
                            <div class="lesson-step">
                                <span class="step-number">1</span>
                                <div>Carregue uma música em cada deck</div>
                            </div>
                            <div class="lesson-step">
                                <span class="step-number">2</span>
                                <div>Observe o BPM de cada deck (exibido abaixo do nome da música)</div>
                            </div>
                            <div class="lesson-step">
                                <span class="step-number">3</span>
                                <div>Use o <strong>PITCH fader</strong> para ajustar a velocidade até os BPMs ficarem iguais</div>
                            </div>
                            <div class="lesson-step">
                                <span class="step-number">4</span>
                                <div>Ou simplesmente aperte <strong>SYNC</strong> para sincronização automática.</div>
                            </div>
                        </div>
                    </div>

                    <div class="lesson-challenge">
                        <h4>Mini Desafio: Beatmatch Manual</h4>
                        <p>Carregue duas músicas e tente alinhar o BPM manualmente usando o pitch fader (sem usar SYNC!).</p>
                        <p>Meta: Deixe a diferença de BPM menor que 1.0</p>
                        <button class="btn-lesson-challenge" id="btn-challenge-beatmatch" 
                            onclick="window.MixMaster.app?.learning.startBeatmatchChallenge()">
                            Iniciar Desafio
                        </button>
                        <div id="challenge-beatmatch-result" class="challenge-result hidden"></div>
                    </div>

                    <div class="lesson-action">
                        <button class="btn-lesson-action" onclick="window.MixMaster.app?.learning.completeLesson('beatmatch')">
                            Concluir lição
                        </button>
                    </div>
                </div>
            `,

            transition: `
                <div class="lesson">
                    <h3>Transições — A Arte de Mixar</h3>
                    <p>Uma boa transição é quando o público nem percebe a troca de música.</p>

                    <div class="lesson-section">
                        <h4>Tipos de Transição</h4>
                        <div class="transition-types">
                            <div class="transition-type">
                                <h5>Crossfade Simples</h5>
                                <p>Mova o crossfader lentamente de um deck para o outro. Ideal para iniciantes.</p>
                            </div>
                            <div class="transition-type">
                                <h5>EQ Mixing</h5>
                                <p>A técnica profissional: troque os graves entre os decks gradualmente. Corte o LOW do track novo, depois vá trocando.</p>
                            </div>
                            <div class="transition-type">
                                <h5>Efeito + Cut</h5>
                                <p>Aplique Echo ou Reverb no track que sai, depois faça um corte seco para o novo track.</p>
                            </div>
                            <div class="transition-type">
                                <h5>Loop + Blend</h5>
                                <p>Coloque um loop na seção de saída, mixe o novo track, e retire o loop quando estiver pronto.</p>
                            </div>
                        </div>
                    </div>

                    <div class="lesson-section">
                        <h4>Passo a Passo: EQ Mixing</h4>
                        <div class="lesson-steps">
                            <div class="lesson-step"><span class="step-number">1</span><div>Alinhe os BPMs (SYNC)</div></div>
                            <div class="lesson-step"><span class="step-number">2</span><div>Corte o LOW do Deck B (que vai entrar)</div></div>
                            <div class="lesson-step"><span class="step-number">3</span><div>Abra o volume do Deck B pelo fader</div></div>
                            <div class="lesson-step"><span class="step-number">4</span><div>Gradualmente, aumente o LOW do Deck B e reduza o LOW do Deck A</div></div>
                            <div class="lesson-step"><span class="step-number">5</span><div>Ajuste os MIDs e HIGHs conforme necessário</div></div>
                            <div class="lesson-step"><span class="step-number">6</span><div>Feche o volume do Deck A quando a transição estiver completa</div></div>
                        </div>
                    </div>

                    <div class="lesson-challenge">
                        <h4>Desafio: Transição Suave</h4>
                        <p>Faça uma transição usando EQ mixing. A IA vai avaliar sua performance!</p>
                        <button class="btn-lesson-challenge" onclick="window.MixMaster.app?.learning.startTransitionChallenge()">
                            Iniciar Desafio
                        </button>
                        <div id="challenge-transition-result" class="challenge-result hidden"></div>
                    </div>

                    <div class="lesson-action">
                        <button class="btn-lesson-action" onclick="window.MixMaster.app?.learning.completeLesson('transition')">
                            Concluir lição
                        </button>
                    </div>
                </div>
            `,

            eq: `
                <div class="lesson">
                    <h3>Equalização — Controlando as Frequências</h3>

                    <div class="lesson-section">
                        <h4>As 3 Bandas do EQ</h4>
                        <div class="eq-bands">
                            <div class="eq-band" style="border-color:#ff6b6b">
                                <h5>LOW (Grave)</h5>
                                <p>Kick drum, bass line, sub-bass. É a "força" da música. <strong>Frequências: 20-250 Hz</strong></p>
                                <p class="eq-tip">Durante transições, nunca deixe os graves de ambos os decks no máximo.</p>
                            </div>
                            <div class="eq-band" style="border-color:#51cf66">
                                <h5>MID (Médio)</h5>
                                <p>Vocais, melodias, sintetizadores. O "corpo" da música. <strong>Frequências: 250-4000 Hz</strong></p>
                                <p class="eq-tip">Reduza os mids para criar espaço durante a transição.</p>
                            </div>
                            <div class="eq-band" style="border-color:#339af0">
                                <h5>HIGH (Agudo)</h5>
                                <p>Hi-hats, pratos, brilho. A "presença" da música. <strong>Frequências: 4000-20000 Hz</strong></p>
                                <p class="eq-tip">Cortar os agudos cria um efeito de abafar a música.</p>
                            </div>
                        </div>
                    </div>

                    <div class="lesson-section">
                        <h4>Técnica: EQ Swap</h4>
                        <p>A técnica mais usada por DJs profissionais em transições:</p>
                        <ol>
                            <li>Corte totalmente o LOW do Deck B</li>
                            <li>Aumente gradualmente o volume do Deck B</li>
                            <li>Quando estiver pronto, troque: suba o LOW do B e corte o LOW do A</li>
                            <li>Continue até que apenas o Deck B esteja tocando</li>
                        </ol>
                    </div>

                    <div class="lesson-action">
                        <button class="btn-lesson-action" onclick="window.MixMaster.app?.learning.completeLesson('eq')">
                            Concluir lição
                        </button>
                    </div>
                </div>
            `,

            effects: `
                <div class="lesson">
                    <h3>Efeitos — Adicionando Criatividade</h3>

                    <div class="lesson-section">
                        <h4>Efeitos Disponíveis</h4>
                        <div class="effects-guide">
                            <div class="effect-guide-item">
                                <h5>ECHO</h5>
                                <p>Repete o som com atraso, criando um efeito de eco. Ótimo para transições e drops.</p>
                                <p class="effect-when">Quando usar: Antes de pausar ou sair de uma faixa.</p>
                            </div>
                            <div class="effect-guide-item">
                                <h5>REVERB</h5>
                                <p>Adiciona sensação de espaço, como se a música estivesse em uma sala grande.</p>
                                <p class="effect-when">Quando usar: Para dar profundidade durante breakdowns.</p>
                            </div>
                            <div class="effect-guide-item">
                                <h5>DELAY</h5>
                                <p>Similar ao echo, mas com repetições mais rítmicas e controladas.</p>
                                <p class="effect-when">Quando usar: Em seções rítmicas para criar textura.</p>
                            </div>
                            <div class="effect-guide-item">
                                <h5>FLANGER</h5>
                                <p>Cria um som "varrendo" as frequências, como um jato passando.</p>
                                <p class="effect-when">Quando usar: Para build-ups e transições dramáticas.</p>
                            </div>
                            <div class="effect-guide-item">
                                <h5>PHASER</h5>
                                <p>Similar ao flanger, mas mais sutil. Cria um efeito de ondulação no som.</p>
                                <p class="effect-when">Quando usar: Para adicionar movimento suave a uma seção.</p>
                            </div>
                        </div>
                    </div>

                    <div class="lesson-section">
                        <h4>Dicas para Efeitos</h4>
                        <ul>
                            <li>Menos é mais! Não use muitos efeitos ao mesmo tempo.</li>
                            <li>O knob de MIX controla a intensidade do efeito.</li>
                            <li>Comece com o mix baixo e aumente gradualmente.</li>
                            <li>Efeitos são como tempero: usados com moderação, realçam; em excesso, estragam.</li>
                        </ul>
                    </div>

                    <div class="lesson-action">
                        <button class="btn-lesson-action" onclick="window.MixMaster.app?.learning.completeLesson('effects')">
                            Concluir lição
                        </button>
                    </div>
                </div>
            `,

            challenge: `
                <div class="lesson">
                    <h3>Desafios de Mixagem</h3>
                    <p>Teste suas habilidades com desafios práticos!</p>

                    <div class="challenges-grid">
                        <div class="challenge-card">
                            <div class="challenge-icon">${MixMaster.Utils.iconHtml('target', 'icon icon-lg')}</div>
                            <h4>Beatmatch Manual</h4>
                            <p>Alinhe o BPM de dois tracks usando apenas o pitch fader.</p>
                            <p class="challenge-goal">Meta: Diferença < 1.0 BPM</p>
                            <button class="btn-lesson-challenge" onclick="window.MixMaster.app?.learning.startBeatmatchChallenge()">
                                Iniciar
                            </button>
                        </div>

                        <div class="challenge-card">
                            <div class="challenge-icon">${MixMaster.Utils.iconHtml('refresh', 'icon icon-lg')}</div>
                            <h4>Transição Suave</h4>
                            <p>Faça uma transição completa entre dois tracks sem clipping.</p>
                            <p class="challenge-goal">Meta: Pontuação > 70</p>
                            <button class="btn-lesson-challenge" onclick="window.MixMaster.app?.learning.startTransitionChallenge()">
                                Iniciar
                            </button>
                        </div>

                        <div class="challenge-card">
                            <div class="challenge-icon">${MixMaster.Utils.iconHtml('sliders', 'icon icon-lg')}</div>
                            <h4>EQ Master</h4>
                            <p>Faça uma transição usando apenas EQ, sem usar o crossfader.</p>
                            <p class="challenge-goal">Meta: Transição sem graves conflitantes</p>
                            <button class="btn-lesson-challenge" onclick="window.MixMaster.app?.learning.startEQChallenge()">
                                Iniciar
                            </button>
                        </div>
                    </div>

                    <div class="score-summary">
                        <h4>Sua Pontuação Total</h4>
                        <div class="total-score" id="total-score-display">${this.score}</div>
                        <div class="score-breakdown" id="score-breakdown">
                            <!-- Preenchido dinamicamente -->
                        </div>
                    </div>
                </div>
            `
        };

        return lessons[lessonId] || '<p>Lição não encontrada</p>';
    }

    // ============================================================
    // INTERAÇÕES DAS LIÇÕES
    // ============================================================
    _bindLessonInteractions(lessonId) {
        // Atualizar pontuação exibida
        const scoreDisplay = document.getElementById('total-score-display');
        if (scoreDisplay) scoreDisplay.textContent = this.score;

        const breakdown = document.getElementById('score-breakdown');
        if (breakdown) {
            breakdown.innerHTML = Object.entries(this.lessons).map(([id, lesson]) =>
                `<div class="score-item ${lesson.completed ? 'completed' : ''}">
                    ${lesson.completed ? 'Concluída' : 'Pendente'} — ${lesson.title}: ${lesson.score} pts
                </div>`
            ).join('');
        }
    }

    // ============================================================
    // DESAFIOS
    // ============================================================
    startBeatmatchChallenge() {
        const deckA = this.app.deckA;
        const deckB = this.app.deckB;

        if (!deckA.buffer || !deckB.buffer) {
            MixMaster.Utils.showNotification('Carregue músicas nos dois decks primeiro!', 'warning');
            return;
        }

        this.challengeActive = true;
        MixMaster.Utils.showNotification('Desafio iniciado! Alinhe os BPMs manualmente.', 'info');

        // Verificar a cada 2 segundos
        let checkCount = 0;
        const maxChecks = 30; // 60 segundos
        
        this.challengeTimer = setInterval(() => {
            checkCount++;
            const bpmDiff = Math.abs(deckA.getEffectiveBPM() - deckB.getEffectiveBPM());
            
            if (bpmDiff < 1.0 && deckA.isPlaying && deckB.isPlaying) {
                this._stopChallenge();
                const points = Math.round(Math.max(0, 100 - checkCount * 2));
                this.addScore('beatmatch', points);
                
                const resultEl = document.getElementById('challenge-beatmatch-result');
                if (resultEl) {
                    resultEl.classList.remove('hidden');
                    resultEl.innerHTML = `
                        <div class="challenge-success">
                            Parabéns! Beatmatch perfeito!<br>
                            Diferença: ${bpmDiff.toFixed(2)} BPM<br>
                            Pontuação: +${points} pts
                        </div>
                    `;
                }
                MixMaster.Utils.showNotification(`Desafio completo! +${points} pontos`, 'success');
                return;
            }

            if (checkCount >= maxChecks) {
                this._stopChallenge();
                const resultEl = document.getElementById('challenge-beatmatch-result');
                if (resultEl) {
                    resultEl.classList.remove('hidden');
                    resultEl.innerHTML = `
                        <div class="challenge-fail">
                            Tempo esgotado! Diferença: ${bpmDiff.toFixed(2)} BPM<br>
                            Tente novamente!
                        </div>
                    `;
                }
                MixMaster.Utils.showNotification('Tempo esgotado. Tente novamente!', 'warning');
            }
        }, 2000);
    }

    startTransitionChallenge() {
        const deckA = this.app.deckA;
        const deckB = this.app.deckB;

        if (!deckA.buffer || !deckB.buffer) {
            MixMaster.Utils.showNotification('Carregue músicas nos dois decks primeiro!', 'warning');
            return;
        }

        this.challengeActive = true;
        MixMaster.Utils.showNotification('Desafio de transição! Faça uma mixagem suave entre os decks.', 'info');

        // Avaliar após 30 segundos
        this.challengeTimer = setTimeout(() => {
            if (!this.app.assistant) return;
            const evaluation = this.app.assistant.evaluateMix();
            const points = evaluation.total;
            this.addScore('transition', points);
            this._stopChallenge();

            const resultEl = document.getElementById('challenge-transition-result');
            if (resultEl) {
                resultEl.classList.remove('hidden');
                resultEl.innerHTML = `
                    <div class="challenge-${points > 70 ? 'success' : points > 40 ? 'partial' : 'fail'}">
                        ${points > 70 ? 'Excelente!' : points > 40 ? 'Bom trabalho!' : 'Continue praticando!'}<br>
                        BPM Sync: ${evaluation.bpmSync}/30<br>
                        Key Match: ${evaluation.keyMatch}/20<br>
                        Volume: ${evaluation.volumeBalance}/20<br>
                        EQ: ${evaluation.eqManagement}/15<br>
                        Transição: ${evaluation.transitionSmooth}/15<br>
                        <strong>Total: ${points}/100 pts</strong>
                    </div>
                `;
            }
            MixMaster.Utils.showNotification(`Pontuação: ${points}/100`, points > 70 ? 'success' : 'info');
        }, 30000);
    }

    startEQChallenge() {
        MixMaster.Utils.showNotification('Desafio EQ: Faça uma transição usando apenas os EQs!', 'info');
        // Este desafio é mais observacional
        this.challengeActive = true;
        this.challengeTimer = setTimeout(() => {
            const evaluation = this.app.assistant.evaluateMix();
            const points = Math.min(100, evaluation.eqManagement * 5 + evaluation.volumeBalance * 2);
            this.addScore('eq', points);
            this._stopChallenge();
            MixMaster.Utils.showNotification(`EQ Challenge: ${points} pontos!`, 'success');
        }, 30000);
    }

    _stopChallenge() {
        this.challengeActive = false;
        if (this.challengeTimer) {
            clearInterval(this.challengeTimer);
            clearTimeout(this.challengeTimer);
            this.challengeTimer = null;
        }
    }

    // ============================================================
    // PROGRESSO E PONTUAÇÃO
    // ============================================================
    completeLesson(lessonId) {
        if (!this.lessons[lessonId].completed) {
            this.lessons[lessonId].completed = true;
            this.addScore(lessonId, 10); // Bônus por completar lição
            MixMaster.Utils.showNotification(`Lição "${this.lessons[lessonId].title}" concluída!`, 'success');
        }
        this._updateProgress();
        this._saveProgress();

        // Ir para próxima lição
        const lessonIds = Object.keys(this.lessons);
        const currentIndex = lessonIds.indexOf(lessonId);
        if (currentIndex < lessonIds.length - 1) {
            const nextLesson = lessonIds[currentIndex + 1];
            const nextBtn = document.querySelector(`.learning-nav-btn[data-lesson="${nextLesson}"]`);
            if (nextBtn) nextBtn.click();
        }
    }

    addScore(source, points) {
        this.score += points;
        if (this.lessons[source]) {
            this.lessons[source].score += points;
        }
        this._updateProgress();
        this._saveProgress();
    }

    _updateProgress() {
        const completed = Object.values(this.lessons).filter(l => l.completed).length;
        const total = Object.keys(this.lessons).length;
        const percent = Math.round((completed / total) * 100);

        const progressFill = document.getElementById('learning-progress-fill');
        const progressText = document.getElementById('learning-progress-text');
        const scoreEl = document.getElementById('learning-score');

        if (progressFill) progressFill.style.width = percent + '%';
        if (progressText) progressText.textContent = `${percent}% completo (${completed}/${total} lições)`;
        if (scoreEl) scoreEl.textContent = this.score;
    }

    getProgress() {
        const completed = Object.values(this.lessons).filter(l => l.completed).length;
        return completed / Object.keys(this.lessons).length;
    }

    getScore() { return this.score; }

    // ============================================================
    // PERSISTÊNCIA (IndexedDB)
    // ============================================================
    _saveProgress() {
        clearTimeout(this._saveTimer);
        this._saveTimer = setTimeout(() => {
            MixMaster.Storage.saveLearning({
                lessons: this.lessons,
                score: this.score,
                currentLesson: this.currentLesson
            }).catch(err => {
                MixMaster.Logger.warn('learning', 'Não foi possível salvar progresso', err);
            });
        }, 200);
    }

    async flushStorage() {
        clearTimeout(this._saveTimer);
        await MixMaster.Storage.saveLearning({ lessons: this.lessons, score: this.score, currentLesson: this.currentLesson });
    }

    async _loadProgress() {
        try {
            for (const lesson of Object.values(this.lessons)) { lesson.completed = false; lesson.score = 0; }
            this.score = 0;
            this.currentLesson = 'intro';
            const data = await MixMaster.Storage.getLearning();
            if (data) {
                Object.assign(this.lessons, data.lessons || {});
                this.score = data.score || 0;
                this.currentLesson = data.currentLesson || 'intro';
            }
        } catch (e) {
            MixMaster.Logger.warn('learning', 'Não foi possível carregar progresso', e);
        }
    }
};
