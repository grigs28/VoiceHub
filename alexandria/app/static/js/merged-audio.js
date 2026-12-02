/* 合并音频播放抽匣：列表 + 倍速播放 */
(function () {
    const RATE_KEY = 'voicehub_audio_rate';
    const RATES = [0.5, 0.75, 1.0, 1.25, 1.5, 2.0];
    let mergedData = null;
    let activeUrl = '';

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

    function render() {
        const list = document.getElementById('merged-audio-list');
        const now = document.getElementById('merged-audio-now');
        if (!list) return;
        if (!mergedData) {
            list.innerHTML = '<div class="merged-audio-empty">加载中…</div>';
            return;
        }
        const rows = [];
        if (mergedData.combined) rows.push(rowHtml(mergedData.combined, true));
        (mergedData.chapters || []).forEach(item => rows.push(rowHtml(item, false)));
        list.innerHTML = rows.length ? rows.join('') :
            '<div class="merged-audio-empty">还没有合并音频。先在 STEP 06 执行合并。</div>';
        if (now) now.textContent = rows.length ? '共 ' + rows.length + ' 个可播放文件' : '';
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

    async function load() {
        const list = document.getElementById('merged-audio-list');
        if (list) list.innerHTML = '<div class="merged-audio-empty">加载中…</div>';
        try {
            const data = await API.get('/api/merged_audio');
            mergedData = data || {};
        } catch (e) {
            mergedData = {combined: null, chapters: []};
            if (list) list.innerHTML = '<div class="merged-audio-empty text-danger">加载失败：' +
                escapeHtml(e.message || String(e)) + '</div>';
            return;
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

    window.vhOpenMergedAudio = function () {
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
            audio.addEventListener('ended', highlight);
            audio.addEventListener('loadedmetadata', function () {
                audio.playbackRate = rate();
                applyPitch(audio);
            });
        }
        if (list) {
            list.addEventListener('click', function (e) {
                const row = e.target.closest('.merged-audio-row');
                if (!row) return;
                if (e.target.closest('[data-play]') || !e.target.closest('a')) {
                    e.preventDefault();
                    play(row.dataset.url, row.dataset.title || '音频');
                }
            });
        }
    });
})();
