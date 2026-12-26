// Pure, bounded planning. Track positions are in original audio seconds;
// crossfade duration is in AudioContext seconds, including pitch changes.
window.MixMaster = window.MixMaster || {};
MixMaster.TransitionPlanner = {
    rate(deck) {
        return Math.max(0.01, deck?._getEffectivePlaybackRate?.() || deck?.playbackRate || 1);
    },
    rhythm(deck) {
        const local = deck?.analysis?.rhythm || deck?.rhythm;
        const beats = deck?.spotifyAnalysis?.beats;
        const reliable = beats?.length >= 16 && beats.filter(beat=>beat.confidence >= 0.5).length / beats.length >= 0.7;
        return { confidence: reliable ? 0.9 : (local?.beatConfidence || 0),
            stable: reliable || local?.tempoStable === true, local };
    },
    assessPair(outDeck, inDeck) {
        const outgoing = this.rhythm(outDeck), incoming = this.rhythm(inDeck);
        const confidence = Math.min(outgoing.confidence, incoming.confidence);
        const outBpm = (outDeck?.bpm || 0) * this.rate(outDeck), inBpm = inDeck?.bpm || 0;
        // A 70/140 pair need not be stretched by 100%. Fold the pulse only
        // when both analyses are reliable; source playback can stay natural.
        let multiplier = 1, stretch = Infinity;
        for (const value of confidence >= 0.55 ? [1,0.5,2] : [1]) {
            const ratio = inBpm > 0 ? outBpm*value/inBpm : 0;
            if (ratio > 0 && Math.abs(ratio-1) < stretch) { multiplier=value; stretch=Math.abs(ratio-1); }
        }
        const range = Math.min(8, Math.max(0, inDeck?.pitchRange ?? 8)) / 100;
        const shouldSync = confidence >= 0.55 && outgoing.stable && incoming.stable && stretch <= range;
        const keyTrusted = deck => deck?.key && deck.key !== '--' &&
            (deck.keyConfidence === null || (Number.isFinite(deck.keyConfidence) && deck.keyConfidence >= 0.5));
        const keysKnown = keyTrusted(outDeck) && keyTrusted(inDeck);
        const harmonic = keysKnown && (outDeck.key === inDeck.key || MixMaster.Utils?.areKeysCompatible(outDeck.key, inDeck.key));
        let maxDuration = 16, reason = 'ritmo estável e tonalidades compatíveis';
        if (!shouldSync) { maxDuration=2.5; reason=confidence < 0.55 ? 'ritmo incerto; passagem curta' : 'andamentos distantes ou variáveis; passagem curta'; }
        else if (!keysKnown) { maxDuration=8; reason='ritmo estável; tonalidade incerta'; }
        else if (!harmonic) { maxDuration=4; reason='tonalidades distantes; sobreposição reduzida'; }
        else if (stretch > 0.04) { maxDuration=8; reason='ajuste de andamento moderado'; }
        return { shouldSync, tempoMultiplier: multiplier, targetRate: inBpm > 0 ? outBpm*multiplier/inBpm : 1,
            confidence, harmonic: !!harmonic, maxDuration, mode: maxDuration <= 4 ? 'short' : 'blend', reason };
    },
    bars(deck) {
        const trim = deck?.trimStart || 0;
        const bars = deck?.spotifyAnalysis?.bars?.filter(bar=>bar.confidence >= 0.5);
        if (bars?.length >= 4) return bars.map((bar,index)=>({ position: bar.start-trim, phrase: index%8===0, measured: true }));
        const rhythm = this.rhythm(deck);
        if (!rhythm.stable || rhythm.confidence < 0.55 || rhythm.local?.downbeatConfidence < 0.3 || !rhythm.local) return [];
        return (deck.beatGrid || []).flatMap((time,index) => {
            const beat = index-rhythm.local.downbeatOffset;
            return beat >= 0 && beat%4===0 ? [{ position: time-trim, phrase: beat%32===0, measured: false }] : [];
        });
    },
    localRms(deck, position) {
        const peaks = deck?.waveformData?.peaks;
        if (!peaks?.length || !(deck.duration > 0)) return null;
        const index = Math.min(peaks.length-1, Math.max(0, Math.floor(((deck.trimStart || 0)+position)/deck.duration*peaks.length)));
        return Math.max(0, peaks[index].rms || 0);
    },
    vocalAt(track, absoluteTime) {
        // Sparse model observations cover ONLY the measured 1.5-second
        // windows. Never interpolate silence/vocals across unmeasured gaps.
        const values = (track?.aiBoundaries?.vocalWindows || []).filter(window =>
            Number.isFinite(window.score) && absoluteTime >= window.start && absoluteTime <= window.end);
        return values.length ? Math.max(...values.map(window=>window.score)) : null;
    },
    vocalCollision(outDeck, inDeck, outTrack, inTrack, outStart, inStart, duration) {
        let risk = 0;
        for (let i=0; i<8; i++) {
            const elapsed = duration*(i+0.5)/8;
            const out = this.vocalAt(outTrack, (outDeck.trimStart || 0)+outStart+elapsed*this.rate(outDeck));
            const incoming = this.vocalAt(inTrack, (inDeck.trimStart || 0)+inStart+elapsed*this.rate(inDeck));
            if (out != null && incoming != null) risk = Math.max(risk, Math.min(out, incoming));
        }
        return risk;
    },
    musicalPoints(outDeck, inDeck, plan, min, max, outTrack, inTrack) {
        const outBars = this.bars(outDeck).filter(bar=>bar.position>=min && bar.position<=max).slice(-32);
        const inLimit = Math.min(15, (inDeck.playableDuration || 0)*0.1);
        const inBars = this.bars(inDeck).filter(bar=>bar.position>=0 && bar.position<=inLimit &&
            bar.position+plan.duration*this.rate(inDeck) < inDeck.playableDuration).slice(0,16);
        const outs = outBars.length ? outBars : [{ position: plan.outroStart, phrase: false }];
        const ins = inBars.length ? inBars : [{ position: plan.introStart, phrase: false }];
        let best = null;
        for (const out of outs) for (const incoming of ins) {
            const collision = this.vocalCollision(outDeck,inDeck,outTrack,inTrack,out.position,incoming.position,plan.duration);
            const outRms = this.localRms(outDeck,out.position+plan.duration*this.rate(outDeck)*0.5);
            const inRms = this.localRms(inDeck,incoming.position+plan.duration*this.rate(inDeck)*0.5);
            const energyJump = outRms != null && inRms != null ? Math.abs(outRms-inRms)/Math.max(0.02,outRms,inRms) : 0;
            const score = collision*5 + energyJump*0.3 + Math.abs(out.position-plan.outroStart)/Math.max(1,max-min)*0.8
                + Math.abs(incoming.position-plan.introStart)*0.06 - this.energyChange(outDeck,out.position)*0.35
                - (out.phrase && incoming.phrase ? 0.3 : 0);
            if (!best || score < best.score) best = { out, incoming, score, collision };
        }
        return { outroStart: best.out.position, introStart: best.incoming.position, vocalRisk: best.collision,
            phraseAligned: !!(outBars.length && inBars.length),
            source: outBars.length && inBars.length ? 'compassos e frases estimadas' : plan.source };
    },
    intro(deck, track = null) {
        const trim = deck?.trimStart || 0;
        const length = deck?.playableDuration || 0;
        const limit = Math.min(30, length * 0.2);
        const boundaries = track?.aiBoundaries;
        let preferred = (boundaries?.intro_confidence ?? boundaries?.confidence) >= 1.15 && Number.isFinite(boundaries?.intro_start)
            ? boundaries.intro_start - trim : null;
        if (!Number.isFinite(preferred) || preferred < 0 || preferred > limit) preferred = null;
        if (preferred == null) {
            const first = deck?.beatGrid?.find(time => time >= trim);
            return Math.max(0, Math.min(limit, (first ?? trim) - trim));
        }
        return this.snap(deck, preferred, 0, limit);
    },
    snap(deck, preferred, min, max) {
        const trim = deck?.trimStart || 0;
        let best = null;
        for (const time of deck?.beatGrid || []) {
            const position = time - trim;
            if (position >= min && position <= max && (best == null || Math.abs(position - preferred) < Math.abs(best - preferred))) best = position;
        }
        return best ?? Math.max(min, Math.min(max, preferred));
    },
    energyChange(deck, position) {
        const peaks = deck?.waveformData?.peaks;
        if (!peaks?.length || !deck.duration) return 0;
        const step = deck.duration / peaks.length;
        const index = Math.round(((deck.trimStart || 0) + position) / step);
        const span = Math.max(1, Math.round(1 / step));
        if (index < span || index + span >= peaks.length) return 0;
        let before = 0, after = 0;
        // RMS is measured. Display-band colors are coarse approximations
        // and must not manufacture musical section changes.
        const energy = peak => peak.rms || 0;
        for (let i = 1; i <= span; i++) { before += energy(peaks[index-i]); after += energy(peaks[index+i]); }
        return (before + after) > 1e-6 ? Math.abs(after-before) / (before+after) : 0;
    },
    refine(deck, candidate, min, max, overlapRaw) {
        const beat = 60 / (deck?.bpm || 120);
        const radius = Math.min(beat * 8, overlapRaw * 0.5);
        let best = candidate;
        // A steady beat is not a structural boundary. Ties retain the
        // original point instead of always selecting the earliest beat.
        let score = Math.max(0.15, this.energyChange(deck, candidate));
        for (const time of deck?.beatGrid || []) {
            const position = time - (deck.trimStart || 0);
            const distance = Math.abs(position - candidate);
            if (position < min || position > max || distance > radius) continue;
            const change = this.energyChange(deck, position) - 0.02 * distance / beat;
            if (change > score + 1e-5) { best = position; score = change; }
        }
        return { position: best, changed: Math.abs(best-candidate) > 0.01 };
    },
    create(outDeck, inDeck, requestedDuration, { outTrack = null, inTrack = null, manual = false, adaptive = false, policy = null } = {}) {
        adaptive = adaptive && !manual;
        policy = adaptive ? (policy || this.assessPair(outDeck, inDeck)) : null;
        if (policy) {
            requestedDuration = Math.min(Number.isFinite(requestedDuration) ? requestedDuration : 8, policy.maxDuration);
            // Long blends end after complete bars rather than an arbitrary
            // number of seconds. Short safety fades need not force a bar.
            const barSeconds = Math.max(240 / ((outDeck.bpm || 120)*this.rate(outDeck)),
                240 / ((inDeck.bpm || 120)*this.rate(inDeck)));
            if (policy.mode === 'blend' && requestedDuration >= barSeconds) requestedDuration = Math.floor(requestedDuration/barSeconds)*barSeconds;
        }
        const outRate = this.rate(outDeck), inRate = this.rate(inDeck);
        const outLength = Math.max(0, outDeck?.playableDuration || 0);
        const inLength = Math.max(0, inDeck?.playableDuration || 0);
        const current = outDeck?.getCurrentTime?.() || 0;
        const introStart = this.intro(inDeck, inTrack);
        const availableOut = Math.max(0, (outLength-current) / outRate - 0.03);
        const availableIn = Math.max(0, (inLength-introStart) / inRate - 0.03);
        const fraction = manual ? 1 : 0.35;
        const duration = Math.max(0, Math.min(Number.isFinite(requestedDuration) ? requestedDuration : 8,
            availableOut, availableIn, outLength / outRate * fraction, (inLength-introStart) / inRate * fraction));
        const overlapRaw = duration * outRate;
        const latest = Math.max(0, outLength - overlapRaw - 0.03 * outRate);
        const beat = 60 / (outDeck?.bpm || 120);
        const earliest = Math.min(latest, Math.max(current, 0, Math.min(outLength * 0.65, latest - 2*beat), latest - Math.max(overlapRaw*3, 32*beat)));
        let candidate = latest;
        let source = outDeck?.beatGrid?.length ? 'grade de batidas' : 'fim da faixa';
        const boundaries = outTrack?.aiBoundaries;
        const structural = (boundaries?.outro_confidence ?? boundaries?.confidence) >= 1.15 && Number.isFinite(boundaries?.outro_start)
            ? boundaries.outro_start - (outDeck.trimStart || 0) : null;
        if (Number.isFinite(structural) && structural >= earliest && structural <= latest) {
            candidate = structural; source = 'estrutura de áudio em cache';
        } else {
            const sections = (outDeck?.spotifyAnalysis?.sections || []).filter(section => {
                const time = section.start - (outDeck.trimStart || 0);
                return time >= earliest && time <= latest;
            });
            if (sections.length) {
                const section = sections.reduce((best, value) => value.loudness < best.loudness ? value : best);
                candidate = section.start - (outDeck.trimStart || 0); source = 'seções da faixa';
            }
        }
        candidate = this.snap(outDeck, candidate, earliest, latest);
        if (source === 'grade de batidas' || source === 'fim da faixa') {
            const refined = this.refine(outDeck, candidate, earliest, latest, overlapRaw);
            candidate = refined.position;
            if (refined.changed) source = 'mudança de energia e batidas';
        }
        const plan = { introStart, outroStart: Math.max(current, candidate), duration, source, estimated: true, outRate, inRate };
        if (adaptive) {
            Object.assign(plan, this.musicalPoints(outDeck,inDeck,plan,Math.max(current,earliest),latest,outTrack,inTrack), { policy });
            if (plan.vocalRisk >= 0.35 && plan.duration > 3) {
                // No measured vocal-free alternative: reduce simultaneous
                // voices rather than adding filters or stretching the mix.
                return this.create(outDeck,inDeck,3,{ outTrack,inTrack,adaptive:true,
                    policy: { ...policy, maxDuration: 3, mode: 'short', reason: 'possível sobreposição de vocais; passagem curta' } });
            }
        }
        return plan;
    }
};
