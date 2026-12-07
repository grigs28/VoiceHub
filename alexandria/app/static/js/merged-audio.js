/* 合并音频播放抽匣：播放列表（管理）与试听（测试文件） */
(function () {
    const RATE_KEY = 'voicehub_audio_rate';
    const RATES = [0.5, 0.75, 1.0, 1.25, 1.5, 2.0];
    let mergedData = null;
    let auditionData = null;
    let activeUrl = '';
    let currentTab = 'playlist';
    let carousel = false;
    let carouselIndex = 0;

    function rate() {
        try {
            const v = parseFloat(localStorage.getItem(RATE_KEY));
            if (RATES.includes(v)) return v;
        } catch (e) {}
        return 1.0;
    }

    function saveRate(v) {
        try { localStorage.setItem(RATE_KEY, String(v)); } catch (e) {}
    }

    function applyPitch(audio) {
        try { audio.preservesPitch = true; } catch (e) {}
        if ('webkitPreservesPitch' in audio) audio.webkitPreservesPitch = true;
        if ('mozPreservesPitch' in audio) audio.mozPreservesPitch = true;
    }

    function fmtDuration(sec) {
        if (!sec || !Number.isFinite(sec)) return '—';
        const s = Math.round(sec);
        return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
    }

    function fmtSize(bytes) {
        if (!bytes) return '';
        return (bytes / 1024 / 1024).toFixed(1) + ' MB';
    }

    function rowHtml(item, isCombined) {
        const url = escapeHtml(item.url || '');
        const title = escapeHtml(item.title || item.filename || '音频');
        const meta = [
            isCombined ? '整本合并' : '按章合并',
            fmtDuration(item.duration),
            fmtSize(item.size),
        ].filter(Boolean).join(' · ');
        return '<div class="merged-audio-row" data-url="' + url + '" data-title="' + title + '">' +
            '<input type="checkbox" class="form-check-input merged-audio-select" data-filename="' +
                escapeHtml(item.filename || '') + '">' +
            '<button type="button" class="merged-audio-play" data-play="1" title="播放/暂停">' +
                '<i class="fas fa-play"></i></button>' +
            '<div class="merged-audio-main">' +
                '<div class="merged-audio-title">' + title + '</div>' +
                '<div class="merged-audio-meta">' + escapeHtml(meta) + '</div>' +
            '</div>' +
            '<div class="merged-audio-actions">' +
                '<a class="btn btn-sm btn-outline-secondary" href="' + url + '" download="' +
                    escapeHtml(item.filename || 'audio.mp3') + '" title="下载"><i class="fas fa-download"></i></a>' +
            '</div>' +
        '</div>';
    }

    function auditionRowHtml(item) {
        const url = escapeHtml(item.url || '');
        const title = escapeHtml(item.filename || '试听');
        const meta = [fmtDuration(item.duration), fmtSize(item.size)].filter(Boolean).join(' · ');
        return '<div class="merged-audio-row" data-url="' + url + '" data-title="' + title + '">' +
            '<input type="checkbox" class="form-check-input merged-audio-select" data-filename="' +
                escapeHtml(item.filename || '') + '">' +
            '<button type="button" class="merged-audio-play" data-play="1" title="播放/暂停">' +
                '<i class="fas fa-play"></i></button>' +
            '<div class="merged-audio-main">' +
                '<div class="merged-audio-title">' + title + '</div>' +
                '<div class="merged-audio-meta">' + escapeHtml(meta) + '</div>' +
            '</div>' +
            '<div class="merged-audio-actions">' +
                '<a class="btn btn-sm btn-outline-secondary" href="' + url + '" download="' +
                    escapeHtml(item.filename || 'audio.mp3') + '" title="下载"><i class="fas fa-download"></i></a>' +
            '</div>' +
        '</div>';
    }

    function carouselRows() {
        return Array.from(document.querySelectorAll('#merged-audio-list .merged-audio-row'))
            .map(row => ({url: row.dataset.url, title: row.dataset.title || '音频'}))
            .filter(item => item.url);
    }

    function updateCarouselButton() {
        const btn = document.getElementById('merged-carousel');
        if (!btn) return;
        const hasRows = carouselRows().length > 0;
        btn.disabled = !hasRows;
        btn.innerHTML = '<i class="fas fa-' + (carousel ? 'stop' : 'repeat') + ' me-1"></i>' +
            (carousel ? '停止轮播' : '轮播');
    }

    function stopCarousel() {
        carousel = false;
        updateCarouselButton();
    }

    window.vhMergedToggleCarousel = function () {
        if (carousel) {
            stopCarousel();
            return;
        }
        const rows = carouselRows();
        if (!rows.length) return;
        carousel = true;
        carouselIndex = 0;
        updateCarouselButton();
        play(rows[0].url, rows[0].title);
    };

    function render() {
        if (carousel) stopCarousel();
        const list = document.getElementById('merged-audio-list');
        const now = document.getElementById('merged-audio-now');
        if (!list) return;
        let rows = [];
        if (currentTab === 'audition') {
            if (!auditionData) {
                list.innerHTML = '<div class="merged-audio-empty">加载中…</div>';
                return;
            }
            rows = auditionData.map(auditionRowHtml);
            list.innerHTML = rows.length ? rows.join('') :
                '<div class="merged-audio-empty">还没有试听文件。</div>';
        } else {
            if (!mergedData) {
                list.innerHTML = '<div class="merged-audio-empty">加载中…</div>';
                return;
            }
            if (mergedData.combined) rows.push(rowHtml(mergedData.combined, true));
            (mergedData.chapters || []).forEach(item => rows.push(rowHtml(item, false)));
            list.innerHTML = rows.length ? rows.join('') :
                '<div class="merged-audio-empty">还没有合并音频。先在 STEP 06 执行合并。</div>';
        }
        if (now) now.textContent = rows.length
            ? '共 ' + rows.length + ' 个' + (currentTab === 'audition' ? '试听文件' : '可播放文件')
            : '';
        updateSelection();
        updateCarouselButton();
        highlight();
    }

    function highlight() {
        const list = document.getElementById('merged-audio-list');
        if (!list) return;
        list.querySelectorAll('.merged-audio-row').forEach(row => {
            const active = row.dataset.url === activeUrl;
            row.classList.toggle('active', active);
            const icon = row.querySelector('.merged-audio-play i');
            if (icon) {
                const playing = active && !document.getElementById('merged-audio-element').paused;
                icon.className = playing ? 'fas fa-pause' : 'fas fa-play';
            }
        });
    }

    function setTab(tab) {
        currentTab = tab === 'audition' ? 'audition' : 'playlist';
        const body = document.getElementById('merged-audio-body');
        if (body) {
            body.classList.toggle('merged-tab-audition', currentTab === 'audition');
            body.classList.toggle('merged-tab-playlist', currentTab === 'playlist');
        }
        const a = document.getElementById('merged-tab-audition');
        const p = document.getElementById('merged-tab-playlist');
        if (a) a.className = 'btn ' + (currentTab === 'audition' ? 'btn-secondary' : 'btn-outline-secondary');
        if (p) p.className = 'btn ' + (currentTab === 'playlist' ? 'btn-secondary' : 'btn-outline-secondary');
        render();
    }

    function selectedFiles() {
        const list = document.getElementById('merged-audio-list');
        if (!list) return [];
        return Array.from(list.querySelectorAll('.merged-audio-select:checked'))
            .map(c => c.dataset.filename).filter(Boolean);
    }

    function updateSelection() {
        const files = selectedFiles();
        const boxes = document.querySelectorAll('#merged-audio-list .merged-audio-select');
        const all = document.getElementById('merged-select-all');
        if (all) {
            all.checked = boxes.length > 0 && files.length === boxes.length;
            all.disabled = boxes.length === 0;
        }
        const del = document.getElementById('merged-delete-selected');
        const dl = document.getElementById('merged-download-selected');
        if (del) del.disabled = !files.length;
        if (dl) dl.disabled = !files.length;
        const info = document.getElementById('merged-selection-info');
        if (info) info.textContent = files.length ? '已选 ' + files.length + ' 个' : '';
        updateCarouselButton();
    }

    window.vhMergedAudioTab = function (tab) {
        setTab(tab);
    };

    window.vhMergedSelectAll = function (checked) {
        document.querySelectorAll('#merged-audio-list .merged-audio-select')
            .forEach(c => { c.checked = !!checked; });
        updateSelection();
    };

    window.vhMergedDeleteSelected = async function () {
        const files = selectedFiles();
        if (!files.length) return;
        if (!window.confirm('删除选中的 ' + files.length + ' 个音频文件？')) return;
        try {
            const endpoint = currentTab === 'audition'
                ? '/api/auditions/delete' : '/api/merged_audio/delete';
            await API.post(endpoint, {files});
            await load();
        } catch (e) {
            alert('删除失败：' + e.message);
        }
    };

    window.vhMergedDownloadSelected = async function () {
        const files = selectedFiles();
        if (!files.length) return;
        try {
            const endpoint = currentTab === 'audition'
                ? '/api/auditions/download' : '/api/merged_audio/download';
            const res = await fetch(endpoint, {
                method: 'POST',
                headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({files})
            });
            await API._handleError(res);
            const blob = await res.blob();
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = 'voicehub-audio.zip';
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 1000);
        } catch (e) {
            alert('下载失败：' + e.message);
        }
    };

    async function load() {
        const list = document.getElementById('merged-audio-list');
        if (list) list.innerHTML = '<div class="merged-audio-empty">加载中…</div>';
        try {
            const [m, a] = await Promise.all([
                API.get('/api/merged_audio').catch(() => ({combined: null, chapters: []})),
                API.get('/api/auditions').catch(() => ({files: []}))
            ]);
            mergedData = m || {combined: null, chapters: []};
            auditionData = (a && a.files) || [];
        } catch (e) {
            mergedData = {combined: null, chapters: []};
            auditionData = [];
        }
        render();
    }

    function play(url, title) {
        const audio = document.getElementById('merged-audio-element');
        const now = document.getElementById('merged-audio-now');
        if (!audio) return;
        if (activeUrl === url) {
            if (audio.paused) audio.play().catch(() => {});
            else audio.pause();
            return;
        }
        activeUrl = url;
        audio.src = url;
        audio.playbackRate = rate();
        applyPitch(audio);
        if (now) now.textContent = '正在播放：' + title;
        audio.play().catch(() => {});
        highlight();
    }

    window.vhOpenMergedAudio = function (tab) {
        setTab(tab || 'playlist');
        const drawer = document.getElementById('mergedAudioDrawer');
        if (drawer) bootstrap.Offcanvas.getOrCreateInstance(drawer).show();
        load();
    };

    document.addEventListener('DOMContentLoaded', function () {
        const sel = document.getElementById('merged-audio-rate');
        const audio = document.getElementById('merged-audio-element');
        const list = document.getElementById('merged-audio-list');
        if (sel) {
            sel.value = String(rate());
            sel.addEventListener('change', function () {
                const v = parseFloat(this.value) || 1.0;
                saveRate(v);
                if (audio) {
                    audio.playbackRate = v;
                    applyPitch(audio);
                }
            });
        }
        if (audio) {
            audio.addEventListener('play', highlight);
            audio.addEventListener('pause', highlight);
            audio.addEventListener('ended', function () {
                highlight();
                if (!carousel) return;
                const rows = carouselRows();
                if (!rows.length) { stopCarousel(); return; }
                carouselIndex = (carouselIndex + 1) % rows.length;
                play(rows[carouselIndex].url, rows[carouselIndex].title);
            });
            audio.addEventListener('loadedmetadata', function () {
                audio.playbackRate = rate();
                applyPitch(audio);
            });
        }
        if (list) {
            list.addEventListener('click', function (e) {
                const row = e.target.closest('.merged-audio-row');
                if (!row) return;
                if (e.target.closest('.merged-audio-select')) {
                    updateSelection();
                    return;
                }
                if (e.target.closest('[data-play]') || !e.target.closest('a')) {
                    e.preventDefault();
                    play(row.dataset.url, row.dataset.title || '音频');
                }
            });
        }
    });
})();
