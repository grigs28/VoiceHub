/* 发音词典：系统库 + 作品库；作品库覆盖系统库，按目标模型生成 tts_text */
(function () {
    const PAGE_SIZE = 50;
    let scope = 'project';
    let page = 0;
    let total = 0;
    let rows = [];
    let modelsLoaded = false;
    let searchTimer = null;

    function toast(msg, type) {
        if (typeof showToast === 'function') showToast(msg, type || 'info');
        else console.log(msg);
    }

    function setHint() {
        const hint = document.getElementById('pron-hint');
        if (!hint) return;
        if (scope === 'system') {
            hint.innerHTML = '系统库全局共享：常用单读音字默认“仅参考”，生僻字默认“生效 + 同音替换”。' +
                '真正的多音字（行、长、重、相、监、翟等）不要放系统单字，放作品库词条。';
        } else {
            hint.innerHTML = '作品库只对当前作品生效，并覆盖系统库同名条目。' +
                '建议只放本书专名和上下文多音词；同音字只改有歧义的字，例如 监生→件生、相公→向公。';
        }
    }

    function updateTabs() {
        const sys = document.getElementById('pron-tab-system');
        const prj = document.getElementById('pron-tab-project');
        if (sys) sys.className = 'btn ' + (scope === 'system' ? 'btn-secondary' : 'btn-outline-secondary');
        if (prj) prj.className = 'btn ' + (scope === 'project' ? 'btn-secondary' : 'btn-outline-secondary');
        const rec = document.getElementById('pron-recommend-btn');
        if (rec) rec.style.display = scope === 'project' ? '' : 'none';
        setHint();
    }

    function renderRows() {
        const body = document.getElementById('pron-list');
        if (!body) return;
        if (!rows.length) {
            body.innerHTML = '<tr><td colspan="9" class="text-muted text-center py-4">没有匹配的词条。</td></tr>';
            return;
        }
        body.innerHTML = rows.map((entry, index) => {
            const source = entry.source === 'project' ? '作品' : (entry.source === 'system' ? '系统' : '手动');
            const sourceClass = entry.source === 'project' ? 'bg-info text-dark' : 'bg-secondary';
            return '<tr>' +
                '<td class="fw-bold">' + escapeHtml(entry.text || '') + '</td>' +
                '<td class="font-monospace small">' + escapeHtml(entry.pinyin || '') + '</td>' +
                '<td class="font-monospace small">' +
                    (entry.homophone ? escapeHtml(entry.homophone) :
                        (entry.substitute ? '<span class="text-muted" title="同音字为空，homophone_only 模型不处理">不处理</span>' : '—')) +
                '</td>' +
                '<td><input type="checkbox" class="form-check-input" ' +
                    (entry.apply !== false ? 'checked' : '') +
                    ' onchange="vhPronToggle(' + index + ',\'apply\',this.checked)"></td>' +
                '<td><input type="checkbox" class="form-check-input" ' +
                    (entry.substitute !== false ? 'checked' : '') +
                    ' onchange="vhPronToggle(' + index + ',\'substitute\',this.checked)"></td>' +
                '<td class="small">' + (entry.priority || 0) + '</td>' +
                '<td><span class="badge ' + sourceClass + '">' + source + '</span></td>' +
                '<td class="small text-muted text-truncate" style="max-width:240px" title="' +
                    escapeHtml(entry.note || '') + '">' + escapeHtml(entry.note || '') + '</td>' +
                '<td class="text-nowrap">' +
                    '<button type="button" class="btn btn-sm btn-outline-secondary me-1" ' +
                        'onclick="vhPronEdit(' + index + ')" title="编辑">编辑</button>' +
                    '<button type="button" class="btn btn-sm btn-outline-danger" ' +
                        'onclick="vhPronDelete(' + index + ')" title="删除">删</button>' +
                '</td></tr>';
        }).join('');
    }

    function updatePager() {
        const pageEl = document.getElementById('pron-page');
        const totalEl = document.getElementById('pron-total');
        const prev = document.getElementById('pron-prev');
        const next = document.getElementById('pron-next');
        const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
        if (pageEl) pageEl.textContent = '第 ' + (page + 1) + ' / ' + pages + ' 页';
        if (totalEl) totalEl.textContent = '共 ' + total + ' 条';
        if (prev) prev.disabled = page <= 0;
        if (next) next.disabled = page >= pages - 1;
    }

    window.vhPronTab = function (next) {
        scope = next === 'system' ? 'system' : 'project';
        page = 0;
        updateTabs();
        vhPronLoad(0);
    };

    window.vhPronSearch = function () {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(function () { vhPronLoad(0); }, 250);
    };

    window.vhPronPage = function (delta) {
        const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
        page = Math.max(0, Math.min(pages - 1, page + delta));
        vhPronLoad(page);
    };

    window.vhPronLoad = async function (nextPage) {
        if (typeof nextPage === 'number') page = Math.max(0, nextPage);
        const q = (document.getElementById('pron-search')?.value || '').trim();
        const applyOnly = !!document.getElementById('pron-apply-only')?.checked;
        const body = document.getElementById('pron-list');
        if (body) body.innerHTML = '<tr><td colspan="9" class="text-muted text-center py-3">加载中…</td></tr>';
        updateTabs();
        try {
            const url = '/api/pronunciation/' + scope + '?q=' + encodeURIComponent(q) +
                '&apply_only=' + (applyOnly ? '1' : '0') +
                '&limit=' + PAGE_SIZE + '&offset=' + (page * PAGE_SIZE);
            const data = await API.get(url);
            rows = data.entries || [];
            total = data.total || 0;
            renderRows();
            updatePager();
            const count = document.getElementById('pron-count');
            if (count) count.textContent = (scope === 'system' ? '系统库 ' : '作品库 ') +
                (data.apply_total || 0) + ' 条生效 / ' + total + ' 条';
            loadModels();
        } catch (e) {
            if (body) body.innerHTML = '<tr><td colspan="9" class="text-danger text-center py-3">' +
                escapeHtml(e.message || String(e)) + '</td></tr>';
        }
    };

    async function loadModels() {
        if (modelsLoaded) return;
        modelsLoaded = true;
        const sel = document.getElementById('pron-preview-model');
        if (!sel) return;
        let current = '';
        try {
            const cfg = await API.get('/api/config');
            current = (cfg && cfg.tts && cfg.tts.model) || '';
        } catch (e) { /* ignore */ }
        const pinyinModels = new Set([
            'indextts2-5', 'indextts2', 'moss15', 'moss15-8b', 'fish-s2-pro', 'voxcpm2'
        ]);
        const label = id => (pinyinModels.has(id) ? '拼 ' : '') + id;
        try {
            const data = await API.get('/api/tts/models');
            const models = (data.models || []).filter(m => !m.design_only);
            if (!models.length) throw new Error('empty');
            sel.innerHTML = models.map(m => '<option value="' + escapeHtml(m.id) + '">' +
                escapeHtml(label(m.id)) + '</option>').join('');
            if (current && models.some(m => m.id === current)) sel.value = current;
        } catch (e) {
            sel.innerHTML = ['breeze-tts', 'indextts2-5', 'indextts2', 'moss15', 'cosyvoice3',
                'fish-s2-pro', 'voxcpm2']
                .map(id => '<option value="' + id + '">' + escapeHtml(label(id)) + '</option>').join('');
            if (current) sel.value = current;
        }
    }

    window.vhPronAdd = function () {
        if (scope === 'system') {
            if (!confirm('新增到系统库会影响所有作品。确定不是本书专名？\n\n确定继续新增到系统库。')) return;
        }
        document.getElementById('pronEditTitle').textContent =
            '新增词条（' + (scope === 'system' ? '系统库' : '作品库') + '）';
        document.getElementById('pron-edit-id').value = '';
        document.getElementById('pron-edit-text').value = '';
        document.getElementById('pron-edit-pinyin').value = '';
        document.getElementById('pron-edit-homophone').value = '';
        document.getElementById('pron-edit-priority').value = '0';
        document.getElementById('pron-edit-apply').checked = true;
        document.getElementById('pron-edit-substitute').checked = true;
        document.getElementById('pron-edit-enabled').checked = true;
        document.getElementById('pron-edit-note').value = '';
        document.getElementById('pron-edit-error').textContent = '';
        document.getElementById('pron-edit-pinyin-hint').textContent = '';
        bootstrap.Modal.getOrCreateInstance(document.getElementById('pronEditModal')).show();
    };

    window.vhPronEdit = function (index) {
        const entry = rows[index];
        if (!entry) return;
        document.getElementById('pronEditTitle').textContent =
            '编辑词条（' + (scope === 'system' ? '系统库' : '作品库') + '）';
        document.getElementById('pron-edit-id').value = entry.id || '';
        document.getElementById('pron-edit-text').value = entry.text || '';
        document.getElementById('pron-edit-pinyin').value = entry.pinyin || '';
        document.getElementById('pron-edit-homophone').value = entry.homophone || '';
        document.getElementById('pron-edit-priority').value = entry.priority || 0;
        document.getElementById('pron-edit-apply').checked = entry.apply !== false;
        document.getElementById('pron-edit-substitute').checked = entry.substitute !== false;
        document.getElementById('pron-edit-enabled').checked = entry.enabled !== false;
        document.getElementById('pron-edit-note').value = entry.note || '';
        document.getElementById('pron-edit-error').textContent = '';
        document.getElementById('pron-edit-pinyin-hint').textContent = '';
        bootstrap.Modal.getOrCreateInstance(document.getElementById('pronEditModal')).show();
    };

    window.vhPronLookup = async function () {
        const text = (document.getElementById('pron-edit-text')?.value || '').trim();
        const hint = document.getElementById('pron-edit-pinyin-hint');
        if (!text) { if (hint) hint.textContent = ''; return; }
        try {
            const data = await API.get('/api/pronunciation/lookup?text=' + encodeURIComponent(text));
            const items = data.items || [];
            const auto = items.map(item => (item.readings || [])[0] || '').join(' ').trim();
            const pinyinEl = document.getElementById('pron-edit-pinyin');
            if (pinyinEl && !pinyinEl.value.trim() && auto) pinyinEl.value = auto;
            if (hint) {
                hint.textContent = items.map(item => item.char + '：' +
                    ((item.readings || []).join(' / ') || '未收录')).join('；');
            }
        } catch (e) { /* ignore */ }
    };

    window.vhPronSave = async function () {
        const errEl = document.getElementById('pron-edit-error');
        const payload = {
            id: document.getElementById('pron-edit-id').value,
            text: document.getElementById('pron-edit-text').value.trim(),
            pinyin: document.getElementById('pron-edit-pinyin').value.trim(),
            homophone: document.getElementById('pron-edit-homophone').value.trim(),
            priority: parseInt(document.getElementById('pron-edit-priority').value || '0', 10) || 0,
            apply: document.getElementById('pron-edit-apply').checked,
            substitute: document.getElementById('pron-edit-substitute').checked,
            enabled: document.getElementById('pron-edit-enabled').checked,
            note: document.getElementById('pron-edit-note').value.trim(),
            source: scope,
        };
        if (errEl) errEl.textContent = '';
        try {
            const result = await API.post('/api/pronunciation/' + scope + '/save', payload);
            bootstrap.Modal.getOrCreateInstance(document.getElementById('pronEditModal')).hide();
            toast(result.action === 'created' ? '词条已新增' : '词条已保存', 'success');
            vhPronLoad();
        } catch (e) {
            if (errEl) errEl.textContent = e.message || String(e);
        }
    };

    window.vhPronToggle = async function (index, field, value) {
        const entry = rows[index];
        if (!entry) return;
        const payload = Object.assign({}, entry);
        payload[field] = !!value;
        payload.source = scope;
        try {
            await API.post('/api/pronunciation/' + scope + '/save', payload);
            entry[field] = !!value;
            toast('已更新', 'success');
        } catch (e) {
            toast('更新失败：' + (e.message || String(e)), 'error');
            vhPronLoad(page);
        }
    };

    window.vhPronDelete = async function (index) {
        const entry = rows[index];
        if (!entry) return;
        if (!confirm('删除词条「' + entry.text + '」？')) return;
        try {
            await API.post('/api/pronunciation/' + scope + '/delete', {ids: [entry.id || entry.text]});
            toast('已删除', 'success');
            vhPronLoad();
        } catch (e) {
            toast('删除失败：' + (e.message || String(e)), 'error');
        }
    };

    window.vhPronImportRecommended = async function () {
        if (scope !== 'project') return;
        if (!confirm('把本书推荐词条（蘧公孙、监生、相公、翟买办等）合并进作品库？')) return;
        try {
            const r = await API.post('/api/pronunciation/project/import_recommended', {});
            toast('已导入：新增 ' + r.created + '，更新 ' + r.updated, 'success');
            vhPronLoad(0);
        } catch (e) {
            toast('导入失败：' + (e.message || String(e)), 'error');
        }
    };

    window.vhPronImport = function () {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = '.json,application/json';
        input.onchange = async function () {
            const file = input.files && input.files[0];
            if (!file) return;
            try {
                const text = await file.text();
                const data = JSON.parse(text);
                const entries = Array.isArray(data) ? data : (data.entries || []);
                if (!entries.length) throw new Error('文件里没有 entries');
                if (!confirm('导入 ' + entries.length + ' 条到' +
                        (scope === 'system' ? '系统库' : '作品库') + '？同名词条会被覆盖。')) return;
                const r = await API.post('/api/pronunciation/' + scope + '/import',
                    {entries: entries, replace: false});
                toast('导入完成：新增 ' + r.created + '，更新 ' + r.updated +
                    '，跳过 ' + r.skipped, 'success');
                vhPronLoad(0);
            } catch (e) {
                toast('导入失败：' + (e.message || String(e)), 'error');
            }
        };
        input.click();
    };

    window.vhPronExport = async function () {
        try {
            const data = await API.get('/api/pronunciation/' + scope + '/export');
            const blob = new Blob([JSON.stringify(data, null, 2)], {type: 'application/json'});
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = 'pronunciation-' + scope + '.json';
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 1000);
        } catch (e) {
            toast('导出失败：' + (e.message || String(e)), 'error');
        }
    };

    window.vhPronPreview = async function () {
        const text = (document.getElementById('pron-preview-text')?.value || '').trim();
        const model = document.getElementById('pron-preview-model')?.value || '';
        const box = document.getElementById('pron-preview-result');
        if (!text) { if (box) box.textContent = '请输入文本。'; return; }
        if (box) box.innerHTML = '试算中…';
        try {
            const r = await API.post('/api/pronunciation/preview', {text: text, model: model});
            const matches = r.matches || [];
            const hitHtml = matches.length ? matches.map(m =>
                '<li><span class="fw-bold">' + escapeHtml(m.text) + '</span> → ' +
                escapeHtml(m.pinyin || '') +
                (m.homophone ? ' → <span class="text-info">' + escapeHtml(m.homophone) + '</span>' : '') +
                ' <span class="text-muted">[' + (m.source === 'project' ? '作品' : '系统') + ']</span></li>'
            ).join('') : '<li class="text-muted">没有命中</li>';
            if (box) {
                box.innerHTML = '<div class="mb-1">模型：<code>' + escapeHtml(model) +
                    '</code> · 模式：<code>' + escapeHtml(r.mode) + '</code> · 命中 ' +
                    (r.applied || 0) + ' 处</div>' +
                    '<pre class="pron-pre mb-2">' + escapeHtml(r.tts_text || text) + '</pre>' +
                    '<ul class="small mb-0 ps-3">' + hitHtml + '</ul>';
            }
        } catch (e) {
            if (box) box.innerHTML = '<span class="text-danger">' + escapeHtml(e.message || String(e)) + '</span>';
        }
    };

    window.vhPronScan = async function () {
        const model = document.getElementById('pron-preview-model')?.value || '';
        const box = document.getElementById('pron-scan-result');
        if (box) box.innerHTML = '扫描中…（只读，不会改音频）';
        try {
            const r = await API.post('/api/pronunciation/scan', {model: model, limit: 200});
            if (!r.hit_chunks) {
                if (box) box.innerHTML = '共 ' + r.total_chunks + ' 段，没有命中。';
                return;
            }
            const top = (r.top_entries || []).map(item =>
                '<span class="badge bg-secondary me-1 mb-1">' + escapeHtml(item.text) +
                ' ×' + item.count + '</span>').join('');
            const skipped = (r.skipped_entries || []).map(item =>
                '<span class="badge bg-secondary me-1 mb-1">' + escapeHtml(item.text) +
                ' ×' + item.count + '</span>').join('');
            const samples = (r.samples || []).slice(0, 30).map(item =>
                '<tr><td class="text-muted">#' + escapeHtml(String(item.id)) + '</td>' +
                '<td class="text-nowrap">' + escapeHtml(item.chapter || '') + '</td>' +
                '<td class="text-nowrap">' + escapeHtml(item.speaker || '') + '</td>' +
                '<td class="pron-scan-text" title="' + escapeHtml(item.tts_text || '') + '">' +
                escapeHtml(item.text || '') + '</td></tr>').join('');
            if (box) {
                box.innerHTML = '<div class="mb-2">共 ' + r.total_chunks + ' 段，命中 <strong>' +
                    r.hit_chunks + '</strong> 段，涉及 ' + r.hit_entries + ' 个词条。</div>' +
                    '<div class="mb-2">' + top + '</div>' +
                    (skipped ? '<div class="mb-2"><span class="text-muted">同音字为空（不处理）：</span>' + skipped + '</div>' : '') +
                    '<div class="table-responsive" style="max-height:32vh"><table class="table table-sm table-hover mb-0">' +
                    '<thead><tr><th>#</th><th>章节</th><th>角色</th><th>原文</th></tr></thead>' +
                    '<tbody>' + samples + '</tbody></table></div>' +
                    '<div class="text-muted mt-1">只显示前 30 条；鼠标悬停可看替换后的 tts_text。</div>';
            }
        } catch (e) {
            if (box) box.innerHTML = '<span class="text-danger">' + escapeHtml(e.message || String(e)) + '</span>';
        }
    };

    document.addEventListener('DOMContentLoaded', function () {
        updateTabs();
    });
})();
