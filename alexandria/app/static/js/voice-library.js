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
})();
