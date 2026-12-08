/* 两级音量平衡：角色中位数 + 离群分段修正 */
(function () {
    let BALANCE = null;

    function toast(msg, type) {
        if (typeof showToast === 'function') showToast(msg, type || 'info');
        else alert(msg);
    }

    function fmtDb(v) {
        const n = Number(v) || 0;
        return (n > 0 ? '+' : '') + n.toFixed(1) + ' dB';
    }

    window.vhOpenBalanceModal = function () {
        bootstrap.Modal.getOrCreateInstance(document.getElementById('voiceBalanceModal')).show();
        vhLoadBalance();
    };

    window.vhLoadBalance = async function () {
        const summary = document.getElementById('balance-summary');
        const spBody = document.getElementById('balance-speakers');
        const segBox = document.getElementById('balance-segments');
        summary.textContent = '正在测量 LUFS…';
        spBody.innerHTML = '';
        segBox.innerHTML = '';
        try {
            const data = await API.post('/api/voice_balance/analyze', {});
            BALANCE = data;
            summary.innerHTML = '基准：<strong>' + escapeHtml(data.reference_speaker) +
                '</strong> · ' + Number(data.reference_lufs).toFixed(1) + ' LUFS · 已测 ' +
                data.measured + '/' + data.targets + ' 段';
            spBody.innerHTML = (data.speakers || []).map((s, i) => {
                const gain = Number(s.gain) || 0;
                return '<tr data-name="' + escapeHtml(s.name) + '">' +
                    '<td>' + escapeHtml(s.name) + '</td>' +
                    '<td class="text-muted">' + s.count + '</td>' +
                    '<td>' + Number(s.lufs).toFixed(1) + '</td>' +
                    '<td><div class="d-flex align-items-center gap-2">' +
                    '<input type="range" class="form-range" min="-12" max="12" step="0.5" value="' + gain + '"' +
                    ' data-balance-speaker="' + i + '" oninput="vhBalanceSpeakerInput(this)">' +
                    '<span class="small text-muted balance-speaker-label" data-label="' + i + '">' + fmtDb(gain) + '</span>' +
                    (s.clamped ? '<span class="badge bg-warning text-dark" title="原始增益超过 ±6 dB，已限制">受限</span>' : '') +
                    '</div></td></tr>';
            }).join('');

            const segs = (data.segments || []).filter(s => Math.abs(Number(s.correction) || 0) >= 0.1);
            document.getElementById('balance-segment-info').textContent =
                segs.length ? '共 ' + segs.length + ' 段需要修正' : '没有需要修正的离群分段';
            if (!segs.length) {
                segBox.innerHTML = '<div class="text-muted">分段音量已基本一致。</div>';
            } else {
                const bySpeaker = {};
                segs.forEach(s => { (bySpeaker[s.speaker] = bySpeaker[s.speaker] || []).push(s); });
                segBox.innerHTML = Object.keys(bySpeaker).map(name =>
                    '<div class="mb-2"><div class="fw-bold small mb-1">' + escapeHtml(name) +
                    ' <span class="text-muted">(' + bySpeaker[name].length + ' 段)</span></div>' +
                    bySpeaker[name].map(s => {
                        const corr = Number(s.correction) || 0;
                        return '<div class="d-flex align-items-center gap-2 mb-1" data-chunk="' + s.id + '">' +
                            '<span class="text-muted" style="width:64px">#' + s.id + '</span>' +
                            '<span style="width:70px">' + Number(s.lufs).toFixed(1) + ' LUFS</span>' +
                            '<input type="range" class="form-range" min="-6" max="6" step="0.5" value="' + corr + '"' +
                            ' data-balance-chunk="' + s.id + '" oninput="vhBalanceChunkInput(this)">' +
                            '<span class="small text-muted" data-chunk-label="' + s.id + '">' + fmtDb(corr) + '</span>' +
                            '</div>';
                    }).join('') + '</div>'
                ).join('');
            }
        } catch (e) {
            summary.innerHTML = '<span class="text-danger">分析失败：' + escapeHtml(e.message || String(e)) + '</span>';
        }
    };

    window.vhBalanceSpeakerInput = function (el) {
        const i = el.getAttribute('data-balance-speaker');
        const label = document.querySelector('.balance-speaker-label[data-label="' + i + '"]');
        if (label) label.textContent = fmtDb(el.value);
    };

    window.vhBalanceChunkInput = function (el) {
        const id = el.getAttribute('data-balance-chunk');
        const label = document.querySelector('[data-chunk-label="' + id + '"]');
        if (label) label.textContent = fmtDb(el.value);
    };

    window.vhApplyBalance = async function () {
        const speakers = {};
        document.querySelectorAll('#balance-speakers [data-balance-speaker]').forEach(el => {
            const row = el.closest('tr');
            if (!row) return;
            speakers[row.getAttribute('data-name')] = parseFloat(el.value) || 0;
        });
        const chunks = {};
        document.querySelectorAll('#balance-segments [data-balance-chunk]').forEach(el => {
            chunks[el.getAttribute('data-balance-chunk')] = parseFloat(el.value) || 0;
        });
        try {
            const r = await API.post('/api/voice_balance/apply', {speakers, chunks});
            toast('音量平衡已保存：' + (r.speakers || 0) + ' 个角色、' +
                (r.chunks || 0) + ' 个分段', 'success');
            bootstrap.Modal.getOrCreateInstance(document.getElementById('voiceBalanceModal')).hide();
            if (typeof loadVoices === 'function') loadVoices();
        } catch (e) {
            toast('保存失败：' + (e.message || String(e)), 'error');
        }
    };

    // 角色音量：滑块只改本地草稿，点“保存”才写 gain_db
    const gainDrafts = new Map();
    window.vhVoiceGainDrafts = gainDrafts;
    let previewAudio = null;

    function voiceCardByName(name) {
        return Array.from(document.querySelectorAll('.voice-card'))
            .find(card => card.dataset.voice === name) || null;
    }

    function paintVoiceGain(card, db, unsaved) {
        if (!card) return;
        const range = card.querySelector('.voice-gain-range');
        const label = card.querySelector('.voice-gain-label');
        const badge = card.querySelector('.voice-gain-badge');
        const mark = card.querySelector('.voice-gain-unsaved');
        if (range) {
            range.value = String(db);
            const pct = Math.max(0, Math.min(100, (Number(db) + 12) / 24 * 100));
            range.style.setProperty('--vh-range-fill', pct.toFixed(1) + '%');
        }
        if (label) label.textContent = fmtDb(db);
        if (badge) {
            badge.textContent = fmtDb(db);
            badge.style.display = Math.abs(db) < 0.05 ? 'none' : '';
        }
        if (mark) mark.style.display = unsaved ? '' : 'none';
    }

    window.vhVoiceGainInput = function (el) {
        const card = el.closest('.voice-card');
        if (!card) return;
        const name = card.dataset.voice || '';
        const db = parseFloat(el.value) || 0;
        gainDrafts.set(name, db);
        paintVoiceGain(card, db, true);
    };

    window.vhApplyVoiceGainDrafts = function () {
        gainDrafts.forEach((db, name) => {
            paintVoiceGain(voiceCardByName(name), db, true);
        });
    };

    window.vhSaveVoiceGain = async function (name, btn) {
        const card = voiceCardByName(name);
        const range = card ? card.querySelector('.voice-gain-range') : null;
        const db = range ? (parseFloat(range.value) || 0) : (gainDrafts.get(name) || 0);
        if (btn) btn.disabled = true;
        try {
            await API.post('/api/voice_balance/apply', {
                speakers: {[name]: db}, chunks: {}
            });
            gainDrafts.delete(name);
            if (card) {
                const mark = card.querySelector('.voice-gain-unsaved');
                if (mark) mark.style.display = 'none';
            }
            try {
                const voice = (typeof VH_VOICES !== 'undefined' ? VH_VOICES : [])
                    .find(v => v.name === name);
                if (voice) {
                    voice.config = voice.config || {};
                    voice.config.gain_db = db;
                }
            } catch (e) { /* ignore */ }
            toast(name + ' 音量已保存：' + fmtDb(db), 'success');
        } catch (e) {
            toast('保存角色音量失败：' + (e.message || String(e)), 'error');
        } finally {
            if (btn) btn.disabled = false;
        }
    };

    window.vhPreviewVoiceGain = async function (name, btn) {
        const card = voiceCardByName(name);
        const range = card ? card.querySelector('.voice-gain-range') : null;
        const db = range ? (parseFloat(range.value) || 0) : 0;
        if (btn) btn.disabled = true;
        try {
            const r = await API.post(
                '/api/voices/' + encodeURIComponent(name) + '/volume/preview',
                {volume_db: db});
            if (previewAudio) previewAudio.pause();
            previewAudio = new Audio(r.url + '&t=' + Date.now());
            previewAudio.play().catch(() => {});
        } catch (e) {
            toast('角色试听失败：' + (e.message || String(e)), 'error');
        } finally {
            if (btn) btn.disabled = false;
        }
    };

    window.vhSetVoiceGain = async function (name, value) {
        const db = parseFloat(value) || 0;
        gainDrafts.set(name, db);
        paintVoiceGain(voiceCardByName(name), db, true);
        await window.vhSaveVoiceGain(name, null);
    };
})();
