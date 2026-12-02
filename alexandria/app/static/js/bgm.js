/* 广播剧配乐 */
function vhBgmNovelId() {
            const n = vhActiveNovel();
            return (n && n.type === 'radio_drama') ? n.id : '';
        }

        function vhSetBgmPlayer(url, show) {
            const player = document.getElementById('vh-bgm-player');
            if (!player) return;
            if (url) player.src = url;
            player.style.display = show ? '' : 'none';
        }

        async function vhRefreshBgm() {
            const card = document.getElementById('vh-bgm-card');
            if (!card) return;
            const novelId = vhBgmNovelId();
            card.style.display = novelId ? '' : 'none';
            if (!novelId) return;
            const status = document.getElementById('vh-bgm-status');
            const controls = document.getElementById('vh-bgm-controls');
            const del = document.getElementById('vh-bgm-delete');
            const download = document.getElementById('vh-bgm-download');
            const vol = document.getElementById('vh-bgm-volume');
            if (vol && !vol.dataset.bound) {
                vol.dataset.bound = '1';
                vol.addEventListener('input', () => {
                    const label = document.getElementById('vh-bgm-volume-label');
                    if (label) label.textContent = vol.value + ' dB';
                });
            }
            try {
                const info = await API.get('/api/novels/' + novelId + '/bgm');
                if (info.exists) {
                    if (status) status.textContent = '已上传：' + info.filename;
                    if (controls) controls.hidden = false;
                    if (del) del.hidden = false;
                    vhSetBgmPlayer('/api/novels/' + novelId + '/bgm/audio?v=' + info.mtime, true);
                } else {
                    if (status) status.textContent = '未上传配乐';
                    if (controls) controls.hidden = true;
                    if (del) del.hidden = true;
                    vhSetBgmPlayer('', false);
                }
                if (download) {
                    download.hidden = !info.mixed_exists;
                    if (info.mixed_exists) {
                        download.href = '/api/novels/' + novelId + '/bgm/mixed?v=' + info.mtime;
                    }
                }
                if (!info.exists && info.mixed_exists) {
                    vhSetBgmPlayer('/api/novels/' + novelId + '/bgm/mixed?v=' + info.mtime, true);
                }
            } catch (e) {
                if (status) status.textContent = '读取配乐失败：' + (e.message || e);
            }
        }

        async function vhUploadBgm(input) {
            const novelId = vhBgmNovelId();
            const file = input && input.files && input.files[0];
            if (!novelId || !file) return;
            const status = document.getElementById('vh-bgm-status');
            if (status) status.textContent = '上传中…';
            const fd = new FormData();
            fd.append('file', file);
            try {
                const r = await fetch('/api/novels/' + novelId + '/bgm', {method: 'POST', body: fd});
                if (!r.ok) {
                    let detail = '上传失败';
                    try { const d = await r.json(); detail = d.detail || detail; } catch (e) {}
                    throw new Error(detail);
                }
                showToast('配乐已上传', 'success');
                await vhRefreshBgm();
            } catch (e) {
                if (status) status.textContent = '上传失败：' + (e.message || e);
                showToast('配乐上传失败：' + (e.message || e), 'error');
            } finally {
                input.value = '';
            }
        }

        async function vhDeleteBgm() {
            const novelId = vhBgmNovelId();
            if (!novelId) return;
            if (!await showConfirm('移除本作品的配乐和已生成的配乐版？')) return;
            try {
                const r = await fetch('/api/novels/' + novelId + '/bgm', {method: 'DELETE'});
                if (!r.ok) throw new Error('移除失败');
                showToast('已移除配乐', 'success');
                const download = document.getElementById('vh-bgm-download');
                if (download) download.hidden = true;
                await vhRefreshBgm();
            } catch (e) {
                showToast('移除配乐失败：' + (e.message || e), 'error');
            }
        }

        async function vhMixBgm() {
            const novelId = vhBgmNovelId();
            if (!novelId) return;
            const btn = document.getElementById('vh-bgm-mix');
            const vol = document.getElementById('vh-bgm-volume');
            const loop = document.getElementById('vh-bgm-loop');
            const label = document.getElementById('vh-bgm-volume-label');
            if (label && vol) label.textContent = vol.value + ' dB';
            if (btn) btn.disabled = true;
            const previous = btn ? btn.textContent : '';
            if (btn) btn.textContent = '生成中…';
            try {
                await API.post('/api/novels/' + novelId + '/bgm/mix', {
                    volume_db: vol ? Number(vol.value) : -20,
                    loop: loop ? !!loop.checked : true
                });
                const url = '/api/novels/' + novelId + '/bgm/mixed?v=' + Date.now();
                const download = document.getElementById('vh-bgm-download');
                if (download) {
                    download.hidden = false;
                    download.href = url;
                }
                vhSetBgmPlayer(url, true);
                showToast('已生成配乐版', 'success');
            } catch (e) {
                showToast('生成配乐版失败：' + (e.message || e), 'error');
            } finally {
                if (btn) { btn.disabled = false; btn.textContent = previous; }
            }
        }
