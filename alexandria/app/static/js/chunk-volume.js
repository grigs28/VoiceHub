/* STEP 05 分段音量：试听走临时副本，保存才替换原音频 */
(function () {
    function slider(id) {
        return document.querySelector('.chunk-volume input[data-chunk-volume-id="' + id + '"]');
    }

    function value(id) {
        const el = slider(id);
        return el ? parseFloat(el.value) || 0 : 0;
    }

    function label(id, db) {
        const el = document.querySelector('.chunk-volume-label[data-chunk-volume-label="' + id + '"]');
        if (!el) return;
        const n = Number(db) || 0;
        el.textContent = (n > 0 ? '+' : '') + n + ' dB';
    }

    function paintRange(el) {
        if (!el) return;
        const min = Number(el.min || 0), max = Number(el.max || 100);
        const val = Number(el.value || 0);
        const pct = max > min ? Math.max(0, Math.min(100, (val - min) / (max - min) * 100)) : 0;
        el.style.setProperty('--vh-range-fill', pct.toFixed(1) + '%');
    }

    window.chunkVolumeHtml = function (chunk) {
        const id = chunk.id;
        const db = Number(chunk.volume_db || 0);
        const disabled = chunk.audio_path ? '' : ' disabled';
        const fill = Math.max(0, Math.min(100, (db + 24) / 36 * 100)).toFixed(1) + '%';
        return '<div class="chunk-volume chunk-volume-inline">' +
            '<div class="chunk-volume-line">' +
                '<span class="chunk-volume-caption">音量</span>' +
                '<input type="range" class="form-range" min="-24" max="12" step="1" value="' + db + '"' +
                    ' data-chunk-volume-id="' + id + '"' + disabled +
                    ' style="--vh-range-fill:' + fill + '"' +
                    ' title="当前分段的临时音量；保存后烘焙进音频"' +
                    ' oninput="chunkVolumeInput(' + id + ', this.value)">' +
                '<span class="chunk-volume-label" data-chunk-volume-label="' + id + '">' +
                    (db > 0 ? '+' : '') + db + ' dB</span>' +
                '<button type="button" class="btn btn-outline-secondary" onclick="previewChunkVolume(' + id + ')"' + disabled + ' title="试听当前音量（临时副本）">试听</button>' +
                '<button type="button" class="btn btn-outline-primary" onclick="saveChunkVolume(' + id + ')"' + disabled + ' title="保存并替换原音频，保留 .bak 备份">保存</button>' +
            '</div>' +
        '</div>';
    };

    window.chunkVolumeInput = function (id, db) {
        label(id, db);
        paintRange(document.querySelector('.chunk-volume input[data-chunk-volume-id="' + id + '"]'));
    };

    window.vhToggleChunkAdjust = function (btn, id) {
        const row = btn.closest('tr');
        const panel = row && row.querySelector(
            '.chunk-volume-panel[data-chunk-volume-panel="' + id + '"]');
        if (!panel) return;
        const show = !panel.classList.contains('is-open');
        panel.classList.toggle('is-open', show);
        panel.style.display = show ? 'flex' : 'none';
        btn.classList.toggle('active', show);
    };

    window.previewChunkVolume = async function (id) {
        const db = value(id);
        try {
            const res = await API.post('/api/chunks/' + id + '/volume/preview', {volume_db: db});
            let player = document.getElementById('chunk-volume-preview-player');
            if (!player) {
                player = document.createElement('audio');
                player.id = 'chunk-volume-preview-player';
                player.style.display = 'none';
                document.body.appendChild(player);
            }
            player.src = res.url;
            player.play().catch(() => {});
            showToast('试听临时副本：' + (db > 0 ? '+' : '') + db + ' dB', 'success');
        } catch (e) {
            showToast('音量试听失败：' + (e.message || e), 'error');
        }
    };

    window.saveChunkVolume = async function (id) {
        const db = value(id);
        if (Math.abs(db) < 0.05) {
            showToast('音量是 0 dB，不需要保存', 'warning');
            return;
        }
        if (!await showConfirm('保存会用调整后的音量替换原音频（保留 .bak 备份），继续？')) return;
        try {
            await API.post('/api/chunks/' + id + '/volume/save', {volume_db: db});
            showToast('已保存音量：' + (db > 0 ? '+' : '') + db + ' dB', 'success');
            if (typeof loadChunks === 'function') await loadChunks(true);
        } catch (e) {
            showToast('保存音量失败：' + (e.message || e), 'error');
        }
    };
})();
