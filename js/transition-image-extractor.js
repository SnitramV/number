// ============================================================
// MixMaster DJ — Extrator de Curva de Print (transition-image-extractor.js)
//
// Lê um print do editor de crossfade (ex: Spotify — dois waveforms
// empilhados, cada um com uma curva de Volume azul sobreposta) e reconstrói
// a curva de automação REAL a partir da cor dos pixels — sem OCR, sem o
// usuário precisar recortar região nem escolher cor na mão (ver decisão do
// usuário na Fase 2: detecção automática em vez de calibração manual).
//
// Como funciona, em 3 passos:
//   1. detectCurveColors() varre a imagem inteira e acha quais cores são
//      "curvas de automação" de verdade — vívidas (saturadas, nem preto de
//      fundo nem texto branco/cinza) E que atravessam a LARGURA da imagem
//      (uma curva de verdade cobre a janela de tempo inteira; um ícone, uma
//      capa de álbum ou um badge são pequenos e localizados, não contam).
//   2. Escolhe, entre os candidatos, o mais próximo do azul (convenção do
//      Spotify pra Volume — BLUE_HUE_RANGE) e acha a linha de corte entre
//      os dois painéis empilhados (o "vale" onde a contagem de pixels
//      daquela cor cai quase a zero, entre os dois blocos densos).
//   3. Traça a curva separadamente em cada metade (centroide Y por coluna
//      de pixel, preenchendo lacunas por interpolação) e normaliza pra
//      0..1 — topo do painel = volume cheio, base = silêncio.
//
// Núcleo (detectCurveColors/extractVolumeCurve/etc.) trabalha só com
// {data, width, height} no formato de ImageData — puro, sem DOM, então roda
// idêntico no browser e em teste headless (Node). Só loadImageData() é
// browser-only (Image/FileReader/canvas), pra virar um File dropado/​
// selecionado numa ImageData de verdade.
//
// Devolve, além da curva, uma `coverage` (0..1, fração de colunas onde a
// cor foi encontrada) — a tela de upload (fase seguinte) usa isso pra
// avisar quando a detecção não teve confiança o bastante, em vez de salvar
// uma curva ruim silenciosamente.
// ============================================================
window.MixMaster = window.MixMaster || {};

MixMaster.TransitionImageExtractor = {
    // Pixel "vívido" o bastante pra ser uma curva colorida desenhada por
    // cima do print, não o fundo escuro do app nem texto branco/cinza.
    MIN_SATURATION: 0.35,
    MIN_VALUE: 0.30,
    MAX_VALUE: 0.98,
    // Tamanho de cada bucket de matiz (graus) — 24 buckets cobrindo os 360°.
    HUE_BIN_SIZE: 15,
    // Uma curva de automação de verdade atravessa pelo menos metade da
    // largura da imagem — descarta ícones/badges/capa de álbum, que são
    // coloridos mas espacialmente pequenos.
    MIN_WIDTH_COVERAGE: 0.5,
    // Abaixo de 20 pixels, é ruído de compressão/anti-aliasing, não uma cor
    // real presente na imagem.
    MIN_BUCKET_PIXELS: 20,
    // Cobertura mínima (fração de colunas com match) pra confiar na curva
    // traçada — abaixo disso, a detecção provavelmente falhou nesse print.
    MIN_TRACE_COVERAGE: 0.15,
    // Convenção do editor de crossfade do Spotify: a curva de Volume é azul.
    BLUE_HUE_RANGE: [190, 230],
    TARGET_CURVE_POINTS: 129,
    COLOR_TOLERANCE: 42,

    rgbToHsv(r, g, b) {
        const rn = r / 255, gn = g / 255, bn = b / 255;
        const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn);
        const delta = max - min;
        let h = 0;
        if (delta !== 0) {
            if (max === rn) h = 60 * (((gn - bn) / delta) % 6);
            else if (max === gn) h = 60 * ((bn - rn) / delta + 2);
            else h = 60 * ((rn - gn) / delta + 4);
        }
        if (h < 0) h += 360;
        const s = max === 0 ? 0 : delta / max;
        return { h, s, v: max };
    },

    // Passo 1: varre a imagem inteira UMA vez, bucketiza por matiz (só
    // pixels vívidos) e mede, por bucket, quantos pixels tem e quanto da
    // LARGURA da imagem eles cobrem (minX/maxX) — não guarda coordenada por
    // pixel (custaria memória demais numa screenshot grande), só os
    // agregados necessários pra decidir "isto parece uma curva?".
    detectCurveColors(imageData) {
        const { data, width } = imageData;
        const bucketCount = Math.ceil(360 / this.HUE_BIN_SIZE);
        const buckets = Array.from({ length: bucketCount }, () => (
            { count: 0, sumR: 0, sumG: 0, sumB: 0, minX: Infinity, maxX: -Infinity }
        ));

        for (let i = 0; i < data.length; i += 4) {
            if (data[i + 3] < 200) continue; // pixel quase transparente — ignora
            const r = data[i], g = data[i + 1], b = data[i + 2];
            const { h, s, v } = this.rgbToHsv(r, g, b);
            if (s < this.MIN_SATURATION || v < this.MIN_VALUE || v > this.MAX_VALUE) continue;

            const bucket = buckets[Math.floor(h / this.HUE_BIN_SIZE) % bucketCount];
            const x = (i / 4) % width;
            bucket.count++;
            bucket.sumR += r; bucket.sumG += g; bucket.sumB += b;
            if (x < bucket.minX) bucket.minX = x;
            if (x > bucket.maxX) bucket.maxX = x;
        }

        const candidates = [];
        buckets.forEach((bucket, idx) => {
            if (bucket.count < this.MIN_BUCKET_PIXELS) return;
            const coverage = (bucket.maxX - bucket.minX) / Math.max(1, width - 1);
            if (coverage < this.MIN_WIDTH_COVERAGE) return;
            candidates.push({
                hue: idx * this.HUE_BIN_SIZE + this.HUE_BIN_SIZE / 2,
                rgb: {
                    r: Math.round(bucket.sumR / bucket.count),
                    g: Math.round(bucket.sumG / bucket.count),
                    b: Math.round(bucket.sumB / bucket.count)
                },
                pixelCount: bucket.count,
                widthCoverage: coverage
            });
        });

        candidates.sort((a, b) => b.pixelCount - a.pixelCount);
        return candidates;
    },

    // Histograma de linhas (quantos pixels daquela cor em cada Y) — usado
    // pra achar onde os dois painéis empilhados (faixa que sai / faixa que
    // entra) se separam: a região entre eles não tem curva nenhuma, então a
    // contagem despenca ali.
    _rowHistogramForColor(imageData, targetRgb, tolerance) {
        const { data, width, height } = imageData;
        const rowCounts = new Int32Array(height);
        const tolSq = tolerance * tolerance;
        for (let y = 0; y < height; y++) {
            const rowOffset = y * width * 4;
            let c = 0;
            for (let x = 0; x < width; x++) {
                const i = rowOffset + x * 4;
                if (data[i + 3] < 200) continue;
                const dr = data[i] - targetRgb.r, dg = data[i + 1] - targetRgb.g, db = data[i + 2] - targetRgb.b;
                if (dr * dr + dg * dg + db * db <= tolSq) c++;
            }
            rowCounts[y] = c;
        }
        let minY = -1, maxY = -1;
        for (let y = 0; y < height; y++) {
            if (rowCounts[y] > 0) { if (minY === -1) minY = y; maxY = y; }
        }
        return { rowCounts, minY, maxY };
    },

    // Vale mais profundo na METADE CENTRAL de [minY,maxY] — restringe a
    // busca pro miolo pra não confundir o corte entre painéis com a borda
    // naturalmente rala do topo/base da própria curva.
    _findRowValley(rowCounts, minY, maxY) {
        const span = maxY - minY;
        if (span < 4) return Math.round((minY + maxY) / 2);
        const searchStart = minY + Math.round(span * 0.25);
        const searchEnd = minY + Math.round(span * 0.75);
        let bestY = Math.round((minY + maxY) / 2);
        let bestCount = Infinity;
        for (let y = searchStart; y <= searchEnd; y++) {
            if (rowCounts[y] < bestCount) { bestCount = rowCounts[y]; bestY = y; }
        }
        return bestY;
    },

    // Centroide Y por coluna de pixel, restrito à faixa [yStart,yEnd] —
    // chamado uma vez por metade (topo/base) já com a linha de corte
    // conhecida, então não mistura as duas curvas empilhadas numa média sem
    // sentido.
    _traceColumnCentroids(imageData, targetRgb, yStart, yEnd, tolerance) {
        const { data, width } = imageData;
        const sumY = new Float64Array(width);
        const countY = new Int32Array(width);
        const tolSq = tolerance * tolerance;
        for (let y = yStart; y <= yEnd; y++) {
            const rowOffset = y * width * 4;
            for (let x = 0; x < width; x++) {
                const i = rowOffset + x * 4;
                if (data[i + 3] < 200) continue;
                const dr = data[i] - targetRgb.r, dg = data[i + 1] - targetRgb.g, db = data[i + 2] - targetRgb.b;
                if (dr * dr + dg * dg + db * db <= tolSq) { sumY[x] += y; countY[x]++; }
            }
        }
        const raw = new Array(width).fill(null);
        let matched = 0;
        for (let x = 0; x < width; x++) {
            if (countY[x] > 0) { raw[x] = sumY[x] / countY[x]; matched++; }
        }
        return { rawY: raw, coverage: matched / width };
    },

    // Preenche colunas sem match (curva ocultada pelo waveform de fundo,
    // ruído de compressão) por interpolação linear a partir das colunas
    // válidas vizinhas — pontas sem vizinho válido nenhum de um lado
    // repetem o valor válido mais próximo.
    _fillGaps(rawColumn) {
        const n = rawColumn.length;
        const filled = rawColumn.slice();
        const firstValid = filled.findIndex((v) => v != null);
        if (firstValid === -1) return null;
        for (let x = 0; x < firstValid; x++) filled[x] = filled[firstValid];

        let lastValid = firstValid;
        for (let x = firstValid + 1; x < n; x++) {
            if (filled[x] != null) { lastValid = x; continue; }
            let next = x;
            while (next < n && filled[next] == null) next++;
            if (next >= n) {
                for (let k = x; k < n; k++) filled[k] = filled[lastValid];
                break;
            }
            const span = next - lastValid;
            for (let k = x; k < next; k++) {
                const frac = (k - lastValid) / span;
                filled[k] = filled[lastValid] * (1 - frac) + filled[next] * frac;
            }
            x = next - 1;
        }
        return filled;
    },

    // Converte posição Y crua em valor 0..1, preenchendo lacunas antes.
    // Normaliza pelo MÍNIMO/MÁXIMO Y REALMENTE OBSERVADO na curva traçada —
    // não pelos limites do painel (splitY/minY/maxY do histograma) — porque
    // nada garante que a curva visualmente alcança os dois extremos exatos
    // do painel (pode ter uma margem/gutter ao redor da área de plot). Y
    // menor (mais alto na tela) = valor maior (volume mais cheio) —
    // convenção padrão de gráfico, eixo Y cresce pra baixo em pixels.
    _normalizeAndFill(rawY) {
        const filled = this._fillGaps(rawY);
        if (!filled) return null;
        let minY = Infinity, maxY = -Infinity;
        for (const y of filled) { if (y < minY) minY = y; if (y > maxY) maxY = y; }
        const span = Math.max(1, maxY - minY);
        return filled.map((y) => 1 - (y - minY) / span);
    },

    // Reamostra um array de N pontos pra M pontos por interpolação linear —
    // mesma lógica de learned-transitions.js#resampleCurve, só que este
    // módulo não depende daquele (evita acoplar extração de imagem ao
    // banco de dados; quem cola os dois é quem monta a entry, na tela de
    // upload).
    resample(points, targetLength) {
        if (!points || points.length === 0) return new Array(targetLength).fill(0.5);
        if (points.length === targetLength) return points.slice();
        const out = new Array(targetLength);
        const lastIdx = points.length - 1;
        for (let i = 0; i < targetLength; i++) {
            const pos = (i / Math.max(1, targetLength - 1)) * lastIdx;
            const i0 = Math.floor(pos);
            const i1 = Math.min(lastIdx, i0 + 1);
            const frac = pos - i0;
            out[i] = points[i0] * (1 - frac) + points[i1] * frac;
        }
        return out;
    },

    // Ponto de entrada principal: acha a curva de Volume (mais próxima do
    // azul) e devolve {out, in} já normalizados e reamostrados — mesmo
    // formato que learned-transitions.js#LearnedTransitionEntry espera em
    // `curves.volume`. `out` é a curva da faixa que SAI (painel de cima),
    // `in` é a que ENTRA (painel de baixo) — convenção do editor do
    // Spotify, dois waveforms empilhados com a mesma paleta de cores
    // repetida em cada um.
    extractVolumeCurve(imageData, { targetHue = null, tolerance = this.COLOR_TOLERANCE } = {}) {
        const candidates = this.detectCurveColors(imageData);
        if (candidates.length === 0) {
            return { out: null, in: null, coverage: 0, matchedColor: null, candidates: [] };
        }

        const hueTarget = targetHue != null
            ? targetHue
            : (this.BLUE_HUE_RANGE[0] + this.BLUE_HUE_RANGE[1]) / 2;
        const hueDist = (a, b) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));
        let best = candidates[0];
        let bestDist = Infinity;
        for (const c of candidates) {
            const d = hueDist(c.hue, hueTarget);
            if (d < bestDist) { bestDist = d; best = c; }
        }

        const { rowCounts, minY, maxY } = this._rowHistogramForColor(imageData, best.rgb, tolerance);
        if (minY === -1) {
            return { out: null, in: null, coverage: 0, matchedColor: best.rgb, candidates };
        }

        const splitY = this._findRowValley(rowCounts, minY, maxY);
        const topTrace = this._traceColumnCentroids(imageData, best.rgb, minY, splitY, tolerance);
        const bottomTrace = this._traceColumnCentroids(imageData, best.rgb, splitY, maxY, tolerance);
        const coverage = Math.min(topTrace.coverage, bottomTrace.coverage);

        if (coverage < this.MIN_TRACE_COVERAGE) {
            return { out: null, in: null, coverage, matchedColor: best.rgb, candidates };
        }

        const outNorm = this._normalizeAndFill(topTrace.rawY);
        const inNorm = this._normalizeAndFill(bottomTrace.rawY);
        if (!outNorm || !inNorm) {
            return { out: null, in: null, coverage, matchedColor: best.rgb, candidates };
        }

        return {
            out: this.resample(outNorm, this.TARGET_CURVE_POINTS),
            in: this.resample(inNorm, this.TARGET_CURVE_POINTS),
            coverage,
            matchedColor: best.rgb,
            splitY, minY, maxY,
            candidates
        };
    },

    // --------------------------------------------------------------
    // Browser-only: carrega um File (imagem dropada/selecionada) num canvas
    // offscreen e devolve a ImageData — mesmo padrão de canvas usado em
    // playlist-editor.js#_resizeImageToDataUrl, sem redimensionar (a
    // detecção de cor precisa dos pixels na resolução original).
    // --------------------------------------------------------------
    async loadImageData(file) {
        const dataUrl = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = () => reject(reader.error);
            reader.readAsDataURL(file);
        });
        const img = await new Promise((resolve, reject) => {
            const image = new Image();
            image.onload = () => resolve(image);
            image.onerror = () => reject(new Error('Falha ao carregar imagem'));
            image.src = dataUrl;
        });
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(img, 0, 0);
        return ctx.getImageData(0, 0, canvas.width, canvas.height);
    }
};
