/* 音效库：只读扫描 + 播放 */
(function () {
    let all = [];
    let activeUrl = '';

    function fmtSize(bytes) {
        if (!bytes) return '';
        return (bytes / 1024).toFixed(0) + ' KB';
    }
    function fmtDur(sec) {
        if (!sec || !Number.isFinite(sec)) return '';
        return Math.floor(sec / 60) + ':' + String(Math.round(sec % 60)).padStart(2, '0');
    }
    function licenseClass(lic) {
        const v = (lic || '').toUpperCase();
        if (v === 'CC0') return 'cc0';
        if (v.startsWith('CC-BY')) return 'by';
        return '';
    }
    function row(item) {
        const tags = (item.tags || []).join(' / ');
        const meta = [item.site, item.category, tags, fmtDur(item.duration), fmtSize(item.size)].filter(Boolean).join(' · ');
        return '<div class="sfx-row" data-id="' + item.id + '" data-url="' + escapeHtml(item.url) + '">' +
            '<button type="button" class="sfx-play" data-play="1" title="播放/暂停"><i class="fas fa-play"></i></button>' +
            '<div class="sfx-main">' +
                '<div class="sfx-name">' + escapeHtml(item.name || item.path) + '</div>' +
                '<div class="sfx-meta">' + escapeHtml(meta) +
                    (item.license ? '<span class="sfx-license ' + licenseClass(item.license) + '">' + escapeHtml(item.license) + '</span>' : '') +
                '</div>' +
            '</div>' +
            '<div class="sfx-actions">' +
                '<a class="btn btn-sm btn-outline-secondary" href="' + escapeHtml(item.url) + '" download title="下载"><i class="fas fa-download"></i></a>' +
            '</div>' +
        '</div>';
    }
    function render() {
        const list = document.getElementById('sfx-list');
        if (!list) return;
        const q = (document.getElementById('sfx-search').value || '').trim().toLowerCase();
        const cat = document.getElementById('sfx-category').value;
        const site = document.getElementById('sfx-site').value;
        const items = all.filter(item => {
            if (site && item.site !== site) return false;
            if (cat && item.category !== cat) return false;
            if (!q) return true;
            return ((item.name || '') + ' ' + (item.tags || []).join(' ') + ' ' + (item.path || '')).toLowerCase().includes(q);
        });
        list.innerHTML = items.length ? items.map(row).join('') :
            '<div class="sfx-empty">没有匹配的音效。素材目录：/mnt/79-bak/setup/VoiceHub/sfx</div>';
        highlight();
    }
    function highlight() {
        document.querySelectorAll('.sfx-row').forEach(row => {
            const active = row.dataset.url === activeUrl;
            row.classList.toggle('active', active);
            const icon = row.querySelector('.sfx-play i');
            const audio = document.getElementById('sfx-audio');
            if (icon) icon.className = active && audio && !audio.paused ? 'fas fa-pause' : 'fas fa-play';
        });
    }
    async function load() {
        const list = document.getElementById('sfx-list');
        if (list) list.innerHTML = '<div class="sfx-empty">加载中…</div>';
        try {
            const data = await API.get('/api/sfx');
            all = data.items || [];
            const sel = document.getElementById('sfx-category');
            if (sel) {
                const cur = sel.value;
                sel.innerHTML = '<option value="">全部分类</option>' +
                    (data.categories || []).map(c => '<option value="' + escapeHtml(c) + '">' + escapeHtml(c) + '</option>').join('');
                sel.value = cur;
            }
            const siteSel = document.getElementById('sfx-site');
            if (siteSel) {
                const cur = siteSel.value;
                siteSel.innerHTML = '<option value="">全部站点</option>' +
                    (data.sites || []).map(c => '<option value="' + escapeHtml(c) + '">' + escapeHtml(c) + '</option>').join('');
                siteSel.value = cur;
            }
            render();
        } catch (e) {
            all = [];
            if (list) list.innerHTML = '<div class="sfx-empty text-danger">加载失败：' + escapeHtml(e.message || String(e)) + '</div>';
        }
    }
    function play(url) {
        const audio = document.getElementById('sfx-audio');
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
    window.vhOpenSfxLibrary = function () {
        const drawer = document.getElementById('sfxDrawer');
        if (drawer) bootstrap.Offcanvas.getOrCreateInstance(drawer).show();
        load();
    };
    document.addEventListener('DOMContentLoaded', function () {
        const list = document.getElementById('sfx-list');
        const q = document.getElementById('sfx-search');
        const cat = document.getElementById('sfx-category');
        const site = document.getElementById('sfx-site');
        const audio = document.getElementById('sfx-audio');
        if (q) q.addEventListener('input', render);
        if (cat) cat.addEventListener('change', render);
        if (site) site.addEventListener('change', render);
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
