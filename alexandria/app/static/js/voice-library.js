/* 音色库：只读扫描 + 试听 + 下载；音效库保持原样 */
(function () {
    let all = [];
    let activeUrl = '';
    let loaded = false;
    const SITE_LINKS = {
        aishell3: {label: 'AISHELL-3', url: 'https://www.openslr.org/93/'},
        'aishell-3': {label: 'AISHELL-3', url: 'https://www.openslr.org/93/'},
        thchs30: {label: '清华 THCHS-30', url: 'https://www.openslr.org/18/'},
        'thchs-30': {label: '清华 THCHS-30', url: 'https://www.openslr.org/18/'},
        magicdata: {label: 'MagicData', url: 'https://www.openslr.org/68/'},
        stcmds: {label: 'ST-CMDS', url: 'https://www.openslr.org/38/'},
        primewords: {label: 'Primewords', url: 'https://www.openslr.org/47/'},
        emilia: {label: 'Emilia', url: 'https://huggingface.co/datasets/amphion/Emilia-Dataset'},
        qwen_demo: {label: 'Qwen3-TTS 示例', url: 'https://huggingface.co/Qwen/Qwen3-TTS-12Hz-1.7B-Base'},
        moss_demo: {label: 'MOSS 示例', url: 'https://huggingface.co/fnlp/MOSS-TTSD-v0.5'},
        firered: {label: 'FireRedTTS', url: 'https://github.com/FireRedTeam/FireRedTTS'},
        self: {label: '自录', url: ''},
        self_recorded: {label: '自录', url: ''},
        generated: {label: '本书生成', url: ''}
    };

    function fmtSize(bytes) {
        if (!bytes) return '';
        return (bytes / 1024).toFixed(0) + ' KB';
    }
    function fmtDur(sec) {
        if (!sec || !Number.isFinite(sec)) return '';
        const s = Math.round(sec);
        return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
    }
    function fmtRate(hz) {
        if (!hz || !Number.isFinite(hz)) return '';
        return (hz / 1000).toFixed(hz % 1000 ? 1 : 0) + ' kHz';
    }
    function licenseClass(lic) {
        const v = (lic || '').toUpperCase();
        if (v === 'CC0') return 'cc0';
        if (v.startsWith('CC-BY')) return 'by';
        return '';
    }
    function siteMeta(site, labels) {
        const known = SITE_LINKS[site];
        if (known) return known;
        return {label: (labels && labels[site]) || site || '未分类', url: ''};
    }
    function row(item, siteLabels) {
        const site = siteMeta(item.site, siteLabels);
        const tags = (item.tags || []).join(' / ');
        const meta = [site.label, item.language, tags, fmtDur(item.duration),
            fmtRate(item.sample_rate), fmtSize(item.size)].filter(Boolean).join(' · ');
        const refBadge = item.has_ref_text
            ? '<span class="voice-badge ready">可克隆</span>'
            : '<span class="voice-badge warn" title="缺少参考文本，不能直接克隆">缺少参考文本</span>';
        return '<div class="sfx-row" data-id="' + item.id + '" data-url="' + escapeHtml(item.url) + '">' +
            '<button type="button" class="sfx-play" data-play="1" title="播放/暂停"><i class="fas fa-play"></i></button>' +
            '<div class="sfx-main">' +
                '<div class="sfx-name">' + escapeHtml(item.name || item.path) + '</div>' +
                '<div class="sfx-meta">' + escapeHtml(meta) + refBadge +
                    (item.license ? '<span class="sfx-license ' + licenseClass(item.license) + '">' + escapeHtml(item.license) + '</span>' : '') +
                '</div>' +
            '</div>' +
            '<div class="sfx-actions">' +
                '<a class="btn btn-sm btn-outline-secondary" href="' + escapeHtml(item.url) + '" download title="下载"><i class="fas fa-download"></i></a>' +
                '<button class="btn btn-sm btn-outline-danger" data-id="' + escapeHtml(item.id) +
                    '" data-name="' + escapeHtml(item.name || '') +
                    '" onclick="event.stopPropagation();vhLibraryDelete(this.dataset.id,this.dataset.name)" title="删除"><i class="fas fa-trash"></i></button>' +
            '</div>' +
        '</div>';
    }
    function renderSites() {
        const box = document.getElementById('voice-sites');
        if (!box) return;
        const seen = {};
        all.forEach(item => { if (item.site) seen[item.site] = true; });
        box.innerHTML = Object.keys(seen).sort().map(key => {
            const meta = siteMeta(key, null);
            if (!meta.url) return '';
            return '<a class="sfx-site-link" href="' + escapeHtml(meta.url) + '" target="_blank" rel="noopener">' +
                escapeHtml(meta.label) + '</a>';
        }).join('');
    }

    function render() {
        const list = document.getElementById('voice-list');
        if (!list) return;
        const q = (document.getElementById('voice-search').value || '').trim().toLowerCase();
        const site = document.getElementById('voice-site').value;
        const gender = document.getElementById('voice-gender').value;
        const age = document.getElementById('voice-age').value;
        const tag = document.getElementById('voice-tag').value;
        const items = all.filter(item => {
            if (site && item.site !== site) return false;
            if (gender && item.gender !== gender) return false;
            if (age && item.age !== age) return false;
            if (tag && !(item.tags || []).includes(tag)) return false;
            if (!q) return true;
            return ((item.name || '') + ' ' + (item.tags || []).join(' ') + ' ' + (item.path || '')).toLowerCase().includes(q);
        });
        if (!items.length) {
            list.innerHTML = '<div class="sfx-empty">还没有匹配的音色。把音频放进 <code>voice_library</code> 并补 <code>manifest.json</code> 后刷新。</div>';
            highlight();
            return;
        }
        const groups = {};
        items.forEach(item => {
            const key = item.site || '未分类';
            (groups[key] = groups[key] || []).push(item);
        });
        const labels = {};
        all.forEach(item => { if (item.site) labels[item.site] = item.site_label; });
        list.innerHTML = Object.keys(groups).sort().map(site => {
            const meta = siteMeta(site, labels);
            const head = meta.url
                ? '<a class="sfx-site-head-link" href="' + escapeHtml(meta.url) + '" target="_blank" rel="noopener">' +
                    escapeHtml(meta.label) + ' <i class="fas fa-arrow-up-right-from-square fa-xs"></i></a>'
                : '<span>' + escapeHtml(meta.label) + '</span>';
            return '<div class="sfx-site-head">' + head + '</div>' +
                groups[site].map(item => row(item, labels)).join('');
        }).join('');
        highlight();
    }
    function highlight() {
        document.querySelectorAll('#voice-list .sfx-row').forEach(row => {
            const active = row.dataset.url === activeUrl;
            row.classList.toggle('active', active);
            const icon = row.querySelector('.sfx-play i');
            const audio = document.getElementById('voice-audio');
            if (icon) icon.className = active && audio && !audio.paused ? 'fas fa-pause' : 'fas fa-play';
        });
    }
    async function load() {
        const list = document.getElementById('voice-list');
        if (list) list.innerHTML = '<div class="sfx-empty">加载中…</div>';
        try {
            const data = await API.get('/api/voice_library');
            all = data.items || [];
            const siteSel = document.getElementById('voice-site');
            if (siteSel) {
                const cur = siteSel.value;
                siteSel.innerHTML = '<option value="">全部站点</option>' +
                    (data.sites || []).map(s => '<option value="' + escapeHtml(s) + '">' +
                        escapeHtml((data.site_labels || {})[s] || s) + '</option>').join('');
                siteSel.value = cur;
            }
            const tagSel = document.getElementById('voice-tag');
            if (tagSel) {
                const cur = tagSel.value;
                tagSel.innerHTML = '<option value="">全部风格</option>' +
                    (data.tags || []).map(t => '<option value="' + escapeHtml(t) + '">' + escapeHtml(t) + '</option>').join('');
                tagSel.value = cur;
            }
            renderSites();
            render();
            loaded = true;
            if (!all.length && list) {
                list.innerHTML = '<div class="sfx-empty">音色库是空的。把音频放进 <code>voice_library</code> 并补 <code>manifest.json</code> 后点“刷新”。</div>';
            }
        } catch (e) {
            all = [];
            if (list) list.innerHTML = '<div class="sfx-empty text-danger">加载失败：' + escapeHtml(e.message || String(e)) + '</div>';
        }
    }
    function play(url) {
        const audio = document.getElementById('voice-audio');
        if (!audio) return;
        if (activeUrl === url) {
            if (audio.paused) audio.play().catch(() => {});
            else audio.pause();
            return;
        }
        activeUrl = url;
        audio.src = url;
        audio.play().catch(() => {});
        highlight();
    }

    window.vhOpenVoiceLibrary = function () {
        load();
    };

    window.vhResourceTab = function (tab) {
        const isVoice = tab === 'voice';
        const sfxPane = document.getElementById('res-pane-sfx');
        const voicePane = document.getElementById('res-pane-voice');
        const sfxBtn = document.getElementById('res-tab-sfx');
        const voiceBtn = document.getElementById('res-tab-voice');
        if (sfxPane) sfxPane.hidden = isVoice;
        if (voicePane) voicePane.hidden = !isVoice;
        if (sfxBtn) sfxBtn.className = 'btn ' + (isVoice ? 'btn-outline-secondary' : 'btn-secondary');
        if (voiceBtn) voiceBtn.className = 'btn ' + (isVoice ? 'btn-secondary' : 'btn-outline-secondary');
        if (isVoice && !loaded) load();
    };

    document.addEventListener('DOMContentLoaded', function () {
        const addModal = document.getElementById('voiceLibraryAddModal');
        if (addModal) {
            addModal.addEventListener('hidden.bs.modal', () => {
                const id = window._vlTempCloneId;
                window._vlTempCloneId = '';
                if (!id) return;
                fetch('/api/clone_voices/' + encodeURIComponent(id), {
                    method: 'DELETE'
                }).catch(() => {});
            });
        }
        const list = document.getElementById('voice-list');
        const q = document.getElementById('voice-search');
        const site = document.getElementById('voice-site');
        const gender = document.getElementById('voice-gender');
        const age = document.getElementById('voice-age');
        const tag = document.getElementById('voice-tag');
        const audio = document.getElementById('voice-audio');
        if (q) q.addEventListener('input', render);
        [site, gender, age, tag].forEach(el => { if (el) el.addEventListener('change', render); });
        if (audio) {
            audio.addEventListener('play', highlight);
            audio.addEventListener('pause', highlight);
            audio.addEventListener('ended', highlight);
        }
        if (list) {
            list.addEventListener('click', function (e) {
                const row = e.target.closest('.sfx-row');
                if (!row || e.target.closest('a')) return;
                e.preventDefault();
                play(row.dataset.url);
            });
        }
    });

    // ---------- 入库 / 从库选择 ----------
    function toast(msg, type) {
        if (typeof showToast === 'function') showToast(msg, type || 'info');
        else alert(msg);
    }

    function guessTags(text) {
        const s = String(text || '');
        let gender = '';
        if (/男/.test(s)) gender = 'male';
        else if (/女/.test(s)) gender = 'female';
        else if (/群/.test(s)) gender = 'group';
        let age = '';
        if (/童/.test(s)) age = 'child';
        else if (/少年|青年/.test(s)) age = 'young';
        else if (/中年/.test(s)) age = 'middle';
        else if (/老年|老/.test(s)) age = 'old';
        const known = ['说书人', '评书', '沉稳', '醇厚', '清亮', '沙哑',
            '官腔', '市井', '腐儒', '粗豪', '尖细', '温柔', '刚烈', '书卷气'];
        const style = known.filter(k => s.indexOf(k) >= 0);
        const ageCn = {child: '童声', young: '青年', middle: '中年', old: '老年'}[age] || '';
        const genderCn = {male: '男声', female: '女声', group: '群声'}[gender] || '';
        let base = ageCn + genderCn;
        if (!base) base = genderCn || '音色';
        return {gender, age, style, label: base + (style.length ? '·' + style[0] : '')};
    }

    window.vhLibraryAdd = function (opts) {
        opts = opts || {};
        window._vlAddOpts = opts;
        const pathEl = document.getElementById('vl-add-audio-path');
        const srcEl = document.getElementById('vl-add-source');
        if (pathEl) pathEl.value = opts.audio_path || '';
        if (srcEl) srcEl.value = opts.source || '';
        const desc = opts.description || '';
        const tags = guessTags(desc);
        const nameEl = document.getElementById('vl-add-name');
        if (nameEl) nameEl.value = opts.name || tags.label || '';
        document.getElementById('vl-add-gender').value = opts.gender || tags.gender || '';
        document.getElementById('vl-add-age').value = opts.age || tags.age || '';
        document.getElementById('vl-add-style').value =
            (opts.style && opts.style.length ? opts.style : tags.style).join(', ');
        document.getElementById('vl-add-ref-text').value = opts.ref_text || '';
        document.getElementById('vl-add-notes').value = opts.notes || '';
        document.getElementById('vl-add-status').textContent = '正在检查音频…';
        document.getElementById('vl-add-submit').disabled = true;
        bootstrap.Modal.getOrCreateInstance(document.getElementById('voiceLibraryAddModal')).show();
        setTimeout(vhLibraryCheck, 80);
    };

    window.vhLibraryCheck = async function () {
        const path = document.getElementById('vl-add-audio-path').value;
        const ref = document.getElementById('vl-add-ref-text').value.trim();
        const status = document.getElementById('vl-add-status');
        const submit = document.getElementById('vl-add-submit');
        if (!path) { status.innerHTML = '<span class="text-danger">没有音频路径</span>'; submit.disabled = true; return; }
        status.textContent = '检查中…';
        try {
            const r = await API.post('/api/voice_library/check', {audio_path: path, ref_text: ref});
            const bits = [];
            if (r.duration) bits.push('时长 ' + Number(r.duration).toFixed(1) + 's');
            if (r.sample_rate) bits.push('采样率 ' + r.sample_rate + 'Hz');
            if (r.channels) bits.push(r.channels + ' 声道');
            const cls = r.clone_ready ? 'text-success' : 'text-danger';
            status.innerHTML = '<span class="' + cls + '"><i class="fas fa-' +
                (r.clone_ready ? 'check' : 'times') + ' me-1"></i>' +
                (r.clone_ready ? '可作为 clone 源' : '不能作为 clone 源') +
                (bits.length ? ' · ' + escapeHtml(bits.join(' · ')) : '') + '</span>' +
                ((r.warnings || []).length ? '<div class="text-warning small mt-1">' +
                    r.warnings.map(w => escapeHtml(w)).join('<br>') + '</div>' : '');
            submit.disabled = !r.clone_ready;
        } catch (e) {
            status.innerHTML = '<span class="text-danger">检查失败：' + escapeHtml(e.message || String(e)) + '</span>';
            submit.disabled = true;
        }
    };

    window.vhLibrarySubmit = async function () {
        const opts = window._vlAddOpts || {};
        const payload = {
            audio_path: document.getElementById('vl-add-audio-path').value,
            ref_text: document.getElementById('vl-add-ref-text').value.trim(),
            name: document.getElementById('vl-add-name').value.trim(),
            gender: document.getElementById('vl-add-gender').value,
            age: document.getElementById('vl-add-age').value,
            style: document.getElementById('vl-add-style').value,
            notes: document.getElementById('vl-add-notes').value.trim(),
            description: opts.description || '',
            source: document.getElementById('vl-add-source').value || '',
            license: '本书生成'
        };
        try {
            const r = await API.post('/api/voice_library/add', payload);
            bootstrap.Modal.getOrCreateInstance(document.getElementById('voiceLibraryAddModal')).hide();
            toast(r.duplicate ? '已在库中，已更新标签' : '已入库：' + (r.name || payload.name), 'success');
            if (typeof opts.onAdded === 'function') opts.onAdded(r);
            load();
        } catch (e) {
            toast('入库失败：' + (e.message || String(e)), 'error');
        }
    };

    window.vhLibraryUploadVoice = function () {
        const input = document.getElementById('voice-library-upload');
        if (!input) return;
        input.value = '';
        input.click();
    };

    window.vhLibraryUploadVoiceFile = async function (input) {
        const file = input.files && input.files[0];
        if (!file) return;
        const form = new FormData();
        form.append('file', file);
        try {
            const res = await fetch('/api/clone_voices/upload', {
                method: 'POST', body: form
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                toast(data.detail || '上传失败', 'error');
                return;
            }
            window._vlTempCloneId = data.voice_id || '';
            vhLibraryAdd({
                audio_path: 'clone_voices/' + data.filename,
                name: file.name.replace(/\.[^.]+$/, ''),
                source: '上传',
                ref_text: ''
            });
            toast('已上传，请填写参考文本后入库', 'success');
        } catch (e) {
            toast('上传失败：' + (e.message || String(e)), 'error');
        } finally {
            input.value = '';
        }
    };

    window.vhLibraryAddFromDesign = function () {
        const file = window._currentPreviewFile;
        if (!file) { toast('先生成预览，再入库', 'warning'); return; }
        const description = document.getElementById('design-description').value.trim();
        vhLibraryAdd({
            audio_path: 'designed_voices/' + file,
            ref_text: document.getElementById('design-sample-text').value.trim(),
            name: document.getElementById('design-voice-name').value.trim(),
            description: description,
            source: '音色设计'
        });
    };

    window.vhLibraryAddFromVoice = async function (name) {
        try {
            const voices = await API.get('/api/voices');
            const entry = (voices || []).find(v => v.name === name);
            const cfg = (entry && entry.config) || {};
            if (!cfg.ref_audio) { toast('该角色没有参考音频，无法入库', 'warning'); return; }
            const description = cfg.description || cfg.character_style || cfg.default_style || '';
            const tags = guessTags(description);
            vhLibraryAdd({
                audio_path: cfg.ref_audio,
                ref_text: cfg.ref_text || '',
                name: name + (tags.label ? '·' + tags.label : ''),
                description: description,
                source: '角色音色'
            });
        } catch (e) {
            toast('读取角色音色失败：' + (e.message || String(e)), 'error');
        }
    };

    window.vhLibraryAddFromChunk = async function (id) {
        try {
            const [chunks, voices] = await Promise.all([
                API.get('/api/chunks'), API.get('/api/voices')]);
            const chunk = (chunks || []).find(c => c.id === id);
            if (!chunk) { toast('找不到该分段', 'warning'); return; }
            const speaker = chunk.speaker || 'NARRATOR';
            const entry = (voices || []).find(v => v.name === speaker);
            const cfg = (entry && entry.config) || {};
            const description = cfg.description || cfg.character_style || cfg.default_style || '';
            const tags = guessTags(description);
            const audioPath = cfg.ref_audio || chunk.audio_path;
            const refText = cfg.ref_text || chunk.text || '';
            if (!audioPath) { toast('该分段没有音频，角色也没有参考音', 'warning'); return; }
            vhLibraryAdd({
                audio_path: audioPath,
                ref_text: refText,
                name: speaker + (tags.label ? '·' + tags.label : ''),
                description: description,
                source: cfg.ref_audio ? '音频编辑·角色参考音' : '音频编辑·分段音频',
                notes: cfg.ref_audio ? '来自 STEP 05，使用角色参考音' : '来自 STEP 05 分段音频'
            });
        } catch (e) {
            toast('读取分段失败：' + (e.message || String(e)), 'error');
        }
    };

    window.vhLibraryPick = async function (cb) {
        window._vlPickCallback = cb;
        bootstrap.Modal.getOrCreateInstance(document.getElementById('voiceLibraryPickModal')).show();
        const list = document.getElementById('vl-pick-list');
        list.innerHTML = '<div class="sfx-empty">加载中…</div>';
        try {
            const data = await API.get('/api/voice_library');
            window._vlPickItems = data.items || [];
            renderPick();
        } catch (e) {
            list.innerHTML = '<div class="sfx-empty text-danger">加载失败：' + escapeHtml(e.message || String(e)) + '</div>';
        }
    };

    function renderPick() {
        const list = document.getElementById('vl-pick-list');
        if (!list) return;
        const q = (document.getElementById('vl-pick-search').value || '').trim().toLowerCase();
        const items = (window._vlPickItems || []).filter(it =>
            !q || ((it.name || '') + ' ' + (it.tags || []).join(' ')).toLowerCase().includes(q));
        if (!items.length) {
            list.innerHTML = '<div class="sfx-empty">没有匹配的音色</div>';
            return;
        }
        list.innerHTML = items.map(it => {
            const meta = [it.site_label, (it.duration ? Number(it.duration).toFixed(1) + 's' : ''),
                (it.tags || []).join(' / ')].filter(Boolean).join(' · ');
            const disabled = !it.has_ref_text;
            return '<div class="sfx-row' + (disabled ? ' opacity-50' : '') + '" data-id="' + it.id + '"' +
                (disabled ? ' title="缺少参考文本，不能用于克隆"' : '') + '>' +
                '<div class="sfx-main"><div class="sfx-name">' + escapeHtml(it.name) + '</div>' +
                '<div class="sfx-meta">' + escapeHtml(meta) +
                (disabled ? ' <span class="voice-badge warn">缺少参考文本</span>' : ' <span class="voice-badge ready">可克隆</span>') +
                '</div></div></div>';
        }).join('');
        list.querySelectorAll('.sfx-row').forEach(row => {
            if (row.classList.contains('opacity-50')) return;
            row.addEventListener('click', function () {
                const item = (window._vlPickItems || []).find(x => x.id === row.dataset.id);
                if (!item) return;
                bootstrap.Modal.getOrCreateInstance(document.getElementById('voiceLibraryPickModal')).hide();
                if (typeof window._vlPickCallback === 'function') window._vlPickCallback(item);
            });
        });
    }

    window.vhLibraryPickForCard = function (btn) {
        const card = btn.closest('.voice-card');
        if (!card) return;
        vhLibraryPick(function (item) {
            const ref = card.querySelector('.ref-audio');
            const text = card.querySelector('.ref-text');
            if (ref) {
                ref.value = item.abs_path || item.path;
                ref.dispatchEvent(new Event('input', {bubbles: true}));
                ref.dispatchEvent(new Event('change', {bubbles: true}));
            }
            if (text) {
                text.value = item.ref_text || '';
                text.dispatchEvent(new Event('input', {bubbles: true}));
                text.dispatchEvent(new Event('change', {bubbles: true}));
            }
            const sel = card.querySelector('.designed-voice-select');
            if (sel) {
                const opt = Array.from(sel.options).find(o => o.value === '__manual__');
                if (opt) sel.value = '__manual__';
            }
            if (typeof debouncedSaveVoices === 'function') debouncedSaveVoices();
            toast('已选择音色：' + item.name, 'success');
        });
    };

    window.vhLibraryPickForEdit = function () {
        vhLibraryPick(function (item) {
            const ref = document.getElementById('ve-ref-audio');
            const text = document.getElementById('ve-ref-text');
            if (ref) ref.value = item.abs_path || item.path;
            if (text) text.value = item.ref_text || '';
            toast('已选择音色：' + item.name, 'success');
        });
    };

    window.vhLibraryDelete = async function (id, name) {
        if (!window.confirm('从音色库删除“' + (name || '') + '”？')) return;
        try {
            const res = await fetch('/api/voice_library/' + encodeURIComponent(id), {method: 'DELETE'});
            if (!res.ok) {
                const err = await res.json().catch(() => ({}));
                throw new Error(err.detail || '删除失败');
            }
            toast('已删除', 'success');
            load();
        } catch (e) {
            toast('删除失败：' + (e.message || String(e)), 'error');
        }
    };

    document.addEventListener('DOMContentLoaded', function () {
        const q = document.getElementById('vl-pick-search');
        if (q) q.addEventListener('input', renderPick);
    });
})();
