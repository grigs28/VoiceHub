/* 生成音频质检 Tab：异常列表 + 批量通过/重生成/删除/重新检查 */
(function () {
    const REASON_LABELS = {
        generation_failed: '生成失败',
        missing_audio: '无音频',
        decode_failed: '解码失败',
        too_short: '过短',
        too_long: '过长',
        duration_warn: '时长偏差',
        model_changed: '模型已切换',
        text_changed: '文本已修改',
    };
    const STATUS_LABELS = {
        bad: '异常',
        warn: '可疑',
        approved: '已通过',
        dismissed: '已删除',
        ok: '正常',
        unchecked: '未检查',
    };
    const QC = {
        items: [],
        summary: {},
        selected: new Set(),
        tab: 'logs',
        timer: null,
        summaryTimer: null,
        loading: false,
        signature: '',
        audio: null,
        playingId: null,
        queue: [],
        queueIndex: -1,
        queueMode: false,
    };

    function toast(msg, type) {
        if (typeof showToast === 'function') showToast(msg, type || 'info');
        else alert(msg);
    }

    function esc(value) {
        if (typeof escapeHtml === 'function') return escapeHtml(value == null ? '' : String(value));
        return String(value == null ? '' : value)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    window.vhQcEnabled = function () {
        const el = document.getElementById('vh-qc-enabled');
        if (el) return !!el.checked;
        try { return localStorage.getItem('voicehub_qc_enabled') !== '0'; }
        catch (e) { return true; }
    };

    window.vhQcSetEnabled = function (on) {
        try { localStorage.setItem('voicehub_qc_enabled', on ? '1' : '0'); } catch (e) {}
        if (on) vhQcLoad(true);
    };

    function injectStyle() {
        if (document.getElementById('vh-qc-style')) return;
        const style = document.createElement('style');
        style.id = 'vh-qc-style';
        style.textContent = `
.vh-log-tabs{display:flex;gap:2px;padding:6px 8px 0;border-bottom:1px solid var(--bs-border-color)}
.vh-log-tab{border:0;background:transparent;color:#9aa4b2;font-size:12px;padding:5px 9px;border-bottom:2px solid transparent}
.vh-log-tab:hover{color:#e6edf7}
.vh-log-tab.is-active{color:#e6edf7;border-bottom-color:#4dabf7;font-weight:600}
.vh-qc-panel{display:none;flex:1;flex-direction:column;width:100%;min-height:0;overflow:auto;padding:8px}
.vh-qc-toolbar{display:flex;gap:4px;align-items:center;margin-bottom:6px}
.vh-qc-toolbar .form-select{min-width:0;flex:1}
.vh-qc-list{display:flex;flex-direction:column;gap:2px}
.vh-qc-row{display:flex;gap:6px;padding:5px 4px;border-bottom:1px solid var(--bs-border-color);font-size:12px;align-items:flex-start;transition:background .15s,box-shadow .15s}
.vh-qc-row.vh-qc-playing{background:rgba(77,171,247,.18);box-shadow:inset 3px 0 0 #4dabf7}
.vh-qc-table tr.vh-qc-playing > td{background:rgba(77,171,247,.18)!important}
.vh-qc-table tr.vh-qc-playing > td:first-child{box-shadow:inset 3px 0 0 #4dabf7}
.vh-qc-row-main{flex:1;min-width:0;cursor:pointer}
.vh-qc-row-title{display:flex;gap:6px;align-items:center;flex-wrap:wrap;color:#cbd5e1}
.vh-qc-row-text{color:var(--bs-body-color);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%}
.vh-qc-row-meta{display:flex;gap:4px;align-items:center;flex-wrap:wrap;margin-top:2px}
.vh-qc-bulk{display:flex;gap:4px;flex-wrap:wrap;align-items:center;padding-top:6px;border-top:1px solid var(--bs-border-color);margin-top:6px}
.vh-qc-bulk-info{font-size:12px;color:#cbd5e1;width:100%}
.vh-qc-row-actions{display:flex;gap:3px;flex-shrink:0}
.vh-qc-action{font-size:11px;line-height:1;padding:4px 6px;border-radius:4px}
#vh-qc-rail-panel .vh-qc-row-actions .btn{font-size:11px;line-height:1;padding:2px 5px}
#vh-qc-rail-panel .vh-qc-bulk .btn{font-size:11px;padding:3px 6px}
#vh-qc-rail-panel .vh-qc-bulk-info{font-size:11px}
.vh-qc-chip{font-size:11px;padding:1px 5px;border-radius:10px;border:1px solid var(--bs-border-color)}
.vh-qc-chip.is-bad{color:var(--bs-danger);border-color:var(--bs-danger)}
.vh-qc-chip.is-warn{color:var(--bs-warning);border-color:var(--bs-warning)}
.vh-qc-empty{font-size:12px;color:var(--bs-secondary-color);padding:12px 4px;text-align:center}
.vh-qc-table{font-size:12px;table-layout:fixed}
.vh-qc-table td,.vh-qc-table th{vertical-align:middle;white-space:nowrap}
.vh-qc-table .vh-qc-text-cell{white-space:normal;overflow-wrap:anywhere;max-width:none;min-width:0}
.vh-qc-table th:last-child,.vh-qc-table td:last-child{position:sticky;right:0;background:var(--bs-body-bg);z-index:2;box-shadow:-1px 0 0 var(--bs-border-color)}
.vh-qc-table thead th:last-child{z-index:4}
.vh-qc-th-text{position:relative}
.vh-qc-col-resize{position:absolute;top:0;right:-3px;bottom:0;width:7px;cursor:col-resize;z-index:2}
.vh-qc-col-resize::after{content:'';position:absolute;left:3px;top:22%;bottom:22%;width:1px;background:var(--bs-border-color)}
.vh-qc-col-resize:hover{background:rgba(77,171,247,.35)}
.vh-qc-modal-bulk{position:sticky;bottom:0;background:var(--bs-body-bg);z-index:2;padding:8px 0}
#vh-qc-modal-panel{display:none;flex-direction:column;max-height:calc(100vh - 150px);overflow:hidden}
.vh-qc-sticky-head{flex:0 0 auto;background:var(--bs-body-bg);border-bottom:1px solid var(--bs-border-color);padding-bottom:4px}
#vh-qc-modal-panel .vh-qc-topbar{position:static;background:var(--bs-body-bg);padding:6px 0}
#vh-qc-modal-panel .table-responsive{flex:1 1 auto;min-height:180px;overflow:auto}
#vh-qc-modal-panel .vh-qc-modal-bulk{position:static;padding:4px 0;background:transparent}
#vh-qc-modal-panel .vh-qc-player{position:static;bottom:auto}
.vh-qc-player{display:flex;gap:8px;align-items:center;padding:6px 0;border-top:1px solid var(--bs-border-color);position:sticky;bottom:52px;background:var(--bs-body-bg);z-index:2}
.vh-qc-player-info{display:flex;flex-direction:column;min-width:180px;max-width:280px;font-size:12px;color:#cbd5e1;overflow:hidden}
.vh-qc-player-info span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.vh-qc-progress{flex:1;height:8px;margin:0}
.vh-qc-progress .progress-bar{background:#4dabf7}
`;
        document.head.appendChild(style);
    }

    function tabsHtml(prefix) {
        return '<div class="vh-log-tabs" id="vh-log-tabs-' + prefix + '">' +
            '<button type="button" class="vh-log-tab is-active" data-vh-log-tab="logs" onclick="vhQcSwitchTab(\'logs\')">日志</button>' +
            '<button type="button" class="vh-log-tab" data-vh-log-tab="qc" onclick="vhQcSwitchTab(\'qc\')">异常段落 ' +
            '<span class="badge bg-danger" id="vh-qc-count-' + prefix + '">0</span></button>' +
            '</div>';
    }

    function buildRail() {
        const head = document.querySelector('.vh-log-head');
        if (head && !document.getElementById('vh-log-tabs-rail')) {
            head.insertAdjacentHTML('afterend', tabsHtml('rail'));
        }
        const railBody = document.getElementById('vh-log-rail-body');
        if (!railBody || document.getElementById('vh-qc-rail-panel')) return;
        const panel = document.createElement('div');
        panel.id = 'vh-qc-rail-panel';
        panel.className = 'vh-qc-panel';
        panel.innerHTML =
            '<div class="vh-qc-toolbar">' +
            '<select class="form-select form-select-sm" id="vh-qc-status-rail" onchange="vhQcSetFilter(this.value)">' +
            '<option value="">异常 + 可疑</option><option value="bad">仅异常</option>' +
            '<option value="warn">仅可疑</option><option value="approved">已通过</option>' +
            '<option value="dismissed">已删除记录</option>' +
            '<option value="all">异常 + 已通过</option></select>' +
            '<button type="button" class="btn btn-sm btn-outline-secondary" onclick="vhQcLoad(true)">刷新</button>' +
            '<button type="button" class="btn btn-sm btn-primary" onclick="vhQcOpenModal()">展开</button>' +
            '<button type="button" class="btn btn-sm btn-outline-secondary" onclick="vhQcSwitchTab(\'logs\')" title="返回日志">日志</button>' +
            '</div>' +
            '<div class="small text-muted mb-1" id="vh-qc-rail-summary"></div>' +
            '<div class="vh-qc-list" id="vh-qc-rail-list"></div>' +
            '<div class="vh-qc-bulk" id="vh-qc-rail-bulk"></div>';
        railBody.insertAdjacentElement('afterend', panel);
    }

    function buildModal() {
        const modalBody = document.querySelector('#logsModal .modal-body');
        if (!modalBody) return;
        if (!document.getElementById('vh-log-tabs-modal')) {
            modalBody.insertAdjacentHTML('afterbegin', tabsHtml('modal'));
        }
        if (document.getElementById('vh-qc-modal-panel')) return;
        const panel = document.createElement('div');
        panel.id = 'vh-qc-modal-panel';
        panel.className = 'vh-qc-panel';
        panel.innerHTML =
            '<div class="vh-qc-sticky-head">' +
            '<div class="d-flex flex-wrap gap-2 align-items-center mb-2 vh-qc-topbar">' +
            '<select class="form-select form-select-sm" style="width:auto" id="vh-qc-status-modal" onchange="vhQcSetFilter(this.value)">' +
            '<option value="">异常 + 可疑</option><option value="bad">仅异常</option>' +
            '<option value="warn">仅可疑</option><option value="approved">已通过</option>' +
            '<option value="dismissed">已删除记录</option>' +
            '<option value="all">异常 + 已通过</option></select>' +
            '<input type="number" min="1" class="form-control form-control-sm" style="width:110px" id="vh-qc-chapter" placeholder="章节" onchange="vhQcLoad(true)">' +
            '<button type="button" class="btn btn-sm btn-outline-secondary" onclick="vhQcLoad(true)">刷新</button>' +
            '<button type="button" class="btn btn-sm btn-outline-primary" onclick="vhQcScan()">全量体检</button>' +
            '<button type="button" class="btn btn-sm btn-outline-secondary" onclick="vhQcSwitchTab(\'logs\')">查看日志</button>' +
            '<button type="button" class="btn btn-sm btn-outline-secondary ms-auto" onclick="vhQcCloseModal()" title="关闭弹窗">关闭</button>' +
            '</div>' +
            '<div class="small text-muted mb-1" id="vh-qc-modal-summary"></div>' +
            '<div class="vh-qc-bulk vh-qc-modal-bulk" id="vh-qc-modal-bulk"></div>' +
            '<div class="vh-qc-player" id="vh-qc-player" style="display:none">' +
            '<div class="vh-qc-player-info"><span id="vh-qc-player-title"></span>' +
            '<span id="vh-qc-player-time"></span></div>' +
            '<input type="range" class="form-range vh-qc-progress" id="vh-qc-player-range" ' +
            'min="0" max="1000" step="1" value="0" oninput="vhQcSeek(this.value)">' +
            '<button type="button" class="btn btn-sm btn-outline-danger" onclick="vhQcStopAudio()">停止</button>' +
            '</div>' +
            '</div>' +
            '<div class="table-responsive"><table class="table table-sm align-middle vh-qc-table">' +
            '<colgroup><col style="width:32px"><col style="width:44px"><col style="width:40px">' +
            '<col style="width:88px"><col style="width:126px"><col style="width:270px">' +
            '<col style="width:88px"><col style="width:156px"><col style="width:250px"></colgroup>' +
            '<thead><tr><th><input type="checkbox" id="vh-qc-select-all" onchange="vhQcToggleAll(this.checked)"></th>' +
            '<th>#</th><th>章</th><th>角色</th><th>模型</th>' +
            '<th class="vh-qc-th-text">文本<span class="vh-qc-col-resize" data-col="5" title="拖动调整文本列宽"></span></th>' +
            '<th>时长 / 预计</th><th>问题</th><th>操作</th></tr></thead>' +
            '<tbody id="vh-qc-modal-list"></tbody></table></div>';
        const logsBody = document.getElementById('logs-body');
        if (logsBody) logsBody.insertAdjacentElement('afterend', panel);
        initTextColumnResize();
    }

    function initTextColumnResize() {
        const table = document.querySelector('#vh-qc-modal-panel .vh-qc-table');
        if (!table || table.dataset.colResize) return;
        table.dataset.colResize = '1';
        const handle = table.querySelector('.vh-qc-col-resize');
        const col = table.querySelectorAll('col')[5];
        if (!handle || !col) return;
        try {
            const saved = parseInt(localStorage.getItem('voicehub_qc_text_col') || '', 10);
            if (saved >= 160 && saved <= 900) col.style.width = saved + 'px';
        } catch (e) {}
        let startX = 0;
        let startW = 320;
        let dragging = false;
        handle.addEventListener('pointerdown', (event) => {
            event.preventDefault();
            dragging = true;
            startX = event.clientX;
            startW = parseFloat(col.style.width) || col.getBoundingClientRect().width || 320;
            try { handle.setPointerCapture(event.pointerId); } catch (e) {}
        });
        handle.addEventListener('pointermove', (event) => {
            if (!dragging) return;
            const width = Math.max(160, Math.min(900, startW + event.clientX - startX));
            col.style.width = width + 'px';
        });
        const stop = (event) => {
            if (!dragging) return;
            dragging = false;
            try { handle.releasePointerCapture(event.pointerId); } catch (e) {}
            try { localStorage.setItem('voicehub_qc_text_col', col.style.width); } catch (e) {}
        };
        handle.addEventListener('pointerup', stop);
        handle.addEventListener('pointercancel', stop);
    }

    function railElements() {
        const task = document.getElementById('vh-log-task');
        return [
            task ? task.parentElement : null,
            document.querySelector('.vh-log-foot'),
            document.getElementById('vh-log-rail-body'),
            document.querySelector('.vh-job-progress'),
        ].filter(Boolean);
    }

    function modalElements() {
        const modalBody = document.querySelector('#logsModal .modal-body');
        if (!modalBody) return [];
        const row = modalBody.querySelector('.row');
        const note = modalBody.querySelector('.small.text-muted.mt-2');
        return [row, document.getElementById('logs-body'), note].filter(Boolean);
    }

    window.vhQcSwitchTab = function (tab) {
        QC.tab = tab === 'qc' ? 'qc' : 'logs';
        try { localStorage.setItem('voicehub_log_tab', QC.tab); } catch (e) {}
        document.querySelectorAll('[data-vh-log-tab]').forEach(btn => {
            btn.classList.toggle('is-active', btn.getAttribute('data-vh-log-tab') === QC.tab);
        });
        const showQc = QC.tab === 'qc';
        if (!showQc) stopAudio();
        railElements().forEach(el => { el.style.display = showQc ? 'none' : ''; });
        modalElements().forEach(el => { el.style.display = showQc ? 'none' : ''; });
        const railPanel = document.getElementById('vh-qc-rail-panel');
        if (railPanel) railPanel.style.display = showQc ? 'flex' : 'none';
        const modalPanel = document.getElementById('vh-qc-modal-panel');
        if (modalPanel) modalPanel.style.display = showQc ? 'flex' : 'none';
        if (showQc) {
            vhQcLoad();
            if (!QC.timer) QC.timer = setInterval(() => {
                if (!document.hidden && QC.tab === 'qc') vhQcLoad();
            }, 3000);
        } else if (QC.timer) {
            clearInterval(QC.timer);
            QC.timer = null;
        }
    };

    window.vhQcOpenModal = function () {
        const el = document.getElementById('logsModal');
        if (el && window.bootstrap) bootstrap.Modal.getOrCreateInstance(el).show();
        window.vhQcSwitchTab('qc');
    };

    window.vhQcCloseModal = function () {
        stopAudio();
        const el = document.getElementById('logsModal');
        if (el && window.bootstrap) bootstrap.Modal.getOrCreateInstance(el).hide();
    };

    window.vhQcSetFilter = function (value) {
        const rail = document.getElementById('vh-qc-status-rail');
        const modal = document.getElementById('vh-qc-status-modal');
        if (rail && rail.value !== value) rail.value = value;
        if (modal && modal.value !== value) modal.value = value;
        vhQcLoad(true);
    };

    function currentFilter() {
        const el = document.getElementById('vh-qc-status-modal') ||
            document.getElementById('vh-qc-status-rail');
        return el ? el.value : '';
    }

    function currentChapter() {
        const el = document.getElementById('vh-qc-chapter');
        const value = el ? parseInt(el.value, 10) : NaN;
        return Number.isFinite(value) ? value : null;
    }

    function reasonText(item) {
        const reasons = (item.qc && item.qc.reasons) || [];
        return reasons.map(r => REASON_LABELS[r] || r).join(' · ') || '-';
    }

    function statusClass(status) {
        if (status === 'bad') return 'danger';
        if (status === 'warn') return 'warning';
        if (status === 'approved') return 'success';
        return 'secondary';
    }

    function metricsText(item) {
        const m = (item.qc && item.qc.metrics) || {};
        const dur = Number(m.duration);
        const exp = Number(m.expected);
        if (!Number.isFinite(dur) || !Number.isFinite(exp)) return '—';
        return dur.toFixed(1) + ' / ' + exp.toFixed(1) + 's';
    }

    function itemById(id) {
        return QC.items.find(item => item.id === id);
    }

    function selectedItems() {
        return [...QC.selected].map(itemById).filter(Boolean);
    }

    function selectionStats() {
        const items = selectedItems();
        const chars = items.reduce((sum, item) => sum + ((item.text || '').trim().length), 0);
        const mins = Math.max(1, Math.ceil(chars / 6.7 / 60));
        return {count: items.length, chars, mins};
    }

    function rowsFor(compact) {
        if (!QC.items.length) {
            return compact
                ? '<div class="vh-qc-empty">暂无异常段落</div>'
                : '<tr><td colspan="9" class="text-center text-muted py-3">暂无异常段落</td></tr>';
        }
        if (compact) return QC.items.map(itemRowCompact).join('');
        return QC.items.map(itemRowFull).join('');
    }

    function itemRowCompact(item) {
        const qc = item.qc || {};
        const status = qc.status || 'unchecked';
        const checked = QC.selected.has(item.id) ? ' checked' : '';
        return '<div class="vh-qc-row" data-qc-row="' + item.id + '">' +
            '<input type="checkbox" class="form-check-input mt-1" data-qc-id="' + item.id + '" ' + checked +
            ' onchange="vhQcToggle(' + item.id + ', this.checked)">' +
            '<div class="vh-qc-row-main">' +
            '<div class="vh-qc-row-title">第' + (item.chapter || '?') + '章 · ' +
            esc(item.speaker) + ' <span class="badge bg-' + statusClass(status) + '">' +
            esc(STATUS_LABELS[status] || status) + '</span></div>' +
            '</div>' +
            '<div class="vh-qc-row-actions">' +
            (item.status === 'done' && status !== 'dismissed' ? '<button type="button" class="btn btn-success vh-qc-action" onclick="vhQcApproveOne(' + item.id + ')" title="通过">✓</button>' : '') +
            '<button type="button" class="btn btn-primary vh-qc-action" onclick="vhQcRegenerateOne(' + item.id + ')" title="重生成">↻</button>' +
            (item.audio_url ? '<button type="button" class="btn btn-outline-secondary vh-qc-action" data-qc-play="' + item.id + '" data-mode="compact" onclick="vhQcTogglePlay(' + item.id + ')" title="试听/停止">▶</button>' : '') +
            '</div>' +
            '</div>';
    }

    function modelOptions(current) {
        if (typeof vhChunkModelOptionsHtml === 'function') {
            return vhChunkModelOptionsHtml(current || '');
        }
        const cur = current || '';
        return '<option value="">默认（当前模型）</option>' +
            (cur ? '<option value="' + esc(cur) + '" selected>' + esc(cur) + '</option>' : '');
    }

    function itemRowFull(item) {
        const qc = item.qc || {};
        const status = qc.status || 'unchecked';
        const checked = QC.selected.has(item.id) ? ' checked' : '';
        return '<tr data-qc-row="' + item.id + '">' +
            '<td><input type="checkbox" class="form-check-input" data-qc-id="' + item.id + '" ' + checked +
            ' onchange="vhQcToggle(' + item.id + ', this.checked)"></td>' +
            '<td>' + item.id + '</td><td>' + (item.chapter || '?') + '</td>' +
            '<td>' + esc(item.speaker) + '</td>' +
            '<td><select class="form-select form-select-sm qc-model-select" title="切换该分段的 TTS 模型，切换后需重生成" onchange="vhQcSetModel(' + item.id + ', this.value)">' +
            modelOptions(item.model || '') + '</select></td>' +
            '<td class="vh-qc-text-cell">' +
            '<textarea class="form-control form-control-sm chunk-text qc-text-input" rows="2" ' +
            'onchange="vhQcSetText(' + item.id + ', this.value)" ' +
            'title="可直接修改文本；修改后需重生成">' + esc(item.text || '') + '</textarea></td>' +
            '<td>' + metricsText(item) + '</td>' +
            '<td><span class="badge bg-' + statusClass(status) + '">' +
            esc(STATUS_LABELS[status] || status) + '</span> ' +
            '<span class="text-muted">' + esc(reasonText(item)) + '</span></td>' +
            '<td><div class="vh-qc-row-actions">' +
            (item.status === 'done' && status !== 'dismissed' ? '<button type="button" class="btn btn-sm btn-success" onclick="vhQcApproveOne(' + item.id + ')">通过</button>' : '') +
            '<button type="button" class="btn btn-sm btn-primary" onclick="vhQcRegenerateOne(' + item.id + ')">重生成</button>' +
            (item.audio_url ? '<button type="button" class="btn btn-sm btn-outline-secondary" data-qc-play="' + item.id + '" data-mode="full" onclick="vhQcTogglePlay(' + item.id + ')">试听</button>' : '') +
            '<button type="button" class="btn btn-sm btn-outline-danger" onclick="vhQcDismissOne(' + item.id + ')" title="只删除这条异常记录，不改分段和音频">删除</button>' +
            '</div></td>' +
            '</tr>';
    }

    function bulkHtml() {
        const stats = selectionStats();
        const disabled = stats.count ? '' : ' disabled';
        const allSelected = QC.items.length > 0 &&
            QC.items.every(item => QC.selected.has(item.id));
        return '<div class="vh-qc-bulk-info">已选 ' + stats.count + ' 段 · ' + stats.chars +
            ' 字 · 预计 ' + stats.mins + ' 分钟</div>' +
            '<button type="button" class="btn btn-sm btn-outline-secondary" onclick="vhQcToggleSelectAll()">' +
            (allSelected ? '全不选' : '全选') + '</button>' +
            '<button type="button" class="btn btn-success" onclick="vhQcApprove()"' + disabled + '><i class="fas fa-check me-1"></i>通过</button>' +
            '<button type="button" class="btn btn-primary" onclick="vhQcRegenerate()"' + disabled + '><i class="fas fa-rotate me-1"></i>重生成</button>' +
            '<button type="button" class="btn btn-sm btn-outline-danger" onclick="vhQcDeleteAudio()"' + disabled + '>删除音频</button>' +
            '<button type="button" class="btn btn-sm btn-outline-danger" onclick="vhQcDismissSelected()"' + disabled + '>删除记录</button>' +
            '<button type="button" class="btn btn-sm btn-outline-secondary" onclick="vhQcRecheck()"' + disabled + '>重新检查</button>' +
            '<button type="button" class="btn btn-sm btn-outline-secondary" onclick="vhQcExport()"' + disabled + '>导出</button>' +
            '<button type="button" class="btn btn-sm btn-outline-secondary" data-qc-play-selected onclick="vhQcPlaySelected()"' + disabled + '>试听选中</button>';
    }

    function syncChecks() {
        document.querySelectorAll('input[data-qc-id]').forEach(el => {
            el.checked = QC.selected.has(parseInt(el.getAttribute('data-qc-id'), 10));
        });
    }

    function render() {
        const signature = JSON.stringify(QC.items.map(i => [i.id, i.status, (i.qc || {}).status,
            (i.qc || {}).reasons, (i.qc || {}).metrics]));
        const changed = signature !== QC.signature;
        QC.signature = signature;
        if (changed) {
            const railList = document.getElementById('vh-qc-rail-list');
            if (railList) railList.innerHTML = rowsFor(true);
            const modalList = document.getElementById('vh-qc-modal-list');
            if (modalList) modalList.innerHTML = rowsFor(false);
        }
        const s = QC.summary || {};
        const summary = '异常 ' + (s.bad || 0) + ' · 可疑 ' + (s.warn || 0) +
            ' · 生成失败 ' + (s.error || 0) + ' · 已通过 ' + (s.approved || 0);
        const rs = document.getElementById('vh-qc-rail-summary');
        if (rs) rs.textContent = summary;
        const ms = document.getElementById('vh-qc-modal-summary');
        if (ms) ms.textContent = summary;
        const bulk = bulkHtml();
        const rb = document.getElementById('vh-qc-rail-bulk');
        if (rb) rb.innerHTML = bulk;
        const mb = document.getElementById('vh-qc-modal-bulk');
        if (mb) mb.innerHTML = bulk;
        ['rail', 'modal'].forEach(prefix => {
            const badge = document.getElementById('vh-qc-count-' + prefix);
            if (badge) badge.textContent = s.attention != null ? s.attention : (QC.items.length || 0);
        });
        syncChecks();
        syncPlayerUi();
        const selectAll = document.getElementById('vh-qc-select-all');
        if (selectAll) {
            selectAll.checked = QC.items.length > 0 && QC.items.every(item => QC.selected.has(item.id));
        }
    }

    window.vhQcToggle = function (id, checked) {
        if (checked) QC.selected.add(id); else QC.selected.delete(id);
        render();
    };

    window.vhQcToggleAll = function (checked) {
        QC.selected.clear();
        if (checked) QC.items.forEach(item => QC.selected.add(item.id));
        render();
    };

    window.vhQcToggleSelectAll = function () {
        const allSelected = QC.items.length > 0 &&
            QC.items.every(item => QC.selected.has(item.id));
        QC.selected.clear();
        if (!allSelected) QC.items.forEach(item => QC.selected.add(item.id));
        render();
    };

    window.vhQcLoad = async function (force) {
        if (QC.loading) return;
        if (!force) {
            const active = document.activeElement;
            if (active && active.closest && active.closest('#vh-qc-modal-panel') &&
                    ['INPUT', 'TEXTAREA', 'SELECT'].includes(active.tagName)) {
                return;
            }
        }
        QC.loading = true;
        try {
            const filter = currentFilter();
            const params = [];
            if (filter === 'approved') params.push('include_approved=1', 'status=approved');
            else if (filter === 'all') params.push('include_approved=1', 'status=all');
            else if (filter) params.push('status=' + encodeURIComponent(filter));
            const chapter = currentChapter();
            if (chapter != null) params.push('chapter=' + chapter);
            const data = await API.get('/api/qc/list' + (params.length ? '?' + params.join('&') : ''));
            QC.items = data.items || [];
            QC.summary = data.summary || {};
            const valid = new Set(QC.items.map(item => item.id));
            [...QC.selected].forEach(id => { if (!valid.has(id)) QC.selected.delete(id); });
            render();
        } catch (e) {
            toast('加载异常段落失败：' + (e.message || e), 'error');
        } finally {
            QC.loading = false;
        }
    };

    async function refreshSummary() {
        try {
            QC.summary = await API.get('/api/qc/summary');
            ['rail', 'modal'].forEach(prefix => {
                const badge = document.getElementById('vh-qc-count-' + prefix);
                if (badge) badge.textContent = QC.summary.attention || 0;
            });
            if (QC.tab === 'qc') render();
        } catch (e) {}
    }

    function ids() {
        return [...QC.selected].sort((a, b) => a - b);
    }

    async function approveIds(list, clearSelection) {
        if (!list.length) return;
        try {
            const r = await API.post('/api/qc/approve', {indices: list});
            toast('已通过 ' + (r.approved || 0) + ' 段', 'success');
            if (clearSelection) QC.selected.clear();
            else list.forEach(id => QC.selected.delete(id));
            vhQcLoad(true);
            refreshSummary();
        } catch (e) {
            toast('通过失败：' + (e.message || e), 'error');
        }
    }

    async function regenerateIds(list) {
        if (!list.length) return;
        try {
            await API.post('/api/chunks/mark_status', {indices: list, status: 'pending'});
            const modeEl = document.getElementById('tts-mode');
            const url = (modeEl && modeEl.value === 'external')
                ? '/api/generate_batch' : '/api/generate_batch_fast';
            await API.post(url, {indices: list, qc: true});
            toast('已开始重新生成 ' + list.length + ' 段', 'info');
            list.forEach(id => QC.selected.delete(id));
            vhQcLoad(true);
        } catch (e) {
            toast('重生成失败：' + (e.message || e), 'error');
        }
    }

    window.vhQcApprove = async function () {
        await approveIds(ids(), true);
    };

    window.vhQcApproveOne = async function (id) {
        await approveIds([id], false);
    };

    window.vhQcRegenerate = async function () {
        const list = ids();
        if (!list.length) return;
        const stats = selectionStats();
        if (typeof showConfirm === 'function' &&
            !await showConfirm('重新生成 ' + stats.count + ' 段（约 ' + stats.chars +
                ' 字，预计 ' + stats.mins + ' 分钟）？')) return;
        await regenerateIds(list);
    };

    window.vhQcRegenerateOne = async function (id) {
        await regenerateIds([id]);
    };

    window.vhQcSetModel = async function (id, value) {
        try {
            await API.post('/api/chunks/' + id, {model: value});
            toast(value ? ('模型已切换：' + value + '，请重生成') : '已恢复默认模型，请重生成',
                'info');
            vhQcLoad(true);
        } catch (e) {
            toast('保存模型失败：' + (e.message || e), 'error');
        }
    };

    window.vhQcSetText = async function (id, value) {
        const item = itemById(id);
        if (item && (item.text || '') === value) return;
        try {
            await API.post('/api/qc/update_text', {id: id, text: value});
            toast('文本已保存，请重生成', 'info');
            vhQcLoad(true);
        } catch (e) {
            toast('保存文本失败：' + (e.message || e), 'error');
            vhQcLoad(true);
        }
    };

    window.vhQcDeleteAudio = async function () {
        const list = ids();
        if (!list.length) return;
        if (typeof showConfirm === 'function' &&
            !await showConfirm('删除选中的 ' + list.length + ' 段音频？分段会回到待处理。')) return;
        try {
            const r = await API.post('/api/qc/delete_audio', {indices: list});
            toast('已删除 ' + (r.deleted || 0) + ' 段音频', 'success');
            QC.selected.clear();
            vhQcLoad(true);
        } catch (e) {
            toast('删除失败：' + (e.message || e), 'error');
        }
    };

    async function dismissIds(list) {
        if (!list.length) return;
        try {
            const r = await API.post('/api/qc/dismiss', {indices: list});
            toast('已从异常列表删除 ' + (r.dismissed || 0) + ' 条记录', 'success');
            list.forEach(id => QC.selected.delete(id));
            vhQcLoad(true);
            refreshSummary();
        } catch (e) {
            toast('删除记录失败：' + (e.message || e), 'error');
        }
    }

    window.vhQcDismissSelected = async function () {
        const list = ids();
        if (!list.length) return;
        if (typeof showConfirm === 'function' &&
            !await showConfirm('从异常列表删除选中的 ' + list.length +
                ' 条记录？只删除记录，不改分段、不删音频。')) return;
        await dismissIds(list);
    };

    window.vhQcDismissOne = async function (id) {
        await dismissIds([id]);
    };

    window.vhQcRecheck = async function () {
        const list = ids();
        if (!list.length) return;
        try {
            const r = await API.post('/api/qc/recheck', {indices: list});
            toast('已重新检查 ' + (r.checked || 0) + ' 段', 'success');
            vhQcLoad(true);
        } catch (e) {
            toast('重新检查失败：' + (e.message || e), 'error');
        }
    };

    window.vhQcScan = async function () {
        if (typeof showConfirm === 'function' &&
            !await showConfirm('对当前作品全部有音频的分段做体检？可能需要几分钟。')) return;
        try {
            await API.post('/api/qc/scan', {});
            toast('已开始全量体检，进度见“日志 / 音频质检”', 'info', 6000);
        } catch (e) {
            toast('启动体检失败：' + (e.message || e), 'error');
        }
    };

    function fmtTime(value) {
        const sec = Math.max(0, Math.floor(Number(value) || 0));
        return Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0');
    }

    function syncPlayerUi() {
        document.querySelectorAll('[data-qc-play]').forEach(btn => {
            const id = parseInt(btn.getAttribute('data-qc-play'), 10);
            const playing = QC.playingId === id;
            const compact = btn.getAttribute('data-mode') === 'compact';
            btn.innerText = playing ? (compact ? '■' : '停止') : (compact ? '▶' : '试听');
            btn.classList.toggle('btn-danger', playing);
            btn.classList.toggle('btn-outline-secondary', !playing);
        });
        document.querySelectorAll('[data-qc-play-selected]').forEach(btn => {
            btn.innerText = (QC.queueMode && QC.playingId) ? '停止试听' : '试听选中';
            btn.classList.toggle('btn-danger', QC.queueMode && !!QC.playingId);
        });
        // 当前播放行高亮 + 自动跟随滚动
        document.querySelectorAll('[data-qc-row]').forEach(row => {
            const id = parseInt(row.getAttribute('data-qc-row'), 10);
            row.classList.toggle('vh-qc-playing',
                QC.playingId != null && id === QC.playingId);
        });
        if (QC.playingId != null && QC._followedId !== QC.playingId) {
            QC._followedId = QC.playingId;
            requestAnimationFrame(() => {
                const modalList = document.getElementById('vh-qc-modal-list');
                const railList = document.getElementById('vh-qc-rail-list');
                const modalOpen = modalList && modalList.closest('.modal') &&
                    modalList.closest('.modal').classList.contains('show');
                const scopes = modalOpen ? [modalList, railList]
                    : [railList, modalList];
                for (const scope of scopes) {
                    if (!scope) continue;
                    const row = scope.querySelector(
                        '[data-qc-row="' + QC.playingId + '"]');
                    if (row && row.offsetParent !== null) {
                        row.scrollIntoView({behavior: 'smooth', block: 'center'});
                        break;
                    }
                }
            });
        } else if (QC.playingId == null) {
            QC._followedId = null;
        }
        const player = document.getElementById('vh-qc-player');
        if (!player) return;
        if (!QC.audio || QC.playingId == null) {
            player.style.display = 'none';
            return;
        }
        const item = itemById(QC.playingId);
        player.style.display = 'flex';
        const title = document.getElementById('vh-qc-player-title');
        if (title) {
            title.textContent = item
                ? ('#' + item.id + ' 第' + (item.chapter || '?') + '章 · ' + item.speaker)
                : '';
        }
        updateProgress();
    }

    function updateProgress() {
        const audio = QC.audio;
        const range = document.getElementById('vh-qc-player-range');
        const time = document.getElementById('vh-qc-player-time');
        if (!audio) return;
        const duration = Number(audio.duration) || 0;
        const current = Number(audio.currentTime) || 0;
        const pct = duration ? Math.min(1, current / duration) : 0;
        if (range) range.value = String(Math.round(pct * 1000));
        if (time) time.textContent = fmtTime(current) + ' / ' + fmtTime(duration);
    }

    window.vhQcSeek = function (value) {
        const audio = QC.audio;
        if (!audio) return;
        const duration = Number(audio.duration) || 0;
        if (duration <= 0) return;
        const ratio = Math.max(0, Math.min(1000, Number(value) || 0)) / 1000;
        try {
            audio.currentTime = duration * ratio;
        } catch (e) {}
        updateProgress();
    };

    function stopAudio(resetQueue = true) {
        if (QC.audio) {
            try { QC.audio.pause(); } catch (e) {}
            QC.audio.onended = null;
            QC.audio.ontimeupdate = null;
        }
        QC.audio = null;
        QC.playingId = null;
        if (resetQueue) {
            QC.queueMode = false;
            QC.queue = [];
            QC.queueIndex = -1;
        }
        syncPlayerUi();
    }

    function playItem(id, keepQueue = false) {
        const item = itemById(id);
        if (!item || !item.audio_url) return;
        if (QC.audio) {
            try { QC.audio.pause(); } catch (e) {}
        }
        QC.playingId = id;
        const audio = new Audio(item.audio_url + '?t=' + Date.now());
        QC.audio = audio;
        audio.ontimeupdate = updateProgress;
        audio.onloadedmetadata = updateProgress;
        audio.onended = () => {
            if (QC.queueMode && QC.queueIndex >= 0 &&
                    QC.queueIndex + 1 < QC.queue.length) {
                QC.queueIndex += 1;
                playItem(QC.queue[QC.queueIndex], true);
            } else {
                stopAudio();
            }
        };
        audio.play().catch(err => {
            toast('试听失败：' + (err.message || err), 'error');
            stopAudio();
        });
        syncPlayerUi();
    }

    window.vhQcTogglePlay = function (id) {
        if (QC.playingId === id) {
            stopAudio();
            return;
        }
        QC.queueMode = false;
        QC.queue = [];
        QC.queueIndex = -1;
        playItem(id);
    };

    window.vhQcPlaySelected = function () {
        if (QC.queueMode && QC.playingId) {
            stopAudio();
            return;
        }
        const list = selectedItems().filter(item => item.audio_url);
        if (!list.length) {
            toast('没有可试听的分段', 'warning');
            return;
        }
        QC.queueMode = true;
        QC.queue = list.map(item => item.id);
        QC.queueIndex = 0;
        playItem(QC.queue[0], true);
    };

    window.vhQcStopAudio = function () {
        stopAudio();
    };

    window.vhQcExport = function () {
        const list = selectedItems();
        if (!list.length) return;
        const header = ['分段', '章节', '角色', '文本', '状态', '问题', '实际时长', '预计时长', '音频'];
        const lines = [header.join(',')];
        list.forEach(item => {
            const m = (item.qc && item.qc.metrics) || {};
            const cells = [
                item.id, item.chapter || '', item.speaker || '', item.text || '',
                (item.qc && item.qc.status) || item.status || '',
                reasonText(item), m.duration || '', m.expected || '', item.audio_url || '',
            ];
            lines.push(cells.map(v => '"' + String(v).replace(/"/g, '""') + '"').join(','));
        });
        const blob = new Blob(['﻿' + lines.join('\n')], {type: 'text/csv;charset=utf-8'});
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'voicehub-qc.csv';
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    };

    function init() {
        injectStyle();
        buildRail();
        buildModal();
        let tab = 'logs';
        try { tab = localStorage.getItem('voicehub_log_tab') || 'logs'; } catch (e) {}
        window.vhQcSwitchTab(tab === 'qc' ? 'qc' : 'logs');
        if (!QC.summaryTimer) {
            QC.summaryTimer = setInterval(refreshSummary, 8000);
        }
        refreshSummary();
        if (typeof vhLoadChunkModels === 'function') {
            Promise.resolve(vhLoadChunkModels()).then(() => {
                QC.signature = '';
                if (QC.tab === 'qc') render();
            });
        }
        const modalEl = document.getElementById('logsModal');
        if (modalEl) modalEl.addEventListener('hidden.bs.modal', stopAudio);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
