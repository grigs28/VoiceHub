// --- Toast & Confirm utilities ---
        function vhIsPlayInterrupt(err) {
            const msg = String((err && err.message) || err || '');
            return (err && err.name === 'AbortError') ||
                /interrupted by a call to pause/i.test(msg);
        }

        function showToast(message, type = 'info', duration = 4000) {
            const container = document.getElementById('toast-container');
            const bgClass = type === 'success' ? 'bg-success' :
                           type === 'error' ? 'bg-danger' :
                           type === 'warning' ? 'bg-warning text-dark' : 'bg-info';
            const id = 'toast-' + Date.now();
            const html = `
                <div id="${id}" class="toast align-items-center text-white ${bgClass} border-0" role="alert">
                    <div class="d-flex">
                        <div class="toast-body">${escapeHtml(message)}</div>
                        <button type="button" class="btn-close btn-close-white me-2 m-auto" data-bs-dismiss="toast"></button>
                    </div>
                </div>`;
            container.insertAdjacentHTML('beforeend', html);
            const el = document.getElementById(id);
            const toast = new bootstrap.Toast(el, { delay: duration });
            toast.show();
            el.addEventListener('hidden.bs.toast', () => el.remove());
        }

        function showConfirm(message) {
            return new Promise((resolve) => {
                const body = document.getElementById('confirmModalBody');
                body.textContent = message;
                const confirmEl = document.getElementById('confirmModal');
                // 在已有弹窗（如原文编辑器）里调用确认框时，保证确认框在其上方
                const openCount = document.querySelectorAll('.modal.show').length;
                const zBase = 1055 + openCount * 20;
                confirmEl.style.zIndex = String(zBase);
                const modal = new bootstrap.Modal(confirmEl);
                setTimeout(() => {
                    if (!openCount) return;
                    const backs = document.querySelectorAll('.modal-backdrop');
                    const last = backs[backs.length - 1];
                    if (last) last.style.zIndex = String(zBase - 5);
                }, 30);
                const okBtn = document.getElementById('confirmModalOk');
                const cancelBtn = document.getElementById('confirmModalCancel');

                function cleanup() {
                    okBtn.removeEventListener('click', onOk);
                    cancelBtn.removeEventListener('click', onCancel);
                    document.getElementById('confirmModal').removeEventListener('hidden.bs.modal', onHidden);
                }
                let resolved = false;
                function onOk() { resolved = true; cleanup(); modal.hide(); resolve(true); }
                function onCancel() { resolved = true; cleanup(); modal.hide(); resolve(false); }
                function onHidden() { if (!resolved) { cleanup(); resolve(false); } }

                okBtn.addEventListener('click', onOk);
                cancelBtn.addEventListener('click', onCancel);
                document.getElementById('confirmModal').addEventListener('hidden.bs.modal', onHidden);
                modal.show();
            });
        }

        function escapeHtml(str) {
            if (str == null) return '';
            return String(str)
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;')
                .replace(/'/g, '&#39;');
        }

        // --- Navigation ---
        function activateTab(tab, persist) {
            const link = document.querySelector('.nav-link[data-tab="' + tab + '"]');
            const target = document.getElementById(tab + '-tab');
            if (!link || !target) return;
            document.querySelectorAll('.nav-link').forEach(l => l.classList.remove('active'));
            link.classList.add('active');
            document.querySelectorAll('.tab-content').forEach(t => t.style.display = 'none');
            target.style.display = 'block';
            if (persist) {
                try { localStorage.setItem('voicehub_tab', tab); } catch (e) {}
            }
            // Trigger tab specific loads
            if (tab === 'editor') {
                loadChunks();
            } else if (tab === 'voices') {
                loadVoices();
            } else if (tab === 'designer') {
                loadDesignedVoices();
            } else if (tab === 'training') {
                loadLoraDatasets();
                loadLoraModels();
            } else if (tab === 'dataset-builder') {
                dsbLoadProjects(dsbCurrentProject);
            } else if (tab === 'pronunciation') {
                if (typeof vhPronLoad === 'function') vhPronLoad();
            }
        }

        document.querySelectorAll('.nav-link').forEach(link => {
            link.addEventListener('click', (e) => {
                if (e.target.closest('.dropdown')) return;
                const tab = link.dataset.tab;
                if (tab) activateTab(tab, true);
            });
        });

        // --- API Helpers ---
        const API = {
            _handleError: async (res) => {
                if (res.ok) return;
                try {
                    const body = await res.json();
                    const detail = body.detail;
                    if (Array.isArray(detail)) {
                        const msg = detail.map(d => {
                            const loc = Array.isArray(d.loc)
                                ? d.loc.filter(x => x !== 'body').join('.') : '';
                            return (loc ? loc + '：' : '') + (d.msg || JSON.stringify(d));
                        }).join('；');
                        throw new Error(msg || res.statusText);
                    }
                    throw new Error(
                        typeof detail === 'string' && detail
                            ? detail
                            : (detail ? JSON.stringify(detail) : res.statusText));
                } catch (e) {
                    if (e.message) throw e;
                    throw new Error(res.statusText);
                }
            },
            get: async (url) => {
                const res = await fetch(url);
                await API._handleError(res);
                return res.json();
            },
            post: async (url, data, signal) => {
                const res = await fetch(url, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(data),
                    signal
                });
                await API._handleError(res);
                return res.json();
            },
            put: async (url, data) => {
                const res = await fetch(url, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(data)
                });
                await API._handleError(res);
                return res.json();
            },
            upload: async (file) => {
                const formData = new FormData();
                formData.append('file', file);
                const res = await fetch('/api/upload', {
                    method: 'POST',
                    body: formData
                });
                await API._handleError(res);
                return res.json();
            }
        };

        // --- Setup Tab ---

        function toggleTTSMode() {
            const mode = document.getElementById('tts-mode').value;
            document.getElementById('tts-url-group').style.display = mode === 'external' ? '' : 'none';
            document.getElementById('tts-device-group').style.display = mode === 'local' ? '' : 'none';
            document.getElementById('tts-local-options').style.display = mode === 'local' ? '' : 'none';
            const gwUrl = document.getElementById('tts-gateway-url-group');
            const gwModel = document.getElementById('tts-gateway-model-group');
            if (gwUrl) gwUrl.style.display = mode === 'gateway' ? '' : 'none';
            if (gwModel) gwModel.style.display = mode === 'gateway' ? '' : 'none';
            const gwNote = document.getElementById('tts-gateway-note');
            if (gwNote) gwNote.style.display = mode === 'gateway' ? '' : 'none';

            const workers = document.getElementById('parallel-workers');
            const workerHelp = document.getElementById('parallel-workers-help');
            const workerGroup = document.getElementById('parallel-workers-group');
            const seedHelp = document.getElementById('batch-seed-help');
            if (mode === 'gateway') {
                if (!workers.value || Number(workers.value) < 1) workers.value = 2;
                workerHelp.textContent = '网关并发请求数：CosyVoice3 可到 worker 数（默认 5），IndexTTS2 2，MOSS 1';
                if (workerGroup) workerGroup.style.display = '';
                seedHelp.textContent = '网关模式暂不使用批量种子。';
                vhLoadTtsModels();
            } else {
                workerHelp.textContent = '并发 TTS 请求数';
                if (workerGroup) workerGroup.style.display = '';
                seedHelp.textContent = '相同种子可复现同一音频；留空或 -1 = 每次随机。';
            }
            if (typeof vhUpdateDesignModelVisibility === 'function') {
                vhUpdateDesignModelVisibility();
            }
        }

        let VH_TTS_MODEL_INFO = {};
        let VH_PENDING_DESIGN_MODEL = '';
        let VH_PENDING_TTS_MODEL = '';
        let VH_PENDING_TTS_MODE = '';
        let VH_TTS_CURRENT_MODEL = '';
        let VH_TTS_CURRENT_MODE = '';
        let VH_TTS_TITLE_MODEL = '';
        let VH_TTS_DICT_MODEL = '';
        let VH_TTS_NARRATOR_MODEL = '';

        window.vhUpdateQuickDesignVisibility = function () {
            const quick = document.getElementById('vh-quick-tts-model');
            const value = (quick || {}).value || '';
            const need = !!value;
            const designSel = document.getElementById('vh-quick-design-model');
            const batchWrap = document.getElementById('vh-quick-batch-wrap');
            if (designSel) designSel.style.display = need ? '' : 'none';
            if (batchWrap) batchWrap.style.display = need ? '' : 'none';
        };

        window.vhUpdateDesignModelVisibility = function () {
            const mode = (document.getElementById('tts-mode') || {}).value || '';
            const need = mode === 'gateway';
            const designGroup = document.getElementById('tts-design-model-group');
            const batchGroup = document.getElementById('tts-persona-batch-group');
            const titleGroup = document.getElementById('tts-title-model-group');
            const dictGroup = document.getElementById('tts-dict-model-group');
            const narratorGroup = document.getElementById('tts-narrator-model-group');
            if (designGroup) designGroup.style.display = need ? '' : 'none';
            if (batchGroup) batchGroup.style.display = need ? '' : 'none';
            if (titleGroup) titleGroup.style.display = need ? '' : 'none';
            if (dictGroup) dictGroup.style.display = need ? '' : 'none';
            if (narratorGroup) narratorGroup.style.display = need ? '' : 'none';
        };

        window.vhLoadTtsModels = async function (force = false) {
            const sel = document.getElementById('tts-gateway-model');
            const hint = document.getElementById('tts-gateway-model-hint');
            if (!sel) return;
            const current = sel.value;
            const quick = document.getElementById('vh-quick-tts-model');
            const quickCurrent = quick ? quick.value : '';
            let uiLang = 'zh';
            try { uiLang = localStorage.getItem('voicehub_lang') || 'zh'; } catch (e) {}
            try {
                const data = await API.get('/api/tts/models');
                const all = (data.models || []);
                const models = all.filter(m => !m.design_only);
                if (!models.length) {
                    if (hint) hint.textContent = data.error ||
                        (uiLang === 'en' ? 'No models available on the gateway'
                                         : '网关没有可用模型');
                    return 0;
                }
                const labels = {
                    'qwen3-tts': 'Qwen3-TTS',
                    cosyvoice3: 'CosyVoice3 0.5B',
                    indextts2: 'IndexTTS2 1.5B',
                    moss: 'MOSS-TTS 1.7B',
                    moss15: 'MOSS-TTS v1.5 4B',
                    'moss15-q8': 'MOSS-TTS v1.5 4B Q8',
                    'moss15-q6': 'MOSS-TTS v1.5 4B Q6',
                    'moss15-q4': 'MOSS-TTS v1.5 4B Q4',
                    'moss15-8b': 'MOSS-TTS v1.5 8B'
                };
                sel.innerHTML = models.map(m =>
                    '<option value="' + escapeHtml(m.id) + '">' +
                    escapeHtml(labels[m.id] || m.id) +
                    (Number(m.configured)
                        ? ' · ' + m.configured + (uiLang === 'en'
                            ? (Number(m.configured) === 1 ? ' lane' : ' lanes')
                            : ' 路')
                        : (uiLang === 'en' ? ' · not configured' : ' · 未配置')) +
                    '</option>').join('');
                const wantedModel = VH_TTS_CURRENT_MODEL
                    || VH_PENDING_TTS_MODEL || current;
                if (models.some(m => m.id === wantedModel)) {
                    sel.value = wantedModel;
                } else if (models.some(m => m.id === current)) {
                    sel.value = current;
                }
                if (hint) hint.textContent = uiLang === 'en'
                    ? 'Gateway has ' + models.length + ' models'
                    : '网关可用 ' + models.length + ' 个模型';
                if (quick) {
                    quick.innerHTML = models.map(m => '<option value="' + escapeHtml(m.id) + '">' +
                        escapeHtml(labels[m.id] || m.id) + '</option>').join('');
                    const quickWant = (VH_TTS_CURRENT_MODE || VH_PENDING_TTS_MODE) === 'imagehub'
                        ? 'qwen3-tts'
                        : (VH_TTS_CURRENT_MODEL || VH_PENDING_TTS_MODEL || quickCurrent);
                    if ([...quick.options].some(o => o.value === quickWant)) {
                        quick.value = quickWant;
                    } else if ([...quick.options].some(o => o.value === quickCurrent)) {
                        quick.value = quickCurrent;
                    }
                }
                VH_PENDING_TTS_MODEL = '';
                VH_PENDING_TTS_MODE = '';
                VH_TTS_MODEL_INFO = {};
                all.forEach(m => { VH_TTS_MODEL_INFO[m.id] = m; });
                const designables = all.filter(m => m.design && Number(m.configured) > 0);
                const wantedDesign = VH_PENDING_DESIGN_MODEL || '';
                const fillDesignSelect = (select) => {
                    if (!select) return;
                    const wanted = wantedDesign || select.value;
                    select.innerHTML = '<option value="">跟随 TTS 模型</option>' +
                        designables.map(m => '<option value="' + escapeHtml(m.id) + '">' +
                            escapeHtml(labels[m.id] || m.id) + '</option>').join('');
                    if (!wanted) {
                        select.value = '';
                    } else if (designables.some(m => m.id === wanted)) {
                        select.value = wanted;
                    } else {
                        select.value = '';
                    }
                };
                fillDesignSelect(document.getElementById('tts-design-model'));
                fillDesignSelect(document.getElementById('vh-quick-design-model'));
                const pinyinSet = new Set([
                    'indextts2-5', 'indextts2', 'moss15', 'moss15-8b',
                    'fish-s2-pro', 'voxcpm2'
                ]);
                const fillRouting = (id, wanted) => {
                    const select = document.getElementById(id);
                    if (!select) return;
                    select.innerHTML = '<option value="">跟随全局 TTS 模型</option>' +
                        models.map(m => '<option value="' + escapeHtml(m.id) + '">' +
                            (pinyinSet.has(m.id) ? '拼 ' : '') +
                            escapeHtml(labels[m.id] || m.id) + '</option>').join('');
                    select.value = (wanted && models.some(m => m.id === wanted)) ? wanted : '';
                };
                fillRouting('vh-quick-title-model', VH_TTS_TITLE_MODEL);
                fillRouting('vh-quick-dict-model', VH_TTS_DICT_MODEL);
                fillRouting('vh-quick-narrator-model', VH_TTS_NARRATOR_MODEL);
                fillRouting('tts-title-model', VH_TTS_TITLE_MODEL);
                fillRouting('tts-dict-model', VH_TTS_DICT_MODEL);
                fillRouting('tts-narrator-model', VH_TTS_NARRATOR_MODEL);
                VH_PENDING_DESIGN_MODEL = '';
                vhUpdateDesignModelVisibility();
                vhUpdateQuickDesignVisibility();
                vhUpdateTtsSummary();
                return models.length;
            } catch (e) {
                if (hint) hint.textContent = (uiLang === 'en'
                    ? 'Failed to load models: '
                    : '获取模型失败：') + (e.message || e);
                return 0;
            }
        };

        window.vhFetchTtsModels = async function () {
            const n = await vhLoadTtsModels(true);
            const hint = document.getElementById('tts-gateway-model-hint');
            if (n > 0) {
                showToast('模型列表已更新：' + n + ' 个', 'success');
            } else {
                showToast((hint && hint.textContent) || '未获取到模型', 'warning');
            }
        };

        window.vhQuickSetTtsModel = async function (value) {
            try {
                const cfg = await API.get('/api/config');
                cfg.tts = cfg.tts || {};
                cfg.tts.mode = 'gateway';
                cfg.tts.model = value;
                cfg.tts.gateway_url = cfg.tts.gateway_url || 'http://192.168.0.70:5576';
                const quickDesign = document.getElementById('vh-quick-design-model');
                if (quickDesign) {
                    cfg.tts.design_model = quickDesign.value || '';
                }
                const quickBatch = document.getElementById('vh-quick-persona-batch');
                if (quickBatch) {
                    cfg.tts.persona_batch_size = parseInt(quickBatch.value, 10) || 10;
                }
                await API.post('/api/config', cfg);
                const modeEl = document.getElementById('tts-mode');
                const modelEl = document.getElementById('tts-gateway-model');
                if (modeEl) modeEl.value = cfg.tts.mode;
                if (modelEl) modelEl.value = value;
                const settingsDesign = document.getElementById('tts-design-model');
                if (settingsDesign) settingsDesign.value = cfg.tts.design_model || '';
                VH_TTS_CURRENT_MODEL = value;
                VH_TTS_CURRENT_MODE = cfg.tts.mode;
                vhUpdateDesignModelVisibility();
                vhUpdateQuickDesignVisibility();
                vhUpdateTtsSummary();
                showToast('TTS 模型已切换：' + value, 'success');
                if (typeof loadChunks === 'function') loadChunks(false);
            } catch (e) {
                showToast('切换 TTS 模型失败：' + (e.message || e), 'error');
            }
        };

        window.vhOpenTtsSettings = function () {
            const el = document.getElementById('vhTtsSettingsDrawer');
            if (!el) return;
            bootstrap.Offcanvas.getOrCreateInstance(el).show();
            vhLoadTtsModels();
            vhLoadRoutingModelSettings();
            vhUpdateTtsSummary();
        };

        async function vhLoadRoutingModelSettings() {
            try {
                const cfg = await API.get('/api/config');
                const tts = (cfg && cfg.tts) || {};
                VH_TTS_TITLE_MODEL = tts.title_model || '';
                VH_TTS_DICT_MODEL = tts.dict_model || '';
                VH_TTS_NARRATOR_MODEL = tts.narrator_model || '';
            } catch (e) { /* keep current */ }
            const titleSel = document.getElementById('vh-quick-title-model');
            const dictSel = document.getElementById('vh-quick-dict-model');
            const narratorSel = document.getElementById('vh-quick-narrator-model');
            const mainTitleSel = document.getElementById('tts-title-model');
            const mainDictSel = document.getElementById('tts-dict-model');
            const mainNarratorSel = document.getElementById('tts-narrator-model');
            if (titleSel) titleSel.value = VH_TTS_TITLE_MODEL;
            if (dictSel) dictSel.value = VH_TTS_DICT_MODEL;
            if (narratorSel) narratorSel.value = VH_TTS_NARRATOR_MODEL;
            if (mainTitleSel) mainTitleSel.value = VH_TTS_TITLE_MODEL;
            if (mainDictSel) mainDictSel.value = VH_TTS_DICT_MODEL;
            if (mainNarratorSel) mainNarratorSel.value = VH_TTS_NARRATOR_MODEL;
        }

        window.vhQuickSetTitleModel = async function (value) {
            try {
                const cfg = await API.get('/api/config');
                cfg.tts = cfg.tts || {};
                cfg.tts.title_model = value || '';
                await API.post('/api/config', cfg);
                VH_TTS_TITLE_MODEL = value || '';
                ['vh-quick-title-model', 'tts-title-model'].forEach(id => {
                    const el = document.getElementById(id);
                    if (el) el.value = VH_TTS_TITLE_MODEL;
                });
                showToast('回名模型：' + (value || '跟随全局') +
                    '；未单独指定模型的回名段已重新判定', 'success', 6000);
                if (typeof loadChunks === 'function') loadChunks(false);
            } catch (e) {
                showToast('保存回名模型失败：' + (e.message || e), 'error');
            }
        };

        window.vhQuickSetDictModel = async function (value) {
            try {
                const cfg = await API.get('/api/config');
                cfg.tts = cfg.tts || {};
                cfg.tts.dict_model = value || '';
                await API.post('/api/config', cfg);
                VH_TTS_DICT_MODEL = value || '';
                ['vh-quick-dict-model', 'tts-dict-model'].forEach(id => {
                    const el = document.getElementById(id);
                    if (el) el.value = VH_TTS_DICT_MODEL;
                });
                const pinyin = new Set([
                    'indextts2-5', 'indextts2', 'moss15', 'moss15-8b',
                    'fish-s2-pro', 'voxcpm2'
                ]);
                const tip = value && !pinyin.has(value)
                    ? '；非拼音模型，空同音字/生僻字可能仍读不对'
                    : '';
                showToast('字典模型：' + (value || '跟随全局') + tip +
                    '；未单独指定模型的命中段已重新判定', value && !pinyin.has(value) ? 'warning' : 'success', 7000);
                if (typeof loadChunks === 'function') loadChunks(false);
            } catch (e) {
                showToast('保存字典模型失败：' + (e.message || e), 'error');
            }
        };

        window.vhQuickSetNarratorModel = async function (value) {
            try {
                const cfg = await API.get('/api/config');
                cfg.tts = cfg.tts || {};
                cfg.tts.narrator_model = value || '';
                await API.post('/api/config', cfg);
                VH_TTS_NARRATOR_MODEL = value || '';
                ['vh-quick-narrator-model', 'tts-narrator-model'].forEach(id => {
                    const el = document.getElementById(id);
                    if (el) el.value = VH_TTS_NARRATOR_MODEL;
                });
                showToast('旁白模型：' + (value || '跟随全局') +
                    '；旁白正文段已重新判定', 'success', 6000);
                if (typeof loadChunks === 'function') loadChunks(false);
            } catch (e) {
                showToast('保存旁白模型失败：' + (e.message || e), 'error');
            }
        };

        window.vhUpdateTtsSummary = function () {
            const labels = {
                'qwen3-tts': 'Qwen3-TTS',
                cosyvoice3: 'CosyVoice3',
                indextts2: 'IndexTTS2',
                moss: 'MOSS',
                moss15: 'MOSS15',
                'moss15-8b': 'MOSS15-8B',
                'moss-vg': 'moss-vg'
            };
            let lang = 'zh';
            try { lang = localStorage.getItem('voicehub_lang') || 'zh'; } catch (e) {}
            const model = VH_TTS_CURRENT_MODEL || '';
            const modelText = labels[model] || model || (lang === 'en' ? 'Not set' : '未设置');
            const designSel = document.getElementById('vh-quick-design-model');
            const design = designSel ? designSel.value : '';
            const designText = design
                ? (labels[design] || design)
                : (lang === 'en' ? 'Follow TTS model' : '跟随');
            const batchEl = document.getElementById('vh-quick-persona-batch');
            const batch = batchEl ? batchEl.value : '10';
            const concEl = document.getElementById('vh-quick-parallel-workers');
            const conc = concEl ? concEl.value : '';
            const text = lang === 'en'
                ? `Model ${modelText} · Design ${designText} · Batch ${batch} · Concurrency ${conc}`
                : `模型 ${modelText} · 设计 ${designText} · 每批 ${batch} · 并发 ${conc}`;
            document.querySelectorAll('.vh-tts-settings-btn').forEach(btn => {
                btn.setAttribute('title', text);
            });
        };

        window.vhQuickSetParallelWorkers = async function (value) {
            try {
                const n = Math.max(1, parseInt(value, 10) || 1);
                const cfg = await API.get('/api/config');
                cfg.tts = cfg.tts || {};
                cfg.tts.parallel_workers = n;
                await API.post('/api/config', cfg);
                const input = document.getElementById('vh-quick-parallel-workers');
                if (input) input.value = n;
                const settingsWorkers = document.getElementById('parallel-workers');
                if (settingsWorkers) settingsWorkers.value = n;
                vhUpdateTtsSummary();
                showToast('并发数：' + n, 'success');
            } catch (e) {
                showToast('保存并发数失败：' + (e.message || e), 'error');
            }
        };

        window.vhQuickSetDesignModel = async function (value) {
            try {
                const cfg = await API.get('/api/config');
                cfg.tts = cfg.tts || {};
                cfg.tts.design_model = value;
                await API.post('/api/config', cfg);
                const settingsDesign = document.getElementById('tts-design-model');
                if (settingsDesign) settingsDesign.value = value;
                vhUpdateTtsSummary();
                showToast('设计模型已切换：' + value, 'success');
            } catch (e) {
                showToast('切换设计模型失败：' + (e.message || e), 'error');
            }
        };

        window.vhQuickSetPersonaBatch = async function (value) {
            try {
                const batch = Math.max(1, Math.min(parseInt(value, 10) || 10, 50));
                const cfg = await API.get('/api/config');
                cfg.tts = cfg.tts || {};
                cfg.tts.persona_batch_size = batch;
                await API.post('/api/config', cfg);
                const settingsBatch = document.getElementById('tts-persona-batch-size');
                if (settingsBatch) settingsBatch.value = batch;
                vhUpdateTtsSummary();
                showToast('每批角色数：' + batch, 'success');
            } catch (e) {
                showToast('保存每批角色数失败：' + (e.message || e), 'error');
            }
        };

        async function loadConfig() {
            document.getElementById('chunk-size').value = 3000;
            document.getElementById('max-tokens').value = 4096;

            try {
                const config = await API.get('/api/config');
                document.getElementById('llm-url').value = config.llm.base_url;
                document.getElementById('llm-key').value = config.llm.api_key;
                document.getElementById('llm-model').value = config.llm.model_name;
                VH_LLM_PROFILES = Array.isArray(config.llm_profiles) && config.llm_profiles.length
                    ? config.llm_profiles.map((p, i) => ({
                        id: p.id || ('profile-' + (i + 1)),
                        name: p.name || p.model_name || ('配置 ' + (i + 1)),
                        base_url: p.base_url || '',
                        api_key: p.api_key || '',
                        model_name: p.model_name || ''
                    }))
                    : [{
                        id: 'default',
                        name: config.llm.model_name || '默认配置',
                        base_url: config.llm.base_url || '',
                        api_key: config.llm.api_key || '',
                        model_name: config.llm.model_name || ''
                    }];
                VH_LLM_ACTIVE = config.llm_active_id
                    && VH_LLM_PROFILES.some(p => p.id === config.llm_active_id)
                    ? config.llm_active_id : VH_LLM_PROFILES[0].id;
                vhLlmRenderProfiles();
                vhLlmSelectProfile(VH_LLM_ACTIVE, true);
                // 旧配置的 imagehub 模式迁移到网关 Qwen
                const legacyMode = config.tts.mode || 'external';
                const uiMode = legacyMode === 'imagehub' ? 'gateway' : legacyMode;
                const gatewayModel = legacyMode === 'imagehub'
                    ? 'qwen3-tts' : (config.tts.model || 'cosyvoice3');
                document.getElementById('tts-mode').value = uiMode;
                const quick = document.getElementById('vh-quick-tts-model');
                if (quick) {
                    quick.value = uiMode === 'gateway' ? gatewayModel : 'qwen3-tts';
                }
                document.getElementById('tts-url').value = config.tts.url || 'http://127.0.0.1:7860';
                const gwUrlEl = document.getElementById('tts-gateway-url');
                if (gwUrlEl) gwUrlEl.value = config.tts.gateway_url || 'http://192.168.0.70:5576';
                const gwModelEl = document.getElementById('tts-gateway-model');
                if (gwModelEl) gwModelEl.value = gatewayModel;
                VH_PENDING_DESIGN_MODEL = config.tts.design_model || '';
                VH_PENDING_TTS_MODEL = gatewayModel;
                VH_PENDING_TTS_MODE = uiMode;
                VH_TTS_CURRENT_MODEL = gatewayModel;
                VH_TTS_CURRENT_MODE = uiMode;
                VH_TTS_TITLE_MODEL = config.tts.title_model || '';
                VH_TTS_DICT_MODEL = config.tts.dict_model || '';
                VH_TTS_NARRATOR_MODEL = config.tts.narrator_model || '';
                const personaBatchEl = document.getElementById('tts-persona-batch-size');
                if (personaBatchEl) personaBatchEl.value = config.tts.persona_batch_size || 10;
                const quickBatchEl = document.getElementById('vh-quick-persona-batch');
                if (quickBatchEl) quickBatchEl.value = config.tts.persona_batch_size || 10;
                const quickWorkersEl = document.getElementById('vh-quick-parallel-workers');
                if (quickWorkersEl) quickWorkersEl.value = config.tts.parallel_workers || 5;
                vhLoadTtsModels();
                document.getElementById('tts-device').value = config.tts.device || 'auto';
                document.getElementById('tts-language').value = config.tts.language || 'English';
                document.getElementById('parallel-workers').value = config.tts.parallel_workers || 2;
                const timeoutEl = document.getElementById('tts-timeout-sec');
                if (timeoutEl) timeoutEl.value = config.tts.timeout_sec || 7200;
                if (config.tts.batch_seed != null) {
                    document.getElementById('batch-seed').value = config.tts.batch_seed;
                }
                document.getElementById('compile-codec').checked = !!config.tts.compile_codec;
                document.getElementById('batch-group-by-type').checked = !!config.tts.batch_group_by_type;
                document.getElementById('sub-batch-enabled').checked = config.tts.sub_batch_enabled !== false;
                if (config.tts.sub_batch_min_size != null) {
                    document.getElementById('sub-batch-min-size').value = config.tts.sub_batch_min_size;
                }
                if (config.tts.sub_batch_ratio != null) {
                    document.getElementById('sub-batch-ratio').value = config.tts.sub_batch_ratio;
                }
                if (config.tts.sub_batch_max_items != null) {
                    document.getElementById('sub-batch-max-items').value = config.tts.sub_batch_max_items;
                }
                if (config.tts.pause_between_speakers_ms != null) {
                    document.getElementById('pause-between-speakers').value = config.tts.pause_between_speakers_ms;
                }
                if (config.tts.pause_same_speaker_ms != null) {
                    document.getElementById('pause-same-speaker').value = config.tts.pause_same_speaker_ms;
                }
                toggleTTSMode();

                // Load custom prompts if they exist and are non-empty
                if (config.prompts) {
                    if (config.prompts.system_prompt) {
                        document.getElementById('system-prompt').value = config.prompts.system_prompt;
                    }
                    if (config.prompts.user_prompt) {
                        document.getElementById('user-prompt').value = config.prompts.user_prompt;
                    }
                    if (config.prompts.review_system_prompt) {
                        document.getElementById('review-system-prompt').value = config.prompts.review_system_prompt;
                    }
                    if (config.prompts.review_user_prompt) {
                        document.getElementById('review-user-prompt').value = config.prompts.review_user_prompt;
                    }
                    if (config.prompts.persona_system_prompt) {
                        document.getElementById('persona-system-prompt').value = config.prompts.persona_system_prompt;
                    }
                    if (config.prompts.persona_user_prompt) {
                        document.getElementById('persona-user-prompt').value = config.prompts.persona_user_prompt;
                    }
                    if (config.prompts.persona_advanced_prompt) {
                        document.getElementById('persona-advanced-prompt').value = config.prompts.persona_advanced_prompt;
                    }
                }

                // If review/persona prompts are still empty, fetch defaults
                if (!document.getElementById('review-system-prompt').value || !document.getElementById('review-user-prompt').value
                    || !document.getElementById('persona-system-prompt').value || !document.getElementById('persona-user-prompt').value) {
                    try {
                        const defaults = await API.get('/api/default_prompts');
                        if (!document.getElementById('review-system-prompt').value && defaults.review_system_prompt) {
                            document.getElementById('review-system-prompt').value = defaults.review_system_prompt;
                        }
                        if (!document.getElementById('review-user-prompt').value && defaults.review_user_prompt) {
                            document.getElementById('review-user-prompt').value = defaults.review_user_prompt;
                        }
                        if (!document.getElementById('persona-system-prompt').value && defaults.persona_system_prompt) {
                            document.getElementById('persona-system-prompt').value = defaults.persona_system_prompt;
                        }
                        if (!document.getElementById('persona-user-prompt').value && defaults.persona_user_prompt) {
                            document.getElementById('persona-user-prompt').value = defaults.persona_user_prompt;
                        }
                        if (!document.getElementById('persona-advanced-prompt').value && defaults.persona_advanced_prompt) {
                            document.getElementById('persona-advanced-prompt').value = defaults.persona_advanced_prompt;
                        }
                    } catch (e) {
                        console.warn("Could not fetch default prompts", e);
                    }
                }

                // Load generation settings
                if (config.generation) {
                    if (config.generation.chunk_size) {
                        document.getElementById('chunk-size').value = config.generation.chunk_size;
                    }
                    if (config.generation.max_tokens) {
                        document.getElementById('max-tokens').value = config.generation.max_tokens;
                    }
                    if (config.generation.temperature != null) {
                        document.getElementById('temperature').value = config.generation.temperature;
                    }
                    if (config.generation.top_p != null) {
                        document.getElementById('top-p').value = config.generation.top_p;
                    }
                    if (config.generation.top_k != null) {
                        document.getElementById('top-k').value = config.generation.top_k;
                    }
                    if (config.generation.min_p != null) {
                        document.getElementById('min-p').value = config.generation.min_p;
                    }
                    if (config.generation.presence_penalty != null) {
                        document.getElementById('presence-penalty').value = config.generation.presence_penalty;
                    }
                    if (config.generation.banned_tokens && config.generation.banned_tokens.length > 0) {
                        document.getElementById('banned-tokens').value = config.generation.banned_tokens.join(', ');
                    }
                    document.getElementById('merge-narrators').checked = !!config.generation.merge_narrators;
                }

                // Show previously loaded file
                if (config.current_file) {
                    document.getElementById('upload-status').innerHTML =
                        `<span class="text-success"><i class="fas fa-check me-1"></i>Loaded: ${config.current_file}</span>`;
                }
            } catch (e) {
                console.error("Failed to load config", e);
            }
        }

        // Reset prompts and sampling defaults, then save.
        window.resetPrompts = async () => {
            if (!await showConfirm('恢复默认会填入系统默认提示词和采样参数，点击右上角「保存」后生效。分段大小和最大 Token 不会被修改。继续？')) return;
            try {
                const defaults = await API.get('/api/default_prompts');
                document.getElementById('system-prompt').value = defaults.system_prompt;
                document.getElementById('user-prompt').value = defaults.user_prompt;
                if (defaults.review_system_prompt) {
                    document.getElementById('review-system-prompt').value = defaults.review_system_prompt;
                }
                if (defaults.review_user_prompt) {
                    document.getElementById('review-user-prompt').value = defaults.review_user_prompt;
                }
                if (defaults.persona_system_prompt) {
                    document.getElementById('persona-system-prompt').value = defaults.persona_system_prompt;
                }
                if (defaults.persona_user_prompt) {
                    document.getElementById('persona-user-prompt').value = defaults.persona_user_prompt;
                }
                if (defaults.persona_advanced_prompt) {
                    document.getElementById('persona-advanced-prompt').value = defaults.persona_advanced_prompt;
                }
                document.getElementById('temperature').value = 0.6;
                document.getElementById('top-p').value = 0.8;
                document.getElementById('top-k').value = 0;
                document.getElementById('min-p').value = 0;
                document.getElementById('presence-penalty').value = 0;
                document.getElementById('banned-tokens').value = '';
                document.getElementById('merge-narrators').checked = false;
                showToast('已填入系统默认，点击右上角「保存」生效', 'success', 6000);
            } catch (e) {
                console.error("Failed to fetch default prompts", e);
                showToast("恢复默认失败：" + e.message, 'error');
            }
        };

        // Toggle chevron on collapse
        document.getElementById('promptSettings')?.addEventListener('show.bs.collapse', () => {
            document.getElementById('prompt-chevron').classList.replace('fa-chevron-right', 'fa-chevron-down');
        });
        document.getElementById('promptSettings')?.addEventListener('hide.bs.collapse', () => {
            document.getElementById('prompt-chevron').classList.replace('fa-chevron-down', 'fa-chevron-right');
        });

        let VH_LLM_PROFILES = [];
        let VH_LLM_ACTIVE = '';

        function vhLlmCaptureActive() {
            const p = VH_LLM_PROFILES.find(x => x.id === VH_LLM_ACTIVE);
            if (!p) return;
            p.name = document.getElementById('llm-profile-name').value.trim();
            p.base_url = document.getElementById('llm-url').value;
            p.api_key = document.getElementById('llm-key').value;
            p.model_name = document.getElementById('llm-model').value;
        }

        function vhLlmRenderProfiles() {
            const sel = document.getElementById('llm-profile-select');
            if (!sel) return;
            sel.innerHTML = VH_LLM_PROFILES.map(p =>
                '<option value="' + escapeHtml(p.id) + '">' +
                escapeHtml(p.name || p.model_name || '未命名配置') + '</option>').join('');
            if (VH_LLM_ACTIVE) sel.value = VH_LLM_ACTIVE;
        }

        function vhLlmSyncProfileName() {
            const p = VH_LLM_PROFILES.find(x => x.id === VH_LLM_ACTIVE);
            if (!p) return;
            p.name = document.getElementById('llm-profile-name').value.trim();
            const sel = document.getElementById('llm-profile-select');
            if (!sel) return;
            Array.from(sel.options).forEach(opt => {
                if (opt.value === p.id) {
                    opt.textContent = p.name || p.model_name || '未命名配置';
                }
            });
        }

        function vhLlmSelectProfile(id, silent) {
            if (!silent) vhLlmCaptureActive();
            const p = VH_LLM_PROFILES.find(x => x.id === id);
            if (!p) return;
            VH_LLM_ACTIVE = id;
            document.getElementById('llm-profile-name').value = p.name || '';
            document.getElementById('llm-url').value = p.base_url || '';
            document.getElementById('llm-key').value = p.api_key || '';
            document.getElementById('llm-model').value = p.model_name || '';
            document.getElementById('llm-model-list').innerHTML = '';
            const sel = document.getElementById('llm-profile-select');
            if (sel) sel.value = id;
        }

        function vhLlmAddProfile() {
            vhLlmCaptureActive();
            const idx = VH_LLM_PROFILES.length + 1;
            const id = 'llm-' + Date.now().toString(36) + '-' + idx;
            VH_LLM_PROFILES.push({
                id,
                name: '配置 ' + idx,
                base_url: '',
                api_key: 'local',
                model_name: ''
            });
            vhLlmRenderProfiles();
            vhLlmSelectProfile(id, true);
            const nameEl = document.getElementById('llm-profile-name');
            if (nameEl) { nameEl.focus(); nameEl.select(); }
        }

        function llmProbePayload() {
            return {
                base_url: document.getElementById('llm-url').value.trim(),
                api_key: document.getElementById('llm-key').value,
                model_name: document.getElementById('llm-model').value.trim()
            };
        }

        async function fetchLLMModels() {
            const btn = document.getElementById('btn-llm-models');
            const out = document.getElementById('llm-test-result');
            btn.disabled = true;
            out.innerHTML = '<span class="text-info">正在获取模型列表...</span>';
            try {
                const data = await API.post('/api/llm/models', llmProbePayload());
                const list = document.getElementById('llm-model-list');
                list.innerHTML = (data.models || []).map(m =>
                    '<option value="' + escapeHtml(m) + '"></option>').join('');
                if (!document.getElementById('llm-model').value && data.models.length) {
                    document.getElementById('llm-model').value = data.models[0];
                }
                out.innerHTML = '<span class="text-success">共 ' +
                    data.models.length + ' 个可用模型，可点击模型名输入框选择。</span>';
            } catch (e) {
                out.innerHTML = '<span class="text-danger">获取失败：' +
                    escapeHtml(e.message) + '</span>';
            } finally {
                btn.disabled = false;
            }
        }

        async function testLLM() {
            const btn = document.getElementById('btn-llm-test');
            const out = document.getElementById('llm-test-result');
            btn.disabled = true;
            out.innerHTML = '<span class="text-info">正在测试连接...</span>';
            try {
                const data = await API.post('/api/llm/test', llmProbePayload());
                out.innerHTML = '<span class="text-success">连接成功 · ' +
                    data.latency_ms + ' ms · 模型 ' + escapeHtml(data.model) + '</span>';
            } catch (e) {
                out.innerHTML = '<span class="text-danger">连接失败：' +
                    escapeHtml(e.message) + '</span>';
            } finally {
                btn.disabled = false;
            }
        }

        document.getElementById('btn-llm-models').addEventListener('click', fetchLLMModels);
        document.getElementById('btn-llm-test').addEventListener('click', testLLM);

        document.getElementById('config-form').addEventListener('submit', async (e) => {
            e.preventDefault();

            let chunkSize = parseInt(document.getElementById('chunk-size').value);
            if (!Number.isFinite(chunkSize) || chunkSize < 0) chunkSize = 3000;

            // Validate parallel workers
            let parallelWorkers = parseInt(document.getElementById('parallel-workers').value) || 2;
            parallelWorkers = Math.max(1, parallelWorkers);
            const ttsMode = document.getElementById('tts-mode').value;
            document.getElementById('parallel-workers').value = parallelWorkers;

            vhLlmCaptureActive();
            const llmActive = VH_LLM_PROFILES.find(p => p.id === VH_LLM_ACTIVE) || VH_LLM_PROFILES[0];
            const config = {
                llm: llmActive ? {
                    base_url: llmActive.base_url,
                    api_key: llmActive.api_key,
                    model_name: llmActive.model_name
                } : {
                    base_url: document.getElementById('llm-url').value,
                    api_key: document.getElementById('llm-key').value,
                    model_name: document.getElementById('llm-model').value
                },
                llm_profiles: VH_LLM_PROFILES.map(p => ({
                    id: p.id,
                    name: p.name,
                    base_url: p.base_url,
                    api_key: p.api_key,
                    model_name: p.model_name
                })),
                llm_active_id: llmActive ? llmActive.id : '',
                tts: {
                    mode: document.getElementById('tts-mode').value,
                    url: document.getElementById('tts-url').value,
                    gateway_url: (document.getElementById('tts-gateway-url') || {}).value || 'http://192.168.0.70:5576',
                    model: (document.getElementById('tts-gateway-model') || {}).value || 'cosyvoice3',
                    design_model: (document.getElementById('tts-design-model') || {}).value || '',
                    title_model: (() => {
                        const el = document.getElementById('tts-title-model');
                        return (el && el.options.length > 1)
                            ? (el.value || '') : (VH_TTS_TITLE_MODEL || '');
                    })(),
                    dict_model: (() => {
                        const el = document.getElementById('tts-dict-model');
                        return (el && el.options.length > 1)
                            ? (el.value || '') : (VH_TTS_DICT_MODEL || '');
                    })(),
                    narrator_model: (() => {
                        const el = document.getElementById('tts-narrator-model');
                        return (el && el.options.length > 1)
                            ? (el.value || '') : (VH_TTS_NARRATOR_MODEL || '');
                    })(),
                    persona_batch_size: parseInt((document.getElementById('tts-persona-batch-size') || {}).value) || 10,
                    device: document.getElementById('tts-device').value,
                    language: document.getElementById('tts-language').value,
                    parallel_workers: parallelWorkers,
                    timeout_sec: parseInt((document.getElementById('tts-timeout-sec') || {}).value, 10) || 7200,
                    batch_seed: document.getElementById('batch-seed').value ? parseInt(document.getElementById('batch-seed').value) : null,
                    compile_codec: document.getElementById('compile-codec').checked,
                    batch_group_by_type: document.getElementById('batch-group-by-type').checked,
                    sub_batch_enabled: document.getElementById('sub-batch-enabled').checked,
                    sub_batch_min_size: parseInt(document.getElementById('sub-batch-min-size').value) || 4,
                    sub_batch_ratio: parseFloat(document.getElementById('sub-batch-ratio').value) || 5,
                    sub_batch_max_items: parseInt(document.getElementById('sub-batch-max-items').value) || 0,
                    pause_between_speakers_ms: parseInt(document.getElementById('pause-between-speakers').value) || 500,
                    pause_same_speaker_ms: parseInt(document.getElementById('pause-same-speaker').value) || 250
                },
                prompts: {
                    system_prompt: document.getElementById('system-prompt').value,
                    user_prompt: document.getElementById('user-prompt').value,
                    review_system_prompt: document.getElementById('review-system-prompt').value,
                    review_user_prompt: document.getElementById('review-user-prompt').value,
                    persona_system_prompt: document.getElementById('persona-system-prompt').value,
                    persona_user_prompt: document.getElementById('persona-user-prompt').value,
                    persona_advanced_prompt: document.getElementById('persona-advanced-prompt').value
                },
                generation: {
                    chunk_size: chunkSize,
                    max_tokens: parseInt(document.getElementById('max-tokens').value) || 4096,
                    context_entries: parseInt(document.getElementById('context-entries').value) || 0,
                    chapter_split_chars: parseInt(document.getElementById('chapter-split-chars').value) || 0,
                    temperature: parseFloat(document.getElementById('temperature').value),
                    top_p: parseFloat(document.getElementById('top-p').value),
                    top_k: parseInt(document.getElementById('top-k').value),
                    min_p: parseFloat(document.getElementById('min-p').value),
                    presence_penalty: parseFloat(document.getElementById('presence-penalty').value),
                    banned_tokens: document.getElementById('banned-tokens').value
                        ? document.getElementById('banned-tokens').value.split(',').map(t => t.trim()).filter(t => t)
                        : [],
                    merge_narrators: document.getElementById('merge-narrators').checked
                }
            };
            try {
                await API.post('/api/config', config);
                VH_TTS_CURRENT_MODEL = config.tts.mode === 'gateway' ? config.tts.model : '';
                VH_TTS_CURRENT_MODE = config.tts.mode;
                VH_TTS_TITLE_MODEL = (config.tts || {}).title_model || '';
                VH_TTS_DICT_MODEL = (config.tts || {}).dict_model || '';
                VH_TTS_NARRATOR_MODEL = (config.tts || {}).narrator_model || '';
                const quickBatch = document.getElementById('vh-quick-persona-batch');
                if (quickBatch) quickBatch.value = config.tts.persona_batch_size;
                const quickWorkers = document.getElementById('vh-quick-parallel-workers');
                if (quickWorkers) quickWorkers.value = config.tts.parallel_workers;
                const quickDesign = document.getElementById('vh-quick-design-model');
                if (quickDesign && config.tts.design_model) {
                    quickDesign.value = config.tts.design_model;
                }
                if (typeof vhUpdateQuickDesignVisibility === 'function') {
                    vhUpdateQuickDesignVisibility();
                }
                if (typeof vhUpdateTtsSummary === 'function') {
                    vhUpdateTtsSummary();
                }
                showToast('Configuration Saved!', 'success');
            } catch (e) {
                showToast('Error saving config: ' + e.message, 'error');
            }
        });

        async function vhOpenSourceEditor() {
            const modalEl = document.getElementById('sourceEditModal');
            const area = document.getElementById('source-edit-text');
            const info = document.getElementById('source-edit-info');
            const count = document.getElementById('source-edit-count');
            area.value = '';
            info.textContent = '加载中…';
            count.textContent = '';
            bootstrap.Modal.getOrCreateInstance(modalEl).show();
            try {
                const data = await API.get('/api/source_text');
                area.value = data.text || '';
                info.textContent = (data.name || '原文') + ' · ' + (data.chars || area.value.length) + ' 字';
                count.textContent = area.value.length + ' 字';
            } catch (e) {
                info.textContent = '读取失败：' + e.message;
                showToast('读取原文失败：' + e.message, 'error');
            }
            area.oninput = () => { count.textContent = area.value.length + ' 字'; };
        }

        async function vhSaveSourceEditor() {
            const area = document.getElementById('source-edit-text');
            if (!await showConfirm('保存会覆盖当前作品的源文件（自动保留 .bak 备份）。现有章节、脚本和音频不会自动更新，保存后请重新解析章节。继续？')) return;
            try {
                await API.put('/api/source_text', { text: area.value });
                showToast('原文已保存，请重新解析章节', 'success', 6000);
                const statusEl = document.getElementById('upload-status');
                if (statusEl) statusEl.innerHTML = '<span class="text-info">源文件已编辑，请重新解析章节</span>';
                bootstrap.Modal.getOrCreateInstance(document.getElementById('sourceEditModal')).hide();
            } catch (e) {
                showToast('保存原文失败：' + e.message, 'error');
            }
        }

        // --- Script Tab ---
        document.getElementById('file-upload').addEventListener('change', async () => {
            const fileInput = document.getElementById('file-upload');
            const statusEl = document.getElementById('upload-status');
            if (fileInput.files.length === 0) return;

            statusEl.innerHTML = '<span class="text-info"><i class="fas fa-spinner fa-spin me-1"></i>Loading file...</span>';
            try {
                const res = await API.upload(fileInput.files[0]);
                statusEl.innerHTML = `<span class="text-success"><i class="fas fa-check me-1"></i>Loaded: ${escapeHtml(res.filename)}</span>`;
                await parseChapters(false);
            } catch (e) {
                statusEl.innerHTML = `<span class="text-danger"><i class="fas fa-times me-1"></i>Failed to load file: ${escapeHtml(e.message)}</span>`;
            }
        });

        async function startScriptGeneration(regenerate) {
            const fileInput = document.getElementById('file-upload');
            const statusEl = document.getElementById('upload-status');

            // Check if a file has been loaded (status shows success) or if one was previously uploaded
            const hasLoadedFile = statusEl.innerHTML.includes('text-success');

            if (!hasLoadedFile && fileInput.files.length === 0) {
                statusEl.innerHTML = '<span class="text-danger"><i class="fas fa-exclamation-triangle me-1"></i>Please select a text file first using the file picker above.</span>';
                return;
            }

            const body = {};
            if (CHAPTER_META && CHAPTER_META.status === 'ok') {
                const selected = CHAPTERS.filter(c => c.selected).map(c => c.index);
                if (!selected.length) {
                    showToast('请至少选择一个章节', 'warning');
                    return;
                }
                body.chapters = selected;
                body.include_chapter_title =
                    document.getElementById('include-chapter-title').checked;
                body.resume = !regenerate;
                const sceneToggle = document.getElementById('vh-scene-mode');
                if (sceneToggle) body.scene_mode = !!sceneToggle.checked;
            }

            vhBeginTask('script');
            try {
                await API.post('/api/generate_script', body);
                pollLogs('script', 'script-logs');
            } catch (e) {
                vhEndTask('script');
                const detail = e.message || 'Unknown error';
                if (detail.includes('No input file')) {
                    statusEl.innerHTML = '<span class="text-danger"><i class="fas fa-exclamation-triangle me-1"></i>No file loaded. Please select a text file first.</span>';
                } else {
                    statusEl.innerHTML = `<span class="text-danger"><i class="fas fa-times me-1"></i>${escapeHtml(detail)}</span>`;
                }
            }
        }

        window.vhScriptModeChanged = function () {
            const modeEl = document.getElementById('vh-script-existing-mode');
            const btn = document.getElementById('btn-gen-script');
            if (!modeEl || !btn) return;
            const regen = modeEl.value === 'regenerate';
            btn.innerHTML = regen
                ? '<i class="fas fa-rotate me-1"></i>重新生成标注脚本'
                : '<i class="fas fa-magic me-1"></i>生成标注脚本';
            btn.title = regen
                ? '忽略已完成章节，按当前提示词重新生成全部选中章节'
                : '跳过已完成章节，只生成未完成章节';
            btn.classList.toggle('btn-warning', regen);
            btn.classList.toggle('btn-primary', !regen);
        };

        window.vhGenerateScriptFromMode = async function () {
            const modeEl = document.getElementById('vh-script-existing-mode');
            const regen = !!(modeEl && modeEl.value === 'regenerate');
            if (regen && !await showConfirm(
                    '将按当前提示词重新生成所有选中章节的脚本，覆盖已有脚本分段，继续？')) {
                return;
            }
            startScriptGeneration(regen);
        };

        document.getElementById('btn-review-script').addEventListener('click', async () => {
            vhBeginTask('review');
            try {
                await API.post('/api/review_script', {});
                pollLogs('review', 'script-logs');
            } catch (e) {
                vhEndTask('review');
                showToast("Failed to start review: " + e.message, 'error');
            }
        });

        document.getElementById('btn-review-script-contextual').addEventListener('click', async () => {
            vhBeginTask('review');
            try {
                const rawWindow = parseInt(document.getElementById('review-context-window').value, 10);
                const windowSize = Number.isFinite(rawWindow) ? Math.max(1, Math.min(rawWindow, 12)) : 4;
                const result = await API.post('/api/review_script_contextual', { window_size: windowSize });
                const estimateEl = document.getElementById('review-context-estimate');
                if (estimateEl) {
                    estimateEl.innerText = result.estimated_calls
                        ? `Estimated LLM calls: ~${result.estimated_calls} for ${result.total_entries} entries with batches of ${result.batch_size}.`
                        : 'Contextual review started.';
                }
                pollLogs('review', 'script-logs');
            } catch (e) {
                vhEndTask('review');
                showToast("Failed to start contextual review: " + e.message, 'error');
            }
        });

        // --- Persona Generation ---
        function toggleAdvancedPersonaOptions() {
            const advanced = document.getElementById('advanced-persona-toggle');
            const options = document.getElementById('advanced-persona-options');
            if (advanced && options) {
                options.style.display = advanced.checked ? 'flex' : 'none';
            }
        }

        async function generatePersonas(regenerateAll = false) {
            const statusSpan = document.getElementById('persona-status');
            const cancelButton = document.getElementById('btn-cancel-personas');
            const advancedToggle = document.getElementById('advanced-persona-toggle');
            const batchInput = document.getElementById('persona-batch-size');
            const advanced = !!(advancedToggle && advancedToggle.checked);
            const batchSize = Math.max(1, Math.min(parseInt(batchInput?.value || '40', 10) || 40, 200));
            let chapters = null;
            if (CHAPTER_META && CHAPTER_META.status === 'ok' && CHAPTERS.length) {
                chapters = CHAPTERS.filter(c => c.selected).map(c => c.index);
                if (!chapters.length) {
                    showToast('请至少选择一个章节', 'warning');
                    return;
                }
            }
            if (regenerateAll) {
                if (!await showConfirm('重新生成所有角色音色会覆盖现有音色配置和预览，继续？')) return;
            }
            // 确保 STEP 04 快捷区的设计模型/每批角色数已写入配置
            try {
                const qDesign = document.getElementById('vh-quick-design-model');
                const qBatch = document.getElementById('vh-quick-persona-batch');
                if ((qDesign && qDesign.value) || qBatch) {
                    const cfg = await API.get('/api/config');
                    cfg.tts = cfg.tts || {};
                    if (qDesign && qDesign.value) cfg.tts.design_model = qDesign.value;
                    if (qBatch) cfg.tts.persona_batch_size = Math.max(1, parseInt(qBatch.value, 10) || 10);
                    await API.post('/api/config', cfg);
                }
            } catch (e) {
                console.warn('保存角色生成批次设置失败', e);
            }
            try {
                if (statusSpan) statusSpan.innerHTML = `<i class="fas fa-spinner fa-spin me-1"></i>${advanced ? 'Starting advanced...' : (regenerateAll ? 'Regenerating all...' : 'Starting...')}`;
                if (cancelButton) {
                    cancelButton.style.display = '';
                }
                vhBeginTask('persona');
                const body = { advanced, batch_size: batchSize, chapters };
                if (regenerateAll) body.only_missing = false;
                await API.post('/api/generate_personas', body);
                pollPersonaStatus();
            } catch (e) {
                vhEndTask('persona');
                showToast('Failed to start persona generation: ' + e.message, 'error');
                if (statusSpan) statusSpan.innerText = '';
                if (cancelButton) {
                    cancelButton.style.display = 'none';
                }
            }
        }

        async function cancelPersonas() {
            try {
                await API.post('/api/cancel_persona', {});
                const statusSpan = document.getElementById('persona-status');
                if (statusSpan) {
                    statusSpan.innerText = 'Cancelling...';
                }
            } catch (e) {
                showToast('Failed to cancel persona generation: ' + e.message, 'error');
            }
        }

        async function pollPersonaStatus() {
            const logEl = document.getElementById('voices-logs');
            const statusSpan = document.getElementById('persona-status');
            const cancelButton = document.getElementById('btn-cancel-personas');
            const interval = setInterval(async () => {
                try {
                    const status = await API.get('/api/status/persona');
                    const advanced = !!(document.getElementById('advanced-persona-toggle')?.checked);
                    if (statusSpan) statusSpan.innerText = status.running ? (advanced ? 'Advanced running...' : 'Running...') : 'Finished';
                    if (cancelButton) {
                        cancelButton.style.display = status.running ? '' : 'none';
                    }
                    if (logEl) {
                        logEl.innerText = (status.logs || []).join('\n');
                        logEl.scrollTop = logEl.scrollHeight;
                    }

                    if (!status.running) {
                        clearInterval(interval);
                        if (typeof vhLoadNovels === 'function') vhLoadNovels();
                        // Refresh voices and caches
                        try { await loadVoices(); } catch (e) { /* ignore */ }
                        try { window._designedVoicesCache = await API.get('/api/voice_design/list'); } catch (e) { }
                        try { window._cloneVoicesCache = await API.get('/api/clone_voices/list'); } catch (e) { }
                        showToast('Persona generation finished', 'success');
                        if (statusSpan) statusSpan.innerText = '';
                        if (cancelButton) {
                            cancelButton.style.display = 'none';
                        }
                    }
                } catch (e) {
                    clearInterval(interval);
                    showToast('Persona status poll failed: ' + e.message, 'error');
                    if (statusSpan) statusSpan.innerText = '';
                    if (cancelButton) {
                        cancelButton.style.display = 'none';
                    }
                }
            }, 1500);
        }

        // --- Voices Tab ---
        const AVAILABLE_VOICES = ["Aiden", "Dylan", "Eric", "Ono_anna", "Ryan", "Serena", "Sohee", "Uncle_fu", "Vivian"];
        const VH_VOICE_DESCRIPTIONS = {
            Aiden: '阳光男声',
            Dylan: '北京话男声',
            Eric: '四川话男声',
            Ono_anna: '俏皮女声·日语',
            Ryan: '戏感男声',
            Serena: '温和女声',
            Sohee: '温柔女声·韩语',
            Uncle_fu: '年长醇厚男声',
            Vivian: '年轻明亮女声'
        };
        const VH_VOICE_DISPLAY = { Uncle_fu: 'Uncle_Fu', Ono_anna: 'Ono_Anna' };
        function vhVoiceOptionLabel(id) {
            const desc = VH_VOICE_DESCRIPTIONS[id];
            const name = VH_VOICE_DISPLAY[id] || id;
            return desc ? name + '（' + desc + '）' : name;
        }

        function createVoiceCard(voice, index) {
            const config = voice.config || {};
            const voiceType = config.type || 'clone';
            const gainDb = Number(config.gain_db || 0);

            return `
                <div class="card voice-card mb-3" data-voice="${escapeHtml(voice.name)}">
                    <div class="card-body">
                        <div class="voice-card-head">
                            <h5 class="card-title d-flex align-items-center gap-2 flex-wrap">
                                <span>${escapeHtml(voice.name)}</span>
                                ${config.alias_of ? `<span class="badge bg-info" title="Alias of ${escapeHtml(config.alias_of)}">${escapeHtml(config.alias_of)}</span>` : ''}
                                <span class="badge bg-secondary voice-gain-badge"
                                      title="音量平衡增益"
                                      style="${Math.abs(gainDb) < 0.05 ? 'display:none;' : ''}">${gainDb > 0 ? '+' : ''}${gainDb.toFixed(1)} dB</span>
                            </h5>
                            ${(config.description || config.character_style || config.ref_audio || config.adapter_id || (config.type && config.type !== 'custom') || voice.synthetic) ? `<button type="button" class="btn btn-sm btn-outline-secondary voice-card-edit" onclick="vhOpenVoiceEdit('${escapeHtml(voice.name)}')">编辑</button>` : ''}
                            ${config.ref_audio ? `<button type="button" class="btn btn-sm btn-outline-primary ms-1" onclick="vhLibraryAddFromVoice('${escapeHtml(voice.name)}')" title="把当前角色参考音加入资源库音色"><i class="fas fa-box-archive me-1"></i>入库</button>` : ''}
                        </div>
                        <div class="d-flex align-items-center gap-2 mt-1 mb-2">
                            <span class="small text-muted">音量</span>
                            <input type="range" class="form-range voice-gain-range"
                                   style="max-width:180px;--vh-range-fill:${Math.max(0, Math.min(100, (gainDb + 12) / 24 * 100)).toFixed(1)}%;"
                                   min="-12" max="12" step="0.5" value="${gainDb}"
                                   oninput="vhVoiceGainInput(this)">
                            <span class="small text-muted voice-gain-label">${gainDb > 0 ? '+' : ''}${gainDb} dB</span>
                            <span class="small text-warning voice-gain-unsaved" style="display:none;">未保存</span>
                            <button type="button" class="btn btn-sm btn-outline-secondary voice-gain-preview"
                                    onclick="vhPreviewVoiceGain('${escapeHtml(voice.name)}', this)"
                                    title="按当前音量试听该角色的一个短分段">试听</button>
                            <button type="button" class="btn btn-sm btn-outline-primary voice-gain-save"
                                    onclick="vhSaveVoiceGain('${escapeHtml(voice.name)}', this)"
                                    title="保存角色音量；合并音频时生效">保存</button>
                        </div>
                        <div class="row">
                            <div class="col-md-3">
                                <div class="form-text small text-muted">别名指向：</div>
                                <select class="form-select form-select-sm alias-select mt-1" data-prev-alias="${escapeHtml(config.alias_of || '')}" onchange="onAliasSelectChange(this)">
                                    <option value="">-- None --</option>
                                    ${(() => {
                                        const names = (window._voicesNames || []).filter(n => n !== voice.name);
                                        return names.map(n => `<option value="${escapeHtml(n)}" ${config.alias_of === n ? 'selected' : ''}>${escapeHtml(n)}</option>`).join('');
                                    })()}
                                    <option value="__new__" ${config.alias_of && !(window._voicesNames || []).includes(config.alias_of) ? 'selected' : ''}>＋ 新建别名目标…</option>
                                </select>
                            </div>
                            <div class="col-md-9">
                                <div class="mb-2 voice-type-row">
                                    <div class="form-check form-check-inline">
                                        <input class="form-check-input voice-type" type="radio" name="type_${index}" value="custom" ${voiceType === 'custom' ? 'checked' : ''} onchange="toggleVoiceType(this)">
                                        <label class="form-check-label">Custom Voice</label>
                                    </div>
                                    <div class="form-check form-check-inline">
                                        <input class="form-check-input voice-type" type="radio" name="type_${index}" value="builtin_lora" ${voiceType === 'builtin_lora' ? 'checked' : ''} onchange="toggleVoiceType(this)">
                                        <label class="form-check-label">Built-in Voice</label>
                                    </div>
                                    <div class="form-check form-check-inline">
                                        <input class="form-check-input voice-type" type="radio" name="type_${index}" value="clone" ${voiceType === 'clone' ? 'checked' : ''} onchange="toggleVoiceType(this)">
                                        <label class="form-check-label">Voice Clone</label>
                                    </div>
                                    <div class="form-check form-check-inline">
                                        <input class="form-check-input voice-type" type="radio" name="type_${index}" value="lora" ${voiceType === 'lora' ? 'checked' : ''} onchange="toggleVoiceType(this)">
                                        <label class="form-check-label">LoRA Voice</label>
                                    </div>
                                    <div class="form-check form-check-inline">
                                        <input class="form-check-input voice-type" type="radio" name="type_${index}" value="design" ${voiceType === 'design' ? 'checked' : ''} onchange="toggleVoiceType(this)">
                                        <label class="form-check-label">Voice Design</label>
                                    </div>
                                </div>

                                <!-- Custom Options -->
                                <div class="custom-opts" style="display: ${voiceType === 'custom' ? 'block' : 'none'}">
                                    <div class="row g-2">
                                        <div class="col-md-6">
                                            <select class="form-select voice-select">
                                                ${AVAILABLE_VOICES.map(v => `<option value="${v}" ${config.voice === v ? 'selected' : ''}>${escapeHtml(vhVoiceOptionLabel(v))}</option>`).join('')}
                                            </select>
                                        </div>
                                        <div class="col-md-6">
                                            <input type="text" class="form-control character-style" placeholder="Character style (e.g. refined aristocratic tone, heavy Scottish accent)" value="${escapeHtml(config.character_style || config.default_style || '')}">
                                        </div>
                                    </div>
                                </div>

                                <!-- Built-in LoRA Options -->
                                <div class="builtin-lora-opts" style="display: ${voiceType === 'builtin_lora' ? 'block' : 'none'}">
                                    <div class="row g-2">
                                        <div class="col-md-6">
                                            <select class="form-select builtin-lora-select">
                                                <option value="">-- Select built-in voice --</option>
                                                ${(() => {
                                                    const models = (window._loraModelsCache || []).filter(m => m.builtin);
                                                    const males = models.filter(m => m.gender === 'male');
                                                    const females = models.filter(m => m.gender === 'female');
                                                    let html = '';
                                                    if (males.length) {
                                                        html += '<optgroup label="Male">';
                                                        html += males.map(m => `<option value="${escapeHtml(m.id)}" ${config.adapter_id === m.id ? 'selected' : ''} ${m.downloaded === false ? 'disabled' : ''}>${escapeHtml(m.name)}${m.downloaded === false ? ' (not downloaded)' : ''} — ${escapeHtml(m.description || '')}</option>`).join('');
                                                        html += '</optgroup>';
                                                    }
                                                    if (females.length) {
                                                        html += '<optgroup label="Female">';
                                                        html += females.map(m => `<option value="${escapeHtml(m.id)}" ${config.adapter_id === m.id ? 'selected' : ''} ${m.downloaded === false ? 'disabled' : ''}>${escapeHtml(m.name)}${m.downloaded === false ? ' (not downloaded)' : ''} — ${escapeHtml(m.description || '')}</option>`).join('');
                                                        html += '</optgroup>';
                                                    }
                                                    return html;
                                                })()}
                                            </select>
                                        </div>
                                        <div class="col-md-6">
                                            <input type="text" class="form-control builtin-lora-style" placeholder="Character style (e.g. refined aristocratic tone, heavy Scottish accent)" value="${escapeHtml(voiceType === 'builtin_lora' ? (config.character_style || '') : '')}">
                                        </div>
                                    </div>
                                    <small class="text-muted mt-1 d-block">Grayed-out voices need to be downloaded first. Go to the <strong>Training</strong> tab to download them.</small>
                                </div>

                                <!-- Clone Options -->
                                <div class="clone-opts" style="display: ${voiceType === 'clone' ? 'block' : 'none'}">
                                    <div class="row g-2 mb-2 align-items-center">
                                        <div class="col">
                                            <select class="form-select designed-voice-select" onchange="onDesignedVoiceSelect(this)">
                                                <option value="">-- Select voice or enter path manually --</option>
                                                ${(window._cloneVoicesCache || []).length ? `<optgroup label="Uploaded Voices">
                                                    ${(window._cloneVoicesCache || []).map(v => `<option value="clone:${v.id}" ${config.ref_audio && config.ref_audio.includes(v.filename) ? 'selected' : ''}>${v.name}</option>`).join('')}
                                                </optgroup>` : ''}
                                                ${(window._designedVoicesCache || []).length ? `<optgroup label="Designed Voices">
                                                    ${(window._designedVoicesCache || []).map(v => `<option value="design:${v.id}" ${config.ref_audio && config.ref_audio.includes(v.filename) ? 'selected' : ''}>${v.name}</option>`).join('')}
                                                </optgroup>` : ''}
                                                <option value="__manual__" ${config.ref_audio && !(window._cloneVoicesCache || []).some(v => config.ref_audio.includes(v.filename)) && !(window._designedVoicesCache || []).some(v => config.ref_audio.includes(v.filename)) && config.ref_audio ? 'selected' : ''}>Custom path...</option>
                                            </select>
                                        </div>
                                        <div class="col-auto">
                                            <button class="btn btn-sm btn-outline-primary" onclick="uploadCloneVoice(this)" title="Upload audio file"><i class="fas fa-upload"></i> Upload</button>
                                            <button class="btn btn-sm btn-outline-secondary" onclick="vhLibraryPickForCard(this)" title="从资源库音色选择"><i class="fas fa-box-archive"></i> 音色库</button>
                                            <input type="file" class="clone-voice-file-input" accept=".wav,.mp3,.flac,.ogg" style="display:none" onchange="handleCloneVoiceUpload(this)">
                                        </div>
                                    </div>
                                    <input type="text" class="form-control ref-text mb-2" placeholder="Reference Text" value="${config.ref_text || ''}">
                                    <div class="input-group">
                                        <input type="text" class="form-control ref-audio" placeholder="Path to audio file" value="${config.ref_audio || ''}" ${config.ref_audio && ((window._cloneVoicesCache || []).some(v => config.ref_audio.includes(v.filename)) || (window._designedVoicesCache || []).some(v => config.ref_audio.includes(v.filename))) ? 'readonly' : ''}>
                                        <button class="btn btn-sm btn-outline-secondary clone-play-btn" onclick="playCloneVoice(this)" title="Play reference audio" style="display:${config.ref_audio ? 'inline-block' : 'none'}"><i class="fas fa-play"></i></button>
                                        <button class="btn btn-sm btn-outline-danger clone-delete-btn" onclick="deleteCloneVoice(this)" title="Delete uploaded voice" style="display:${config.ref_audio && (window._cloneVoicesCache || []).some(v => config.ref_audio.includes(v.filename)) ? 'inline-block' : 'none'}"><i class="fas fa-trash"></i></button>
                                    </div>
                                </div>

                                <!-- LoRA Options -->
                                <div class="lora-opts" style="display: ${voiceType === 'lora' ? 'block' : 'none'}">
                                    <div class="row g-2">
                                        <div class="col-md-6">
                                            <select class="form-select lora-adapter-select">
                                                <option value="">-- Select trained adapter --</option>
                                                ${(window._loraModelsCache || []).map(m => `<option value="${m.id}" ${config.adapter_id === m.id ? 'selected' : ''}>${m.name}</option>`).join('')}
                                            </select>
                                        </div>
                                        <div class="col-md-6">
                                            <input type="text" class="form-control lora-character-style" placeholder="Character style (e.g. refined aristocratic tone, heavy Scottish accent)" value="${voiceType === 'lora' ? (config.character_style || '') : ''}">
                                        </div>
                                    </div>
                                </div>

                                <!-- Voice Design Options -->
                                <div class="design-opts" style="display: ${voiceType === 'design' ? 'block' : 'none'}">
                                    <input type="text" class="form-control design-description mb-1" placeholder="Base voice description (e.g. Young strong soldier)" value="${config.description || ''}">
                                    <span class="text-muted small">Per-line instruct is appended to this description as delivery/emotion direction</span>
                                    <div class="mt-2">
                                        <button type="button" class="btn btn-sm btn-outline-primary" onclick="openVoiceDesignEditor(this)">
                                            <i class="fas fa-wand-magic-sparkles me-1"></i>Re-design Voice
                                        </button>
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            `;
        }

        window.toggleVoiceType = (radio) => {
            const card = radio.closest('.card-body');
            card.querySelector('.custom-opts').style.display = radio.value === 'custom' ? 'block' : 'none';
            card.querySelector('.builtin-lora-opts').style.display = radio.value === 'builtin_lora' ? 'block' : 'none';
            card.querySelector('.clone-opts').style.display = radio.value === 'clone' ? 'block' : 'none';
            card.querySelector('.lora-opts').style.display = radio.value === 'lora' ? 'block' : 'none';
            card.querySelector('.design-opts').style.display = radio.value === 'design' ? 'block' : 'none';
            debouncedSaveVoices();
        };

        let VH_VOICES = [];
        let vhVoicePage = 0;
        let vhVoicePageRestored = false;

        let vhVoiceDirty = false;

        async function loadVoices(options = {}) {
            const auto = !!options.auto;
            // 旁路缓存不阻塞角色列表：先拿 voices 渲染，缓存完成后按需补刷新。
            const cachesReady = auto ? Promise.resolve() : (async () => {
                try {
                    window._designedVoicesCache = await API.get('/api/voice_design/list');
                } catch (e) { /* ignore if designer not available */ }
                try {
                    window._cloneVoicesCache = await API.get('/api/clone_voices/list');
                } catch (e) { /* ignore if no uploads */ }
                try {
                    window._loraModelsCache = await API.get('/api/lora/models');
                } catch (e) { /* ignore if no adapters */ }
            })();

            if (!CHAPTERS.length && typeof loadChapters === 'function') {
                await loadChapters(true);
            }
            const selected = CHAPTERS.filter(c => c.selected).map(c => c.index);
            const allSelected = !CHAPTERS.length || selected.length === CHAPTERS.length;
            const namesPromise = auto
                ? Promise.resolve(window._voicesNames || [])
                : API.get('/api/voices?names_only=1').catch(() => []);
            const voicesUrl = (!allSelected && selected.length)
                ? '/api/voices?chapters=' + selected.join(',')
                : '/api/voices';
            const voices = await API.get(voicesUrl);
            VH_VOICES = voices;
            // 别名下拉需要全书角色名，不受章节筛选影响
            if (!auto || !window._voicesNames || !window._voicesNames.length) {
                window._voicesNames = await namesPromise;
                if (!window._voicesNames || !window._voicesNames.length) {
                    window._voicesNames = voices.map(v => v.name);
                }
            }
            const toolbar = document.getElementById('voice-toolbar');
            if (toolbar) toolbar.style.display = voices.length ? '' : 'none';
            if (voices.length === 0) {
                document.getElementById('voices-list').innerHTML =
                    '<div class="alert alert-info">当前章节范围没有识别到角色。</div>';
                return;
            }
            if (!vhVoicePageRestored) {
                // 整页刷新后恢复上次页码和状态筛选
                try {
                    const savedPage = parseInt(localStorage.getItem('voicehub_voice_page'), 10);
                    if (Number.isFinite(savedPage) && savedPage >= 0) vhVoicePage = savedPage;
                    const savedStatus = localStorage.getItem('voicehub_voice_status');
                    const statusEl = document.getElementById('voice-status-filter');
                    if (statusEl && savedStatus !== null) statusEl.value = savedStatus;
                } catch (e) { /* ignore */ }
                vhVoicePageRestored = true;
            } else if (options.resetPage) {
                vhVoicePage = 0;
            }
            vhRenderVoicesPage();

            // If any voice has no saved config, save defaults immediately
            if (!auto && voices.some(v => !v.config || Object.keys(v.config).length === 0)) {
                debouncedSaveVoices();
            }
            cachesReady.then(() => {
                if (!vhVoiceDirty && VH_VOICES.length) vhRenderVoicesPage();
            });
        }

        // STEP 04 自动刷新：音色生成运行期间轮询，结束后再刷一次
        let vhLastPersonaRunning = false;
        async function vhVoicesAutoRefresh() {
            if (typeof VH_STEP === 'undefined' || VH_STEP !== 4) return;
            const tab = document.getElementById('voices-tab');
            if (!tab || tab.style.display === 'none') return;
            if (vhVoiceDirty) return;
            if (window.vhVoiceGainDrafts && window.vhVoiceGainDrafts.size) return;
            const active = document.activeElement;
            if (active && active.closest && active.closest('#voices-list')
                && ['INPUT', 'TEXTAREA', 'SELECT'].includes(active.tagName)) {
                return;
            }
            try {
                const st = await API.get('/api/status/persona');
                const running = !!st.running;
                if (running || vhLastPersonaRunning) {
                    await loadVoices({auto: true, preservePage: true});
                    if (typeof vhUpdateStepHead === 'function') vhUpdateStepHead();
                }
                vhLastPersonaRunning = running;
            } catch (e) { /* ignore */ }
        }
        setInterval(vhVoicesAutoRefresh, 3000);

        function vhVoicePageSize() {
            const el = document.getElementById('voice-page-size');
            return Math.max(1, parseInt(el ? el.value : '20', 10) || 20);
        }

        function vhVoiceStatus(v) {
            const cfg = v.config || {};
            if (cfg.persona_preview_failed || cfg.persona_fallback) return 'error';
            if (v.persona_pending || !cfg || Object.keys(cfg).length === 0) return 'pending';
            return 'ready';
        }

        function vhVoiceFiltered() {
            const q = (document.getElementById('voice-search')?.value || '').trim().toLowerCase();
            const status = document.getElementById('voice-status-filter')?.value || '';
            return VH_VOICES.filter(v => {
                if (q && !(v.name || '').toLowerCase().includes(q)) return false;
                const st = vhVoiceStatus(v);
                if (status === 'issues') return st === 'pending' || st === 'error';
                if (status && st !== status) return false;
                return true;
            });
        }

        function vhRenderVoicesPage() {
            const container = document.getElementById('voices-list');
            if (!container) return;
            const filtered = vhVoiceFiltered();
            const size = vhVoicePageSize();
            const pages = Math.max(1, Math.ceil(filtered.length / size));
            if (vhVoicePage >= pages) vhVoicePage = pages - 1;
            if (vhVoicePage < 0) vhVoicePage = 0;
            const start = vhVoicePage * size;
            const slice = filtered.slice(start, start + size);
            container.innerHTML = slice.length
                ? slice.map((v, i) => createVoiceCard(v, start + i)).join('')
                : '<div class="alert alert-info">没有匹配的角色。</div>';
            if (typeof window.vhApplyVoiceGainDrafts === 'function') {
                window.vhApplyVoiceGainDrafts();
            }
            const info = document.getElementById('voice-page-info');
            if (info) {
                let pending = 0, errors = 0;
                VH_VOICES.forEach(v => {
                    const st = vhVoiceStatus(v);
                    if (st === 'pending') pending += 1;
                    else if (st === 'error') errors += 1;
                });
                info.textContent = `共 ${filtered.length} 个角色 · 未生成 ${pending} · 出错 ${errors}` +
                    ` · 第 ${vhVoicePage + 1}/${pages} 页`;
            }
            try {
                localStorage.setItem('voicehub_voice_page', String(vhVoicePage));
                const statusEl = document.getElementById('voice-status-filter');
                if (statusEl) localStorage.setItem('voicehub_voice_status', statusEl.value || '');
            } catch (e) { /* ignore */ }
            const prev = document.getElementById('voice-prev');
            const next = document.getElementById('voice-next');
            if (prev) prev.disabled = vhVoicePage <= 0;
            if (next) next.disabled = vhVoicePage >= pages - 1;
        }

        function vhVoicePagePrev() {
            if (vhVoicePage > 0) {
                vhVoicePage -= 1;
                vhRenderVoicesPage();
            }
        }

        function vhVoicePageNext() {
            const size = vhVoicePageSize();
            const pages = Math.max(1, Math.ceil(vhVoiceFiltered().length / size));
            if (vhVoicePage < pages - 1) {
                vhVoicePage += 1;
                vhRenderVoicesPage();
            }
        }

        function collectVoiceConfig() {
            const cards = document.querySelectorAll('.voice-card');
            const config = {};

            cards.forEach(card => {
                const name = card.dataset.voice;
                const alias = card.querySelector('.alias-select') ? card.querySelector('.alias-select').value : '';
                if (alias === '__new__') return;
                const typeInput = card.querySelector('.voice-type:checked');
                const type = typeInput ? typeInput.value : 'clone';
                const existing = ((VH_VOICES.find(v => v.name === name) || {}).config) || {};
                const cfg = Object.assign({}, existing, {type, seed: "-1"});

                if (type === 'custom') {
                    cfg.voice = card.querySelector('.voice-select').value;
                    cfg.character_style = card.querySelector('.character-style').value;
                } else if (type === 'clone') {
                    cfg.ref_text = card.querySelector('.ref-text').value;
                    cfg.ref_audio = card.querySelector('.ref-audio').value;
                } else if (type === 'builtin_lora') {
                    const adapterId = card.querySelector('.builtin-lora-select').value;
                    const adapterEntry = (window._loraModelsCache || []).find(m => m.id === adapterId);
                    cfg.adapter_id = adapterId;
                    cfg.adapter_path = adapterEntry?.adapter_path || '';
                    cfg.character_style = card.querySelector('.builtin-lora-style').value;
                } else if (type === 'lora') {
                    const adapterId = card.querySelector('.lora-adapter-select').value;
                    const adapterEntry = (window._loraModelsCache || []).find(m => m.id === adapterId);
                    cfg.adapter_id = adapterId;
                    cfg.adapter_path = adapterEntry?.adapter_path || (adapterId ? `lora_models/${adapterId}` : '');
                    cfg.character_style = card.querySelector('.lora-character-style').value;
                } else if (type === 'design') {
                    cfg.description = card.querySelector('.design-description').value;
                }
                if (alias) cfg.alias_of = alias;
                else delete cfg.alias_of;
                config[name] = cfg;
            });
            return config;
        }

        let VH_EDIT_VOICE_CFG = {};
        let VH_EDIT_PREVIEW_PATH = '';
        let VH_EDIT_PREVIEW_PATHS = [];
        let VH_EDIT_PREVIEW_TEXT = '';
        let VH_EDIT_PREVIEW_SAVED = false;
        let VH_EDIT_SPEAK_PATHS = [];
        let VH_EDIT_MODEL_ORDER = [];

        function vhVoiceEditTypeChange(initialModels) {
            const type = document.getElementById('ve-type').value;
            document.getElementById('ve-voice-group').style.display = type === 'custom' ? '' : 'none';
            document.getElementById('ve-clone-group').style.display = type === 'clone' ? 'flex' : 'none';
            document.getElementById('ve-design-group').style.display = type === 'design' ? '' : 'none';
            document.getElementById('ve-lora-group').style.display = (type === 'lora' || type === 'builtin_lora') ? '' : 'none';
            const note = document.getElementById('ve-note');
            if (note) {
                note.textContent = type === 'clone'
                    ? '声音克隆只复刻参考音频的音色，当前 ImageHub clone 接口不支持逐句表演指令或角色风格。'
                    : (type === 'design'
                        ? '音色设计会把角色描述与逐句表演指令合并后送入 TTS。'
                        : (type === 'custom'
                            ? '预置音色只支持 Qwen 模型；优先使用逐句表演指令，缺失时使用这里的角色风格。'
                            : ((type === 'lora' || type === 'builtin_lora')
                                ? 'LoRA 音色支持 VoxCPM2 原生 adapter 和 Qwen3-TTS PEFT adapter；adapter 由网关提供。'
                                : '')));
            }
            let current;
            if (Array.isArray(initialModels)) {
                current = initialModels;
            } else if (typeof initialModels === 'string') {
                // 显式传空字符串表示“跟随全局”，不能回退去读上一个角色的勾选状态
                current = initialModels ? [initialModels] : [''];
            } else {
                current = vhVoiceModelSelected();
                if (!current.length && vhVoiceModelInputs().some(el => el.checked && !el.value)) {
                    current = [''];
                }
            }
            vhUpdateVoiceModelHint(type);
            vhUpdateLoraQwenFields();
            vhPopulateVoiceModelList(current, type).then(() => {
                vhUpdateLoraQwenFields();
                if (type === 'lora' || type === 'builtin_lora') {
                    vhLoadLoraAdapters();
                }
            });
        }

        function vhDiscardPreviewPaths(paths, keepPath) {
            (paths || []).forEach(p => {
                if (!p || p === keepPath) return;
                API.post('/api/voice_design_preview/discard', {audio_path: p}).catch(() => {});
            });
        }

        function vhDiscardSpeakPreviews() {
            const paths = VH_EDIT_SPEAK_PATHS.slice();
            VH_EDIT_SPEAK_PATHS = [];
            vhDiscardPreviewPaths(paths, '');
        }

        function vhPreviewModelLabel(mid) {
            if (!mid) return '默认模型';
            try {
                const lbl = (typeof vhChunkModelLabel === 'function')
                    ? vhChunkModelLabel(mid) : mid;
                return (lbl && lbl !== mid) ? (lbl + '（' + mid + '）') : mid;
            } catch (e) {
                return mid;
            }
        }

        function vhRenderModelPreviews(containerId, items, opts) {
            const box = document.getElementById(containerId);
            const options = opts || {};
            if (!box) return [];
            const list = items || [];
            box.classList.remove('d-none');
            if (!list.length) {
                box.innerHTML = '<div class="small text-danger">' +
                    escapeHtml(options.emptyText || '试听生成失败') + '</div>';
                showToast(options.emptyText || '试听生成失败', 'error', 6000);
                return [];
            }
            list.forEach(it => {
                if (it && it.ok === false) {
                    showToast('模型 ' + vhPreviewModelLabel(it.model || '') +
                        ' 试听失败：' + (it.error || '未知错误'), 'error', 6000);
                }
            });
            // 重绘前先停掉旧试听，避免旧音频在后台继续播放
            box.querySelectorAll('audio').forEach(a => {
                try { a.pause(); } catch (e) { /* ignore */ }
            });
            box.innerHTML = list.map(it => {
                const mid = (it && it.model) || '';
                const label = vhPreviewModelLabel(mid);
                if (!it || !it.ok) {
                    return '<div class="mb-1 small text-danger">' +
                        escapeHtml(label) + '：' +
                        escapeHtml((it && it.error) || '失败') + '</div>';
                }
                return '<div class="mb-2 vh-preview-item" data-model="' +
                    escapeHtml(mid) + '" data-audio-path="' +
                    escapeHtml(it.audio_path || '') + '">' +
                    '<label class="form-check d-flex align-items-center gap-2 mb-1">' +
                    '<input type="checkbox" class="form-check-input vh-preview-model-check" value="' +
                    escapeHtml(mid) + '" checked>' +
                    '<span class="small fw-semibold">' + escapeHtml(label) + '</span></label>' +
                    '<audio controls class="w-100" src="' +
                    escapeHtml(it.audio_url || '') + '?t=' + Date.now() +
                    '"></audio></div>';
            }).join('');
            if (options.autoplayFirst) {
                const firstAudio = box.querySelector('audio');
                if (firstAudio) firstAudio.play().catch(() => {});
            }
            return list.map(it => (it && it.ok && it.audio_path) || '')
                .filter(Boolean);
        }

        function vhPreviewCheckedModels(containerId) {
            const box = document.getElementById(containerId);
            if (!box) return null;
            const checks = Array.from(
                box.querySelectorAll('input.vh-preview-model-check'));
            if (!checks.length) return null;
            return checks.filter(c => c.checked).map(c => c.value);
        }

        function vhOpenVoiceEdit(name) {
            const entry = VH_VOICES.find(v => v.name === name);
            if (!entry) {
                showToast('找不到角色配置', 'warning');
                return;
            }
            const cfg = entry.config || {};
            VH_EDIT_VOICE_CFG = Object.assign({}, cfg);
            const previewKeep = VH_EDIT_PREVIEW_SAVED ? VH_EDIT_PREVIEW_PATH : '';
            const oldPreviewPaths = VH_EDIT_PREVIEW_PATHS.slice();
            if (VH_EDIT_PREVIEW_PATH && !oldPreviewPaths.includes(VH_EDIT_PREVIEW_PATH)) {
                oldPreviewPaths.push(VH_EDIT_PREVIEW_PATH);
            }
            vhDiscardPreviewPaths(oldPreviewPaths, previewKeep);
            VH_EDIT_PREVIEW_PATH = '';
            VH_EDIT_PREVIEW_PATHS = [];
            VH_EDIT_PREVIEW_TEXT = '';
            VH_EDIT_PREVIEW_SAVED = false;
            const previewBox = document.getElementById('ve-preview-box');
            if (previewBox) previewBox.style.display = 'none';
            const designPreviewBox = document.getElementById('ve-design-preview-results');
            if (designPreviewBox) designPreviewBox.innerHTML = '';
            vhDiscardSpeakPreviews();
            const speakResultsEl = document.getElementById('ve-clone-speak-results');
            if (speakResultsEl) {
                speakResultsEl.innerHTML = '';
                speakResultsEl.classList.add('d-none');
            }
            const speakButtonEl = document.getElementById('ve-clone-speak-btn');
            if (speakButtonEl) {
                speakButtonEl.innerHTML = '<i class="fas fa-play me-1"></i>朗读';
            }
            const cloneSampleEl = document.getElementById('ve-clone-sample');
            if (cloneSampleEl) cloneSampleEl.value = cfg.ref_text || '';
            document.getElementById('ve-title').textContent = '编辑角色音色 · ' + name;
            document.getElementById('ve-name').value = name;
            document.getElementById('ve-type').value = cfg.type || 'clone';
            document.getElementById('ve-style').value = cfg.character_style || cfg.default_style || '';
            document.getElementById('ve-ref-audio').value = cfg.ref_audio || '';
            document.getElementById('ve-ref-text').value = cfg.ref_text || '';
            document.getElementById('ve-description').value = cfg.description || '';
            const designSample = document.getElementById('ve-design-sample');
            if (designSample) {
                designSample.value = cfg.design_sample_text ||
                    ((cfg.type === 'design') ? (cfg.ref_text || '') : '');
            }
            document.getElementById('ve-adapter').value = cfg.adapter_id || '';
            const duoWith = document.getElementById('ve-duo-with');
            if (duoWith) duoWith.value = Array.isArray(cfg.duo_with) ? cfg.duo_with.join(',') : '';
            const duoDelay = document.getElementById('ve-duo-delay');
            if (duoDelay) duoDelay.value = cfg.duo_delay_ms != null ? cfg.duo_delay_ms : 100;
            const duoGain = document.getElementById('ve-duo-gain');
            if (duoGain) duoGain.value = cfg.duo_gain_db != null ? cfg.duo_gain_db : -1.5;
            const voiceSel = document.getElementById('ve-voice');
            voiceSel.innerHTML = AVAILABLE_VOICES.map(v =>
                '<option value="' + v + '"' + (cfg.voice === v ? ' selected' : '') + '>' +
                escapeHtml(vhVoiceOptionLabel(v)) + '</option>').join('');
            const aliasSel = document.getElementById('ve-alias');
            const names = (window._voicesNames || []).filter(n => n !== name);
            aliasSel.innerHTML = '<option value="">-- 无 --</option>' +
                names.map(n => '<option value="' + escapeHtml(n) + '"' +
                    (cfg.alias_of === n ? ' selected' : '') + '>' + escapeHtml(n) + '</option>').join('');
            if (cfg.alias_of && !names.includes(cfg.alias_of)) {
                aliasSel.insertAdjacentHTML('beforeend',
                    '<option value="' + escapeHtml(cfg.alias_of) + '" selected>' + escapeHtml(cfg.alias_of) + '</option>');
            }
            vhCancelAddAlias();
            const regenBtn = document.getElementById('ve-regenerate');
            if (regenBtn) regenBtn.style.display = entry.synthetic ? 'none' : '';
            const modelDelay = document.getElementById('ve-model-delay');
            if (modelDelay) modelDelay.value = cfg.model_delay_ms != null ? cfg.model_delay_ms : 100;
            const modelGain = document.getElementById('ve-model-gain');
            if (modelGain) modelGain.value = cfg.model_gain_db != null ? cfg.model_gain_db : -1.5;
            const initialModels = (Array.isArray(cfg.models) && cfg.models.length)
                ? cfg.models : (cfg.model || cfg.tts_model || '');
            vhVoiceEditTypeChange(initialModels);
            bootstrap.Offcanvas.getOrCreateInstance(document.getElementById('voiceEditModal')).show();
        }

        window.vhAuditionVoiceRef = function () {
            const refEl = document.getElementById('ve-ref-audio');
            const audio = document.getElementById('ve-audition-audio');
            if (!audio) return;
            if (!audio.paused) {
                audio.pause();
                return;
            }
            const ref = (refEl ? refEl.value : '').trim();
            if (!ref) {
                showToast('没有可试听的参考音频', 'warning');
                return;
            }
            const url = (typeof vhRefAudioUrl === 'function')
                ? vhRefAudioUrl(ref)
                : '/' + ref.replace(/^\/+/, '');
            audio.src = url + (url.includes('?') ? '&' : '?') + 't=' + Date.now();
            audio.play().catch(e => {
                if (vhIsPlayInterrupt(e)) return;
                showToast('试听失败：' + (e.message || String(e)), 'error');
            });
        };

        window.vhUploadVoiceRef = function () {
            const input = document.getElementById('ve-ref-file');
            if (!input) return;
            input.value = '';
            input.click();
        };

        window.vhHandleVoiceRefUpload = async function (input) {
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
                    showToast(data.detail || '上传失败', 'error');
                    return;
                }
                const refEl = document.getElementById('ve-ref-audio');
                const textEl = document.getElementById('ve-ref-text');
                if (refEl) refEl.value = 'clone_voices/' + data.filename;
                if (textEl) {
                    textEl.value = '';
                    textEl.focus();
                }
                try {
                    window._cloneVoicesCache = await API.get('/api/clone_voices/list');
                } catch (e) { /* ignore */ }
                showToast('已上传参考音频，请填写对应参考文本后保存', 'success', 6000);
            } catch (e) {
                showToast('上传失败：' + (e.message || String(e)), 'error');
            } finally {
                input.value = '';
            }
        };

        async function vhSaveVoiceEdit() {
            const name = document.getElementById('ve-name').value;
            const type = document.getElementById('ve-type').value;
            const cfg = Object.assign({}, VH_EDIT_VOICE_CFG, {
                type,
                character_style: document.getElementById('ve-style').value.trim(),
                seed: String(VH_EDIT_VOICE_CFG.seed ?? '-1')
            });
            let selectedModels = vhVoiceModelSelected();
            const followGlobal = vhVoiceModelInputs()
                .some(el => el.checked && !el.value);
            if (!selectedModels.length && !followGlobal) {
                showToast('请至少选择一个 TTS 模型', 'warning');
                return;
            }
            // 按试听结果里的勾选过滤要保存的模型（未勾选的不保存到角色）
            const previewContainerId = type === 'clone'
                ? 've-clone-speak-results' : 've-design-preview-results';
            const previewChecked = vhPreviewCheckedModels(previewContainerId);
            if (previewChecked !== null && selectedModels.length) {
                const keepModels = new Set(previewChecked);
                selectedModels = selectedModels.filter(m => keepModels.has(m));
                if (!selectedModels.length) {
                    showToast('请至少勾选一个要保存的模型', 'warning');
                    return;
                }
            }
            cfg.model = followGlobal ? '' : selectedModels[0];
            cfg.models = (!followGlobal && selectedModels.length > 1)
                ? selectedModels.slice() : [];
            if (cfg.models.length > 1) {
                const delayEl = document.getElementById('ve-model-delay');
                const gainEl = document.getElementById('ve-model-gain');
                cfg.model_delay_ms = parseInt(delayEl ? delayEl.value : '100', 10);
                if (!Number.isFinite(cfg.model_delay_ms)) cfg.model_delay_ms = 100;
                cfg.model_delay_ms = Math.max(0, Math.min(cfg.model_delay_ms, 500));
                cfg.model_gain_db = parseFloat(gainEl ? gainEl.value : '-1.5');
                if (!Number.isFinite(cfg.model_gain_db)) cfg.model_gain_db = -1.5;
                cfg.model_gain_db = Math.max(-12, Math.min(cfg.model_gain_db, 6));
            } else {
                cfg.model_delay_ms = null;
                cfg.model_gain_db = null;
            }
            const cap = vhVoiceModelCapability(type);
            const models = (window._allTtsModels && window._allTtsModels.length)
                ? window._allTtsModels
                : ((window._chunkModels && window._chunkModels.length)
                    ? window._chunkModels : VH_MODEL_FALLBACK);
            if (cap === 'preset' && !cfg.model && !followGlobal) {
                showToast('预置音色需要选择 Qwen 模型', 'warning');
                return;
            }
            for (const mid of selectedModels) {
                const picked = models.find(m => (m.id || m) === mid);
                if (picked && !vhModelSupportsCapability(picked, cap)) {
                    showToast('当前类型不支持模型 ' + mid + '，请重新选择', 'warning');
                    return;
                }
            }
            if (type === 'custom') cfg.voice = document.getElementById('ve-voice').value;
            if (type === 'clone') {
                cfg.ref_audio = document.getElementById('ve-ref-audio').value.trim();
                cfg.ref_text = document.getElementById('ve-ref-text').value.trim();
            }
            const descriptionEl = document.getElementById('ve-description');
            if (descriptionEl) cfg.description = descriptionEl.value.trim();
            const designSampleEl = document.getElementById('ve-design-sample');
            cfg.design_sample_text = designSampleEl ? designSampleEl.value.trim() : '';
            if (type === 'design' && VH_EDIT_PREVIEW_PATH) {
                let chosenPreview = '';
                const previewBoxEl = document.getElementById('ve-design-preview-results');
                const previewRows = previewBoxEl
                    ? Array.from(previewBoxEl.querySelectorAll('.vh-preview-item'))
                    : [];
                for (const mid of selectedModels) {
                    const row = previewRows.find(r =>
                        (r.dataset.model || '') === mid &&
                        (r.dataset.audioPath || ''));
                    if (row) {
                        chosenPreview = row.dataset.audioPath;
                        break;
                    }
                }
                if (!chosenPreview) chosenPreview = VH_EDIT_PREVIEW_PATH;
                VH_EDIT_PREVIEW_PATH = chosenPreview;
                cfg.type = 'clone';
                cfg.ref_audio = chosenPreview;
                cfg.ref_text = (document.getElementById('ve-ref-text').value.trim() ||
                    VH_EDIT_PREVIEW_TEXT);
                for (const mid of selectedModels) {
                    const picked = models.find(m => (m.id || m) === mid);
                    if (picked && !vhModelSupportsCapability(picked, 'clone')) {
                        showToast('模型 ' + mid + ' 不支持克隆，不能保存试听', 'warning');
                        return;
                    }
                }
            }
            if (type === 'lora' || type === 'builtin_lora') {
                const adapterEl = document.getElementById('ve-adapter');
                const adapterId = adapterEl ? adapterEl.value.trim() : '';
                if (!adapterId) {
                    showToast('请选择或填写 LoRA adapter', 'warning');
                    return;
                }
                cfg.adapter_id = adapterId;
            }
            const duoEl = document.getElementById('ve-duo-with');
            if (duoEl) {
                const members = duoEl.value.split(/[,，、\s]+/).map(s => s.trim()).filter(Boolean);
                if (members.length >= 2) {
                    cfg.duo_with = members;
                    cfg.duo_delay_ms = parseInt(document.getElementById('ve-duo-delay').value, 10) || 0;
                    cfg.duo_gain_db = parseFloat(document.getElementById('ve-duo-gain').value);
                    if (!Number.isFinite(cfg.duo_gain_db)) cfg.duo_gain_db = -1.5;
                } else {
                    cfg.duo_with = [];
                    delete cfg.duo_delay_ms;
                    delete cfg.duo_gain_db;
                }
            }
            let alias = document.getElementById('ve-alias').value;
            const payload = {};
            const aliasTargetCfg = Object.assign({}, cfg);
            delete aliasTargetCfg.alias_of;
            if (alias === '__new__') {
                const newName = (window.prompt('输入新的别名目标名称') || '').trim();
                if (!newName) return;
                if (newName === name) {
                    showToast('别名目标不能是角色自己', 'warning');
                    return;
                }
                if (!(window._voicesNames || []).includes(newName)) {
                    payload[newName] = aliasTargetCfg;
                }
                alias = newName;
            }
            if (alias) cfg.alias_of = alias;
            else delete cfg.alias_of;
            payload[name] = cfg;
            // 「＋」新建的名字尚未落库：保存时同时创建目标角色配置，避免悬空别名
            if (alias && alias !== '__new__' &&
                !(window._voicesNames || []).includes(alias) && !payload[alias]) {
                payload[alias] = Object.assign({}, aliasTargetCfg);
            }
            try {
                await API.post('/api/save_voice_config', payload);
                VH_EDIT_PREVIEW_SAVED = (cfg.type === 'clone' &&
                    String(cfg.ref_audio || '') === VH_EDIT_PREVIEW_PATH);
                bootstrap.Offcanvas.getOrCreateInstance(document.getElementById('voiceEditModal')).hide();
                await loadVoices();
                if (typeof vhLoadNovels === 'function') vhLoadNovels();
                showToast('已保存角色音色：' + name, 'success');
            } catch (e) {
                showToast('保存失败：' + e.message, 'error');
            }
        }

        function vhAddAliasOption() {
            const row = document.getElementById('ve-alias-new-row');
            const input = document.getElementById('ve-alias-new-name');
            if (!row || !input) return;
            row.classList.remove('d-none');
            input.value = '';
            input.focus();
        }

        function vhCancelAddAlias() {
            const row = document.getElementById('ve-alias-new-row');
            const input = document.getElementById('ve-alias-new-name');
            if (row) row.classList.add('d-none');
            if (input) input.value = '';
        }

        function vhConfirmAddAlias() {
            const input = document.getElementById('ve-alias-new-name');
            if (!input) return;
            const newName = input.value.trim();
            const self = document.getElementById('ve-name').value;
            if (!newName) {
                showToast('请输入别名名称', 'warning');
                input.focus();
                return;
            }
            if (newName === self) {
                showToast('别名目标不能是角色自己', 'warning');
                input.focus();
                return;
            }
            const aliasSel = document.getElementById('ve-alias');
            let opt = Array.from(aliasSel.options).find(o => o.value === newName);
            if (!opt) {
                opt = document.createElement('option');
                opt.value = newName;
                opt.textContent = newName;
                aliasSel.appendChild(opt);
            }
            aliasSel.value = newName;
            vhCancelAddAlias();
            showToast('已选择新别名：' + newName + '，保存后创建目标角色', 'info', 4000);
        }

        function vhVoicePreviewModel() {
            const models = (window._allTtsModels && window._allTtsModels.length)
                ? window._allTtsModels
                : ((window._chunkModels && window._chunkModels.length)
                    ? window._chunkModels : VH_MODEL_FALLBACK);
            const chosen = vhVoiceModelPrimary();
            const find = id => models.find(m => (m.id || m) === id);
            if (chosen) {
                const picked = find(chosen);
                if (!picked || vhModelSupportsCapability(picked, 'design')) return chosen;
            }
            const globalId = String(VH_TTS_CURRENT_MODEL || '').trim();
            if (globalId) {
                const globalModel = find(globalId);
                if (globalModel && vhModelSupportsCapability(globalModel, 'design')) {
                    return globalId;
                }
            }
            const first = models.find(m => vhModelSupportsCapability(m, 'design'));
            return first ? (first.id || first) : '';
        }

        async function vhDiscardVoicePreview() {
            const keep = VH_EDIT_PREVIEW_SAVED ? VH_EDIT_PREVIEW_PATH : '';
            const paths = VH_EDIT_PREVIEW_PATHS.slice();
            if (VH_EDIT_PREVIEW_PATH && !paths.includes(VH_EDIT_PREVIEW_PATH)) {
                paths.push(VH_EDIT_PREVIEW_PATH);
            }
            VH_EDIT_PREVIEW_PATHS = [];
            VH_EDIT_PREVIEW_PATH = '';
            for (const p of paths) {
                if (!p || p === keep) continue;
                try {
                    await API.post('/api/voice_design_preview/discard',
                        {audio_path: p});
                } catch (e) { /* ignore */ }
            }
        }

        async function vhRunClonePreview(btn) {
            const resultsEl = document.getElementById('ve-clone-speak-results');
            const textEl = document.getElementById('ve-clone-sample');
            if (!resultsEl || !textEl) return false;
            const text = textEl.value.trim();
            if (!text) {
                showToast('请输入试听文本', 'warning');
                textEl.focus();
                return false;
            }
            const name = document.getElementById('ve-name').value;
            const refAudio = (document.getElementById('ve-ref-audio')?.value || '').trim();
            const refText = (document.getElementById('ve-ref-text')?.value || '').trim();
            if (!refAudio) {
                showToast('请先选择参考音频', 'warning');
                return false;
            }
            if (!refText) {
                showToast('请先填写参考文本', 'warning');
                return false;
            }
            const model = vhVoiceModelPrimary();
            const models = vhVoiceModelSelected();
            const idle = btn ? btn.innerHTML : '';
            if (btn) {
                btn.disabled = true;
                btn.innerHTML = '<i class="fas fa-spinner fa-spin me-1"></i>合成中…';
            }
            try {
                const r = await API.post('/api/voice_clone_preview', {
                    name, text, ref_audio: refAudio, ref_text: refText,
                    model, models
                });
                vhDiscardSpeakPreviews();
                const items = (r.items && r.items.length)
                    ? r.items
                    : [{model: r.model || model || '', ok: !!r.audio_path,
                        audio_path: r.audio_path || '', audio_url: r.audio_url || '',
                        error: r.audio_path ? '' : '试听合成失败'}];
                VH_EDIT_SPEAK_PATHS = vhRenderModelPreviews(
                    've-clone-speak-results', items, {autoplayFirst: true});
                return true;
            } catch (e) {
                showToast('试听合成失败：' + (e.message || String(e)), 'error');
                return false;
            } finally {
                if (btn) {
                    btn.disabled = false;
                    btn.innerHTML = idle;
                }
            }
        }

        window.vhSpeakClonePreview = async function () {
            await vhRunClonePreview(document.getElementById('ve-clone-speak-btn'));
        };

        async function vhRegenerateVoice() {
            const type = document.getElementById('ve-type').value;
            const regenBtn = document.getElementById('ve-regenerate');
            if (type === 'clone') {
                await vhRunClonePreview(regenBtn);
                return;
            }
            const name = document.getElementById('ve-name').value;
            if (!name) return;
            const descEl = document.getElementById('ve-description');
            const sampleEl = document.getElementById('ve-design-sample');
            const refTextEl = document.getElementById('ve-ref-text');
            const styleEl = document.getElementById('ve-style');
            const description = (descEl ? descEl.value.trim() : '') ||
                (styleEl ? styleEl.value.trim() : '');
            const sampleText = (sampleEl ? sampleEl.value.trim() : '') ||
                (refTextEl ? refTextEl.value.trim() : '');
            if (!description) {
                showToast('请先填写音色描述', 'warning');
                if (descEl) descEl.focus();
                return;
            }
            if (!sampleText) {
                showToast('请先填写试听文本', 'warning');
                if (sampleEl) sampleEl.focus();
                return;
            }
            const btn = document.getElementById('ve-regenerate');
            const idleLabel = btn ? btn.innerHTML : '';
            if (btn) {
                btn.disabled = true;
                btn.innerHTML = '<i class="fas fa-spinner fa-spin me-1"></i>生成中…';
            }
            try {
                const selected = (typeof vhVoiceModelSelected === 'function')
                    ? vhVoiceModelSelected().filter(Boolean) : [];
                let modelsToUse = selected.length
                    ? selected
                    : (() => {
                        const m = vhVoicePreviewModel();
                        return m ? [m] : [];
                    })();
                // 设计试听只发支持音色设计的模型，避免网关 501
                const allModels = (window._allTtsModels && window._allTtsModels.length)
                    ? window._allTtsModels
                    : (window._chunkModels || []);
                modelsToUse = modelsToUse.filter(id => {
                    const m = allModels.find(x => (x.id || x) === id);
                    if (!m) return true;
                    if (typeof vhModelSupportsCapability === 'function') {
                        return vhModelSupportsCapability(m, 'design');
                    }
                    return !!(m.design ||
                        (m.capabilities && m.capabilities.design));
                });
                if (!modelsToUse.length) {
                    showToast('所选模型不支持音色设计，请改选支持设计的模型，或切到「声音克隆」使用克隆试听', 'warning');
                    return;
                }
                const r = await API.post('/api/voice_design_preview', {
                    name,
                    description,
                    sample_text: sampleText,
                    model: modelsToUse[0] || vhVoicePreviewModel(),
                    models: modelsToUse
                });
                await vhDiscardVoicePreview();
                const items = (r.items && r.items.length)
                    ? r.items
                    : [{model: r.model || modelsToUse[0] || '', ok: !!r.audio_path,
                        audio_path: r.audio_path || '', audio_url: r.audio_url || '',
                        error: r.audio_path ? '' : '生成试听失败'}];
                VH_EDIT_PREVIEW_PATHS = vhRenderModelPreviews(
                    've-design-preview-results', items, {autoplayFirst: true});
                const firstOk = items.find(it => it && it.ok && it.audio_path);
                VH_EDIT_PREVIEW_PATH = (firstOk && firstOk.audio_path) ||
                    r.audio_path || '';
                VH_EDIT_PREVIEW_TEXT = r.ref_text || sampleText;
                VH_EDIT_PREVIEW_SAVED = false;
                const refEl = document.getElementById('ve-ref-audio');
                const textEl = document.getElementById('ve-ref-text');
                if (refEl) refEl.value = VH_EDIT_PREVIEW_PATH;
                if (textEl) textEl.value = r.ref_text || sampleText;
                if (descEl && r.description) descEl.value = r.description;
                const box = document.getElementById('ve-preview-box');
                if (box) box.style.display = '';
                const failedCount = items.filter(it => it && it.ok === false).length;
                if (failedCount) {
                    showToast('部分模型试听失败（' + failedCount + ' 个），成功 ' +
                        (items.length - failedCount) + ' 个', 'warning', 6000);
                } else {
                    showToast('试听已生成（每个模型单独试听）；点保存才会替换当前音色', 'success', 6000);
                }
            } catch (e) {
                showToast('生成试听失败：' + (e.message || String(e)), 'error');
            } finally {
                if (btn) {
                    btn.disabled = false;
                    btn.innerHTML = idleLabel;
                }
            }
        }


        document.addEventListener('DOMContentLoaded', function () {
            const el = document.getElementById('voiceEditModal');
            if (el) {
                // 抽屉内所有试听播放互斥：任意一条开始播放，暂停其它音频
                el.addEventListener('play', function (ev) {
                    const playing = ev.target;
                    if (!playing || playing.tagName !== 'AUDIO') return;
                    el.querySelectorAll('audio').forEach(a => {
                        if (a !== playing && !a.paused) {
                            try { a.pause(); } catch (e) { /* ignore */ }
                        }
                    });
                }, true);
            }
            const audition = document.getElementById('ve-audition-audio');
            const auditionBtn = document.getElementById('ve-audition-btn');
            if (audition && auditionBtn) {
                const setState = playing => {
                    auditionBtn.innerHTML = playing
                        ? '<i class="fas fa-stop me-1"></i>停止'
                        : '<i class="fas fa-play me-1"></i>试听';
                };
                audition.addEventListener('play', () => setState(true));
                audition.addEventListener('pause', () => setState(false));
                audition.addEventListener('ended', () => setState(false));
            }
            const speakBtn = document.getElementById('ve-clone-speak-btn');
            if (speakBtn) {
                speakBtn.innerHTML = '<i class="fas fa-play me-1"></i>朗读';
            }
            if (!el) return;
            el.addEventListener('hidden.bs.offcanvas', function () {
                const keep = VH_EDIT_PREVIEW_SAVED ? VH_EDIT_PREVIEW_PATH : '';
                const previewPaths = VH_EDIT_PREVIEW_PATHS.slice();
                if (VH_EDIT_PREVIEW_PATH && !previewPaths.includes(VH_EDIT_PREVIEW_PATH)) {
                    previewPaths.push(VH_EDIT_PREVIEW_PATH);
                }
                vhDiscardPreviewPaths(previewPaths, keep);
                VH_EDIT_PREVIEW_PATH = '';
                VH_EDIT_PREVIEW_PATHS = [];
                VH_EDIT_PREVIEW_TEXT = '';
                VH_EDIT_PREVIEW_SAVED = false;
                const box = document.getElementById('ve-preview-box');
                if (box) box.style.display = 'none';
                const designResults = document.getElementById('ve-design-preview-results');
                if (designResults) designResults.innerHTML = '';
                const auditionAudio = document.getElementById('ve-audition-audio');
                if (auditionAudio) {
                    auditionAudio.pause();
                    auditionAudio.removeAttribute('src');
                    auditionAudio.load();
                }
                const auditionButton = document.getElementById('ve-audition-btn');
                if (auditionButton) {
                    auditionButton.innerHTML = '<i class="fas fa-play me-1"></i>试听';
                }
                vhDiscardSpeakPreviews();
                const speakResults = document.getElementById('ve-clone-speak-results');
                if (speakResults) {
                    speakResults.innerHTML = '';
                    speakResults.classList.add('d-none');
                }
                const speakButton = document.getElementById('ve-clone-speak-btn');
                if (speakButton) {
                    speakButton.innerHTML = '<i class="fas fa-play me-1"></i>朗读';
                }
            });
        });

        async function onAliasSelectChange(select) {
            if (select.value !== '__new__') {
                select.dataset.prevAlias = select.value;
                return;
            }
            const card = select.closest('.voice-card');
            if (!card) return;
            const member = card.dataset.voice;
            const previous = select.dataset.prevAlias || '';
            const name = (window.prompt('输入新的别名目标名称') || '').trim();
            if (!name || name === member) {
                select.value = previous;
                return;
            }
            const all = collectVoiceConfig();
            const current = all[member] || {};
            try {
                if ((window._voicesNames || []).includes(name)) {
                    await API.post('/api/save_voice_config', {
                        [member]: Object.assign({}, current, {alias_of: name})
                    });
                } else {
                    const targetCfg = Object.assign({}, current);
                    delete targetCfg.alias_of;
                    await API.post('/api/save_voice_config', {
                        [member]: Object.assign({}, current, {alias_of: name}),
                        [name]: targetCfg
                    });
                }
                await loadVoices();
                if (typeof vhLoadNovels === 'function') vhLoadNovels();
                showToast('别名已指向：' + name, 'success');
            } catch (e) {
                showToast('设置别名失败：' + e.message, 'error');
                await loadVoices();
            }
        }

        let _voiceSaveTimer = null;
        function debouncedSaveVoices() {
            const statusEl = document.getElementById('voice-save-status');
            statusEl.innerHTML = '<i class="fas fa-circle text-warning" style="font-size:0.5em;"></i> unsaved';
            clearTimeout(_voiceSaveTimer);
            _voiceSaveTimer = setTimeout(async () => {
                const cards = document.querySelectorAll('.voice-card');
                if (cards.length === 0) return;
                try {
                    const config = collectVoiceConfig();
                    await API.post('/api/save_voice_config', config);
                    vhVoiceDirty = false;
                    if (typeof vhLoadNovels === 'function') vhLoadNovels();
                    statusEl.innerHTML = '<i class="fas fa-check text-success me-1"></i>saved';
                    setTimeout(() => { statusEl.innerHTML = ''; }, 2000);
                } catch (e) {
                    statusEl.innerHTML = '<i class="fas fa-times text-danger me-1"></i>save failed';
                }
            }, 800);
        }

        // Auto-save on any change inside the voices list
        document.getElementById('voices-list').addEventListener('change', () => {
            vhVoiceDirty = true;
            debouncedSaveVoices();
        });
        document.getElementById('voices-list').addEventListener('input', () => {
            vhVoiceDirty = true;
            debouncedSaveVoices();
        });

        // --- Editor Tab ---
        let isPlayingSequence = false;
        let isRenderingAll = false;
        let cachedChunks = []; // Cache to track changes

        function vhSpeakerNamesSorted() {
            const names = Array.isArray(window._voicesNames) ? window._voicesNames : [];
            const list = [...new Set(names.map(n => (n || '').trim()).filter(Boolean))]
                .sort((a, b) => a.localeCompare(b));
            const key = list.join('\u0000');
            if (window._vhSpeakerNamesKey !== key) {
                window._vhSpeakerNamesKey = key;
                window._vhSpeakerNamesSorted = list;
            }
            return list;
        }

        window.vhExpandSpeakerSelect = async function (sel, force) {
            if (!sel || sel.dataset.expanded === '1') return;
            let names = vhSpeakerNamesSorted();
            if (!names.length && typeof API !== 'undefined') {
                try {
                    const fetched = await API.get('/api/voices?names_only=1');
                    if (Array.isArray(fetched) && fetched.length) {
                        window._voicesNames = fetched;
                        names = vhSpeakerNamesSorted();
                    }
                } catch (e) { /* keep current only */ }
            }
            if ((!force && document.activeElement !== sel) || sel.dataset.expanded === '1') return;
            if (!names.length) {
                sel.dataset.expanded = '1';
                return;
            }
            const current = sel.value || '';
            let html = '';
            if (current && !names.includes(current)) {
                html += `<option value="${escapeHtml(current)}" selected>${escapeHtml(current)} (custom)</option>`;
            }
            html += names.map(name => `<option value="${escapeHtml(name)}" ${name === current ? 'selected' : ''}>${escapeHtml(name)}</option>`).join('');
            sel.innerHTML = html;
            sel.value = current;
            sel.dataset.expanded = '1';
        };

        window.vhCollapseSpeakerSelect = function (sel) {
            if (!sel) return;
            setTimeout(() => {
                if (document.activeElement === sel) return;
                const value = sel.value || '';
                const text = (sel.options[sel.selectedIndex] && sel.options[sel.selectedIndex].textContent) || value;
                const opt = document.createElement('option');
                opt.value = value;
                opt.textContent = text;
                opt.selected = true;
                sel.innerHTML = '';
                sel.appendChild(opt);
                sel.dataset.expanded = '0';
            }, 80);
        };

        function buildSpeakerSelect(chunk) {
            const current = (chunk.speaker || '').trim();
            return `<select class="form-select form-select-sm chunk-speaker-select" data-current="${escapeHtml(current)}"` +
                ` onmousedown="vhExpandSpeakerSelect(this, true)" onfocus="vhExpandSpeakerSelect(this)"` +
                ` onblur="vhCollapseSpeakerSelect(this)"` +
                ` onchange="updateEditorChunk(${chunk.id}, 'speaker', this.value)">` +
                `<option value="${escapeHtml(current)}" selected>${escapeHtml(current || '选择说话人')}</option>` +
                `</select>`;
        }

        // Check if any audio is currently playing
        function isAudioPlaying() {
            const audios = document.querySelectorAll('audio');
            for (const audio of audios) {
                if (!audio.paused && !audio.ended) return true;
            }
            return false;
        }

        // STEP 05 单段播放：默认只显示按钮，点击后才创建播放器
        let VH_CHUNK_AUDIO = null;
        let VH_CHUNK_AUDIO_ID = null;
        let VH_CHUNK_AUDIO_HOST = null;
        let VH_CHUNK_AUDIO_BTN = null;

        function vhResetChunkPlayBtn(btn) {
            if (!btn) return;
            btn.classList.remove('is-playing', 'btn-outline-danger', 'btn-outline-secondary');
            btn.classList.add('btn-outline-primary');
            btn.innerHTML = '<i class="fas fa-play"></i> 播放';
        }

        function vhStopChunkAudio() {
            if (VH_CHUNK_AUDIO) {
                try { VH_CHUNK_AUDIO.pause(); } catch (e) {}
                VH_CHUNK_AUDIO.onended = null;
                VH_CHUNK_AUDIO.onerror = null;
            }
            if (VH_CHUNK_AUDIO_HOST) VH_CHUNK_AUDIO_HOST.remove();
            vhResetChunkPlayBtn(VH_CHUNK_AUDIO_BTN);
            VH_CHUNK_AUDIO = null;
            VH_CHUNK_AUDIO_ID = null;
            VH_CHUNK_AUDIO_HOST = null;
            VH_CHUNK_AUDIO_BTN = null;
        }

        window.vhPlayChunk = function (id, btn) {
            if (VH_CHUNK_AUDIO_ID === id && VH_CHUNK_AUDIO && !VH_CHUNK_AUDIO.paused) {
                vhStopChunkAudio();
                return;
            }
            vhStopChunkAudio();
            const src = btn && btn.dataset ? btn.dataset.src : '';
            const td = btn && btn.closest ? btn.closest('td') : null;
            if (!src || !td) return;
            const host = document.createElement('div');
            host.className = 'chunk-player-host';
            host.style.marginTop = '6px';
            const audio = document.createElement('audio');
            audio.controls = true;
            audio.preload = 'auto';
            audio.style.width = '100%';
            audio.style.maxWidth = '190px';
            audio.style.height = '30px';
            audio.src = src + (src.includes('?') ? '&' : '?') + 't=' + Date.now();
            host.appendChild(audio);
            td.appendChild(host);
            VH_CHUNK_AUDIO = audio;
            VH_CHUNK_AUDIO_ID = id;
            VH_CHUNK_AUDIO_HOST = host;
            VH_CHUNK_AUDIO_BTN = btn;
            btn.classList.remove('btn-outline-primary', 'btn-outline-secondary');
            btn.classList.add('is-playing', 'btn-outline-danger');
            btn.innerHTML = '<i class="fas fa-stop"></i> 停止';
            audio.onended = () => vhStopChunkAudio();
            audio.onerror = () => {
                if (typeof showToast === 'function') showToast('音频播放失败', 'error');
                vhStopChunkAudio();
            };
            const p = audio.play();
            if (p && p.catch) p.catch(() => {});
        };

        // Update only changed rows instead of full redraw
        function updateChunkRow(chunk) {
            const tr = document.querySelector(`tr[data-id="${chunk.id}"]`);
            if (!tr) return false;

            const statusColor = chunk.status === 'done' ? 'success' :
                              chunk.status === 'generating' ? 'warning' :
                              chunk.status === 'error' ? 'danger' : 'secondary';

            // Update status badge
            const badge = tr.querySelector('.badge');
            if (badge) {
                badge.className = `badge bg-${statusColor}`;
                badge.innerText = chunk.status;
            }

            // Update action area (button/progress)
            const actionContainer = tr.querySelector('.d-flex');
            if (actionContainer) {
                const play = chunk.audio_path
                    ? '<button class="btn btn-sm btn-outline-primary chunk-play-btn" data-src="/' + escapeHtml(chunk.audio_path) + '" onclick="vhPlayChunk(' + chunk.id + ', this)" title="播放该分段音频（生成中仍可播放旧音频）"><i class="fas fa-play"></i> 播放</button>'
                    : '<button class="btn btn-sm btn-outline-secondary chunk-play-btn" disabled title="暂无音频"><i class="fas fa-play"></i> 播放</button>';
                if (chunk.status === 'generating') {
                    actionContainer.innerHTML =
                        '<div class="progress" style="width: 100px; height: 20px;">' +
                        '<div class="progress-bar progress-bar-striped progress-bar-animated bg-warning" role="progressbar" style="width: 100%"></div>' +
                        '</div>' + play;
                } else {
                    actionContainer.innerHTML =
                        '<button class="btn btn-sm btn-outline-primary" onclick="generateChunk(' + chunk.id + ')"><i class="fas fa-wand-magic-sparkles"></i> 生成</button>' +
                        '<button class="btn btn-sm btn-outline-secondary" onclick="vhLibraryAddFromChunk(' + chunk.id + ')" title="把该角色参考音加入资源库音色"><i class="fas fa-box-archive"></i> 入库</button>' + play;
                }
            }

            // 说话人列的分段音量控件随音频状态刷新
            const volumeEl = tr.querySelector('.chunk-volume');
            if (volumeEl && typeof chunkVolumeHtml === 'function') {
                volumeEl.outerHTML = chunkVolumeHtml(chunk);
            }

            return true;
        }

        let editorScope = 'selected';
        let editorCharLimit = 0;
        let vhEditorCharLimitTimer = null;
        let mergeScope = 'selected';
        let editorAllChunks = [];

        function vhChunkMatchesCharLimit(chunk) {
            if (!editorCharLimit) return true;
            const len = String((chunk && chunk.text) || '').trim().length;
            return len < editorCharLimit;
        }

        window.vhEditorCharLimitInput = function (value) {
            const n = parseInt(value, 10);
            editorCharLimit = (Number.isFinite(n) && n > 0) ? n : 0;
            clearTimeout(vhEditorCharLimitTimer);
            vhEditorCharLimitTimer = setTimeout(() => {
                if (!editorAllChunks) return;
                const chunks = filterEditorChunks(editorAllChunks);
                updateEditorScopeInfo(editorAllChunks, chunks);
                renderEditorChunks(editorAllChunks, chunks, true);
            }, 250);
        };

        function filterEditorChunks(chunks) {
            if (editorScope === 'all') return chunks;
            if (editorScope === 'selected') {
                if (!CHAPTER_META || CHAPTER_META.status !== 'ok' || !CHAPTERS.length) {
                    return chunks;
                }
                const wanted = new Set(CHAPTERS.filter(c => c.selected).map(c => c.index));
                return chunks.filter(c => c.chapter != null && wanted.has(c.chapter));
            }
            const idx = parseInt(editorScope, 10);
            return chunks.filter(c => c.chapter === idx);
        }

        function updateEditorScopeInfo(allChunks, visibleChunks) {
            const el = document.getElementById('editor-scope-info');
            if (!el) return;
            const done = visibleChunks.filter(c => c.status === 'done').length;
            const pct = visibleChunks.length
                ? Math.round(done / visibleChunks.length * 100) : 0;
            let extra = '';
            if (editorCharLimit) {
                const hit = visibleChunks.filter(vhChunkMatchesCharLimit).length;
                extra = `，字数<${editorCharLimit} 命中 ${hit} 段`;
            }
            el.textContent = `当前范围：${visibleChunks.length} 个分段，已完成 ${done}（${pct}%）${extra}`;
        }

        function populateEditorChapterOptions(allChunks) {
            const sel = document.getElementById('editor-chapter-scope');
            if (!sel) return;
            sel.innerHTML = vhChapterPickerHtml(true);
            sel.value = editorScope === 'all' ? 'all' : 'selected';
            if (!sel.value) sel.value = 'selected';
        }

        let editorPage = 0;
        let selectedChunkId = null;
        let editorFilteredChunks = [];
        let editorPageGroups = [];
        // STEP 05 草稿：按章节缓存，点“保存”才落库
        const editorDrafts = new Map(); // chapter -> {chunks:[], dirty:bool}

        function vhDraftFor(chapter, chunks) {
            if (!editorDrafts.has(chapter)) {
                editorDrafts.set(chapter, {
                    chunks: (chunks || []).map(c => Object.assign({}, c)),
                    dirty: false
                });
            } else {
                const draft = editorDrafts.get(chapter);
                // 没有未保存修改时，跟随服务端状态/音频自动刷新
                if (!draft.dirty) {
                    draft.chunks = (chunks || []).map(c => Object.assign({}, c));
                }
            }
            return editorDrafts.get(chapter);
        }

        function vhCurrentDraft() {
            const group = editorPageGroups[editorPage];
            if (!group || group.chapter == null) return null;
            return vhDraftFor(group.chapter, group.chunks);
        }

        function vhUpdateRowStatus(id, status) {
            const tr = document.querySelector(`tr[data-id="${id}"]`);
            if (!tr) return;
            const badge = tr.querySelector('td .badge');
            if (badge) {
                badge.textContent = status;
                badge.className = 'badge bg-' + (status === 'done' ? 'success'
                    : status === 'generating' ? 'warning'
                    : status === 'error' ? 'danger' : 'secondary');
            }
        }

        window.updateEditorChunk = (id, field, value) => {
            const draft = vhCurrentDraft();
            if (!draft) return;
            const chunk = draft.chunks.find(c => c.id === id);
            if (!chunk) return;
            if (field === 'pause_after') {
                chunk.pause_after = (value === '' || value == null) ? null : parseInt(value, 10);
            } else {
                chunk[field] = value;
            }
            if (['text', 'instruct', 'speaker', 'model'].includes(field)) {
                chunk.status = 'pending';
                vhUpdateRowStatus(id, 'pending');
            }
            draft.dirty = true;
        };

        const VH_CHUNK_UPDATE_KEYS = [
            'model', 'status', 'audio_path', 'qc', 'dict_hit', 'dict_color',
            'dict_count', 'dict_entries', 'dict_checked_at', 'dict_model',
            'dict_applied', 'dict_skipped', 'dict_source'
        ];

        function vhApplyChunkUpdate(id, updated) {
            if (!updated) return;
            const merge = item => {
                if (!item) return;
                VH_CHUNK_UPDATE_KEYS.forEach(key => {
                    if (updated[key] === undefined) return;
                    item[key] = updated[key];
                });
            };
            (editorAllChunks || []).forEach(item => { if (item.id === id) merge(item); });
            (cachedChunks || []).forEach(item => { if (item.id === id) merge(item); });
            const draft = vhCurrentDraft();
            const current = draft ? draft.chunks.find(c => c.id === id) : null;
            merge(current);
            const tr = document.querySelector(`tr[data-id="${id}"]`);
            if (!tr) return;
            const chapterTd = tr.children[2];
            if (chapterTd) {
                const chapter = updated.chapter != null ? updated.chapter
                    : (current ? current.chapter : null);
                chapterTd.innerHTML = (chapter != null ? '第 ' + chapter + ' 章' : '—') +
                    vhDictBadgeHtml(updated);
            }
            if (updated.status) vhUpdateRowStatus(id, updated.status);
            const sel = tr.querySelector('.chunk-model-select');
            if (sel) {
                sel.value = updated.model || '';
                sel.title = vhChunkModelHint(updated);
            }
        }

        // 模型下拉立即落库：后端按新模型重判字典徽章
        window.vhChunkModelChange = async (id, value) => {
            const draft = vhCurrentDraft();
            const chunk = draft ? draft.chunks.find(c => c.id === id) : null;
            const prev = chunk ? (chunk.model || '') : '';
            if (chunk) chunk.model = value || '';
            const tr = document.querySelector(`tr[data-id="${id}"]`);
            const sel = tr ? tr.querySelector('.chunk-model-select') : null;
            try {
                const updated = await API.post(`/api/chunks/${id}`, {model: value || ''});
                vhApplyChunkUpdate(id, Object.assign({}, updated, {
                    model: updated && updated.model ? updated.model : ''
                }));
            } catch (e) {
                if (chunk) chunk.model = prev;
                if (sel) sel.value = prev;
                showToast('切换模型失败：' + (e.message || String(e)), 'error');
            }
        };

        window.vhToggleChunkLock = async (id, checked) => {
            const draft = vhCurrentDraft();
            const chunk = draft ? draft.chunks.find(c => c.id === id) : null;
            if (chunk) chunk.locked = checked;
            try {
                await API.post(`/api/chunks/${id}`, {locked: checked});
                [editorAllChunks, cachedChunks].forEach(list => {
                    const item = (list || []).find(c => c.id === id);
                    if (item) item.locked = checked;
                });
                const tr = document.querySelector(`tr[data-id="${id}"]`);
                if (tr) tr.classList.toggle('is-locked', checked);
                showToast(checked ? '已锁定：批量重新生成会跳过此分段' : '已解锁', 'success');
            } catch (e) {
                if (chunk) chunk.locked = !checked;
                const tr = document.querySelector(`tr[data-id="${id}"]`);
                const input = tr ? tr.querySelector('.chunk-lock-switch input') : null;
                if (input) input.checked = !checked;
                showToast('保存锁定状态失败：' + (e.message || String(e)), 'error');
            }
        };

        function vhBuildEditorGroups(chunks) {
            const order = [];
            const map = new Map();
            chunks.forEach(chunk => {
                const key = chunk.chapter == null ? 'none' : String(chunk.chapter);
                if (!map.has(key)) {
                    map.set(key, []);
                    order.push(key);
                }
                map.get(key).push(chunk);
            });
            return order.map(key => ({
                key,
                chapter: key === 'none' ? null : parseInt(key, 10),
                chunks: map.get(key)
            }));
        }

        const VH_EDITOR_JUMP_MAX = 58;

        function vhPopulateEditorJump() {
            const sel = document.getElementById('editor-jump-chapter');
            if (!sel) return;
            const options = ['<option value="">定位章节…</option>'];
            for (let chapter = 1; chapter <= VH_EDITOR_JUMP_MAX; chapter++) {
                options.push('<option value="' + chapter + '">第' + chapter + '章</option>');
            }
            const html = options.join('');
            if (sel._vhOptionsHtml !== html) {
                sel.innerHTML = html;
                sel._vhOptionsHtml = html;
            }
            const group = editorPageGroups[editorPage];
            sel.value = group && group.chapter != null ? String(group.chapter) : '';
        }

        window.vhEditorJumpChapter = function (value) {
            const chapter = parseInt(value, 10);
            if (!Number.isFinite(chapter) || chapter < 1 || chapter > VH_EDITOR_JUMP_MAX) {
                vhPopulateEditorJump();
                return;
            }
            const index = editorPageGroups.findIndex(group => group.chapter === chapter);
            if (index < 0) {
                if (typeof showToast === 'function') {
                    showToast('当前范围没有第 ' + chapter + ' 章', 'warning');
                }
                vhPopulateEditorJump();
                return;
            }
            editorPage = index;
            renderEditorChunks(editorAllChunks, editorFilteredChunks, true);
            vhPersistEditorChapter();
            vhPopulateEditorJump();
        };

        function vhSetEditorChapterSelectEnabled(enabled) {
            const btn = document.getElementById('editor-chapter-select-btn');
            if (!btn) return;
            btn.disabled = !enabled;
            btn.title = enabled
                ? '选择要制作的章节'
                : '渲染中不能修改章节选择；可用上一章 / 下一章 / 定位章节查看';
        }

        function vhUpdateEditorPageInfo(total, shownCount) {
            const info = document.getElementById('editor-page-info');
            const prev = document.getElementById('editor-prev');
            const next = document.getElementById('editor-next');
            const pages = editorPageGroups.length;
            const pageChunks = pages ? editorPageGroups[editorPage].chunks : [];
            if (info) {
                const filteredText = (editorCharLimit && Number.isFinite(shownCount))
                    ? `（字数<${editorCharLimit} 显示 ${shownCount} 段）` : '';
                info.textContent = pages
                    ? `第 ${editorPage + 1}/${pages} 章 · 本章 ${pageChunks.length} 段${filteredText} · 总 ${total} 段`
                    : '';
            }
            if (prev) prev.disabled = editorPage <= 0;
            if (next) next.disabled = editorPage >= pages - 1;
            vhPopulateEditorJump();
        }

        function vhEditorPage(delta) {
            if (!editorPageGroups.length) return;
            const pages = editorPageGroups.length;
            editorPage = Math.min(Math.max(0, editorPage + delta), pages - 1);
            renderEditorChunks(editorAllChunks, editorFilteredChunks, true);
            vhPersistEditorChapter();
        }

        function vhPersistEditorChapter() {
            try {
                const group = editorPageGroups[editorPage];
                if (group && group.chapter != null) {
                    localStorage.setItem('voicehub_editor_chapter', String(group.chapter));
                }
            } catch (e) { /* ignore */ }
        }

        function vhSavedEditorChapter() {
            try {
                const n = parseInt(localStorage.getItem('voicehub_editor_chapter'), 10);
                return Number.isFinite(n) ? n : null;
            } catch (e) { return null; }
        }

        const VH_MODEL_LABELS = {
            'qwen3-tts': 'Qwen3-TTS',
            voxcpm2: 'VoxCPM2',
            cosyvoice3: 'CosyVoice3 0.5B',
            indextts2: 'IndexTTS2 1.5B',
            'indextts2-5': 'IndexTTS-2.5',
            'breeze-tts': 'Breeze TTS 2',
            'fish-s2-pro': 'Fish Audio S2 Pro',
            'gpt-sovits': 'GPT-SoVITS V5',
            moss: 'MOSS-TTS 1.7B',
            'moss-vg': 'MOSS-VG',
            moss15: 'MOSS-TTS v1.5 4B',
            'moss15-q8': 'MOSS-TTS v1.5 Q8',
            'moss15-q6': 'MOSS-TTS v1.5 Q6',
            'moss15-q4': 'MOSS-TTS v1.5 Q4',
            'moss15-8b': 'MOSS-TTS v1.5 8B'
        };
        const VH_MODEL_FALLBACK = Object.keys(VH_MODEL_LABELS).map(id => ({id}));

        const VH_PINYIN_MODELS = new Set([
            'indextts2-5', 'indextts2', 'moss15', 'moss15-8b', 'fish-s2-pro', 'voxcpm2'
        ]);
        const VH_MODEL_ALIAS_TITLE = '__title__';
        const VH_MODEL_ALIAS_DICT = '__dict__';
        const VH_DICT_SOURCE_LABELS = {
            title: '由回名模型决定：',
            dict: '由字典模型决定：',
            global: '由全局 TTS 模型决定：',
            chunk: '本段指定：',
            chunk_title: '本段使用回名模型：',
            chunk_dict: '本段使用字典模型：'
        };

        function vhDictBadgeHtml(chunk) {
            if (!chunk || !chunk.dict_hit) return '';
            const color = chunk.dict_color === 'orange' ? 'orange' : 'cyan';
            const entries = (chunk.dict_entries || []).join('、');
            const model = chunk.dict_model || '';
            const modelLabel = vhChunkModelLabel(model) || model;
            const source = VH_DICT_SOURCE_LABELS[chunk.dict_source || ''] || '';
            const head = '字典命中：' + (entries || ((chunk.dict_count || 0) + ' 个')) +
                (source && model ? ' · ' + source + modelLabel
                    : (model ? ' · 模型 ' + modelLabel : ''));
            const skipped = (chunk.dict_skipped || []).filter(Boolean);
            const tail = skipped.length ? ' · 未处理：' + skipped.join('、') : ' · 全部已处理';
            return ' <span class="vh-dict-badge vh-dict-' + color + '" title="' +
                escapeHtml(head + tail) + '">字' + (chunk.dict_count || 0) + '</span>';
        }

        function vhVoiceConfigFor(speaker) {
            const name = String(speaker || '').trim();
            if (!name || typeof VH_VOICES === 'undefined' || !VH_VOICES.length) return {};
            const byName = new Map(VH_VOICES.map(v => [v.name, v]));
            let cur = name;
            const seen = new Set();
            for (let i = 0; i < 8; i++) {
                if (seen.has(cur)) break;
                seen.add(cur);
                const entry = byName.get(cur);
                const cfg = (entry && entry.config) || {};
                const alias = String(cfg.alias_of || '').trim();
                if (!alias || alias === cur) return cfg;
                cur = alias;
            }
            const entry = byName.get(cur);
            return (entry && entry.config) || {};
        }

        function vhVoiceModelFor(speaker, chunk) {
            if (chunk && Array.isArray(chunk.voice_models) && chunk.voice_models.length) {
                return chunk.voice_models.join(' + ');
            }
            if (chunk && chunk.voice_model) return String(chunk.voice_model).trim();
            const cfg = vhVoiceConfigFor(speaker);
            const models = Array.isArray(cfg.models) ? cfg.models.filter(Boolean) : [];
            if (models.length) return models.join(' + ');
            return String(cfg.model || cfg.tts_model || '').trim();
        }

        const VH_NARRATOR_LABELS = new Set(['NARRATOR', 'NARRATION', 'NARRATIVE', '旁白']);

        function vhResolveSpeakerAlias(speaker) {
            const name = String(speaker || '').trim();
            if (!name || typeof VH_VOICES === 'undefined' || !VH_VOICES.length) return name;
            const byName = new Map(VH_VOICES.map(v => [v.name, v]));
            let cur = name;
            const seen = new Set();
            for (let i = 0; i < 8; i++) {
                if (!cur || seen.has(cur)) break;
                seen.add(cur);
                const entry = byName.get(cur);
                const cfg = (entry && entry.config) || {};
                const alias = String(cfg.alias_of || '').trim();
                if (!alias || alias === cur) break;
                cur = alias;
            }
            return cur;
        }

        function vhIsNarratorSpeaker(speaker) {
            const raw = String(speaker || '').trim();
            const canonical = vhResolveSpeakerAlias(raw);
            return VH_NARRATOR_LABELS.has(raw.toUpperCase()) ||
                VH_NARRATOR_LABELS.has(String(canonical || '').toUpperCase());
        }

        function vhChunkModelCategory(chunk) {
            const text = String((chunk && chunk.text) || '').trim();
            if (/^[。，]第[一二三四五六七八九十百零〇两0-9]+回[。.：:]/.test(text)) {
                return {type: 'title', model: String(VH_TTS_TITLE_MODEL || '').trim()};
            }
            if (chunk && chunk.dict_hit) {
                return {type: 'dict', model: String(VH_TTS_DICT_MODEL || '').trim()};
            }
            const narratorModel = String(VH_TTS_NARRATOR_MODEL || '').trim();
            if (narratorModel && vhIsNarratorSpeaker(chunk && chunk.speaker)) {
                return {type: 'narrator', model: narratorModel};
            }
            const voiceModel = vhVoiceModelFor(chunk && chunk.speaker, chunk);
            const defaultModel = String(VH_TTS_CURRENT_MODEL || '').trim();
            if (voiceModel && voiceModel !== defaultModel) {
                return {type: 'voice', model: voiceModel};
            }
            return {type: 'body', model: ''};
        }

        function vhChunkModelLabel(id) {
            return VH_MODEL_LABELS[id] || id || '';
        }

        function vhChunkModelEffective(chunk) {
            const own = String((chunk && chunk.model) || '').trim();
            if (own === VH_MODEL_ALIAS_TITLE) {
                return String(VH_TTS_TITLE_MODEL || VH_TTS_CURRENT_MODEL || '').trim();
            }
            if (own === VH_MODEL_ALIAS_DICT) {
                return String(VH_TTS_DICT_MODEL || VH_TTS_CURRENT_MODEL || '').trim();
            }
            const cat = vhChunkModelCategory(chunk);
            // 旁白：除章回、字典外一律使用旁白模型，优先于本段显式模型
            if (cat.type === 'narrator') {
                return String(VH_TTS_NARRATOR_MODEL || VH_TTS_CURRENT_MODEL || '').trim();
            }
            if (own) return own;
            if (cat.type === 'title') {
                return String(VH_TTS_TITLE_MODEL || VH_TTS_CURRENT_MODEL || '').trim();
            }
            if (cat.type === 'dict') {
                return String(VH_TTS_DICT_MODEL || VH_TTS_CURRENT_MODEL || '').trim();
            }
            if (cat.type === 'voice') {
                return String(cat.model || VH_TTS_CURRENT_MODEL || '').trim();
            }
            return String(VH_TTS_CURRENT_MODEL || '').trim();
        }

        function vhChunkModelHint(chunk) {
            const own = String((chunk && chunk.model) || '').trim();
            const eff = vhChunkModelEffective(chunk);
            const effLabel = vhChunkModelLabel(eff) || '未设置';
            if (own === VH_MODEL_ALIAS_TITLE) {
                return '本段使用回名模型：' + effLabel + '；字典检查按此模型判定';
            }
            if (own === VH_MODEL_ALIAS_DICT) {
                return '本段使用字典模型：' + effLabel + '；字典检查按此模型判定';
            }
            const cat = vhChunkModelCategory(chunk);
            if (cat.type === 'narrator') {
                return '由旁白模型决定：' + effLabel +
                    (VH_TTS_NARRATOR_MODEL ? '' : '（旁白模型为空，跟随全局）') +
                    (own ? '；本段指定模型不生效' : '');
            }
            if (own) {
                return '本段指定模型：' + effLabel + '；字典检查按此模型判定';
            }
            if (cat.type === 'title') {
                return '由回名模型决定：' + effLabel +
                    (VH_TTS_TITLE_MODEL ? '' : '（回名模型为空，跟随全局）');
            }
            if (cat.type === 'dict') {
                return '由字典模型决定：' + effLabel +
                    (VH_TTS_DICT_MODEL ? '' : '（字典模型为空，跟随全局）');
            }
            if (cat.type === 'voice') {
                const speaker = String((chunk && chunk.speaker) || '').trim();
                return '由角色模型决定：' + effLabel +
                    (speaker ? '（' + speaker + '）' : '') +
                    '；回名、字典命中按各自模型';
            }
            return '由全局 TTS 模型决定：' + effLabel;
        }

        function vhChunkModelDisabled(chunk) {
            return false;
        }

        function vhChunkModelOptionsHtml(current, chunk) {
            const models = (window._chunkModels && window._chunkModels.length)
                ? window._chunkModels : VH_MODEL_FALLBACK;
            const cur = current || '';
            const cat = vhChunkModelCategory(chunk);
            const titleEff = String(VH_TTS_TITLE_MODEL || VH_TTS_CURRENT_MODEL || '').trim();
            const dictEff = String(VH_TTS_DICT_MODEL || VH_TTS_CURRENT_MODEL || '').trim();
            const narratorEff = String(VH_TTS_NARRATOR_MODEL || VH_TTS_CURRENT_MODEL || '').trim();
            const titleLabel = (VH_PINYIN_MODELS.has(titleEff) ? '拼 ' : '') +
                (vhChunkModelLabel(titleEff) || '跟随全局');
            const dictLabel = (VH_PINYIN_MODELS.has(dictEff) ? '拼 ' : '') +
                (vhChunkModelLabel(dictEff) || '跟随全局');
            const narratorLabel = (VH_PINYIN_MODELS.has(narratorEff) ? '拼 ' : '') +
                (vhChunkModelLabel(narratorEff) || '跟随全局');
            let defLabel;
            if (cat.type === 'title') {
                defLabel = '默认（回名模型：' +
                    (VH_TTS_TITLE_MODEL ? titleLabel : '跟随全局') + '）';
            } else if (cat.type === 'dict') {
                defLabel = '默认（字典模型：' +
                    (VH_TTS_DICT_MODEL ? dictLabel : '跟随全局') + '）';
            } else if (cat.type === 'narrator') {
                defLabel = '默认（旁白模型：' +
                    (VH_TTS_NARRATOR_MODEL ? narratorLabel : '跟随全局') + '）';
            } else if (cat.type === 'voice') {
                defLabel = '默认（角色模型：' +
                    (vhChunkModelLabel(cat.model) || '跟随全局') + '）';
            } else {
                defLabel = '默认（全局 TTS 模型：' +
                    (vhChunkModelLabel(VH_TTS_CURRENT_MODEL) || '未设置') + '）';
            }
            let html = '<option value="">' + escapeHtml(defLabel) + '</option>';
            html += '<option value="' + VH_MODEL_ALIAS_TITLE + '"' +
                (cur === VH_MODEL_ALIAS_TITLE ? ' selected' : '') + '>回名模型（' +
                escapeHtml(titleLabel) + '）</option>';
            html += '<option value="' + VH_MODEL_ALIAS_DICT + '"' +
                (cur === VH_MODEL_ALIAS_DICT ? ' selected' : '') + '>字典模型（' +
                escapeHtml(dictLabel) + '）</option>';
            html += models.map(m => {
                const id = m.id || m;
                const label = (VH_PINYIN_MODELS.has(id) ? '拼 ' : '') +
                    vhChunkModelLabel(id);
                return '<option value="' + escapeHtml(id) + '"' +
                    (id === cur ? ' selected' : '') + '>' + escapeHtml(label) + '</option>';
            }).join('');
            if (cur && cur !== VH_MODEL_ALIAS_TITLE && cur !== VH_MODEL_ALIAS_DICT
                    && !models.some(m => (m.id || m) === cur)) {
                html += '<option value="' + escapeHtml(cur) + '" selected>' +
                    escapeHtml(cur) + '</option>';
            }
            return html;
        }

        function vhVoiceModelCapability(type) {
            if (type === 'custom') return 'preset';
            if (type === 'design') return 'design';
            if (type === 'lora' || type === 'builtin_lora') return 'lora';
            return 'clone';
        }

        function vhModelSupportsCapability(model, cap) {
            const caps = (model && model.capabilities) || {};
            const id = String((model && (model.id || model)) || '');
            if (cap === 'lora') {
                if (caps.lora || caps.lora_peft) return true;
                if (Object.prototype.hasOwnProperty.call(caps, 'lora') ||
                    Object.prototype.hasOwnProperty.call(caps, 'lora_peft')) {
                    return false;
                }
                return ['voxcpm2', 'qwen3-tts'].includes(id);
            }
            if (caps && Object.prototype.hasOwnProperty.call(caps, cap)) {
                return !!caps[cap];
            }
            if (cap === 'preset') return /^qwen/i.test(id);
            if (cap === 'design') {
                return !!(model && model.design) ||
                    ['cosyvoice3', 'moss-vg', 'qwen3-tts', 'breeze-tts', 'voxcpm2'].includes(id);
            }
            return true;
        }

        async function vhLoadLoraAdapters() {
            const list = document.getElementById('ve-lora-adapters');
            const hint = document.getElementById('ve-lora-hint');
            if (!list) return;
            const model = vhVoiceModelPrimary() || 'voxcpm2';
            try {
                const data = await API.get('/api/tts/lora?model=' +
                    encodeURIComponent(model));
                const adapters = data.adapters || [];
                list.innerHTML = adapters.map(a =>
                    '<option value="' + escapeHtml(a.id) + '">' +
                    escapeHtml(a.id) + '</option>').join('');
                if (hint) {
                    hint.textContent = adapters.length
                        ? (model + ' 可用 adapter：' +
                            adapters.map(a => a.id).join('、'))
                        : (data.error || (model + ' 暂无 LoRA adapter'));
                }
            } catch (e) {
                if (hint) hint.textContent = '读取 adapter 失败：' +
                    (e.message || String(e));
            }
            vhUpdateLoraQwenFields();
        }

        function vhUpdateLoraQwenFields() {
            const box = document.getElementById('ve-lora-qwen');
            if (!box) return;
            const type = document.getElementById('ve-type').value;
            const model = vhVoiceModelPrimary();
            const show = (type === 'lora' || type === 'builtin_lora') &&
                model === 'qwen3-tts';
            box.style.display = show ? '' : 'none';
        }

        window.vhUploadLoraAdapter = async function () {
            const idEl = document.getElementById('ve-adapter');
            const fileEl = document.getElementById('ve-lora-file');
            const configEl = document.getElementById('ve-lora-config');
            const status = document.getElementById('ve-lora-upload-status');
            const adapterId = idEl ? idEl.value.trim() : '';
            const file = fileEl && fileEl.files && fileEl.files[0];
            const config = configEl && configEl.files && configEl.files[0];
            const model = vhVoiceModelPrimary() || 'voxcpm2';
            if (!adapterId) {
                showToast('先填写 adapter_id', 'warning');
                return;
            }
            if (!file || !config) {
                showToast('需要 adapter 权重和 config 两个文件', 'warning');
                return;
            }
            const form = new FormData();
            form.append('model', model);
            form.append('adapter_id', adapterId);
            form.append('overwrite', 'false');
            form.append('file', file);
            form.append('config', config);
            if (model === 'qwen3-tts') {
                const embEl = document.getElementById('ve-lora-speaker-embedding');
                const emb = embEl && embEl.files && embEl.files[0];
                if (!emb) {
                    showToast('Qwen3-TTS 还需要 speaker_embedding.safetensors', 'warning');
                    return;
                }
                form.append('speaker_embedding', emb);
                const ttsCfgEl = document.getElementById('ve-lora-tts-config');
                const ttsCfg = ttsCfgEl && ttsCfgEl.files && ttsCfgEl.files[0];
                if (ttsCfg) form.append('tts_config', ttsCfg);
                const scaleEl = document.getElementById('ve-lora-scale');
                if (scaleEl && scaleEl.value) form.append('lora_scale', scaleEl.value);
                const speakerEl = document.getElementById('ve-lora-speaker');
                if (speakerEl && speakerEl.value.trim()) {
                    form.append('speaker', speakerEl.value.trim());
                }
            }
            if (status) status.textContent = '上传中…';
            try {
                const res = await fetch('/api/tts/lora/upload', {method: 'POST', body: form});
                const data = await res.json().catch(() => ({}));
                if (!res.ok) {
                    const detail = typeof data.detail === 'string'
                        ? data.detail : JSON.stringify(data.detail || data);
                    throw new Error(detail || ('HTTP ' + res.status));
                }
                if (status) status.textContent = '已上传：' + (data.id || adapterId);
                showToast('LoRA adapter 已上传', 'success');
                vhLoadLoraAdapters();
            } catch (e) {
                if (status) status.textContent = '上传失败：' + (e.message || String(e));
                showToast('上传失败：' + (e.message || String(e)), 'error');
            }
        };

        window.vhDeleteLoraAdapter = async function () {
            const idEl = document.getElementById('ve-adapter');
            const status = document.getElementById('ve-lora-upload-status');
            const adapterId = idEl ? idEl.value.trim() : '';
            if (!adapterId) {
                showToast('先填写 adapter_id', 'warning');
                return;
            }
            if (!await showConfirm('删除 LoRA adapter「' + adapterId +
                    '」？正在使用的 adapter 不能删。')) return;
            const model = vhVoiceModelPrimary() || 'voxcpm2';
            if (status) status.textContent = '删除中…';
            try {
                const res = await fetch('/api/tts/lora/' +
                    encodeURIComponent(adapterId) + '?model=' +
                    encodeURIComponent(model), {method: 'DELETE'});
                const data = await res.json().catch(() => ({}));
                if (!res.ok) {
                    const detail = typeof data.detail === 'string'
                        ? data.detail : JSON.stringify(data.detail || data);
                    throw new Error(detail || ('HTTP ' + res.status));
                }
                if (status) status.textContent = '已删除：' + adapterId;
                showToast('LoRA adapter 已删除', 'success');
                if (idEl && idEl.value.trim() === adapterId) idEl.value = '';
                vhLoadLoraAdapters();
            } catch (e) {
                if (status) status.textContent = '删除失败：' + (e.message || String(e));
                showToast('删除失败：' + (e.message || String(e)), 'error');
            }
        };

        window.vhUnloadLoraAdapter = async function () {
            const idEl = document.getElementById('ve-adapter');
            const status = document.getElementById('ve-lora-upload-status');
            const adapterId = idEl ? idEl.value.trim() : '';
            if (!adapterId) {
                showToast('先填写 adapter_id', 'warning');
                return;
            }
            const model = vhVoiceModelPrimary() || 'voxcpm2';
            if (status) status.textContent = '卸载中…';
            try {
                await API.post('/api/tts/lora/unload',
                    {model: model, adapter_id: adapterId});
                if (status) status.textContent = '已卸载：' + adapterId;
                showToast('LoRA adapter 已卸载，可删除', 'success');
                vhLoadLoraAdapters();
            } catch (e) {
                if (status) status.textContent = '卸载失败：' + (e.message || String(e));
                showToast('卸载失败：' + (e.message || String(e)), 'error');
            }
        };

        function vhVoiceModelInputs() {
            const box = document.getElementById('ve-model-list');
            return box ? Array.from(box.querySelectorAll('input[type="checkbox"]')) : [];
        }

        function vhVoiceModelSelected() {
            const inputs = vhVoiceModelInputs();
            const checked = new Set(inputs
                .filter(el => el.checked && el.value)
                .map(el => el.value));
            const ordered = VH_EDIT_MODEL_ORDER.filter(v => v && checked.has(v));
            inputs.forEach(el => {
                if (el.checked && el.value && !ordered.includes(el.value)) {
                    ordered.push(el.value);
                }
            });
            return ordered;
        }

        function vhVoiceModelPrimary() {
            const inputs = vhVoiceModelInputs();
            if (inputs.some(el => el.checked && !el.value)) return '';
            const selected = vhVoiceModelSelected();
            return selected.length ? selected[0] : '';
        }

        function vhVoiceModelHintText(type) {
            const cap = vhVoiceModelCapability(type || 'clone');
            const capText = cap === 'preset'
                ? '预置音色只列出 Qwen 模型'
                : (cap === 'design'
                    ? '音色设计只列出支持设计的模型'
                    : (cap === 'lora'
                        ? 'LoRA 音色只列出支持 LoRA 的模型（VoxCPM2 / Qwen3-TTS），且只能选一个'
                        : '克隆音色只列出支持克隆的模型'));
            if (cap === 'lora') {
                return '该角色普通正文使用的模型；' + capText +
                    '；adapter 与模型绑定。回名、字典命中仍按各自模型。';
            }
            return '该角色普通正文使用的模型；' + capText +
                '。可勾选多个模型混音：第一个勾选的模型为主模型，其余各合成一遍后按延迟和音量叠加。' +
                '回名、字典命中仍按各自模型。';
        }

        function vhUpdateVoiceModelHint(type) {
            const label = document.getElementById('ve-model-label');
            const icon = document.getElementById('ve-model-hint-icon');
            const text = vhVoiceModelHintText(type || document.getElementById('ve-type').value);
            if (label) label.title = text;
            if (icon) icon.title = text;
        }

        function vhUpdateModelMixRow() {
            const row = document.getElementById('ve-model-mix-row');
            if (!row) return;
            const type = document.getElementById('ve-type').value;
            const selected = vhVoiceModelSelected();
            const show = selected.length >= 2 && type !== 'lora' && type !== 'builtin_lora';
            row.classList.toggle('d-none', !show);
            const count = document.getElementById('ve-model-selected-count');
            if (count) {
                count.textContent = '已选 ' + selected.length + ' 个模型' +
                    (selected.length >= 2 ? '，第一个勾选的为主模型' : '');
            }
        }

        window.vhVoiceModelToggle = function (input) {
            const type = document.getElementById('ve-type').value;
            const inputs = vhVoiceModelInputs();
            if (input.value === '') {
                if (input.checked) {
                    inputs.forEach(el => {
                        if (el !== input) el.checked = false;
                    });
                    VH_EDIT_MODEL_ORDER = [];
                }
            } else if (input.checked) {
                inputs.forEach(el => {
                    if (el !== input && !el.value) el.checked = false;
                });
                if (type === 'lora' || type === 'builtin_lora') {
                    inputs.forEach(el => {
                        if (el !== input && el.value) el.checked = false;
                    });
                }
                VH_EDIT_MODEL_ORDER = VH_EDIT_MODEL_ORDER
                    .filter(v => v !== input.value && v !== '');
                VH_EDIT_MODEL_ORDER.push(input.value);
            } else {
                VH_EDIT_MODEL_ORDER = VH_EDIT_MODEL_ORDER
                    .filter(v => v !== input.value);
            }
            vhUpdateModelMixRow();
            if (type === 'lora' || type === 'builtin_lora') {
                const adapter = document.getElementById('ve-adapter');
                if (adapter) adapter.value = '';
                vhUpdateLoraQwenFields();
                vhLoadLoraAdapters();
            }
        };

        async function vhPopulateVoiceModelList(current, type) {
            const box = document.getElementById('ve-model-list');
            if (!box) return;
            let models = (window._allTtsModels && window._allTtsModels.length)
                ? window._allTtsModels
                : ((window._chunkModels && window._chunkModels.length)
                    ? window._chunkModels : []);
            if (!window._chunkModelsLoaded && typeof vhLoadChunkModels === 'function') {
                try { await vhLoadChunkModels(); } catch (e) { /* ignore */ }
                models = (window._allTtsModels && window._allTtsModels.length)
                    ? window._allTtsModels
                    : ((window._chunkModels && window._chunkModels.length)
                        ? window._chunkModels : []);
            }
            if (!models.length) models = VH_MODEL_FALLBACK;
            const cap = vhVoiceModelCapability(type || 'clone');
            const filtered = models.filter(m => vhModelSupportsCapability(m, cap));
            const globalId = String(VH_TTS_CURRENT_MODEL || '').trim();
            const globalModel = models.find(m => (m.id || m) === globalId);
            const defaultAllowed = cap !== 'lora' && (cap === 'preset'
                ? (!!globalModel && vhModelSupportsCapability(globalModel, cap))
                : (!globalModel || vhModelSupportsCapability(globalModel, cap)));

            const wanted = Array.isArray(current)
                ? current.map(x => String(x || '').trim()).filter(Boolean)
                : (String(current || '').trim() ? [String(current || '').trim()] : []);
            const validWanted = wanted.filter(id =>
                filtered.some(m => (m.id || m) === id));
            let checks = [];
            if (validWanted.length) {
                checks = validWanted;
            } else if (defaultAllowed) {
                checks = [''];
            } else if (filtered.length) {
                const preferred = cap === 'lora'
                    ? (filtered.find(m => (m.id || m) === 'voxcpm2') || filtered[0])
                    : filtered[0];
                checks = [String((preferred && (preferred.id || preferred)) || '')];
            }
            if ((cap === 'lora' || cap === 'builtin_lora') && checks.length > 1) {
                checks = [checks[0]];
            }

            let html = '';
            if (defaultAllowed) {
                html += '<div class="form-check"><input class="form-check-input" type="checkbox" ' +
                    'id="ve-model-opt-default" value="" onchange="vhVoiceModelToggle(this)">' +
                    '<label class="form-check-label" for="ve-model-opt-default">默认（跟随全局 TTS 模型：' +
                    escapeHtml(vhChunkModelLabel(globalId) || '未设置') + '）</label></div>';
            }
            html += filtered.map((m, i) => {
                const id = m.id || m;
                const label = (VH_PINYIN_MODELS.has(id) ? '拼 ' : '') +
                    vhChunkModelLabel(id) + (m.desc ? ' · ' + m.desc : '');
                return '<div class="form-check"><input class="form-check-input" type="checkbox" ' +
                    'id="ve-model-opt-' + i + '" value="' + escapeHtml(id) + '" ' +
                    'onchange="vhVoiceModelToggle(this)">' +
                    '<label class="form-check-label" for="ve-model-opt-' + i + '">' +
                    escapeHtml(label) + '</label></div>';
            }).join('');
            if (!html) html = '<div class="text-muted small">没有支持该类型的模型</div>';
            box.innerHTML = html;
            vhVoiceModelInputs().forEach(el => {
                el.checked = checks.includes(el.value);
            });
            VH_EDIT_MODEL_ORDER = checks.filter(v => v && v !== '');
            vhUpdateVoiceModelHint(type);
            vhUpdateModelMixRow();
        }

        async function vhLoadChunkModels() {
            if (window._chunkModelsLoaded) return;
            try {
                const data = await API.get('/api/tts/models');
                const all = data.models || [];
                window._allTtsModels = all;
                window._chunkModels = all.filter(m => !m.design_only);
            } catch (e) {
                window._allTtsModels = [];
                window._chunkModels = [];
            }
            window._chunkModelsLoaded = true;
            const chunks = (typeof editorFilteredChunks !== 'undefined' && editorFilteredChunks)
                ? editorFilteredChunks : [];
            document.querySelectorAll('.chunk-model-select').forEach(sel => {
                const cur = sel.value;
                const id = parseInt(sel.dataset.chunkId, 10);
                const chunk = chunks.find(c => c.id === id) || null;
                sel.innerHTML = vhChunkModelOptionsHtml(cur, chunk);
                sel.title = vhChunkModelHint(chunk);
                sel.disabled = vhChunkModelDisabled(chunk);
            });
        }

        window.vhSetChunkModel = async (id, value) => {
            try {
                await API.post(`/api/chunks/${id}`, {model: value});
                showToast(value ? ('模型已切换：' + (VH_MODEL_LABELS[value] || value))
                                : '已恢复默认模型，需重新生成', 'info');
                await loadChunks(false);
            } catch (e) {
                showToast('保存模型失败：' + (e.message || String(e)), 'error');
            }
        };

        window.vhSaveEditorChunks = async () => {
            const group = editorPageGroups[editorPage];
            if (!group || group.chapter == null) {
                showToast('当前没有可保存的章节', 'warning');
                return;
            }
            const chapter = group.chapter;
            const draft = vhDraftFor(chapter, group.chunks);
            // 保存前把当前可见行里还没触发 change 的输入同步进草稿
            document.querySelectorAll('#chunks-table-body .chunk-row').forEach(row => {
                const id = parseInt(row.dataset.id, 10);
                const chunk = draft.chunks.find(c => c.id === id);
                if (!chunk) return;
                const text = row.querySelector('.chunk-text');
                const instruct = row.querySelector('.chunk-instruct');
                const model = row.querySelector('.chunk-model-select');
                const pause = row.querySelector('.chunk-pause-after');
                if (text) chunk.text = text.value;
                if (instruct) chunk.instruct = instruct.value;
                if (model) chunk.model = model.value;
                if (pause) chunk.pause_after = pause.value === '' ? null : parseInt(pause.value, 10);
            });
            const payload = draft.chunks.map(c => ({
                id: c.id > 0 ? c.id : null,
                speaker: c.speaker || '',
                text: c.text || '',
                instruct: c.instruct || '',
                model: c.model || '',
                locked: !!c.locked,
                pause_after: (c.pause_after === undefined ? null : c.pause_after),
                chapter_title: c.chapter_title || ''
            }));
            try {
                const r = await API.post(`/api/chapters/${chapter}/chunks/save`, {chunks: payload});
                // 保存会全量重建 ID，其他章节的草稿 ID 也会失效，统一清掉
                editorDrafts.clear();
                showToast(`第 ${chapter} 章已保存：${r.saved || payload.length} 段`, 'success');
                await loadChunks(true);
            } catch (e) {
                showToast('保存失败：' + (e.message || String(e)), 'error');
            }
        };

        window.vhResetCurrentChapter = async () => {
            const group = editorPageGroups[editorPage];
            const chapter = group ? group.chapter : null;
            if (chapter == null) { showToast('当前没有可重置的章节', 'warning'); return; }
            const draft = editorDrafts.get(chapter);
            if (draft && draft.dirty &&
                !await showConfirm('本章有未保存的修改，重置会放弃这些修改，继续？')) return;
            if (!await showConfirm(`重置第 ${chapter} 章的全部分段音频？旧音频会被删除，状态变为 pending。`)) return;
            try {
                const r = await API.post(`/api/chapters/${chapter}/reset`, {});
                editorDrafts.delete(chapter);
                showToast(`第 ${chapter} 章已重置：${r.reset || 0} 段`, 'success');
                await loadChunks(true);
            } catch (e) {
                showToast('重置失败：' + (e.message || String(e)), 'error');
            }
        };

        vhLoadChunkModels();

        // STEP 05 自动刷新：渲染任务运行期间轮询状态，结束后再刷一次
        let vhLastAudioRunning = false;
        async function vhEditorAutoRefresh() {
            if (typeof VH_STEP === 'undefined' || VH_STEP !== 5) return;
            const tab = document.getElementById('editor-tab');
            if (!tab || tab.style.display === 'none') return;
            const active = document.activeElement;
            if (active && (active.id === 'editor-jump-chapter'
                    || active.id === 'editor-chapter-scope'
                    || active.id === 'editor-char-limit')) {
                return; // 正在选章节/字数筛选时不刷新，避免下拉被重置
            }
            if (active && active.closest && active.closest('#chunks-table-body')
                && ['TEXTAREA', 'INPUT', 'SELECT'].includes(active.tagName)) {
                return; // 正在输入时不刷新，避免打断
            }
            try {
                const st = await API.get('/api/status/audio');
                const running = !!st.running;
                vhSetEditorChapterSelectEnabled(!running);
                const force = Date.now() < (window._vhEditorRefreshUntil || 0);
                if (running || vhLastAudioRunning || force) {
                    await loadChunks(false);
                }
                vhLastAudioRunning = running;
            } catch (e) { /* ignore */ }
        }
        setInterval(vhEditorAutoRefresh, 3000);

        function renderEditorChunks(allChunks, chunks, forceFullRedraw = false) {
            const tbody = document.getElementById('chunks-table-body');
            if (!tbody) return;
            if (allChunks.length === 0) {
                tbody.innerHTML = '<tr><td colspan="7" class="text-center">No chunks found. Please generate script first.</td></tr>';
                cachedChunks = [];
                editorPageGroups = [];
                vhUpdateEditorPageInfo(0);
                return;
            }
            if (chunks.length === 0) {
                tbody.innerHTML = '<tr><td colspan="7" class="text-center text-muted">当前章节范围没有音频分段</td></tr>';
                cachedChunks = [];
                editorPageGroups = [];
                vhUpdateEditorPageInfo(0);
                return;
            }

            editorFilteredChunks = chunks;
            let editorGroups = vhBuildEditorGroups(chunks);
            const prevPageGroup = editorPageGroups[editorPage];
            const currentChapter = prevPageGroup ? prevPageGroup.chapter : null;
            if (editorCharLimit) {
                editorGroups = editorGroups.filter(g => {
                    let src = g.chunks;
                    if (g.chapter != null && g.chapter === currentChapter &&
                            editorDrafts.has(g.chapter)) {
                        src = editorDrafts.get(g.chapter).chunks;
                    }
                    return src.some(vhChunkMatchesCharLimit);
                });
                if (!editorGroups.length) {
                    editorPageGroups = [];
                    tbody.innerHTML = '<tr><td colspan="7" class="text-center text-muted">' +
                        '没有字数小于 ' + editorCharLimit + ' 的分段</td></tr>';
                    cachedChunks = [];
                    vhUpdateEditorPageInfo(0, 0);
                    return;
                }
            }
            editorPageGroups = editorGroups;
            if (editorPage >= editorPageGroups.length) editorPage = editorPageGroups.length - 1;
            if (editorPage < 0) editorPage = 0;
            const pageGroup = editorPageGroups[editorPage];
            let pageChunks = pageGroup.chunks;
            if (pageGroup.chapter != null) {
                pageChunks = vhDraftFor(pageGroup.chapter, pageGroup.chunks).chunks;
            }
            const displayChunks = editorCharLimit
                ? pageChunks.filter(vhChunkMatchesCharLimit)
                : pageChunks;

            const completed = chunks.filter(c => c.status === 'done').length;
            const total = chunks.length;
            const percentage = total > 0 ? Math.round((completed / total) * 100) : 0;
            if (total > 0 && completed === total) {
                if (window._vhChunkCompleteFlag !== true) {
                    window._vhChunkCompleteFlag = true;
                    if (typeof vhLoadNovels === 'function') vhLoadNovels();
                }
            } else {
                window._vhChunkCompleteFlag = false;
            }
            const progressBar = document.getElementById('full-progress-bar');
            if (progressBar) {
                progressBar.style.width = `${percentage}%`;
                progressBar.title = `${percentage}% (${completed}/${total})`;
                progressBar.innerText = '';
            }
            vhUpdateEditorPageInfo(total, displayChunks.length);
            if (!displayChunks.length) {
                tbody.innerHTML = '<tr><td colspan="7" class="text-center text-muted">' +
                    '当前章节没有字数小于 ' + editorCharLimit + ' 的分段</td></tr>';
                cachedChunks = [];
                return;
            }

            if (!forceFullRedraw && (isPlayingSequence || isAudioPlaying())) {
                displayChunks.forEach(chunk => updateChunkRow(chunk));
                cachedChunks = displayChunks;
                if (chunks.some(c => c.status === 'generating')) {
                    setTimeout(() => loadChunks(false), 2000);
                }
                return;
            }

            const canIncrement = !forceFullRedraw &&
                                cachedChunks.length === displayChunks.length &&
                                tbody.children.length === displayChunks.length;

            if (canIncrement) {
                displayChunks.forEach((chunk, i) => {
                    const cached = cachedChunks[i];
                    if (!cached || cached.status !== chunk.status || cached.audio_path !== chunk.audio_path) {
                        updateChunkRow(chunk);
                    }
                });
            } else {
                tbody.innerHTML = displayChunks.map(chunk => {
                    const statusColor = chunk.status === 'done' ? 'success' :
                                      chunk.status === 'generating' ? 'warning' :
                                      chunk.status === 'error' ? 'danger' : 'secondary';

                    const playButton = chunk.audio_path ?
                        `<button class="btn btn-sm btn-outline-primary chunk-play-btn" data-src="/${escapeHtml(chunk.audio_path)}" onclick="vhPlayChunk(${chunk.id}, this)" title="播放该分段音频"><i class="fas fa-play"></i> 播放</button>` :
                        `<button class="btn btn-sm btn-outline-secondary chunk-play-btn" disabled title="暂无音频"><i class="fas fa-play"></i> 播放</button>`;

                    const actionArea = chunk.status === 'generating' ?
                        `<div class="progress" style="width: 100px; height: 20px;">
                            <div class="progress-bar progress-bar-striped progress-bar-animated bg-warning" role="progressbar" style="width: 100%"></div>
                         </div>` + playButton :
                        `<button class="btn btn-sm btn-outline-primary" onclick="generateChunk(${chunk.id})"><i class="fas fa-wand-magic-sparkles"></i> 生成</button>` +
                        `<button class="btn btn-sm btn-outline-secondary" onclick="vhLibraryAddFromChunk(${chunk.id})" title="把该角色参考音加入资源库音色"><i class="fas fa-box-archive"></i> 入库</button>` +
                        playButton;

                    return `
                        <tr data-id="${chunk.id}" class="chunk-row" onclick="vhSelectChunkRow(event, ${chunk.id})">
                            <td class="text-center align-middle" style="white-space:nowrap;">
                                <div class="form-check form-switch chunk-lock-switch" title="锁定后，全部重新生成和批量渲染会跳过此分段">
                                    <input class="form-check-input" type="checkbox" ${chunk.locked ? 'checked' : ''}
                                           onchange="vhToggleChunkLock(${chunk.id}, this.checked)">
                                </div>
                                <div class="chunk-row-buttons">
                                    <button class="chunk-action-btn chunk-toggle-btn" onclick="toggleChunkExpand(this)" title="展开 / 收起"><i class="fas fa-chevron-down"></i></button>
                                    <button class="chunk-action-btn" onclick="insertChunkAfter(${chunk.id})" title="在下方插入一行"><i class="fas fa-plus"></i></button>
                                    <button class="chunk-action-btn" onclick="deleteChunk(${chunk.id})" title="删除此行"><i class="fas fa-trash" style="color:#dc3545;"></i></button>
                                </div>
                            </td>
                            <td>
                                ${buildSpeakerSelect(chunk)}
                                ${typeof chunkVolumeHtml === 'function' ? chunkVolumeHtml(chunk) : ''}
                            </td>
                            <td class="small text-muted">${chunk.chapter != null ? ('第 ' + chunk.chapter + ' 章') : '—'}${vhDictBadgeHtml(chunk)}</td>
                            <td><textarea class="form-control form-control-sm chunk-text" rows="2" onchange="updateEditorChunk(${chunk.id}, 'text', this.value)">${escapeHtml(chunk.text)}</textarea></td>
                            <td>
                                <textarea class="form-control form-control-sm chunk-instruct" rows="2" onchange="updateEditorChunk(${chunk.id}, 'instruct', this.value)" title="Short TTS direction (3-8 words)">${escapeHtml(chunk.instruct || '')}</textarea>
                                <div class="chunk-pause-row d-none mt-1 align-items-center gap-1">
                                    <small class="text-muted text-nowrap">Pause after (ms):</small>
                                    <input type="number" class="form-control form-control-sm chunk-pause-after" style="width:80px;" value="${chunk.pause_after ?? ''}" placeholder="default" min="0" step="50" onchange="updateEditorChunk(${chunk.id}, 'pause_after', this.value === '' ? null : parseInt(this.value))">
                                </div>
                            </td>
                            <td>
                                <span class="badge bg-${statusColor}">${escapeHtml(chunk.status)}</span>
                                <select class="form-select form-select-sm mt-1 chunk-model-select"
                                        data-chunk-id="${chunk.id}"
                                        title="${escapeHtml(vhChunkModelHint(chunk))}"
                                        ${vhChunkModelDisabled(chunk) ? 'disabled' : ''}
                                        onchange="vhChunkModelChange(${chunk.id}, this.value)">
                                    ${vhChunkModelOptionsHtml(chunk.model || '', chunk)}
                                </select>
                            </td>
                            <td>
                                <div class="d-flex align-items-center gap-2 chunk-action-row">
                                    ${actionArea}
                                </div>
                            </td>
                        </tr>
                    `;
                }).join('');
            }

            if (selectedChunkId !== null) {
                const selectedRow = tbody.querySelector(
                    '.chunk-row[data-id="' + selectedChunkId + '"]');
                if (selectedRow) selectedRow.classList.add('is-selected');
            }
            cachedChunks = displayChunks;
            if (chunks.some(c => c.status === 'generating')) {
                setTimeout(() => loadChunks(false), 2000);
            }
        }

        async function loadChunks(forceFullRedraw = false) {
            const tbody = document.getElementById('chunks-table-body');
            if (tbody.children.length === 0 || (tbody.children.length === 1 && tbody.children[0].children.length === 1)) {
                tbody.innerHTML = '<tr><td colspan="7" class="text-center">Loading chunks...</td></tr>';
                forceFullRedraw = true;
            }
            const prevGroup = editorPageGroups[editorPage];
            const prevChapter = prevGroup ? prevGroup.chapter : null;
            try {
                const allChunks = await API.get('/api/chunks');
                editorAllChunks = allChunks;
                populateEditorChapterOptions(allChunks);
                const chunks = filterEditorChunks(allChunks);
                updateEditorScopeInfo(allChunks, chunks);
                renderEditorChunks(allChunks, chunks, forceFullRedraw);
                // 自动刷新时保持在当前章节页，不跳回第一页
                if (prevChapter != null) {
                    const idx = editorPageGroups.findIndex(g => g.chapter === prevChapter);
                    if (idx >= 0 && idx !== editorPage) {
                        editorPage = idx;
                        renderEditorChunks(allChunks, chunks, true);
                    }
                } else {
                    // 整页刷新后恢复上次所在章节
                    const saved = vhSavedEditorChapter();
                    if (saved != null) {
                        const idx = editorPageGroups.findIndex(g => g.chapter === saved);
                        if (idx >= 0 && idx !== editorPage) {
                            editorPage = idx;
                            renderEditorChunks(allChunks, chunks, true);
                        }
                    }
                }
                vhPersistEditorChapter();
            } catch (e) {
                console.error("Error loading chunks:", e);
            }
        }

        window.toggleChunkExpand = (btn) => {
            const row = btn.closest('tr');
            const expanding = !row.classList.contains('expanded');
            row.classList.toggle('expanded');

            row.querySelectorAll('.chunk-text, .chunk-instruct').forEach(ta => {
                if (expanding) {
                    // Auto-size to content
                    ta.style.height = 'auto';
                    ta.style.height = ta.scrollHeight + 'px';
                    ta.style.overflow = 'visible';
                } else {
                    // Collapse back to 2 rows
                    ta.style.height = '';
                    ta.style.overflow = '';
                }
            });

            // Show/hide pause_after control
            row.querySelectorAll('.chunk-pause-row').forEach(el => {
                if (expanding) {
                    el.classList.remove('d-none');
                    el.classList.add('d-flex');
                } else {
                    el.classList.remove('d-flex');
                    el.classList.add('d-none');
                }
            });

        };

        window.insertChunkAfter = async (id) => {
            const draft = vhCurrentDraft();
            if (!draft) { showToast('当前章节不可编辑', 'warning'); return; }
            const idx = draft.chunks.findIndex(c => c.id === id);
            if (idx < 0) return;
            const src = draft.chunks[idx];
            const newId = -Date.now();
            draft.chunks.splice(idx + 1, 0, {
                id: newId,
                speaker: src.speaker || 'NARRATOR',
                text: '',
                instruct: src.instruct || '',
                model: src.model || '',
                status: 'pending',
                audio_path: null,
                chapter: src.chapter,
                chapter_title: src.chapter_title || ''
            });
            draft.dirty = true;
            renderEditorChunks(editorAllChunks, editorFilteredChunks, true);
            showToast('已新增草稿分段，点“保存”后生效', 'info');
        };

        window.deleteChunk = async (id) => {
            const draft = vhCurrentDraft();
            if (!draft) { showToast('当前章节不可编辑', 'warning'); return; }
            const idx = draft.chunks.findIndex(c => c.id === id);
            if (idx < 0) return;
            draft.chunks.splice(idx, 1);
            draft.dirty = true;
            renderEditorChunks(editorAllChunks, editorFilteredChunks, true);
            showToast('已从草稿删除，点“保存”后生效', 'info');
        };

        window.stopOthers = (id) => {
            if (isPlayingSequence) return; // Sequence player handles its own logic
            document.querySelectorAll('audio').forEach(audio => {
                if (audio.dataset.id != id) {
                    audio.pause();
                }
            });
        };

        window.playSequence = async () => {
            isPlayingSequence = true;
            const btn = document.getElementById('btn-play-seq');
            btn.innerHTML = '<i class="fas fa-stop me-1"></i>Stop';
            btn.onclick = stopSequence;
            btn.classList.replace('btn-primary', 'btn-danger');

            const audios = Array.from(document.querySelectorAll('.chunk-audio'));
            if (audios.length === 0) {
                stopSequence();
                return;
            }

            let currentIndex = 0;

            const playNext = () => {
                if (!isPlayingSequence) return;

                // Find next valid audio
                while (currentIndex < audios.length) {
                    const audio = audios[currentIndex];
                    if (audio.getAttribute('src')) {
                        break;
                    }
                    currentIndex++;
                }

                if (currentIndex >= audios.length) {
                    stopSequence();
                    return;
                }

                const audio = audios[currentIndex];
                const tr = audio.closest('tr');

                // Visual feedback
                document.querySelectorAll('tr').forEach(r => r.classList.remove('table-primary'));
                tr.classList.add('table-primary');
                tr.scrollIntoView({ behavior: 'smooth', block: 'center' });

                const playPromise = audio.play();

                if (playPromise !== undefined) {
                    playPromise.catch(e => {
                        console.log("Play failed (empty or skipped):", e);
                        // If play fails, move next
                        currentIndex++;
                        playNext();
                    });
                }

                audio.onended = () => {
                    currentIndex++;
                    playNext();
                };

                audio.onerror = () => {
                     console.log("Audio error, skipping");
                     currentIndex++;
                     playNext();
                }
            };

            playNext();
        };

        window.stopSequence = () => {
            isPlayingSequence = false;
            document.querySelectorAll('audio').forEach(a => {
                a.pause();
                a.currentTime = 0;
                a.onended = null;
            });
            document.querySelectorAll('tr').forEach(r => r.classList.remove('table-primary'));

            const btn = document.getElementById('btn-play-seq');
            if (btn) {
                btn.innerHTML = '<i class="fas fa-play me-1"></i>Play Sequence';
                btn.onclick = playSequence;
                btn.classList.replace('btn-danger', 'btn-primary');
            }
        };

        window.updateChunk = async (id, field, value) => {
            try {
                const data = {};
                data[field] = value;
                await API.post(`/api/chunks/${id}`, data);
                // Don't reload entire table to preserve focus, but maybe update status badge if needed
                // For now, next loadChunks will show updated status (pending)
            } catch (e) {
                console.error("Update failed", e);
                showToast("Failed to update chunk", 'error');
            }
        };

        // Save all pending edits from a row before generation
        async function saveRowEdits(id) {
            const tr = document.querySelector(`tr[data-id="${id}"]`);
            if (!tr) return;

            const inputs = tr.querySelectorAll('input, textarea');
            const data = {};

            inputs.forEach(input => {
                const changeHandler = input.getAttribute('onchange');
                if (changeHandler) {
                    // Extract field name from onchange="updateChunk(id, 'field', this.value)"
                    const match = changeHandler.match(/updateChunk\(\d+,\s*'(\w+)'/);
                    if (match) {
                        data[match[1]] = input.value;
                    }
                }
            });

            // Coerce pause_after: empty string means clear the override
            if ('pause_after' in data) {
                data.pause_after = data.pause_after === '' ? null : parseInt(data.pause_after);
            }

            // Save all fields at once
            if (Object.keys(data).length > 0) {
                console.log(`Saving chunk ${id} with data:`, data);
                await API.post(`/api/chunks/${id}`, data);
                console.log(`Chunk ${id} saved successfully`);
            }
        }

        window.generateChunk = async (id) => {
            try {
                // First, save any pending edits in this row
                await saveRowEdits(id);

                // Skip empty lines
                const tr = document.querySelector(`tr[data-id="${id}"]`);
                if (tr) {
                    const textArea = tr.querySelector('.chunk-text');
                    if (textArea && !textArea.value.trim()) {
                        showToast('Cannot generate audio for an empty line', 'error');
                        return;
                    }
                }

                // Optimistic UI update
                if (tr) {
                    const statusBadge = tr.querySelector('.badge');
                    statusBadge.className = 'badge bg-warning';
                    statusBadge.innerText = 'generating';

                    // Replace button with progress bar
                    const container = tr.querySelector('.d-flex');
                    const btn = container.querySelector('button');
                    if (btn) {
                         const progressBar = document.createElement('div');
                         progressBar.className = 'progress';
                         progressBar.style.width = '100px';
                         progressBar.style.height = '20px';
                         progressBar.innerHTML = '<div class="progress-bar progress-bar-striped progress-bar-animated bg-warning" role="progressbar" style="width: 100%"></div>';
                         container.replaceChild(progressBar, btn);
                    }
                }

                const qcOn = (typeof vhQcEnabled === 'function' ? vhQcEnabled() : true) ? 1 : 0;
                await API.post(`/api/chunks/${id}/generate?qc=${qcOn}`, {});
                window._vhEditorRefreshUntil = Date.now() + 20000;

                // Start polling with incremental updates (no full redraw)
                setTimeout(() => loadChunks(false), 1000);
            } catch (e) {
                showToast("Failed to start generation: " + e.message, 'error');
                loadChunks(true); // Revert UI with full redraw
            }
        };

        window.vhDictCheckAll = async function () {
            if (!await showConfirm('对全书执行字典检查？只标记，不生成音频。')) return;
            showToast('字典检查中…', 'info', 5000);
            try {
                const r = await API.post('/api/pronunciation/check_all', {});
                showToast('字典检查完成：命中 ' + r.hit_chunks + ' 段（橙 ' +
                    r.orange + ' / 青 ' + r.cyan + '）', 'success', 9000);
                await loadChunks(true);
            } catch (e) {
                showToast('字典检查失败：' + (e.message || String(e)), 'error');
            }
        };

        window.vhSetTitleModel = async function (model) {
            if (!await showConfirm('把所有回名分段的模型设为 ' + model +
                    '？其余分段保持默认模型。')) return;
            try {
                const r = await API.post('/api/chunks/set_title_model', {model: model});
                showToast('已设置 ' + r.updated + ' 个回名分段为 ' + model, 'success', 5000);
                await loadChunks(true);
            } catch (e) {
                showToast('设置回名模型失败：' + (e.message || e), 'error');
            }
        };

        let VH_RENDER_POLL = null;

        function vhUpdateRenderProgress(st) {
            const el = document.getElementById('vh-render-progress');
            const row = document.getElementById('vh-render-progress-row');
            if (!el) return;
            if (!st || !st.running) {
                el.textContent = '';
                el.title = '';
                if (row) row.style.display = 'none';
                return;
            }
            const logs = st.logs || [];
            const line = logs.length ? logs[logs.length - 1] : '后台渲染中…';
            el.textContent = line;
            el.title = line;
            if (row) row.style.display = 'flex';
        }

        function vhStartRenderPoll() {
            if (VH_RENDER_POLL) clearInterval(VH_RENDER_POLL);
            VH_RENDER_POLL = setInterval(async () => {
                try {
                    const st = await API.get('/api/status/audio');
                    vhUpdateRenderProgress(st);
                    if (typeof applyRunButtonState === 'function') {
                        applyRunButtonState('audio', !!st.running);
                    }
                    if (!st.running) {
                        clearInterval(VH_RENDER_POLL);
                        VH_RENDER_POLL = null;
                        isRenderingAll = false;
                        cancelRender(true);
                        await loadChunks(true);
                        if (typeof vhLoadNovels === 'function') vhLoadNovels();
                        if (typeof vhUpdateStepHead === 'function') vhUpdateStepHead();
                    }
                } catch (e) { /* keep polling */ }
            }, 3000);
        }

        window.cancelRender = async (skipApi = false) => {
            if (VH_RENDER_POLL) {
                clearInterval(VH_RENDER_POLL);
                VH_RENDER_POLL = null;
            }
            isRenderingAll = false;
            vhSetEditorChapterSelectEnabled(true);
            if (typeof vhUpdateRenderProgress === 'function') {
                vhUpdateRenderProgress({running: false, logs: []});
            }
            const batchBtn = document.getElementById('btn-batch-fast');
            const regenBtn = document.getElementById('btn-regen-all');
            const cancelBtn = document.getElementById('btn-cancel-render');
            if (batchBtn) batchBtn.style.display = 'inline-block';
            if (regenBtn) regenBtn.style.display = 'inline-block';
            if (cancelBtn) cancelBtn.style.display = 'none';
            if (typeof vhUpdateGlobalStop === 'function') vhUpdateGlobalStop();
            if (!skipApi) {
                try {
                    showToast('正在停止渲染，在途分段会被丢弃…', 'info', 4000);
                    await API.post('/api/cancel_audio', {});
                    await loadChunks(false);
                } catch (e) { console.error('Cancel error:', e); }
            }
        };

        window.startRender = async (regenerateAll = false) => {
            if (isRenderingAll) return;
            const mode = regenerateAll ? 'all' : 'pending';
            if (regenerateAll && !await showConfirm(
                    '全部重新生成会重做已完成的分段（锁定的回名会跳过），继续？')) {
                return;
            }
            const payload = {
                mode: mode,
                qc: (typeof vhQcEnabled === 'function' ? vhQcEnabled() : true)
            };
            try {
                const r = await API.post('/api/generate_all', payload);
                if (r.status === 'nothing') {
                    showToast('没有需要渲染的分段', 'warning');
                    return;
                }
                isRenderingAll = true;
                vhSetEditorChapterSelectEnabled(false);
                showToast('已开始后台渲染：' + r.total + ' 段', 'success', 5000);
                if (typeof vhUpdateRenderProgress === 'function') {
                    vhUpdateRenderProgress({running: true, logs: []});
                }
                if (typeof vhUpdateGlobalStop === 'function') vhUpdateGlobalStop();
                vhStartRenderPoll();
            } catch (e) {
                showToast('启动渲染失败：' + (e.message || String(e)), 'error');
            }
        };

        window.renderAll = async (regenerateAll = false) => {
            isRenderingAll = true;
            document.getElementById('btn-batch-fast').style.display = 'none';
            const regenBtn = document.getElementById('btn-regen-all');
            if (regenBtn) regenBtn.style.display = 'none';
            document.getElementById('btn-cancel-render').style.display = 'inline-block';

            try {
                const chunks = filterEditorChunks(await API.get('/api/chunks'));
                const toProcess = (regenerateAll ? chunks : chunks.filter(c => c.status !== 'done'))
                    .filter(c => c.text && c.text.trim() && !c.locked);

                if (toProcess.length === 0) {
                    showToast("No non-empty chunks to render!", 'warning');
                    cancelRender(true);
                    return;
                }

                if (regenerateAll && !await showConfirm(`Regenerate all ${toProcess.length} non-empty chunks? This will replace existing audio.`)) {
                    cancelRender(true);
                    return;
                }

                // 本次要渲染的分段先全部重置为 pending，让整体进度从 0 开始
                await API.post('/api/chunks/mark_status', {
                    indices: toProcess.map(c => c.id), status: 'pending'
                });
                await loadChunks(false);

                // Mark all chunks as generating in UI
                const indices = toProcess.map(c => c.id);
                for (const id of indices) {
                    const tr = document.querySelector(`tr[data-id="${id}"]`);
                    if (tr) {
                        tr.classList.add('table-info');
                        const badge = tr.querySelector('.badge');
                        if (badge) {
                            badge.className = 'badge bg-warning';
                            badge.innerText = 'generating';
                        }
                    }
                }

                // Call batch endpoint for parallel processing
                const qcOn = (typeof vhQcEnabled === 'function' ? vhQcEnabled() : true);
                const response = await API.post('/api/generate_batch', { indices, qc: qcOn });
                console.log(`Batch generation started: ${response.total_chunks} chunks with ${response.workers} workers`);

                // Poll for completion
                const pollInterval = setInterval(async () => {
                    if (!isRenderingAll) {
                        clearInterval(pollInterval);
                        return;
                    }

                    try {
                        await loadChunks(false);
                        const updated = await API.get('/api/chunks');
                        const stillGenerating = updated.filter(c =>
                            indices.includes(c.id) && c.status === 'generating'
                        );

                        if (stillGenerating.length === 0) {
                            clearInterval(pollInterval);
                            if (typeof vhLoadNovels === 'function') vhLoadNovels();
                            // Clear highlights
                            document.querySelectorAll('tr').forEach(r => r.classList.remove('table-info'));
                            cancelRender(true);
                            await loadChunks(false);

                            // Show completion summary
                            const completed = updated.filter(c => indices.includes(c.id) && c.status === 'done').length;
                            const failed = updated.filter(c => indices.includes(c.id) && c.status === 'error').length;
                            if (failed > 0) {
                                showToast(`Batch complete: ${completed} succeeded, ${failed} failed`, 'warning');
                            }
                        }
                    } catch (e) {
                        console.error("Polling error", e);
                    }
                }, 2000);

            } catch (e) {
                console.error("Render All error:", e);
                showToast("Error during batch rendering: " + e.message, 'error');
                cancelRender(true);
            }
        };

        async function vhRenderGroupAndWait(ids, label, workers) {
            if (!ids.length) return true;
            const payload = {
                indices: ids,
                qc: (typeof vhQcEnabled === 'function' ? vhQcEnabled() : true)
            };
            if (workers) payload.workers = workers;
            showToast(label + '开始渲染：' + ids.length + ' 个分段', 'info', 4000);
            await API.post('/api/generate_batch_fast', payload);
            let waited = 0;
            while (true) {
                await vhSleep(1500);
                waited += 1.5;
                if (!isRenderingAll) return false;
                const status = await API.get('/api/status/audio');
                const latest = await API.get('/api/chunks');
                const current = latest.filter(c => ids.includes(c.id));
                const pending = current.filter(c =>
                    c.status === 'generating' || c.status === 'pending');
                if (!status.running && pending.length === 0) {
                    const failed = current.filter(c => c.status === 'error');
                    if (failed.length) {
                        showToast(label + '完成，' + failed.length +
                            ' 个分段失败', 'warning', 6000);
                    } else {
                        showToast(label + '渲染完成', 'success', 4000);
                    }
                    return true;
                }
                if (waited > 1800) {
                    showToast(label + '渲染超时，跳过', 'warning', 6000);
                    return false;
                }
            }
        }

        window.renderBatchFast = async (regenerateAll = false) => {
            if (isRenderingAll) return;
            isRenderingAll = true;
            document.getElementById('btn-batch-fast').style.display = 'none';
            const regenBtn = document.getElementById('btn-regen-all');
            if (regenBtn) regenBtn.style.display = 'none';
            document.getElementById('btn-cancel-render').style.display = 'inline-block';
            if (typeof vhUpdateGlobalStop === 'function') vhUpdateGlobalStop();

            try {
                const chunks = filterEditorChunks(await API.get('/api/chunks'));
                const toProcess = (regenerateAll ? chunks : chunks.filter(c => c.status !== 'done'))
                    .filter(c => c.text && c.text.trim() && !c.locked);
                if (toProcess.length === 0) {
                    showToast('没有需要渲染的非空分段', 'warning');
                    return;
                }
                if (regenerateAll && !await showConfirm(
                        '重新生成全部 ' + toProcess.length + ' 个分段？已有音频会被替换。')) {
                    return;
                }

                // 本次要渲染的分段先全部重置为 pending，让整体进度从 0 开始
                await API.post('/api/chunks/mark_status', {
                    indices: toProcess.map(c => c.id), status: 'pending'
                });
                await loadChunks(false);

                // 先按模型分组渲染：回名/指定模型的段落先跑完，再跑默认模型，
                // 避免按章节循环时每章都切一次模型（IndexTTS ↔ Breeze 非常慢）。
                const overrideGroups = {};
                const defaultChunks = [];
                for (const chunk of toProcess) {
                    const m = (chunk.model || '').trim();
                    if (m) (overrideGroups[m] = overrideGroups[m] || []).push(chunk);
                    else defaultChunks.push(chunk);
                }
                for (const model of Object.keys(overrideGroups)) {
                    if (!isRenderingAll) break;
                    const ids = overrideGroups[model].map(c => c.id);
                    const workers = (model === 'indextts2-5' || model === 'indextts2') ? 2 : undefined;
                    await vhRenderGroupAndWait(ids, model + ' 指定模型', workers);
                    await loadChunks(false);
                }
                const groups = vhBuildEditorGroups(defaultChunks);
                for (const group of groups) {
                    if (!isRenderingAll) break;
                    const label = group.chapter == null ? '未分章' : ('第 ' + group.chapter + ' 章');
                    await vhRenderGroupAndWait(group.chunks.map(c => c.id), label);
                    await loadChunks(false);
                }
                if (isRenderingAll) {
                    await loadChunks(true);
                    if (typeof vhLoadNovels === 'function') {
                        Promise.resolve(vhLoadNovels()).then(() => vhUpdateStepHead());
                    } else {
                        vhUpdateStepHead();
                    }
                }
            } catch (e) {
                console.error('Batch Fast error:', e);
                showToast('批量渲染失败：' + e.message, 'error');
            } finally {
                isRenderingAll = false;
                cancelRender(true);
                if (typeof vhUpdateGlobalStop === 'function') vhUpdateGlobalStop();
            }
        };

        async function loadMergeAssets() {
            try {
                const data = await API.get('/api/merge/assets');
                ['intro', 'outro'].forEach(kind => {
                    const st = document.getElementById('merge-' + kind + '-status');
                    const audio = document.getElementById('merge-' + kind + '-audio');
                    const info = data[kind];
                    if (info) {
                        st.textContent = info.filename;
                        audio.src = '/api/merge/assets/' + kind + '/audio?t=' + Date.now();
                        audio.style.display = '';
                    } else {
                        st.textContent = '未上传';
                        audio.removeAttribute('src');
                        audio.style.display = 'none';
                    }
                });
            } catch (e) { /* ignore */ }
        }

        async function uploadMergeAsset(kind, input) {
            if (!input.files || !input.files.length) return;
            const fd = new FormData();
            fd.append('file', input.files[0]);
            const res = await fetch('/api/merge/assets/' + kind, {method: 'POST', body: fd});
            await API._handleError(res);
            await loadMergeAssets();
            showToast('片' + (kind === 'intro' ? '头' : '尾') + '已上传', 'success');
        }

        function mergeScopeChapters() {
            if (mergeScope === 'all') return null;
            if (!mergeScope || mergeScope === 'selected') {
                if (!CHAPTERS.length) return null;
                return CHAPTERS.filter(c => c.selected).map(c => c.index);
            }
            const idx = parseInt(mergeScope, 10);
            return Number.isFinite(idx) ? [idx] : null;
        }

        function vhMergeScopeOrder() {
            if (!CHAPTERS.length) return [];
            return mergeScope === 'all'
                ? CHAPTERS.slice()
                : (mergeScope === 'selected' ? vhSelectedChapters() : CHAPTERS.slice());
        }

        function vhUpdateMergeScopeInfo() {
            if (typeof vhUpdateRangeSummaries === 'function') vhUpdateRangeSummaries();
        }

        function vhAudioScopeChange(select) {
            mergeScope = select.value === 'all' ? 'all'
                : (select.value === 'selected' ? 'selected' : String(select.value));
            const modalScope = document.getElementById('merge-scope');
            if (modalScope) {
                modalScope.value = mergeScope === 'all' ? 'all' : 'selected';
            }
            vhUpdateMergeScopeInfo();
            vhLoadLinesTable();
        }

        function vhMergeScopeStep(delta) {
            const order = vhMergeScopeOrder();
            if (!order.length) return;
            let idx = order.findIndex(c => String(c.index) === String(mergeScope));
            if (idx < 0) idx = 0;
            else idx = Math.max(0, Math.min(order.length - 1, idx + delta));
            mergeScope = String(order[idx].index);
            const sel = document.getElementById('vh-merge-scope');
            if (sel) {
                sel.value = mergeScope;
            }
            const modalScope = document.getElementById('merge-scope');
            if (modalScope) modalScope.value = 'selected';
            vhUpdateMergeScopeInfo();
            vhLoadLinesTable();
        }

        function vhToggleLines() {
            const body = document.getElementById('vh-lines-body');
            const btn = document.getElementById('vh-lines-toggle');
            if (!body) return;
            const open = body.style.display === 'none';
            body.style.display = open ? '' : 'none';
            if (btn) btn.textContent = open ? '收起' : '展开';
            if (open) vhLoadLinesTable();
        }

        async function vhLoadLinesTable() {
            const tbody = document.getElementById('vh-lines-tbody');
            const info = document.getElementById('vh-lines-info');
            if (!tbody || !info) return;
            const allowed = mergeScopeChapters();
            const wanted = allowed ? new Set(allowed.map(Number)) : null;
            let chunks = [];
            try {
                chunks = await API.get('/api/chunks');
            } catch (e) {
                info.textContent = '加载失败：' + e.message;
                return;
            }
            const rows = chunks.filter(c => {
                if (!(c.text || '').trim()) return false;
                if (!wanted) return true;
                return wanted.has(Number(c.chapter));
            });
            const LIMIT = 500;
            const shown = rows.slice(0, LIMIT);
            info.textContent = rows.length
                ? `${rows.length} 条${rows.length > LIMIT ? '（显示前 ' + LIMIT + ' 条）' : ''}`
                : '当前范围没有台词';
            tbody.innerHTML = shown.map(c => {
                const status = c.status || 'pending';
                const color = status === 'done' ? 'success'
                    : (status === 'error' ? 'danger'
                        : (status === 'generating' ? 'warning' : 'secondary'));
                return '<tr>' +
                    '<td class="small">' + escapeHtml(c.speaker || '') + '</td>' +
                    '<td class="small text-muted">' + (c.chapter != null ? escapeHtml(String(c.chapter)) : '—') + '</td>' +
                    '<td class="small">' + escapeHtml(c.text || '') + '</td>' +
                    '<td class="small text-muted">' + escapeHtml(c.instruct || '') + '</td>' +
                    '<td><span class="badge bg-' + color + '">' + escapeHtml(status) + '</span></td>' +
                    '</tr>';
            }).join('');
        }

        function vhSleep(ms) {
            return new Promise(resolve => setTimeout(resolve, ms));
        }

        async function vhEnsureChunksRendered(indices, cancelCheck) {
            const all = await API.get('/api/chunks');
            const wanted = indices ? new Set(indices.map(Number)) : null;
            const missing = all.filter(c =>
                (!wanted || wanted.has(Number(c.id))) &&
                (c.text || '').trim() && c.status !== 'done');
            if (!missing.length) return true;

            let status = await API.get('/api/status/audio');
            if (status.running) {
                showToast('音频任务运行中，等待当前任务完成后再补渲染…', 'info', 5000);
                while (status.running) {
                    await vhSleep(2000);
                    status = await API.get('/api/status/audio');
                }
            }

            // 按章分组，一章渲染完成后再处理下一章
            const groups = new Map();
            missing.forEach(c => {
                const key = (c.chapter === null || c.chapter === undefined)
                    ? '__none__' : String(c.chapter);
                if (!groups.has(key)) groups.set(key, []);
                groups.get(key).push(c);
            });
            const ordered = [...groups.entries()].sort((a, b) => {
                const an = Number(a[0]), bn = Number(b[0]);
                if (Number.isFinite(an) && Number.isFinite(bn)) return an - bn;
                if (Number.isFinite(an)) return -1;
                if (Number.isFinite(bn)) return 1;
                return a[0].localeCompare(b[0]);
            });

            for (const [key, items] of ordered) {
                if (cancelCheck && cancelCheck()) return false;
                const label = key === '__none__' ? '未分章' : ('第 ' + key + ' 章');
                const ids = items.map(c => c.id);
                const idSet = new Set(ids);
                showToast(label + '补渲染：' + ids.length + ' 个分段', 'info', 5000);
                await API.post('/api/generate_batch_fast', {
                    indices: ids,
                    qc: (typeof vhQcEnabled === 'function' ? vhQcEnabled() : true)
                });

                let waited = 0;
                while (true) {
                    await vhSleep(2000);
                    waited += 2;
                    if (cancelCheck && cancelCheck()) return false;
                    status = await API.get('/api/status/audio');
                    const latest = await API.get('/api/chunks');
                    const current = latest.filter(c => idSet.has(c.id));
                    const pending = current.filter(c =>
                        c.status === 'generating' || c.status === 'pending');
                    if (!status.running && pending.length === 0) {
                        const failed = current.filter(c => c.status === 'error');
                        if (failed.length) {
                            showToast(label + '补渲染完成，但 ' + failed.length + ' 个分段失败',
                                'warning', 7000);
                            return false;
                        }
                        showToast(label + '补渲染完成', 'success', 5000);
                        break;
                    }
                    if (waited > 1800) {
                        showToast(label + '补渲染超时', 'error', 7000);
                        return false;
                    }
                }
                await loadChunks(false);
            }
            return true;
        }

        let VH_PLAY_RUNNING = false;
        let VH_PLAY_STOP = false;
        let VH_PLAY_RESOLVER = null;
        let VH_PLAY_AUDIO = null;

        function vhSetPlayButton(running) {
            const btn = document.getElementById('btn-play-seq');
            if (!btn) return;
            if (running) {
                if (!btn.dataset.idleHtml) {
                    btn.dataset.idleHtml = btn.innerHTML;
                    btn.dataset.idleClass = btn.className;
                }
                btn.className = 'btn btn-danger';
                btn.innerHTML = '<i class="fas fa-stop me-1"></i>停止播放';
            } else if (btn.dataset.idleHtml) {
                btn.className = btn.dataset.idleClass || 'btn btn-primary';
                btn.innerHTML = btn.dataset.idleHtml;
            }
            if (typeof vhUpdateGlobalStop === 'function') vhUpdateGlobalStop();
        }

        function vhStopPlayback() {
            VH_PLAY_STOP = true;
            isPlayingSequence = false;
            vhClearPlayingHighlight();
            if (VH_PLAY_AUDIO) {
                try { VH_PLAY_AUDIO.pause(); } catch (e) {}
                VH_PLAY_AUDIO = null;
            }
            vhStopChunkAudio();
            if (VH_PLAY_RESOLVER) {
                const resolve = VH_PLAY_RESOLVER;
                VH_PLAY_RESOLVER = null;
                resolve();
            }
            if (LOG_STATE.audio && LOG_STATE.audio.running) {
                API.post('/api/cancel_audio', {}).catch(() => {});
            }
            VH_PLAY_RUNNING = false;
            vhSetPlayButton(false);
        }

        function vhClearPlayingHighlight() {
            document.querySelectorAll('#chunks-table-body tr.vh-playing-row')
                .forEach(r => r.classList.remove('vh-playing-row'));
        }

        function vhHighlightPlayingId(id) {
            const tr = document.querySelector(`#chunks-table-body tr[data-id="${id}"]`);
            if (!tr) return;
            vhClearPlayingHighlight();
            tr.classList.add('vh-playing-row');
            // 当前句不在可视区时才滚动，避免持续抢用户滚动
            const rect = tr.getBoundingClientRect();
            const vh = window.innerHeight || document.documentElement.clientHeight;
            if (rect.top < 72 || rect.bottom > vh - 72) {
                tr.scrollIntoView({behavior: 'smooth', block: 'center'});
            }
        }

        function vhSelectChunkRow(ev, id) {
            const target = ev.target;
            if (target && target.closest('button, audio, a')) {
                return;
            }
            selectedChunkId = Number(id);
            document.querySelectorAll('.chunk-row.is-selected')
                .forEach(row => row.classList.remove('is-selected'));
            if (ev.currentTarget) ev.currentTarget.classList.add('is-selected');
            const playBtn = document.getElementById('btn-play-seq');
            if (playBtn) playBtn.title = '从选中的分段开始顺序播放';
        }

        function vhPlayChapterAudio(startChunkId = null) {
            return new Promise(resolve => {
                const group = editorPageGroups[editorPage];
                let groupChunks = (group && group.chunks) || [];
                if (editorCharLimit) {
                    if (group && group.chapter != null && editorDrafts.has(group.chapter)) {
                        groupChunks = editorDrafts.get(group.chapter).chunks;
                    }
                    groupChunks = groupChunks.filter(vhChunkMatchesCharLimit);
                }
                const items = groupChunks
                    .filter(c => c.audio_path && c.status === 'done');
                if (!items.length) { resolve(); return; }
                let index = 0;
                if (startChunkId !== null && startChunkId !== undefined) {
                    const pos = items.findIndex(c => String(c.id) === String(startChunkId));
                    if (pos >= 0) index = pos;
                }
                VH_PLAY_RESOLVER = resolve;
                const audio = new Audio();
                VH_PLAY_AUDIO = audio;
                const finish = () => {
                    vhClearPlayingHighlight();
                    VH_PLAY_AUDIO = null;
                    if (VH_PLAY_RESOLVER === resolve) VH_PLAY_RESOLVER = null;
                    resolve();
                };
                const next = () => {
                    if (VH_PLAY_STOP) { finish(); return; }
                    if (index >= items.length) { finish(); return; }
                    const item = items[index++];
                    const src = '/' + item.audio_path + '?t=' + Date.now();
                    audio.src = src;
                    vhHighlightPlayingId(item.id);
                    audio.onended = next;
                    audio.onerror = next;
                    try {
                        const p = audio.play();
                        if (p && p.catch) p.catch(next);
                    } catch (e) {
                        next();
                    }
                };
                next();
            });
        }

        window.vhPlayWithAutoRender = async () => {
            if (VH_PLAY_RUNNING) {
                vhStopPlayback();
                return;
            }
            if (!editorPageGroups.length) return;
            // 字数筛选生效时，只连续播放命中的分段
            const playChunksByKey = {};
            const matchingGroups = [];
            editorPageGroups.forEach(group => {
                let src = group.chunks;
                if (editorCharLimit) {
                    if (group.chapter != null && editorDrafts.has(group.chapter)) {
                        src = editorDrafts.get(group.chapter).chunks;
                    }
                    src = src.filter(vhChunkMatchesCharLimit);
                }
                if (!src.length) return;
                playChunksByKey[group.key] = src;
                matchingGroups.push({key: group.key, chunks: src});
            });
            if (!matchingGroups.length) return;
            if (selectedChunkId !== null) {
                const gi = matchingGroups.findIndex(group =>
                    group.chunks.some(c => Number(c.id) === Number(selectedChunkId)));
                if (gi >= 0) {
                    const pageIdx = editorPageGroups.findIndex(
                        g => g.key === matchingGroups[gi].key);
                    if (pageIdx >= 0) editorPage = pageIdx;
                }
            }
            const keys = editorPageGroups.slice(editorPage).map(g => g.key)
                .filter(k => playChunksByKey[k] && playChunksByKey[k].length);
            if (!keys.length) return;
            let firstGroup = true;
            VH_PLAY_RUNNING = true;
            VH_PLAY_STOP = false;
            isPlayingSequence = true;
            vhSetPlayButton(true);
            try {
                for (const key of keys) {
                    if (VH_PLAY_STOP) break;
                    let index = editorPageGroups.findIndex(g => g.key === key);
                    if (index < 0) continue;
                    const group = editorPageGroups[index];
                    const ok = await vhEnsureChunksRendered(
                        (playChunksByKey[key] || group.chunks).map(c => c.id),
                        () => VH_PLAY_STOP);
                    if (VH_PLAY_STOP) break;
                    if (!ok) {
                        showToast('第 ' + key + ' 章补渲染失败，跳过本章', 'warning', 5000);
                        continue;
                    }
                    index = editorPageGroups.findIndex(g => g.key === key);
                    if (index < 0) continue;
                    editorPage = index;
                    await loadChunks(true);
                    if (VH_PLAY_STOP) break;
                    await vhPlayChapterAudio(firstGroup ? selectedChunkId : null);
                    firstGroup = false;
                }
            } catch (e) {
                showToast('播放失败：' + e.message, 'error');
            } finally {
                VH_PLAY_RUNNING = false;
                VH_PLAY_STOP = false;
                isPlayingSequence = false;
                vhClearPlayingHighlight();
                VH_PLAY_RESOLVER = null;
                vhSetPlayButton(false);
            }
        };

        window.vhReMerge = async () => {
            showToast('重新合并：先补渲染缺失音频，再按当前合并设置执行', 'info', 5000);
            await startMerge();
        };

        let VH_MERGE_STOP = false;

        async function startMerge() {
            const btn = document.getElementById('merge-start');
            const out = document.getElementById('merge-result');
            const chapters = mergeScopeChapters();
            VH_MERGE_STOP = false;
            if (Array.isArray(chapters) && chapters.length === 0) {
                showToast('没有选中章节', 'warning');
                return;
            }
            btn.disabled = true;
            try {
                const allChunks = await API.get('/api/chunks');
                const wanted = chapters ? new Set(chapters.map(Number)) : null;
                const missing = allChunks.filter(c =>
                    (!wanted || wanted.has(Number(c.chapter))) &&
                    (c.text || '').trim() && c.status !== 'done');
                if (missing.length) {
                    out.textContent = '补渲染 ' + missing.length + ' 个缺失分段...';
                    const ok = await vhEnsureChunksRendered(
                        missing.map(c => c.id), () => VH_MERGE_STOP);
                    if (!ok) {
                        btn.disabled = false;
                        out.innerHTML = '<span class="text-danger">补渲染未完成，已取消合并</span>';
                        return;
                    }
                }
                out.textContent = '合并中...';
                await API.post('/api/merge', {
                    chapters: chapters,
                    include_intro: document.getElementById('merge-include-intro').checked,
                    include_outro: document.getElementById('merge-include-outro').checked,
                    per_chapter: document.getElementById('merge-mode-chapter').checked,
                    chapter_gap_ms: parseInt(document.getElementById('merge-gap').value, 10) || 0
                });
                const poll = setInterval(async () => {
                    try {
                        const status = await API.get('/api/status/audio');
                        if (status.running) return;
                        clearInterval(poll);
                        btn.disabled = false;
                        const logs = status.logs || [];
                        const failed = logs.find(l => l.includes('Merge failed') || l.includes('Merge error'));
                        if (failed) {
                            out.innerHTML = '<span class="text-danger">' + escapeHtml(failed) + '</span>';
                            return;
                        }
                        const manifest = await API.get('/api/chapter_audio/manifest');
                        let html = '<span class="text-success">合并完成</span>';
                        html += ' · <a href="/api/audiobook?t=' + Date.now() + '" download="audiobook.mp3">下载全书 MP3</a>';
                        if (manifest.chapters && manifest.chapters.length) {
                            html += '<div class="mt-2" style="max-height:180px;overflow:auto;">';
                            manifest.chapters.forEach(c => {
                                html += '<div><a href="/api/chapter_audio/' + c.chapter + '" download>' +
                                    escapeHtml(c.title || ('第 ' + c.chapter + ' 章')) +
                                    '</a> <span class="text-muted">' + c.duration_sec + 's</span></div>';
                            });
                            html += '</div>';
                        }
                        out.innerHTML = html;
                        showToast('合并完成', 'success', 5000);
                        if (typeof vhLoadNovels === 'function') {
                            Promise.resolve(vhLoadNovels()).then(() => vhUpdateStepHead());
                        } else {
                            vhUpdateStepHead();
                        }
                        pollLogs('audio', 'audio-logs');
                    } catch (e) {
                        clearInterval(poll);
                        btn.disabled = false;
                        out.innerHTML = '<span class="text-danger">' + escapeHtml(e.message) + '</span>';
                    }
                }, 1500);
            } catch (e) {
                btn.disabled = false;
                out.innerHTML = '<span class="text-danger">' + escapeHtml(e.message) + '</span>';
            }
        }

        window.vhOpenMergeSettings = async () => {
            const vhMergeScope = document.getElementById('vh-merge-scope');
            const modalScope = document.getElementById('merge-scope');
            if (vhMergeScope && modalScope) {
                modalScope.value = vhMergeScope.value === 'all' ? 'all' : 'selected';
            }
            bootstrap.Modal.getOrCreateInstance(
                document.getElementById('mergeModal')).show();
            await loadMergeAssets();
            document.getElementById('merge-result').textContent = '';
            vhUpdateRangeSummaries();
        };

        function initMergeUI() {
            const vhMergeScope = document.getElementById('vh-merge-scope');
            const modalScope = document.getElementById('merge-scope');
            if (vhMergeScope && modalScope) {
                vhMergeScope.addEventListener('change', () => {
                    modalScope.value = vhMergeScope.value === 'all' ? 'all' : 'selected';
                    vhUpdateRangeSummaries();
                });
                modalScope.addEventListener('change', () => {
                    mergeScope = modalScope.value === 'all' ? 'all' : 'selected';
                    vhMergeScope.value = mergeScope;
                    vhUpdateRangeSummaries();
                });
            }
            document.getElementById('merge-intro-file').addEventListener('change', (e) => {
                uploadMergeAsset('intro', e.target);
            });
            document.getElementById('merge-outro-file').addEventListener('change', (e) => {
                uploadMergeAsset('outro', e.target);
            });
            document.getElementById('merge-start').addEventListener('click', startMerge);
        }
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', initMergeUI);
        } else {
            initMergeUI();
        }


        // --- Audacity Export ---
        window.exportAudacity = async () => {
            const statusEl = document.getElementById('audacity-status');
            statusEl.innerHTML = '<span class="text-info"><i class="fas fa-spinner fa-spin me-1"></i>Exporting...</span>';

            try {
                await API.post('/api/export_audacity', {});

                const poll = setInterval(async () => {
                    try {
                        const status = await API.get('/api/status/audacity_export');
                        if (!status.running) {
                            clearInterval(poll);
                            if (status.logs.some(l => l.includes("complete"))) {
                                statusEl.innerHTML = '<span class="text-success"><i class="fas fa-check me-1"></i>Done!</span>';
                                // Auto-download the zip
                                const a = document.createElement('a');
                                a.href = `/api/export_audacity?t=${Date.now()}`;
                                a.download = 'audacity_export.zip';
                                document.body.appendChild(a);
                                a.click();
                                document.body.removeChild(a);
                                setTimeout(() => { statusEl.innerHTML = ''; }, 5000);
                            } else {
                                const lastLog = status.logs[status.logs.length - 1] || 'Unknown error';
                                statusEl.innerHTML = `<span class="text-danger"><i class="fas fa-times me-1"></i>${escapeHtml(lastLog)}</span>`;
                            }
                        }
                    } catch (e) {
                        clearInterval(poll);
                        statusEl.innerHTML = `<span class="text-danger">Poll error: ${escapeHtml(e.message)}</span>`;
                    }
                }, 1000);
            } catch (e) {
                statusEl.innerHTML = `<span class="text-danger"><i class="fas fa-times me-1"></i>${escapeHtml(e.message)}</span>`;
            }
        };

        // Handle M4B cover image upload
        document.getElementById('m4b-cover-input').addEventListener('change', async (e) => {
            const file = e.target.files[0];
            const statusEl = document.getElementById('m4b-cover-status');
            if (!file) return;
            const formData = new FormData();
            formData.append('file', file);
            try {
                const resp = await fetch('/api/m4b_cover', { method: 'POST', body: formData });
                if (!resp.ok) throw new Error((await resp.json()).detail || resp.statusText);
                statusEl.textContent = 'Uploaded';
                statusEl.className = 'small text-success';
            } catch (err) {
                statusEl.textContent = err.message;
                statusEl.className = 'small text-danger';
            }
        });

        window.exportM4B = async () => {
            const statusEl = document.getElementById('m4b-status');
            const perChunk = document.getElementById('m4b-per-chunk').checked;
            statusEl.innerHTML = '<span class="text-info"><i class="fas fa-spinner fa-spin me-1"></i>Exporting M4B...</span>';

            try {
                await API.post('/api/merge_m4b', {
                    per_chunk_chapters: perChunk,
                    title: document.getElementById('m4b-title').value,
                    author: document.getElementById('m4b-author').value,
                    narrator: document.getElementById('m4b-narrator').value,
                    year: document.getElementById('m4b-year').value,
                    description: document.getElementById('m4b-description').value
                });

                const poll = setInterval(async () => {
                    try {
                        const status = await API.get('/api/status/m4b_export');
                        if (!status.running) {
                            clearInterval(poll);
                            if (status.logs.some(l => l.includes("complete"))) {
                                statusEl.innerHTML = '<span class="text-success"><i class="fas fa-check me-1"></i>Done!</span>';
                                const a = document.createElement('a');
                                a.href = `/api/audiobook_m4b?t=${Date.now()}`;
                                a.download = 'audiobook.m4b';
                                document.body.appendChild(a);
                                a.click();
                                document.body.removeChild(a);
                                setTimeout(() => { statusEl.innerHTML = ''; }, 5000);
                            } else {
                                const lastLog = status.logs[status.logs.length - 1] || 'Unknown error';
                                statusEl.innerHTML = `<span class="text-danger"><i class="fas fa-times me-1"></i>${escapeHtml(lastLog)}</span>`;
                            }
                        }
                    } catch (e) {
                        clearInterval(poll);
                        statusEl.innerHTML = `<span class="text-danger">Poll error: ${escapeHtml(e.message)}</span>`;
                    }
                }, 1000);
            } catch (e) {
                statusEl.innerHTML = `<span class="text-danger"><i class="fas fa-times me-1"></i>${escapeHtml(e.message)}</span>`;
            }
        };

        // --- Polling Logic ---
        async function pollLogs(taskName, elementId) {
            const el = document.getElementById(elementId);
            // 立即拉一次，避免“任务已在运行但日志窗口空白”
            try {
                const initial = await API.get(`/api/status/${taskName}`);
                el.innerText = (initial.logs || []).join('\n');
                el.scrollTop = el.scrollHeight;
            } catch (e) { /* ignore */ }
            const interval = setInterval(async () => {
                try {
                    const status = await API.get(`/api/status/${taskName}`);
                    el.innerText = status.logs.join('\n');
                    el.scrollTop = el.scrollHeight;

                    if (!status.running) {
                        clearInterval(interval);
                        // 任务结束后刷新小说步骤完成状态，避免仍显示“当前步骤/待进行”
                        if (typeof vhLoadNovels === 'function') vhLoadNovels();
                        if (taskName === 'audio' && status.logs.some(l => l.includes("complete"))) {
                            // Load audio player
                            const audio = document.getElementById('main-audio');
                            audio.src = `/api/audiobook?t=${new Date().getTime()}`;
                            document.getElementById('audio-player-container').style.display = 'block';
                            document.getElementById('download-link').href = audio.src;
                        }
                        // Refresh editor chunks when script generation or review completes
                        if ((taskName === 'script' || taskName === 'review') && status.logs.some(l => l.includes("completed successfully"))) {
                            // Clear cached chunks table so next load shows fresh data
                            const tbody = document.getElementById('chunks-table-body');
                            if (tbody) tbody.innerHTML = '';
                            // If editor tab is visible, refresh immediately
                            if (document.getElementById('editor-tab').style.display !== 'none') {
                                loadChunks();
                            }
                        }
                    }
                } catch (e) {
                    console.error("Poll error", e);
                    clearInterval(interval);
                }
            }, 1000);
        }

        // ── Saved Scripts ──────────────────────────────────────

        async function loadSavedScripts() {
            try {
                const res = await fetch('/api/scripts');
                const scripts = await res.json();
                const container = document.getElementById('saved-scripts-list');

                if (!scripts.length) {
                    container.innerHTML = '<p class="text-muted mb-0">No saved scripts yet.</p>';
                    return;
                }

                container.innerHTML = scripts.map(s => {
                    const date = new Date(s.created * 1000).toLocaleDateString('en-US', {
                        month: 'short', day: 'numeric', year: 'numeric'
                    });
                    const voiceBadge = s.has_voice_config
                        ? '<span class="badge bg-info ms-2" title="Includes voice configuration">voices</span>'
                        : '';
                    return `
                        <div class="d-flex align-items-center justify-content-between py-2 border-bottom">
                            <div>
                                <strong>${escapeHtml(s.name)}</strong>${voiceBadge}
                                <small class="text-muted ms-2">${date}</small>
                            </div>
                            <div>
                                <button class="btn btn-sm btn-outline-success me-1" onclick='loadScript(${JSON.stringify(s.name)})'><i class="fas fa-upload me-1"></i>Load</button>
                                <button class="btn btn-sm btn-outline-danger" onclick='deleteScript(${JSON.stringify(s.name)})'><i class="fas fa-trash"></i></button>
                            </div>
                        </div>`;
                }).join('');
            } catch (e) {
                console.error('Failed to load saved scripts:', e);
            }
        }

        async function saveScript() {
            const nameInput = document.getElementById('save-script-name');
            const name = nameInput.value.trim();
            if (!name) {
                showToast('Please enter a name for the script.', 'warning');
                return;
            }
            try {
                const res = await fetch('/api/scripts/save', {
                    method: 'POST',
                    headers: {'Content-Type': 'application/json'},
                    body: JSON.stringify({name})
                });
                if (!res.ok) {
                    const err = await res.json();
                    showToast(err.detail || 'Failed to save script.', 'error');
                    return;
                }
                nameInput.value = '';
                loadSavedScripts();
            } catch (e) {
                showToast('Error saving script: ' + e.message, 'error');
            }
        }

        async function loadScript(name) {
            if (!await showConfirm(`Load "${name}"? This will replace your current script and chunks.`)) return;
            try {
                const res = await fetch('/api/scripts/load', {
                    method: 'POST',
                    headers: {'Content-Type': 'application/json'},
                    body: JSON.stringify({name})
                });
                if (!res.ok) {
                    const err = await res.json();
                    showToast(err.detail || 'Failed to load script.', 'error');
                    return;
                }
                showToast(`Script "${name}" loaded.`, 'success');
                await loadChunks(true);
                await loadVoices();
                loadSavedScripts();
                resetDesignerForm();
                loadDesignedVoices();
            } catch (e) {
                showToast('Error loading script: ' + e.message, 'error');
            }
        }

        async function deleteScript(name) {
            if (!await showConfirm(`Delete saved script "${name}"? This cannot be undone.`)) return;
            try {
                const res = await fetch(`/api/scripts/${encodeURIComponent(name)}`, {method: 'DELETE'});
                if (!res.ok) {
                    const err = await res.json();
                    showToast(err.detail || 'Failed to delete script.', 'error');
                    return;
                }
                loadSavedScripts();
            } catch (e) {
                showToast('Error deleting script: ' + e.message, 'error');
            }
        }

        // --- Voice Designer ---
        window._designedVoicesCache = [];
        window._cloneVoicesCache = [];
        window._currentPreviewFile = null;

        async function loadDesignedVoices() {
            try {
                const voices = await API.get('/api/voice_design/list');
                window._designedVoicesCache = voices;
                const container = document.getElementById('designed-voices-list');

                if (!voices.length) {
                    container.innerHTML = '<p class="text-muted mb-0">No designed voices yet. Generate and save a preview above.</p>';
                    return;
                }

                container.innerHTML = `
                    <table class="table table-sm table-hover mb-0">
                        <thead><tr><th>Name</th><th>Description</th><th style="width:120px">Actions</th></tr></thead>
                        <tbody>
                            ${voices.map(v => `
                                <tr>
                                    <td><strong>${escapeHtml(v.name)}</strong></td>
                                    <td class="text-muted" style="max-width:400px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(v.description)}</td>
                                    <td>
                                        <button class="btn btn-sm btn-outline-primary me-1" onclick='playDesignedVoice(${JSON.stringify(v.filename)}, this)' title="播放 / 停止"><i class="fas fa-play"></i></button>
                                        <button class="btn btn-sm btn-outline-secondary me-1" onclick='openDesignedVoiceForEdit(${JSON.stringify(v.id)})' title="Edit"><i class="fas fa-edit"></i></button>
                                        <button class="btn btn-sm btn-outline-danger" onclick='deleteDesignedVoice(${JSON.stringify(v.id)})' title="Delete"><i class="fas fa-trash"></i></button>
                                    </td>
                                </tr>
                            `).join('')}
                        </tbody>
                    </table>`;
            } catch (e) {
                console.error('Failed to load designed voices:', e);
            }
        }

        function resetDesignerForm() {
            document.getElementById('design-voice-name').value = '';
            document.getElementById('design-source-name').value = '';
            document.getElementById('design-description').value = '';
            document.getElementById('design-sample-text').value = '';
            document.getElementById('design-alias-select').innerHTML = '<option value="">-- None --</option>';
            document.getElementById('design-preview-container').style.display = 'none';
            document.getElementById('design-status').innerHTML = '';
            window._editingDesignedVoiceId = null;
            window._currentPreviewFile = null;
            const previewButton = document.getElementById('btn-design-preview');
            if (previewButton) {
                previewButton.innerHTML = '<i class="fas fa-wand-magic-sparkles me-1"></i>Generate Preview';
            }
        }

        // --- 语音合成对比 ---
        let VH_COMPARE_LOADED = false;
        let VH_COMPARE_RUNNING = false;
        let VH_COMPARE_VOICES = [];
        let VH_COMPARE_MODELS = [];
        let VH_COMPARE_CAROUSEL = false;
        let VH_COMPARE_CAROUSEL_INDEX = 0;
        let VH_COMPARE_TIMER = null;
        let VH_COMPARE_START = 0;
        let VH_COMPARE_DONE = 0;
        let VH_COMPARE_TOTAL = 0;
        let VH_COMPARE_LABEL = '';

        function vhFmtSeconds(sec) {
            sec = Math.max(0, Math.round(sec));
            const m = Math.floor(sec / 60);
            const s = sec % 60;
            return m ? (m + '分' + s + '秒') : (s + '秒');
        }

        function vhCompareUpdateProgress() {
            const bar = document.getElementById('vh-compare-progress');
            const status = document.getElementById('vh-compare-status');
            const pct = VH_COMPARE_TOTAL
                ? Math.round(VH_COMPARE_DONE / VH_COMPARE_TOTAL * 100) : 0;
            if (bar) bar.style.width = pct + '%';
            const text = document.getElementById('vh-compare-progress-text');
            if (text) text.textContent = VH_COMPARE_DONE + '/' + VH_COMPARE_TOTAL + ' · ' + pct + '%';
            if (!status) return;
            const elapsed = (Date.now() - VH_COMPARE_START) / 1000;
            let eta = '';
            if (VH_COMPARE_DONE > 0 && VH_COMPARE_DONE < VH_COMPARE_TOTAL) {
                const avg = elapsed / VH_COMPARE_DONE;
                eta = ' · 预计剩余 ' + vhFmtSeconds(avg * (VH_COMPARE_TOTAL - VH_COMPARE_DONE));
            }
            status.textContent = (VH_COMPARE_LABEL ? VH_COMPARE_LABEL + ' · ' : '') +
                '已用 ' + vhFmtSeconds(elapsed) + ' · ' +
                VH_COMPARE_DONE + '/' + VH_COMPARE_TOTAL + eta;
        }

        function vhCompareSelectedValues(id) {
            const box = document.getElementById(id);
            if (!box) return [];
            return Array.from(box.querySelectorAll('input[type="checkbox"]:checked'))
                .map(input => input.value);
        }

        function vhCompareEditEnabled() {
            const el = document.getElementById('vh-compare-edit-enabled');
            return !!(el && el.checked);
        }

        function vhCompareEditType() {
            const el = document.getElementById('vh-compare-type');
            return el ? el.value : 'custom';
        }

        function vhCompareAllowedModels() {
            let models = VH_COMPARE_MODELS.slice();
            if (vhCompareEditEnabled()) {
                const cap = vhVoiceModelCapability(vhCompareEditType());
                models = models.filter(m => vhModelSupportsCapability(m, cap));
            }
            return models;
        }

        function vhCompareRenderModels(keepValues) {
            const modelBox = document.getElementById('vh-compare-models');
            if (!modelBox) return;
            const models = vhCompareAllowedModels();
            const edit = vhCompareEditEnabled();
            const cap = edit ? vhVoiceModelCapability(vhCompareEditType()) : '';
            const prev = Array.isArray(keepValues)
                ? keepValues : vhCompareSelectedValues('vh-compare-models');
            const current = (typeof VH_TTS_CURRENT_MODEL !== 'undefined' && VH_TTS_CURRENT_MODEL)
                ? VH_TTS_CURRENT_MODEL : '';
            const defaultModel = models.some(m => m.id === current)
                ? current : (models[0] ? models[0].id : '');
            let checked = models
                .filter(m => prev.includes(m.id))
                .map(m => m.id);
            if (!checked.length && defaultModel) checked = [defaultModel];
            if ((cap === 'lora') && checked.length > 1) checked = [checked[0]];
            modelBox.innerHTML = models.length
                ? models.map((m, i) =>
                    '<div class="form-check"><input class="form-check-input" type="checkbox" ' +
                    'id="vh-compare-model-' + i + '" value="' + escapeHtml(m.id) + '"' +
                    (checked.includes(m.id) ? ' checked' : '') + '>' +
                    '<label class="form-check-label small" for="vh-compare-model-' + i + '">' +
                    escapeHtml(m.id) + ' · ' + escapeHtml(m.desc || '') + '</label></div>').join('')
                : '<div class="text-muted small">没有支持当前类型的模型</div>';
            modelBox.querySelectorAll('input').forEach(input => {
                input.addEventListener('change', () => {
                    if (cap === 'lora' && input.checked) {
                        modelBox.querySelectorAll('input').forEach(other => {
                            if (other !== input) other.checked = false;
                        });
                    }
                    if (!VH_COMPARE_RUNNING) vhCompareClearResults();
                    if (cap === 'lora') vhCompareLoadLoraAdapters();
                });
            });
            if (cap === 'lora') vhCompareLoadLoraAdapters();
        }

        function vhCompareRenderVoices() {
            const voiceNames = VH_COMPARE_VOICES.map(v => v.name);
            const chosen = voiceNames.includes('NARRATOR')
                ? ['NARRATOR'] : (voiceNames[0] ? [voiceNames[0]] : []);
            const voiceBox = document.getElementById('vh-compare-voices');
            if (!voiceBox) return;
            voiceBox.innerHTML = VH_COMPARE_VOICES.length
                ? VH_COMPARE_VOICES.map((v, i) =>
                    '<div class="form-check"><input class="form-check-input" type="checkbox" ' +
                    'id="vh-compare-voice-' + i + '" value="' + escapeHtml(v.name) + '"' +
                    (chosen.includes(v.name) ? ' checked' : '') + '>' +
                    '<label class="form-check-label small" for="vh-compare-voice-' + i + '">' +
                    escapeHtml(v.name) + ' · ' + escapeHtml(v.type || '') + '</label></div>').join('')
                : '<div class="text-muted small">没有可用音色</div>';
            voiceBox.querySelectorAll('input').forEach(input => {
                input.addEventListener('change', () => {
                    if (!VH_COMPARE_RUNNING) vhCompareClearResults();
                });
            });
            vhCompareSetVoiceListEnabled(!vhCompareEditEnabled());
        }

        function vhCompareRenderEditVoices() {
            const sel = document.getElementById('vh-compare-edit-voice');
            if (!sel) return;
            const cur = sel.value;
            sel.innerHTML = VH_COMPARE_VOICES.map(v =>
                '<option value="' + escapeHtml(v.name) + '">' +
                escapeHtml(v.name) + (v.type ? ' · ' + escapeHtml(v.type) : '') +
                '</option>').join('');
            const names = VH_COMPARE_VOICES.map(v => v.name);
            if (cur && names.includes(cur)) sel.value = cur;
            else if (names.includes('NARRATOR')) sel.value = 'NARRATOR';
            else if (names.length) sel.value = names[0];
        }

        function vhCompareSetVoiceListEnabled(enabled) {
            const voiceBox = document.getElementById('vh-compare-voices');
            if (!voiceBox) return;
            voiceBox.style.opacity = enabled ? '' : '0.45';
            voiceBox.querySelectorAll('input').forEach(input => {
                input.disabled = !enabled;
            });
        }

        function vhCompareFillDraftFromVoice() {
            const sel = document.getElementById('vh-compare-edit-voice');
            const voice = sel ? sel.value : '';
            const item = VH_COMPARE_VOICES.find(v => v.name === voice) || {};
            const typeEl = document.getElementById('vh-compare-type');
            const t = ['custom', 'clone', 'design', 'builtin_lora', 'lora'].includes(item.type)
                ? item.type : 'clone';
            if (typeEl) typeEl.value = t;
            const preset = document.getElementById('vh-compare-preset-voice');
            if (preset) preset.value = item.voice || 'Serena';
            const refAudio = document.getElementById('vh-compare-ref-audio');
            if (refAudio) refAudio.value = item.ref_audio || '';
            const refText = document.getElementById('vh-compare-ref-text');
            if (refText) refText.value = item.ref_text || '';
            const desc = document.getElementById('vh-compare-design-desc');
            if (desc) desc.value = item.design_description || item.description || '';
            const adapter = document.getElementById('vh-compare-adapter');
            if (adapter) adapter.value = item.adapter_id || '';
            const style = document.getElementById('vh-compare-style');
            if (style) style.value = item.character_style || '';
            vhCompareTypeChange();
            if ((t === 'lora' || t === 'builtin_lora') && item.model) {
                const box = document.getElementById('vh-compare-models');
                if (box) {
                    box.querySelectorAll('input').forEach(el => {
                        el.checked = el.value === item.model;
                    });
                }
                vhCompareLoadLoraAdapters();
            }
        }

        window.vhCompareEditVoiceChange = function () {
            vhCompareFillDraftFromVoice();
            if (!VH_COMPARE_RUNNING) vhCompareClearResults();
        };

        window.vhCompareTypeChange = function () {
            const type = vhCompareEditType();
            const preset = document.getElementById('vh-compare-preset-group');
            const clone = document.getElementById('vh-compare-clone-group');
            const design = document.getElementById('vh-compare-design-group');
            const lora = document.getElementById('vh-compare-lora-group');
            if (preset) preset.style.display = type === 'custom' ? '' : 'none';
            if (clone) clone.style.display = type === 'clone' ? 'flex' : 'none';
            if (design) design.style.display = type === 'design' ? '' : 'none';
            if (lora) lora.style.display = (type === 'lora' || type === 'builtin_lora') ? '' : 'none';
            vhCompareRenderModels();
            if (!VH_COMPARE_RUNNING) vhCompareClearResults();
        };

        window.vhCompareEditToggle = function () {
            const enabled = vhCompareEditEnabled();
            const body = document.getElementById('vh-compare-edit-body');
            if (body) body.classList.toggle('d-none', !enabled);
            vhCompareSetVoiceListEnabled(!enabled);
            if (enabled) {
                vhCompareRenderEditVoices();
                vhCompareFillDraftFromVoice();
            } else {
                vhCompareRenderModels();
            }
            if (!VH_COMPARE_RUNNING) vhCompareClearResults();
        };

        window.vhComparePickLibrary = function () {
            if (typeof window.vhLibraryPick !== 'function') {
                showToast('资源库尚未加载', 'warning');
                return;
            }
            window.vhLibraryPick(function (item) {
                const ref = document.getElementById('vh-compare-ref-audio');
                const text = document.getElementById('vh-compare-ref-text');
                if (ref) ref.value = item.abs_path || item.path || '';
                if (text) text.value = item.ref_text || '';
            });
        };

        window.vhCompareUploadRef = async function (input) {
            const file = input.files && input.files[0];
            if (!file) return;
            const form = new FormData();
            form.append('file', file);
            try {
                const res = await fetch('/api/clone_voices/upload', {method: 'POST', body: form});
                const data = await res.json().catch(() => ({}));
                if (!res.ok) throw new Error(data.detail || '上传失败');
                const ref = document.getElementById('vh-compare-ref-audio');
                const text = document.getElementById('vh-compare-ref-text');
                if (ref) ref.value = 'clone_voices/' + data.filename;
                if (text) { text.value = ''; text.focus(); }
                showToast('已上传参考音频，请填写对应参考文本', 'success', 5000);
            } catch (e) {
                showToast('上传失败：' + (e.message || String(e)), 'error');
            } finally {
                input.value = '';
            }
        };

        window.vhCompareAuditionRef = function () {
            const ref = (document.getElementById('vh-compare-ref-audio')?.value || '').trim();
            const audio = document.getElementById('vh-compare-ref-player');
            if (!audio) return;
            if (!audio.paused) { audio.pause(); return; }
            if (!ref) { showToast('没有可试听的参考音频', 'warning'); return; }
            audio.src = (typeof vhRefAudioUrl === 'function' ? vhRefAudioUrl(ref) : '/' + ref) +
                '?t=' + Date.now();
            audio.play().catch(e => {
                if (vhIsPlayInterrupt(e)) return;
                showToast('试听失败：' + e.message, 'error');
            });
        };

        async function vhCompareLoadLoraAdapters() {
            const type = vhCompareEditType();
            if (type !== 'lora' && type !== 'builtin_lora') return;
            const list = document.getElementById('vh-compare-lora-adapters');
            const hint = document.getElementById('vh-compare-lora-hint');
            if (!list) return;
            const model = vhCompareSelectedValues('vh-compare-models')[0] || 'voxcpm2';
            try {
                const data = await API.get('/api/tts/lora?model=' + encodeURIComponent(model));
                const adapters = data.adapters || [];
                list.innerHTML = adapters.map(a =>
                    '<option value="' + escapeHtml(a.id) + '">' +
                    escapeHtml(a.id) + '</option>').join('');
                if (hint) {
                    hint.textContent = adapters.length
                        ? (model + ' 可用 adapter：' + adapters.map(a => a.id).join('、'))
                        : (data.error || (model + ' 暂无 LoRA adapter'));
                }
            } catch (e) {
                if (hint) hint.textContent = '读取 adapter 失败：' + (e.message || String(e));
            }
        }

        async function vhCompareLoadOptions(force) {
            if (VH_COMPARE_LOADED && !force) return;
            try {
                const [opt, modelsData] = await Promise.all([
                    API.get('/api/tts/compare/options'),
                    API.get('/api/tts/models').catch(() => ({models: []}))
                ]);
                VH_COMPARE_VOICES = opt.voices || [];
                VH_COMPARE_MODELS = (modelsData.models || []).filter(m => !m.design_only);
                const presetSel = document.getElementById('vh-compare-preset-voice');
                if (presetSel) {
                    presetSel.innerHTML = AVAILABLE_VOICES.map(v =>
                        '<option value="' + escapeHtml(v) + '">' +
                        escapeHtml(vhVoiceOptionLabel(v)) + '</option>').join('');
                    presetSel.value = 'Serena';
                }
                vhCompareRenderVoices();
                vhCompareRenderEditVoices();
                vhCompareRenderModels();
                VH_COMPARE_LOADED = true;
            } catch (e) {
                const status = document.getElementById('vh-compare-status');
                if (status) status.textContent = '加载对比选项失败：' + e.message;
            }
        }

        function vhCompareUpdateSelectionButtons() {
            const box = document.getElementById('vh-compare-results');
            if (!box) return;
            const checks = Array.from(box.querySelectorAll('.vh-compare-select'));
            const selected = checks.filter(c => c.checked).length;
            const selectAll = document.getElementById('vh-compare-select-all');
            if (selectAll) {
                selectAll.disabled = !checks.length;
                selectAll.innerHTML = '<i class="fas fa-check-double me-1"></i>' +
                    (checks.length && selected === checks.length ? '取消全选' : '全选');
            }
            const del = document.getElementById('vh-compare-delete-selected');
            if (del) del.disabled = !selected;
            const audios = box.querySelectorAll('audio');
            const playAll = document.getElementById('vh-compare-play-all');
            if (playAll) playAll.disabled = !audios.length;
            const carousel = document.getElementById('vh-compare-carousel');
            if (carousel) carousel.disabled = !audios.length;
        }

        function vhComparePending(job) {
            const box = document.getElementById('vh-compare-results');
            if (!box) return null;
            const row = document.createElement('div');
            row.className = 'border rounded p-2 mb-2 vh-compare-row is-pending';
            row.dataset.model = job.model || '';
            row.dataset.voice = job.voice || '';
            row.dataset.text = job.text || '';
            row.dataset.type = job.type || '';
            row.innerHTML =
                '<div class="d-flex align-items-start gap-2">' +
                '<input type="checkbox" class="form-check-input mt-1 vh-compare-select">' +
                '<div class="flex-grow-1">' +
                '<div class="d-flex flex-wrap justify-content-between align-items-center gap-1 mb-1">' +
                '<strong>' + escapeHtml(job.model) + '</strong>' +
                '<span class="text-muted">' + escapeHtml(job.voice) + '</span>' +
                '</div>' +
                '<div class="small text-muted vh-compare-state">等待中</div>' +
                '</div></div>';
            box.appendChild(row);
            vhCompareUpdateSelectionButtons();
            return row;
        }

        function vhCompareSetPending(row, job, index, total) {
            if (!row) return;
            const state = row.querySelector('.vh-compare-state');
            if (state) {
                state.innerHTML = '<i class="fas fa-spinner fa-spin me-1"></i>生成中 ' +
                    (index + 1) + '/' + total;
            }
        }

        function vhCompareRow(data, row) {
            if (!row) {
                row = document.createElement('div');
                row.className = 'border rounded p-2 mb-2 vh-compare-row';
                const box = document.getElementById('vh-compare-results');
                if (!box) return;
                box.appendChild(row);
            }
            row.classList.remove('is-pending');
            row.dataset.model = data.model || row.dataset.model || '';
            row.dataset.voice = data.voice || row.dataset.voice || '';
            row.dataset.text = data.text || row.dataset.text || '';
            row.dataset.type = data.type || row.dataset.type || '';
            row.innerHTML =
                '<div class="d-flex align-items-start gap-2">' +
                '<input type="checkbox" class="form-check-input mt-1 vh-compare-select">' +
                '<div class="flex-grow-1">' +
                '<div class="d-flex flex-wrap justify-content-between align-items-center gap-1 mb-1">' +
                '<strong>' + escapeHtml(data.model) + '</strong>' +
                '<span class="text-muted">' + escapeHtml(data.voice) +
                (data.duration ? ' · ' + data.duration + 's' : '') + '</span>' +
                '</div>' +
                '<audio controls preload="none" class="w-100" src="' + escapeHtml(data.url) + '"></audio>' +
                '<div class="d-flex flex-wrap gap-2 align-items-center mt-1">' +
                '<a class="small" href="' + escapeHtml(data.url) + '" download>下载</a>' +
                '<button type="button" class="btn btn-sm btn-outline-primary" ' +
                'onclick="vhCompareSaveLibrary(this)">入库资源库</button>' +
                '<button type="button" class="btn btn-sm btn-outline-secondary" ' +
                'onclick="vhCompareSaveVoice(this)">复制到已保存音色</button>' +
                '</div>' +
                '</div></div>';
            vhCompareUpdateSelectionButtons();
        }

        function vhCompareError(job, message, row) {
            if (!row) {
                row = document.createElement('div');
                row.className = 'border border-danger rounded p-2 mb-2 vh-compare-row';
                const box = document.getElementById('vh-compare-results');
                if (!box) return;
                box.appendChild(row);
            }
            row.classList.remove('is-pending');
            row.classList.add('border-danger');
            row.innerHTML =
                '<div class="d-flex align-items-start gap-2">' +
                '<input type="checkbox" class="form-check-input mt-1 vh-compare-select">' +
                '<div class="flex-grow-1">' +
                '<strong>' + escapeHtml(job.model) + '</strong> · ' +
                escapeHtml(job.voice) + '<div class="text-danger">' +
                escapeHtml(message) + '</div></div></div>';
            vhCompareUpdateSelectionButtons();
        }

        function vhCompareToggleSelectAll() {
            const box = document.getElementById('vh-compare-results');
            if (!box) return;
            const checks = Array.from(box.querySelectorAll('.vh-compare-select'));
            const all = checks.length && checks.every(c => c.checked);
            checks.forEach(c => { c.checked = !all; });
            vhCompareUpdateSelectionButtons();
        }

        async function vhCompareDeleteSelected() {
            const box = document.getElementById('vh-compare-results');
            if (!box) return;
            const rows = Array.from(box.querySelectorAll('.vh-compare-row'))
                .filter(row => {
                    const c = row.querySelector('.vh-compare-select');
                    return c && c.checked;
                });
            if (!rows.length) return;
            if (!window.confirm('删除选中的 ' + rows.length + ' 条对比结果？')) return;
            const urls = rows.map(row => {
                const audio = row.querySelector('audio');
                return audio ? audio.getAttribute('src') : '';
            }).filter(Boolean);
            try {
                if (urls.length) {
                    await API.post('/api/tts/compare/delete', {urls});
                }
            } catch (e) {
                showToast('删除音频文件失败：' + e.message, 'error');
            }
            rows.forEach(row => row.remove());
            vhCompareUpdateSelectionButtons();
        }

        window.vhCompareSaveLibrary = async function (btn) {
            const row = btn.closest('.vh-compare-row');
            if (!row) return;
            const audio = row.querySelector('audio');
            const url = audio ? audio.getAttribute('src') : '';
            if (!url) return;
            const model = row.dataset.model || '';
            const voice = row.dataset.voice || '';
            const type = row.dataset.type || '';
            const text = row.dataset.text || '';
            const defaultName = (model + '_' + voice || '对比音色')
                .replace(/[\\/:*?"<>|]/g, '_');
            const name = (window.prompt('入库音色名称', defaultName) || '').trim();
            if (!name) return;
            try {
                await API.post('/api/tts/compare/save_library', {
                    url, name, ref_text: text,
                    model, voice, type,
                });
                showToast('已入库资源库音色：' + name, 'success', 5000);
            } catch (e) {
                showToast('入库失败：' + (e.message || String(e)), 'error', 7000);
            }
        };

        async function vhCompareSaveVoice(btn) {
            const row = btn.closest('.vh-compare-row');
            if (!row) return;
            const audio = row.querySelector('audio');
            const url = audio ? audio.getAttribute('src') : '';
            if (!url) return;
            const model = (row.querySelector('strong') || {}).textContent || '';
            const meta = (row.querySelector('.text-muted') || {}).textContent || '';
            const voice = meta.split(' · ')[0].trim();
            const defaultName = ((model + '_' + voice) || '对比音色')
                .replace(/[\\/:*?"<>|]/g, '_');
            const name = (window.prompt('保存为音色名称', defaultName) || '').trim();
            if (!name) return;
            try {
                await API.post('/api/tts/compare/save_voice', {
                    url,
                    name,
                    description: (model + ' · ' + voice).trim(),
                    sample_text: ''
                });
                showToast('已复制到已保存音色：' + name, 'success');
                if (typeof loadDesignedVoices === 'function') loadDesignedVoices();
            } catch (e) {
                showToast('复制失败：' + e.message, 'error');
            }
        }

        (function () {
            const box = document.getElementById('vh-compare-results');
            if (box) {
                box.addEventListener('change', function (e) {
                    if (e.target && e.target.classList.contains('vh-compare-select')) {
                        vhCompareUpdateSelectionButtons();
                    }
                });
            }
        })();

        async function vhCompareRun() {
            if (VH_COMPARE_RUNNING) return;
            const text = document.getElementById('vh-compare-text').value.trim();
            if (!text) {
                showToast('请填写对比文本', 'warning');
                return;
            }
            const instruct = document.getElementById('vh-compare-instruct').value.trim();
            const language = document.getElementById('vh-compare-language').value;
            const edit = vhCompareEditEnabled();
            const models = vhCompareSelectedValues('vh-compare-models');
            if (!models.length) {
                showToast('请至少选择一个模型', 'warning');
                return;
            }
            const jobs = [];
            let editType = '';
            let override = null;
            let voices = [];
            if (edit) {
                const voiceSel = document.getElementById('vh-compare-edit-voice');
                const voice = voiceSel ? voiceSel.value : '';
                if (!voice) {
                    showToast('请选择要编辑的角色', 'warning');
                    return;
                }
                editType = vhCompareEditType();
                const refAudio = (document.getElementById('vh-compare-ref-audio')?.value || '').trim();
                const refText = (document.getElementById('vh-compare-ref-text')?.value || '').trim();
                const desc = (document.getElementById('vh-compare-design-desc')?.value || '').trim();
                const adapter = (document.getElementById('vh-compare-adapter')?.value || '').trim();
                if (editType === 'clone' && (!refAudio || !refText)) {
                    showToast('克隆音色需要参考音频和参考文本', 'warning');
                    return;
                }
                if (editType === 'design' && !desc) {
                    showToast('音色设计需要音色描述', 'warning');
                    return;
                }
                if ((editType === 'lora' || editType === 'builtin_lora') && !adapter) {
                    showToast('LoRA 音色需要 adapter_id', 'warning');
                    return;
                }
                override = {
                    type: editType,
                    voice: (document.getElementById('vh-compare-preset-voice')?.value || '').trim(),
                    ref_audio: refAudio,
                    ref_text: refText,
                    description: desc,
                    adapter_id: adapter,
                    character_style: (document.getElementById('vh-compare-style')?.value || '').trim(),
                };
                voices = [voice];
                models.forEach(m => jobs.push({
                    model: m, voice, text, type: editType,
                    voice_override: override,
                }));
            } else {
                voices = vhCompareSelectedValues('vh-compare-voices');
                if (!voices.length) {
                    showToast('请至少选择一个音色', 'warning');
                    return;
                }
                const typeByName = {};
                VH_COMPARE_VOICES.forEach(v => { typeByName[v.name] = v.type || 'clone'; });
                models.forEach(m => voices.forEach(v => jobs.push({
                    model: m, voice: v, text, type: typeByName[v] || 'clone',
                })));
            }
            const total = jobs.length;
            if (total > 24) {
                showToast('一次最多生成 24 条，请减少模型或音色', 'warning');
                return;
            }
            vhCompareStopCarousel();

            const box = document.getElementById('vh-compare-results');
            const status = document.getElementById('vh-compare-status');
            const runBtn = document.getElementById('vh-compare-run');
            const progressWrap = document.getElementById('vh-compare-progress-wrap');
            const progressBar = document.getElementById('vh-compare-progress');
            vhCompareClearResults();
            const pendingRows = jobs.map(job => vhComparePending(job));
            VH_COMPARE_RUNNING = true;
            runBtn.disabled = true;
            VH_COMPARE_START = Date.now();
            VH_COMPARE_DONE = 0;
            VH_COMPARE_TOTAL = jobs.length;
            VH_COMPARE_LABEL = '正在生成';
            if (progressWrap) { progressWrap.style.display = ''; progressWrap.classList.remove('d-none'); }
            if (progressBar) progressBar.style.width = '0%';
            const progressText = document.getElementById('vh-compare-progress-text');
            if (progressText) progressText.textContent = '0/' + jobs.length + ' · 0%';
            if (VH_COMPARE_TIMER) clearInterval(VH_COMPARE_TIMER);
            VH_COMPARE_TIMER = setInterval(vhCompareUpdateProgress, 1000);
            let failed = 0;
            try {
                for (let i = 0; i < jobs.length; i++) {
                    const job = jobs[i];
                    VH_COMPARE_LABEL = '正在生成 ' + (i + 1) + '/' + jobs.length +
                        '：' + job.model + ' / ' + job.voice;
                    vhCompareSetPending(pendingRows[i], job, i, jobs.length);
                    vhCompareUpdateProgress();
                    try {
                        const data = await API.post('/api/tts/compare/speak', {
                            model: job.model,
                            voice: job.voice,
                            text,
                            instruct,
                            language,
                            voice_override: job.voice_override || null,
                        });
                        vhCompareRow(data, pendingRows[i]);
                    } catch (e) {
                        failed += 1;
                        vhCompareError(job, e.message || String(e), pendingRows[i]);
                    }
                    VH_COMPARE_DONE += 1;
                    vhCompareUpdateProgress();
                }
                const elapsed = (Date.now() - VH_COMPARE_START) / 1000;
                status.textContent = '完成 ' + (jobs.length - failed) + ' 条' +
                    (failed ? '，失败 ' + failed + ' 条' : '') +
                    ' · 总用时 ' + vhFmtSeconds(elapsed);
                if (progressBar) progressBar.style.width = '100%';
                if (progressText) progressText.textContent = jobs.length + '/' + jobs.length + ' · 100%';
            } finally {
                if (VH_COMPARE_TIMER) {
                    clearInterval(VH_COMPARE_TIMER);
                    VH_COMPARE_TIMER = null;
                }
                VH_COMPARE_RUNNING = false;
                runBtn.disabled = false;
            }
        }

        function vhCompareStopCarousel() {
            VH_COMPARE_CAROUSEL = false;
            document.querySelectorAll('#vh-compare-results audio').forEach(audio => {
                audio.onended = null;
                try { audio.pause(); audio.currentTime = 0; } catch (e) {}
            });
            document.querySelectorAll('.vh-compare-row.is-playing')
                .forEach(el => el.classList.remove('is-playing'));
            const btn = document.getElementById('vh-compare-carousel');
            if (btn) btn.innerHTML = '<i class="fas fa-repeat me-1"></i>轮播';
        }

        function vhComparePlaySequence(loop) {
            const audios = Array.from(
                document.querySelectorAll('#vh-compare-results audio'));
            if (!audios.length) return;
            audios.forEach(audio => {
                audio.onended = null;
                try { audio.pause(); audio.currentTime = 0; } catch (e) {}
            });
            VH_COMPARE_CAROUSEL = !!loop;
            const btn = document.getElementById('vh-compare-carousel');
            if (btn && loop) btn.innerHTML = '<i class="fas fa-stop me-1"></i>停止轮播';
            const playAt = (i) => {
                if (loop && !VH_COMPARE_CAROUSEL) return;
                if (i >= audios.length) {
                    if (!loop) return;
                    i = 0;
                }
                const audio = audios[i];
                document.querySelectorAll('.vh-compare-row.is-playing')
                    .forEach(el => el.classList.remove('is-playing'));
                const row = audio.closest('.vh-compare-row');
                if (row) row.classList.add('is-playing');
                try { audio.currentTime = 0; } catch (e) {}
                audio.onended = () => playAt(i + 1);
                audio.play().catch(() => playAt(i + 1));
            };
            playAt(0);
        }

        function vhCompareClearResults() {
            vhCompareStopCarousel();
            const box = document.getElementById('vh-compare-results');
            if (box) box.innerHTML = '';
            const playAll = document.getElementById('vh-compare-play-all');
            if (playAll) playAll.disabled = true;
            const carousel = document.getElementById('vh-compare-carousel');
            if (carousel) carousel.disabled = true;
            const wrap = document.getElementById('vh-compare-progress-wrap');
            if (wrap) { wrap.style.display = 'none'; wrap.classList.add('d-none'); }
            const bar = document.getElementById('vh-compare-progress');
            if (bar) bar.style.width = '0%';
            const text = document.getElementById('vh-compare-progress-text');
            if (text) text.textContent = '0/0';
            const status = document.getElementById('vh-compare-status');
            if (status) status.textContent = '';
            if (typeof vhCompareUpdateSelectionButtons === 'function') {
                vhCompareUpdateSelectionButtons();
            }
        }

        function vhComparePlayAll() {
            vhCompareStopCarousel();
            vhComparePlaySequence(false);
        }

        function vhCompareToggleCarousel() {
            if (VH_COMPARE_CAROUSEL) {
                vhCompareStopCarousel();
                return;
            }
            vhComparePlaySequence(true);
        }

        let VH_DESIGN_TIMER = null;

        window.generateDesignPreview = async () => {
            const description = document.getElementById('design-description').value.trim();
            const sampleText = document.getElementById('design-sample-text').value.trim();
            const statusEl = document.getElementById('design-status');
            const previewContainer = document.getElementById('design-preview-container');
            const progressWrap = document.getElementById('vh-design-progress-wrap');

            if (!description) { showToast('Please enter a voice description.', 'warning'); return; }
            if (!sampleText) { showToast('Please enter sample text.', 'warning'); return; }

            const btn = document.getElementById('btn-design-preview');
            btn.disabled = true;
            const started = Date.now();
            const base = window._editingDesignedVoiceId
                ? 'Re-designing preview...'
                : 'Generating preview...';
            const render = () => {
                statusEl.innerHTML = '<i class="fas fa-spinner fa-spin me-1"></i>' +
                    base + ' · ' + Math.round((Date.now() - started) / 1000) + 's';
            };
            render();
            if (progressWrap) { progressWrap.style.display = ''; progressWrap.classList.remove('d-none'); }
            if (VH_DESIGN_TIMER) clearInterval(VH_DESIGN_TIMER);
            VH_DESIGN_TIMER = setInterval(render, 1000);
            previewContainer.style.display = 'none';

            try {
                const result = await API.post('/api/voice_design/preview', {
                    description: description,
                    sample_text: sampleText
                });

                const audio = document.getElementById('design-preview-audio');
                audio.src = result.audio_url + '?t=' + Date.now();
                previewContainer.style.display = 'block';
                statusEl.innerHTML = window._editingDesignedVoiceId
                    ? '<span class="text-success"><i class="fas fa-check me-1"></i>Voice re-designed</span>'
                    : '<span class="text-success"><i class="fas fa-check me-1"></i>Preview ready</span>';

                // Extract filename from URL for save
                window._currentPreviewFile = result.audio_url.split('/').pop().split('?')[0];
            } catch (e) {
                statusEl.innerHTML = `<span class="text-danger"><i class="fas fa-times me-1"></i>Failed: ${escapeHtml(e.message)}</span>`;
            } finally {
                if (VH_DESIGN_TIMER) {
                    clearInterval(VH_DESIGN_TIMER);
                    VH_DESIGN_TIMER = null;
                }
                if (progressWrap) progressWrap.style.display = 'none';
                btn.disabled = false;
            }
        };

        window.saveDesignedVoice = async () => {
            const name = document.getElementById('design-voice-name').value.trim();
            if (!name) { showToast('Please enter a name for the voice.', 'warning'); return; }
            if (!window._currentPreviewFile) { showToast('Generate a preview first.', 'warning'); return; }

            try {
                await API.post('/api/voice_design/save', {
                    name: name,
                    description: document.getElementById('design-description').value.trim(),
                    sample_text: document.getElementById('design-sample-text').value.trim(),
                    preview_file: window._currentPreviewFile
                });
                document.getElementById('design-voice-name').value = '';
                window._editingDesignedVoiceId = null;
                loadDesignedVoices();
                // If we're editing a generated persona, propagate alias choice to voice card and trigger save
                const source = document.getElementById('design-source-name').value;
                const selectedAlias = document.getElementById('design-alias-select').value;
                if (source) {
                    const card = document.querySelector(`.voice-card[data-voice="${source}"]`);
                    if (card) {
                        const aliasSel = card.querySelector('.alias-select');
                        if (aliasSel) {
                            aliasSel.value = selectedAlias || '';
                            // Trigger save via existing auto-save debounce
                            debouncedSaveVoices();
                        }
                    }
                }
            } catch (e) {
                showToast('Error saving voice: ' + e.message, 'error');
            }
        };

        let VH_PREVIEW_AUDIO = null;
        let VH_PREVIEW_BTN = null;

        function vhStopVoicePreview() {
            if (VH_PREVIEW_AUDIO) {
                try {
                    VH_PREVIEW_AUDIO.pause();
                    VH_PREVIEW_AUDIO.currentTime = 0;
                } catch (e) { /* ignore */ }
                VH_PREVIEW_AUDIO = null;
            }
            if (VH_PREVIEW_BTN) {
                VH_PREVIEW_BTN.innerHTML = '<i class="fas fa-play"></i>';
                VH_PREVIEW_BTN = null;
            }
        }

        let VH_VOICE_SEQ_AUDIO = null;
        let VH_VOICE_SEQ_ITEMS = [];
        let VH_VOICE_SEQ_POS = 0;
        let VH_VOICE_SEQ_RUNNING = false;

        function vhSetVoiceSeqButton(running) {
            const btn = document.getElementById('btn-play-voices');
            if (!btn) return;
            btn.innerHTML = running
                ? '<i class="fas fa-stop me-1"></i>停止播放'
                : '<i class="fas fa-play me-1"></i>顺序播放';
        }

        function vhClearVoiceSeqHighlight() {
            document.querySelectorAll('.voice-card.is-playing')
                .forEach(card => card.classList.remove('is-playing'));
        }

        function vhStopVoiceSequence() {
            VH_VOICE_SEQ_RUNNING = false;
            if (VH_VOICE_SEQ_AUDIO) {
                try {
                    VH_VOICE_SEQ_AUDIO.pause();
                    VH_VOICE_SEQ_AUDIO.currentTime = 0;
                } catch (e) { /* ignore */ }
                VH_VOICE_SEQ_AUDIO = null;
            }
            vhClearVoiceSeqHighlight();
            vhSetVoiceSeqButton(false);
        }

        window.vhPlayAllVoices = function () {
            if (VH_VOICE_SEQ_RUNNING) {
                vhStopVoiceSequence();
                return;
            }
            const items = [];
            document.querySelectorAll('.voice-card').forEach(card => {
                const input = card.querySelector('.ref-audio');
                const path = input ? input.value.trim() : '';
                if (path) items.push({card, src: '/' + path});
            });
            if (!items.length) {
                showToast('没有可播放的音色预览', 'warning');
                return;
            }
            vhStopVoicePreview();
            vhStopVoiceSequence();
            VH_VOICE_SEQ_ITEMS = items;
            VH_VOICE_SEQ_POS = 0;
            VH_VOICE_SEQ_RUNNING = true;
            vhSetVoiceSeqButton(true);
            const playAt = (index) => {
                if (!VH_VOICE_SEQ_RUNNING) return;
                if (index >= VH_VOICE_SEQ_ITEMS.length) {
                    vhStopVoiceSequence();
                    return;
                }
                const item = VH_VOICE_SEQ_ITEMS[index];
                VH_VOICE_SEQ_POS = index;
                vhClearVoiceSeqHighlight();
                item.card.classList.add('is-playing');
                item.card.scrollIntoView({behavior: 'smooth', block: 'center'});
                const audio = new Audio(item.src +
                    (item.src.includes('?') ? '&' : '?') + 't=' + Date.now());
                VH_VOICE_SEQ_AUDIO = audio;
                audio.onended = () => playAt(index + 1);
                audio.onerror = () => playAt(index + 1);
                audio.play().catch(() => playAt(index + 1));
            };
            playAt(0);
        };

        function vhToggleVoicePreview(btn, src) {
            if (VH_VOICE_SEQ_RUNNING) vhStopVoiceSequence();
            if (VH_PREVIEW_BTN === btn && VH_PREVIEW_AUDIO && !VH_PREVIEW_AUDIO.paused) {
                vhStopVoicePreview();
                return;
            }
            vhStopVoicePreview();
            if (!src) return;
            const audio = new Audio(src + (src.includes('?') ? '&' : '?') + 't=' + Date.now());
            VH_PREVIEW_AUDIO = audio;
            VH_PREVIEW_BTN = btn || null;
            if (btn) btn.innerHTML = '<i class="fas fa-stop"></i>';
            audio.onended = () => {
                if (VH_PREVIEW_BTN === btn) vhStopVoicePreview();
            };
            audio.play().catch(() => vhStopVoicePreview());
        }

        window.playDesignedVoice = (filename, btn = null) => {
            vhToggleVoicePreview(btn, `/designed_voices/${encodeURIComponent(filename)}`);
        };

        window.deleteDesignedVoice = async (voiceId) => {
            if (!await showConfirm('Delete this designed voice?')) return;
            try {
                const res = await fetch(`/api/voice_design/${encodeURIComponent(voiceId)}`, {method: 'DELETE'});
                if (!res.ok) { const err = await res.json(); showToast(err.detail || 'Failed to delete.', 'error'); return; }
                loadDesignedVoices();
            } catch (e) {
                showToast('Error deleting voice: ' + e.message, 'error');
            }
        };

        window.openDesignedVoiceForEdit = async (voiceId) => {
            try {
                const voice = (window._designedVoicesCache || []).find(v => v.id === voiceId);
                if (!voice) {
                    showToast('Designed voice not found', 'error');
                    return;
                }

                // Switch to Designer tab
                document.querySelector('[data-tab="designer"]').click();

                // Populate fields
                document.getElementById('design-voice-name').value = voice.name || '';
                document.getElementById('design-source-name').value = voice.name || '';
                document.getElementById('design-description').value = voice.description || '';
                document.getElementById('design-sample-text').value = voice.sample_text || '';

                // Populate alias dropdown
                const aliasSelect = document.getElementById('design-alias-select');
                aliasSelect.innerHTML = '<option value="">-- None --</option>';
                const names = (window._voicesNames || []).filter(n => n !== voice.name);
                names.forEach(n => {
                    const opt = document.createElement('option');
                    opt.value = n;
                    opt.text = n;
                    aliasSelect.appendChild(opt);
                });

                // Try to read existing alias from voices config
                try {
                    const voices = await API.get('/api/voices');
                    const entry = voices.find(v => v.name === voice.name);
                    if (entry && entry.config && entry.config.alias_of) {
                        aliasSelect.value = entry.config.alias_of;
                    } else {
                        aliasSelect.value = '';
                    }
                } catch (e) {
                    aliasSelect.value = '';
                }

                // Update preview audio and current preview file
                const audio = document.getElementById('design-preview-audio');
                audio.src = `/designed_voices/${voice.filename}?t=${Date.now()}`;
                window._currentPreviewFile = voice.filename;
                window._editingDesignedVoiceId = voice.id;
                document.getElementById('design-preview-container').style.display = 'block';

                const previewButton = document.getElementById('btn-design-preview');
                if (previewButton) {
                    previewButton.innerHTML = '<i class="fas fa-wand-magic-sparkles me-1"></i>Re-design Voice';
                }

                // Focus description for quick edits
                document.getElementById('design-description').focus();
                showToast('Loaded designed voice for editing', 'info');
            } catch (e) {
                showToast('Failed to load voice for edit: ' + e.message, 'error');
            }
        };

        window.openVoiceDesignEditor = (button) => {
            const card = button.closest('.card-body');
            const cardRoot = button.closest('.voice-card');
            const voiceName = cardRoot ? cardRoot.dataset.voice : '';
            const description = card ? (card.querySelector('.design-description')?.value || '') : '';

            document.querySelector('[data-tab="designer"]').click();
            document.getElementById('design-voice-name').value = voiceName;
            document.getElementById('design-source-name').value = voiceName;
            document.getElementById('design-description').value = description;
            window._editingDesignedVoiceId = voiceName || null;
            window._currentPreviewFile = null;
            document.getElementById('design-preview-container').style.display = 'none';

            const previewButton = document.getElementById('btn-design-preview');
            if (previewButton) {
                previewButton.innerHTML = '<i class="fas fa-wand-magic-sparkles me-1"></i>Re-design Voice';
            }

            const statusEl = document.getElementById('design-status');
            if (statusEl) {
                statusEl.innerHTML = '<span class="text-muted"><i class="fas fa-info me-1"></i>Edit the description, then generate a preview.</span>';
            }
        };

        window.onDesignedVoiceSelect = (select) => {
            const card = select.closest('.card-body');
            const refText = card.querySelector('.ref-text');
            const refAudio = card.querySelector('.ref-audio');
            const playBtn = card.querySelector('.clone-play-btn');
            const deleteBtn = card.querySelector('.clone-delete-btn');
            const val = select.value;

            if (val === '' || val === '__manual__') {
                refAudio.readOnly = false;
                if (val === '__manual__') {
                    refAudio.value = '';
                    refText.value = '';
                }
                if (playBtn) playBtn.style.display = 'none';
                if (deleteBtn) deleteBtn.style.display = 'none';
                refAudio.focus();
                return;
            }

            if (val.startsWith('clone:')) {
                const voiceId = val.substring(6);
                const voice = (window._cloneVoicesCache || []).find(v => v.id === voiceId);
                if (voice) {
                    refAudio.value = `clone_voices/${voice.filename}`;
                    refText.value = '';
                    refAudio.readOnly = true;
                    if (playBtn) playBtn.style.display = 'inline-block';
                    if (deleteBtn) deleteBtn.style.display = 'inline-block';
                }
            } else if (val.startsWith('design:')) {
                const voiceId = val.substring(7);
                const voice = (window._designedVoicesCache || []).find(v => v.id === voiceId);
                if (voice) {
                    refAudio.value = `designed_voices/${voice.filename}`;
                    refText.value = voice.sample_text;
                    refAudio.readOnly = true;
                    if (playBtn) playBtn.style.display = 'inline-block';
                    if (deleteBtn) deleteBtn.style.display = 'none';
                }
            } else {
                // Legacy: plain voice ID (backward compat with old designed voice values)
                const voice = (window._designedVoicesCache || []).find(v => v.id === val);
                if (voice) {
                    refAudio.value = `designed_voices/${voice.filename}`;
                    refText.value = voice.sample_text;
                    refAudio.readOnly = true;
                    if (playBtn) playBtn.style.display = 'inline-block';
                    if (deleteBtn) deleteBtn.style.display = 'none';
                }
            }
            debouncedSaveVoices();
        };

        // --- Clone Voice Upload Handlers ---

        window.uploadCloneVoice = (btn) => {
            const card = btn.closest('.card-body');
            card.querySelector('.clone-voice-file-input').click();
        };

        window.handleCloneVoiceUpload = async (input) => {
            const file = input.files[0];
            if (!file) return;
            input.value = '';

            const formData = new FormData();
            formData.append('file', file);

            try {
                const res = await fetch('/api/clone_voices/upload', { method: 'POST', body: formData });
                if (!res.ok) { const err = await res.json(); showToast(err.detail || 'Upload failed', 'error'); return; }
                const result = await res.json();

                // Refresh cache and rebuild voice cards
                window._cloneVoicesCache = await API.get('/api/clone_voices/list');
                await loadVoices();

                showToast(`Uploaded "${file.name}"`, 'success');
            } catch (e) {
                showToast('Upload failed: ' + e.message, 'error');
            }
        };

        function vhRefAudioUrl(refAudio) {
            if (!refAudio) return '';
            const libPrefix = '/app/data/voice_library/';
            if (refAudio.startsWith(libPrefix)) {
                return '/voice_library/' + refAudio.slice(libPrefix.length);
            }
            if (refAudio.startsWith('voice_library/')) {
                return '/voice_library/' + refAudio.slice('voice_library/'.length);
            }
            const dataPrefix = '/app/data/';
            if (refAudio.startsWith(dataPrefix)) {
                return '/' + refAudio.slice(dataPrefix.length);
            }
            return '/' + String(refAudio).replace(/^\/+/, '');
        }

        window.playCloneVoice = (btn) => {
            const card = btn.closest('.card-body');
            const refAudio = card.querySelector('.ref-audio').value;
            if (refAudio) vhToggleVoicePreview(btn, vhRefAudioUrl(refAudio));
        };

        window.deleteCloneVoice = async (btn) => {
            if (!await showConfirm('Delete this uploaded clone voice?')) return;
            const card = btn.closest('.card-body');
            const select = card.querySelector('.designed-voice-select');
            const val = select.value;
            if (!val.startsWith('clone:')) return;
            const voiceId = val.substring(6);

            try {
                const res = await fetch(`/api/clone_voices/${encodeURIComponent(voiceId)}`, { method: 'DELETE' });
                if (!res.ok) { const err = await res.json(); showToast(err.detail || 'Failed to delete', 'error'); return; }

                window._cloneVoicesCache = await API.get('/api/clone_voices/list');
                await loadVoices();
                showToast('Clone voice deleted', 'success');
            } catch (e) {
                showToast('Error: ' + e.message, 'error');
            }
        };

        // --- LoRA Training ---
        window._loraModelsCache = [];

        async function loadLoraDatasets() {
            try {
                const datasets = await API.get('/api/lora/datasets');
                const listEl = document.getElementById('lora-datasets-list');
                const selectEl = document.getElementById('lora-dataset-select');

                // Update dropdown
                const currentVal = selectEl.value;
                selectEl.innerHTML = '<option value="">-- Select dataset --</option>' +
                    datasets.map(d => `<option value="${escapeHtml(d.dataset_id)}">${escapeHtml(d.dataset_id)} (${d.sample_count} samples)</option>`).join('');
                if (currentVal) selectEl.value = currentVal;

                // Update list
                if (!datasets.length) {
                    listEl.innerHTML = '<span class="text-muted">No datasets uploaded yet.</span>';
                    return;
                }
                listEl.innerHTML = datasets.map(d => `
                    <div class="d-flex justify-content-between align-items-center py-1">
                        <span><strong>${escapeHtml(d.dataset_id)}</strong> <small class="text-muted">(${d.sample_count} samples)</small></span>
                        <button class="btn btn-sm btn-outline-danger" onclick='deleteLoraDataset(${JSON.stringify(d.dataset_id)})'><i class="fas fa-trash"></i></button>
                    </div>
                `).join('');
            } catch (e) {
                console.error('Failed to load LoRA datasets:', e);
            }
        }

        window.uploadLoraDataset = async () => {
            const fileInput = document.getElementById('lora-dataset-file');
            if (!fileInput.files.length) { showToast('Select a ZIP file first.', 'warning'); return; }

            const file = fileInput.files[0];
            if (!file.name.endsWith('.zip')) { showToast('File must be a .zip archive.', 'warning'); return; }

            const formData = new FormData();
            formData.append('file', file);

            try {
                const res = await fetch('/api/lora/upload_dataset', { method: 'POST', body: formData });
                if (!res.ok) {
                    const err = await res.json();
                    showToast(err.detail || 'Upload failed.', 'error');
                    return;
                }
                const result = await res.json();
                showToast(`Dataset "${result.dataset_id}" uploaded (${result.sample_count} samples).`, 'success');
                fileInput.value = '';
                loadLoraDatasets();
            } catch (e) {
                showToast('Upload error: ' + e.message, 'error');
            }
        };

        window.deleteLoraDataset = async (datasetId) => {
            if (!await showConfirm(`Delete dataset "${datasetId}"?`)) return;
            try {
                const res = await fetch(`/api/lora/datasets/${encodeURIComponent(datasetId)}`, { method: 'DELETE' });
                if (!res.ok) { const err = await res.json(); showToast(err.detail || 'Failed to delete.', 'error'); return; }
                loadLoraDatasets();
            } catch (e) {
                showToast('Error deleting dataset: ' + e.message, 'error');
            }
        };


        window.startLoraTraining = async () => {
            const name = document.getElementById('lora-adapter-name').value.trim();
            const datasetId = document.getElementById('lora-dataset-select').value;
            if (!name) { showToast('Enter an adapter name.', 'warning'); return; }
            if (!datasetId) { showToast('Select a dataset.', 'warning'); return; }

            const request = {
                name: name,
                dataset_id: datasetId,
                epochs: parseInt(document.getElementById('lora-epochs').value) || 5,
                lr: parseFloat(document.getElementById('lora-lr').value) || 5e-6,
                batch_size: parseInt(document.getElementById('lora-batch-size').value) || 1,
                lora_r: parseInt(document.getElementById('lora-rank').value) || 32,
                lora_alpha: parseInt(document.getElementById('lora-alpha').value) || 128,
                gradient_accumulation_steps: parseInt(document.getElementById('lora-grad-accum').value) || 8,
                language: document.getElementById('lora-language').value || 'english'
            };

            const btn = document.getElementById('btn-lora-train');
            btn.disabled = true;
            document.getElementById('lora-train-status').innerHTML = '<i class="fas fa-spinner fa-spin me-1"></i>Starting...';

            try {
                const result = await API.post('/api/lora/train', request);
                document.getElementById('lora-progress-section').style.display = 'block';
                document.getElementById('lora-train-status').innerHTML = '<span class="text-info">Training in progress...</span>';
                pollLoraTraining(request.epochs);
            } catch (e) {
                showToast('Failed to start training: ' + e.message, 'error');
                btn.disabled = false;
                document.getElementById('lora-train-status').innerHTML = '';
            }
        };

        function pollLoraTraining(totalEpochs) {
            const logsEl = document.getElementById('lora-train-logs');
            const progressBar = document.getElementById('lora-progress-bar');
            const epochDisplay = document.getElementById('lora-epoch-display');
            const lossDisplay = document.getElementById('lora-loss-display');

            const interval = setInterval(async () => {
                try {
                    const status = await API.get('/api/status/lora_training');
                    logsEl.innerText = status.logs.join('\n');
                    logsEl.scrollTop = logsEl.scrollHeight;

                    // Parse latest metrics from log lines
                    for (let i = status.logs.length - 1; i >= 0; i--) {
                        const line = status.logs[i];
                        const epochMatch = line.match(/\[EPOCH\]\s*(\d+)\/(\d+)\s+avg_loss=([\d.]+)/);
                        if (epochMatch) {
                            const epoch = parseInt(epochMatch[1]);
                            const maxEpoch = parseInt(epochMatch[2]);
                            const loss = epochMatch[3];
                            const pct = Math.round((epoch / maxEpoch) * 100);
                            epochDisplay.innerText = `${epoch}/${maxEpoch}`;
                            lossDisplay.innerText = loss;
                            progressBar.style.width = `${pct}%`;
                            progressBar.innerText = `${pct}%`;
                            break;
                        }
                        const trainMatch = line.match(/\[TRAIN\]\s*epoch=(\d+)\/(\d+)\s+step=\d+\/\d+\s+loss=([\d.]+)/);
                        if (trainMatch) {
                            const epoch = parseInt(trainMatch[1]);
                            const maxEpoch = parseInt(trainMatch[2]);
                            const loss = trainMatch[3];
                            const pct = Math.round(((epoch - 1) / maxEpoch) * 100);
                            epochDisplay.innerText = `${epoch}/${maxEpoch}`;
                            lossDisplay.innerText = loss;
                            progressBar.style.width = `${pct}%`;
                            progressBar.innerText = `${pct}%`;
                            break;
                        }
                    }

                    if (!status.running) {
                        clearInterval(interval);
                        const btn = document.getElementById('btn-lora-train');
                        btn.disabled = false;

                        const isDone = status.logs.some(l => l.includes('[DONE]'));
                        const isError = status.logs.some(l => l.includes('[ERROR]'));

                        if (isDone) {
                            document.getElementById('lora-train-status').innerHTML = '<span class="text-success"><i class="fas fa-check me-1"></i>Training complete!</span>';
                            progressBar.style.width = '100%';
                            progressBar.innerText = '100%';
                            progressBar.classList.remove('progress-bar-animated');
                            progressBar.classList.replace('bg-info', 'bg-success');
                            loadLoraModels();
                        } else if (isError) {
                            document.getElementById('lora-train-status').innerHTML = '<span class="text-danger"><i class="fas fa-times me-1"></i>Training failed</span>';
                            progressBar.classList.remove('progress-bar-animated');
                            progressBar.classList.replace('bg-info', 'bg-danger');
                        } else {
                            document.getElementById('lora-train-status').innerHTML = '<span class="text-warning">Training stopped</span>';
                        }
                    }
                } catch (e) {
                    console.error('LoRA poll error:', e);
                    clearInterval(interval);
                }
            }, 2000);
        }

        async function loadLoraModels() {
            try {
                const models = await API.get('/api/lora/models');
                window._loraModelsCache = models;
                const container = document.getElementById('lora-models-list');
                const testForm = document.getElementById('lora-test-form');

                if (!models.length) {
                    container.innerHTML = '<p class="text-muted mb-0">No adapters available.</p>';
                    testForm.style.display = 'none';
                    return;
                }

                container.innerHTML = `
                    <table class="table table-sm table-hover mb-0">
                        <thead><tr><th>Name</th><th>Dataset</th><th>Epochs</th><th>Final Loss</th><th>Samples</th><th style="width:240px">Actions</th></tr></thead>
                        <tbody>
                            ${models.map(m => `
                                <tr${m.builtin ? ' class="table-light"' : ''}>
                                    <td><strong>${escapeHtml(m.name)}</strong>${m.builtin ? ` <span class="badge bg-secondary">built-in</span>${m.downloaded === false ? ' <span class="badge bg-warning text-dark">not downloaded</span>' : ''}` : ''}</td>
                                    <td>${escapeHtml(m.dataset_id || (m.builtin ? '--' : '--'))}</td>
                                    <td>${m.epochs || '--'}</td>
                                    <td>${m.final_loss != null ? m.final_loss.toFixed(4) : '--'}</td>
                                    <td>${m.sample_count || '--'}</td>
                                    <td>
                                        ${m.builtin && m.downloaded === false ? `
                                            <button class="btn btn-sm btn-outline-warning" id="lora-dl-btn-${escapeHtml(m.id)}" onclick='downloadBuiltinAdapter(${JSON.stringify(m.id)})' title="Download from HuggingFace"><i class="fas fa-download me-1"></i>Download</button>
                                        ` : `
                                            <button class="btn btn-sm ${m.preview_audio_url ? 'btn-outline-success' : 'btn-outline-secondary'} me-1" id="lora-preview-btn-${escapeHtml(m.id)}" onclick='playLoraPreview(${JSON.stringify(m.id)})' title="${m.preview_audio_url ? 'Play preview' : 'Generate and play preview (first time may take a moment)'}"><i class="fas fa-volume-up"></i></button>
                                            <button class="btn btn-sm btn-outline-primary me-1" onclick='testLoraModel(${JSON.stringify(m.id)})' title="Generate test line with custom text"><i class="fas fa-flask me-1"></i>Test</button>
                                            ${m.builtin ? '' : `<button class="btn btn-sm btn-outline-danger" onclick='deleteLoraModel(${JSON.stringify(m.id)})' title="Delete"><i class="fas fa-trash"></i></button>`}
                                        `}
                                    </td>
                                </tr>
                            `).join('')}
                        </tbody>
                    </table>`;

                // Populate test dropdown
                const dropdown = document.getElementById('lora-test-adapter');
                const prevVal = dropdown.value;
                dropdown.innerHTML = models.filter(m => m.downloaded !== false).map(m =>
                    `<option value="${escapeHtml(m.id)}">${escapeHtml(m.name)}</option>`
                ).join('');
                if (prevVal && models.some(m => m.id === prevVal)) dropdown.value = prevVal;
                testForm.style.display = '';
            } catch (e) {
                console.error('Failed to load LoRA models:', e);
            }
        }

        window.playLoraPreview = async (adapterId) => {
            const btn = document.getElementById(`lora-preview-btn-${adapterId}`);
            const origHtml = btn.innerHTML;
            btn.disabled = true;
            btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i>';

            try {
                const result = await API.post(`/api/lora/preview/${encodeURIComponent(adapterId)}`, {});
                const audio = new Audio(`${result.audio_url}?t=${Date.now()}`);
                audio.play();
                // Update button now that preview is cached
                btn.title = 'Play preview';
                btn.classList.replace('btn-outline-secondary', 'btn-outline-success');
            } catch (e) {
                showToast('Preview failed: ' + e.message, 'error');
            } finally {
                btn.disabled = false;
                btn.innerHTML = origHtml;
            }
        };

        window.testLoraModel = (adapterId) => {
            document.getElementById('lora-test-adapter').value = adapterId;
            document.getElementById('lora-test-form').style.display = '';
            document.getElementById('lora-test-text').focus();
        };

        window.runLoraTest = async () => {
            const adapterId = document.getElementById('lora-test-adapter').value;
            const text = document.getElementById('lora-test-text').value.trim();
            const instruct = document.getElementById('lora-test-instruct').value.trim();
            if (!adapterId) { showToast('Select an adapter.', 'warning'); return; }
            if (!text) { showToast('Enter text to synthesize.', 'warning'); return; }

            const statusEl = document.getElementById('lora-test-status');
            statusEl.innerHTML = '<i class="fas fa-spinner fa-spin me-1"></i>Generating...';

            try {
                const result = await API.post('/api/lora/test', {
                    adapter_id: adapterId,
                    text: text,
                    instruct: instruct
                });

                statusEl.innerHTML = '';
                const audioDiv = document.getElementById('lora-test-audio');
                audioDiv.innerHTML = `<audio controls autoplay src="${result.audio_url}?t=${Date.now()}"></audio>`;
            } catch (e) {
                statusEl.innerHTML = `<span class="text-danger">Failed: ${e.message}</span>`;
            }
        };

        window.deleteLoraModel = async (adapterId) => {
            if (!await showConfirm('Delete this trained adapter? This cannot be undone.')) return;
            try {
                const res = await fetch(`/api/lora/models/${encodeURIComponent(adapterId)}`, { method: 'DELETE' });
                if (!res.ok) { const err = await res.json(); showToast(err.detail || 'Failed to delete.', 'error'); return; }
                loadLoraModels();
            } catch (e) {
                showToast('Error deleting adapter: ' + e.message, 'error');
            }
        };

        window.downloadBuiltinAdapter = async (adapterId) => {
            const btn = document.getElementById(`lora-dl-btn-${adapterId}`);
            const origHtml = btn.innerHTML;
            btn.disabled = true;
            btn.innerHTML = '<i class="fas fa-spinner fa-spin me-1"></i>Downloading...';

            try {
                await API.post(`/api/lora/download/${encodeURIComponent(adapterId)}`, {});
                showToast('Adapter downloaded successfully.', 'success');
                loadLoraModels();
            } catch (e) {
                showToast('Download failed: ' + e.message, 'error');
                btn.disabled = false;
                btn.innerHTML = origHtml;
            }
        };

        // ── Dataset Builder ──────────────────────────────────────

        // In-memory row data: [{emotion, text, status, audio_url}, ...]
        let dsbRows = [];
        let dsbPolling = null;
        let dsbBatchRunning = false;
        let dsbSaveMetaTimer = null;
        let dsbSaveRowsTimer = null;
        let dsbCurrentProject = '';
        const DSB_STATUS_CN = {
            pending: '待生成',
            generating: '生成中',
            done: '已完成',
            error: '出错',
        };

        function dsbEmotionValues() {
            const values = new Set();
            dsbRows.forEach(r => {
                const v = String(r.emotion || '').trim();
                if (v) values.add(v);
            });
            return Array.from(values).sort((a, b) => a.localeCompare(b, 'zh-CN'));
        }

        function dsbUpdateEmotionFilter() {
            const sel = document.getElementById('dsb-emotion-filter');
            if (!sel) return;
            const current = sel.value;
            const values = dsbEmotionValues();
            sel.innerHTML = '<option value="">全部</option>' +
                values.map(v => '<option value="' + escapeHtml(v) + '">' +
                    escapeHtml(v) + '</option>').join('');
            sel.value = values.includes(current) ? current : '';
        }

        window.dsbOnEmotionFilterChange = function () {
            dsbRenderTable();
        };

        function dsbVisibleRows() {
            const sel = document.getElementById('dsb-emotion-filter');
            const filter = sel ? sel.value : '';
            return dsbRows.map((row, i) => ({row, i})).filter(x => {
                if (!filter) return true;
                return String(x.row.emotion || '').trim() === filter;
            });
        }

        // Clean up legacy localStorage
        localStorage.removeItem('alexandria-dsb-form');

        let DSB_PROJECTS = [];

        function dsbProjectCategory(name) {
            const n = String(name || '').toLowerCase();
            if (n.startsWith('csemotions_')) return 'CSEMOTIONS';
            if (n.startsWith('aishell3_')) return 'AISHELL-3';
            return '自建 / 其他';
        }

        function dsbRenderProjectSelect(selectedName) {
            const select = document.getElementById('dsb-project-select');
            const catSel = document.getElementById('dsb-project-category');
            if (!select) return;
            const category = catSel ? catSel.value : '';
            const genderSel = document.getElementById('dsb-project-gender');
            const gender = genderSel ? genderSel.value : '';
            let filtered = category
                ? DSB_PROJECTS.filter(p => dsbProjectCategory(p.name) === category)
                : DSB_PROJECTS.slice();
            if (gender) {
                filtered = filtered.filter(p => gender === 'unknown'
                    ? !p.gender : p.gender === gender);
            }
            const selected = selectedName || select.value || '';
            let html = '<option value="">-- 选择项目 --</option>';
            if (selected && !filtered.some(p => p.name === selected)) {
                const cur = DSB_PROJECTS.find(p => p.name === selected);
                if (cur) {
                    const g = cur.gender === 'male' ? '男' :
                        (cur.gender === 'female' ? '女' : '');
                    html += '<optgroup label="当前项目"><option value="' +
                        escapeHtml(cur.name) + '">' + escapeHtml(cur.name) +
                        '（' + (g ? g + ' · ' : '') + '已完成 ' + cur.done_count + '/' +
                        cur.sample_count + '）</option></optgroup>';
                }
            }
            const groups = {};
            filtered.forEach(p => {
                const cat = dsbProjectCategory(p.name);
                (groups[cat] = groups[cat] || []).push(p);
            });
            Object.keys(groups).sort((a, b) => a.localeCompare(b, 'zh-CN')).forEach(cat => {
                html += '<optgroup label="' + escapeHtml(cat) + '">';
                groups[cat].forEach(p => {
                    const g = p.gender === 'male' ? '男' :
                        (p.gender === 'female' ? '女' : '');
                    html += '<option value="' + escapeHtml(p.name) + '">' +
                        escapeHtml(p.name) + '（' + (g ? g + ' · ' : '') +
                        '已完成 ' + p.done_count + '/' + p.sample_count + '）</option>';
                });
                html += '</optgroup>';
            });
            select.innerHTML = html;
            if (selected) select.value = selected;
        }

        window.dsbApplyProjectCategory = function () {
            dsbRenderProjectSelect(document.getElementById('dsb-project-select').value);
        };

        window.dsbApplyProjectGender = function () {
            dsbRenderProjectSelect(document.getElementById('dsb-project-select').value);
        };

        async function dsbLoadProjects(selectName) {
            try {
                const projects = await API.get('/api/dataset_builder/list');
                DSB_PROJECTS = projects;
                const catSel = document.getElementById('dsb-project-category');
                if (catSel) {
                    const currentCat = catSel.value;
                    const cats = Array.from(new Set(projects.map(p => dsbProjectCategory(p.name))))
                        .sort((a, b) => a.localeCompare(b, 'zh-CN'));
                    catSel.innerHTML = '<option value="">全部分类</option>' +
                        cats.map(c => '<option value="' + escapeHtml(c) + '">' +
                            escapeHtml(c) + '</option>').join('');
                    catSel.value = cats.includes(currentCat) ? currentCat : '';
                }
                const current = selectName ||
                    (document.getElementById('dsb-project-select') || {}).value || '';
                dsbRenderProjectSelect(current);
                if (selectName) {
                    dsbOnProjectChange();
                }
            } catch (e) { console.error('Failed to load projects:', e); }
        }

        window.dsbOnProjectChange = async () => {
            const name = document.getElementById('dsb-project-select').value;
            const formArea = document.getElementById('dsb-form-area');
            const deleteBtn = document.getElementById('dsb-btn-delete-project');
            if (!name) {
                dsbCurrentProject = '';
                formArea.style.display = 'none';
                deleteBtn.style.display = 'none';
                dsbRows = [];
                dsbRenderTable();
                return;
            }
            dsbCurrentProject = name;
            formArea.style.display = '';
            deleteBtn.style.display = '';
            await dsbLoadProject(name);
        };

        async function dsbLoadProject(name) {
            try {
                const result = await API.get(`/api/dataset_builder/status/${encodeURIComponent(name)}`);
                document.getElementById('dsb-description').value = result.description || '';
                document.getElementById('dsb-global-seed').value = result.global_seed || '';
                dsbRows = (result.samples || []).map(s => ({
                    emotion: s.emotion || s.description || '',
                    text: s.text || '',
                    seed: s.seed ?? '',
                    status: s.status || 'pending',
                    audio_url: s.audio_url || null,
                    source: s.source || '',
                    speaker: s.speaker || '',
                }));
                if (dsbRows.length === 0) dsbAddRow();
                dsbUpdateEmotionFilter();
                dsbRenderTable();
                // Resume polling if batch is running
                if (result.running) {
                    dsbBatchRunning = true;
                    dsbStartPolling(name);
                    document.getElementById('dsb-btn-gen-all').style.display = 'none';
                    document.getElementById('dsb-btn-cancel').style.display = '';
                }
            } catch (e) {
                dsbRows = [];
                dsbAddRow();
            }
        }

        window.dsbCreateProject = async () => {
            const name = prompt('数据集名称：');
            if (!name || !name.trim()) return;
            try {
                const result = await API.post('/api/dataset_builder/create', { name: name.trim() });
                await dsbLoadProjects(result.name);
            } catch (e) {
                showToast('创建数据集失败：' + e.message, 'error');
            }
        };

        window.dsbOpenImport = function () {
            if (!dsbCurrentProject) {
                showToast('请先选择或新建一个数据集项目', 'warning');
                return;
            }
            const result = document.getElementById('dsb-import-result');
            if (result) { result.style.display = 'none'; result.textContent = ''; }
            const status = document.getElementById('dsb-import-status');
            if (status) status.textContent = '';
            bootstrap.Modal.getOrCreateInstance(
                document.getElementById('dsbImportModal')).show();
        };

        function dsbImportPayload() {
            return {
                name: dsbCurrentProject,
                root: (document.getElementById('dsb-import-root').value || '').trim(),
                metadata_file: (document.getElementById('dsb-import-metadata').value || '').trim(),
                speaker: (document.getElementById('dsb-import-speaker').value || '').trim(),
                max_rows: parseInt(document.getElementById('dsb-import-max').value || '500', 10) || 500,
            };
        }

        window.dsbScanImport = async function () {
            const status = document.getElementById('dsb-import-status');
            const result = document.getElementById('dsb-import-result');
            const payload = dsbImportPayload();
            if (!payload.root) {
                showToast('请填写服务器目录', 'warning');
                return;
            }
            if (status) status.textContent = '扫描中…';
            try {
                const data = await API.post('/api/dataset_builder/import_scan', payload);
                if (result) {
                    result.style.display = '';
                    result.textContent = JSON.stringify(data, null, 2);
                }
                if (status) {
                    status.textContent = '可用 ' + data.usable + ' 条（本次最多导入 ' +
                        data.limit + ' 条），跳过 ' + data.skipped +
                        ' 条' + (data.speakers && data.speakers.length
                            ? '，说话人：' + data.speakers.join('、') : '');
                }
            } catch (e) {
                if (status) status.textContent = '扫描失败：' + (e.message || String(e));
                showToast('扫描失败：' + (e.message || String(e)), 'error');
            }
        };

        window.dsbImportExternal = async function () {
            const status = document.getElementById('dsb-import-status');
            const btn = document.getElementById('dsb-import-btn');
            const payload = dsbImportPayload();
            payload.replace = !!(document.getElementById('dsb-import-replace') || {}).checked;
            if (!payload.root) {
                showToast('请填写服务器目录', 'warning');
                return;
            }
            // 防止导入前的行编辑防抖请求在导入后覆盖 state
            clearTimeout(dsbSaveRowsTimer);
            clearTimeout(dsbSaveMetaTimer);
            if (btn) btn.disabled = true;
            if (status) status.textContent = '导入中，复制音频可能需要几分钟…';
            try {
                const data = await API.post('/api/dataset_builder/import_external', payload);
                if (status) {
                    status.textContent = '已导入 ' + data.imported + ' 条，跳过 ' +
                        data.skipped + ' 条';
                }
                bootstrap.Modal.getOrCreateInstance(
                    document.getElementById('dsbImportModal')).hide();
                await dsbLoadProject(dsbCurrentProject);
                showToast('已导入 ' + data.imported + ' 条外部样本', 'success', 5000);
            } catch (e) {
                if (status) status.textContent = '导入失败：' + (e.message || String(e));
                showToast('导入失败：' + (e.message || String(e)), 'error', 7000);
            } finally {
                if (btn) btn.disabled = false;
            }
        };

        window.dsbDeleteProject = async () => {
            if (!dsbCurrentProject) return;
            if (!await showConfirm(
                    `删除数据集「${dsbCurrentProject}」及其全部样本文件？\n` +
                    '如果已经保存过训练数据集，对应文件也会一起删除。')) return;
            try {
                const res = await fetch(
                    `/api/dataset_builder/${encodeURIComponent(dsbCurrentProject)}`,
                    {method: 'DELETE'});
                const data = await res.json().catch(() => ({}));
                if (!res.ok) throw new Error(data.detail || ('HTTP ' + res.status));
                showToast(data.deleted_training
                    ? '数据集项目和训练集文件已删除'
                    : '数据集项目和样本文件已删除', 'success');
                dsbCurrentProject = '';
                document.getElementById('dsb-form-area').style.display = 'none';
                document.getElementById('dsb-btn-delete-project').style.display = 'none';
                dsbRows = [];
                dsbRenderTable();
                await dsbLoadProjects();
            } catch (e) {
                showToast('删除失败：' + e.message, 'error');
            }
        };

        function dsbSaveForm() {
            if (!dsbCurrentProject) return;
            clearTimeout(dsbSaveMetaTimer);
            dsbSaveMetaTimer = setTimeout(async () => {
                try {
                    await API.post('/api/dataset_builder/update_meta', {
                        name: dsbCurrentProject,
                        description: document.getElementById('dsb-description').value,
                        global_seed: document.getElementById('dsb-global-seed').value,
                    });
                } catch (e) { console.error('Failed to save meta:', e); }
            }, 500);
        }

        function dsbSaveRows() {
            if (!dsbCurrentProject) return;
            clearTimeout(dsbSaveRowsTimer);
            dsbSaveRowsTimer = setTimeout(async () => {
                try {
                    await API.post('/api/dataset_builder/update_rows', {
                        name: dsbCurrentProject,
                        rows: dsbRows.map(r => ({ emotion: r.emotion || '', text: (r.text || '').trim(), seed: r.seed ?? '' })),
                    });
                } catch (e) { console.error('Failed to save rows:', e); }
            }, 500);
        }

        function dsbAddRow(emotion = '', text = '', seed = '') {
            dsbRows.push({ emotion, text, seed, status: 'pending', audio_url: null });
            const filter = document.getElementById('dsb-emotion-filter');
            if (filter) filter.value = '';
            dsbUpdateEmotionFilter();
            dsbRenderTable();
            dsbSaveRows();
            // Focus the new emotion field
            setTimeout(() => {
                const rows = document.querySelectorAll('#dsb-table-body tr');
                const last = rows[rows.length - 1];
                if (last) last.querySelector('input')?.focus();
            }, 50);
        }

        function dsbRemoveRow(index) {
            dsbRows.splice(index, 1);
            dsbUpdateEmotionFilter();
            dsbRenderTable();
            dsbSaveRows();
            dsbUpdateRefDropdown();
        }

        function dsbBuildRowHtml(row, i) {
            const statusColor = row.status === 'done' ? 'success' :
                                row.status === 'generating' ? 'warning' :
                                row.status === 'error' ? 'danger' : 'secondary';
            const statusLabel = DSB_STATUS_CN[row.status] || row.status || '待生成';

            let actionHtml = '';
            if (row.status === 'generating') {
                actionHtml = '<div class="progress" style="width:80px;height:20px;"><div class="progress-bar progress-bar-striped progress-bar-animated bg-warning" style="width:100%"></div></div>';
            } else {
                const genLabel = row.status === 'done' ? '<i class="fas fa-redo"></i>' : '<i class="fas fa-play"></i>';
                actionHtml = `<button class="btn btn-sm btn-primary" onclick="dsbGenSample(${i})" title="${row.status === 'done' ? '重新生成' : '生成'}">${genLabel}</button>`;
            }

            let audioHtml = '';
            if (row.status === 'done' && row.audio_url) {
                audioHtml = `<audio controls src="${row.audio_url}" style="width:180px;height:28px;" onplay="dsbStopOthers(${i})"></audio>`;
            }

            return `<tr data-dsb-idx="${i}" data-dsb-status="${row.status || 'pending'}" data-dsb-audio="${row.audio_url || ''}" class="${row.status === 'generating' ? 'table-info' : ''}">
                <td class="text-center align-middle">${i + 1}</td>
                <td><input type="text" class="form-control form-control-sm" list="dsb-emotion-choices" value="${(row.emotion || '').replace(/"/g, '&quot;')}" onchange="dsbUpdateRow(${i}, 'emotion', this.value)" placeholder="例如：愤怒 / 温柔 / 说书人"></td>
                <td><textarea class="form-control form-control-sm" rows="2" onchange="dsbUpdateRow(${i}, 'text', this.value)" placeholder="样本文本…">${(row.text || '').replace(/</g, '&lt;')}</textarea></td>
                <td><input type="number" class="form-control form-control-sm" value="${row.seed ?? ''}" onchange="dsbUpdateRow(${i}, 'seed', this.value)" placeholder="-" style="width:65px;" min="-1"></td>
                <td class="text-center align-middle">
                    <span class="badge bg-${statusColor}">${statusLabel}</span>
                    ${row.source === 'import' ? '<span class="badge bg-info ms-1" title="' +
                        escapeHtml(row.speaker || '外部导入') + '">导入</span>' : ''}
                </td>
                <td class="align-middle">
                    <div class="d-flex align-items-center gap-1">
                        ${actionHtml}
                        ${audioHtml}
                        <button class="btn btn-sm btn-outline-danger ms-auto" onclick="dsbRemoveRow(${i})" title="删除行"><i class="fas fa-trash"></i></button>
                    </div>
                </td>
            </tr>`;
        }

        function dsbRenderTable(changedIndices) {
            const tbody = document.getElementById('dsb-table-body');
            const filterSel = document.getElementById('dsb-emotion-filter');
            const filter = filterSel ? filterSel.value : '';
            const visible = dsbVisibleRows();

            // 有筛选时始终整表重建；无筛选时保留原来的局部更新
            if (filter || !changedIndices || tbody.children.length !== visible.length) {
                tbody.innerHTML = visible
                    .map(x => dsbBuildRowHtml(x.row, x.i)).join('');
                dsbUpdateProgress();
                dsbUpdateGenAllLabel();
                return;
            }

            // Targeted update: only re-render changed rows
            for (const i of changedIndices) {
                const existing = tbody.children[i];
                if (!existing) continue;
                const row = dsbRows[i];
                const oldStatus = existing.getAttribute('data-dsb-status');
                const oldAudio = existing.getAttribute('data-dsb-audio');
                if (oldStatus === (row.status || 'pending') && oldAudio === (row.audio_url || '')) continue;
                const temp = document.createElement('tbody');
                temp.innerHTML = dsbBuildRowHtml(row, i);
                existing.replaceWith(temp.firstElementChild);
            }
            dsbUpdateProgress();
            dsbUpdateGenAllLabel();
        }

        window.dsbUpdateRow = (index, field, value) => {
            if (dsbRows[index]) {
                dsbRows[index][field] = value;
                if (field === 'emotion') {
                    dsbUpdateEmotionFilter();
                    dsbRenderTable();
                }
                dsbSaveRows();
            }
        };

        window.dsbStopOthers = (index) => {
            document.querySelectorAll('#dsb-table-body audio').forEach(audio => {
                const row = audio.closest('tr');
                if (row && parseInt(row.getAttribute('data-dsb-idx')) !== index) audio.pause();
            });
        };

        let dsbLastDoneCount = -1;

        function dsbUpdateProgress() {
            const done = dsbRows.filter(r => r.status === 'done').length;
            const total = dsbRows.length;
            const pct = total > 0 ? Math.round((done / total) * 100) : 0;
            const wrap = document.getElementById('dsb-progress-wrap');
            const bar = document.getElementById('dsb-progress-bar');
            if (done > 0 || dsbBatchRunning) {
                wrap.style.display = '';
                bar.style.width = pct + '%';
                bar.innerText = `${pct}% (${done}/${total})`;
            } else {
                wrap.style.display = 'none';
            }
            // Only rebuild dropdown when done count actually changes
            if (done !== dsbLastDoneCount) {
                dsbLastDoneCount = done;
                dsbUpdateRefDropdown();
            }
        }

        function dsbUpdateRefDropdown() {
            const select = document.getElementById('dsb-ref-select');
            const doneSamples = dsbRows.map((r, i) => ({ index: i, row: r })).filter(x => x.row.status === 'done');
            select.innerHTML = doneSamples.length === 0
                ? '<option value="0">暂无已完成样本</option>'
                : doneSamples.map(x => `<option value="${x.index}">${x.index + 1}. ${(x.row.emotion || 'neutral').substring(0, 30)} - "${(x.row.text || '').substring(0, 40)}..."</option>`).join('');
        }

        // Single sample generation
        window.dsbGenSample = async (index) => {
            const name = dsbCurrentProject;
            const rootDesc = document.getElementById('dsb-description').value.trim();
            if (!name) { showToast('请先选择或新建数据集项目', 'warning'); return; }
            if (!rootDesc) { showToast('请先填写根音色描述', 'warning'); return; }

            const row = dsbRows[index];
            if (!row || !row.text.trim()) { showToast('这一行没有文本', 'warning'); return; }
            if (row.source === 'import' && !await showConfirm(
                    '这一行是外部导入音频。重新生成会用 Root Voice Description 覆盖它，继续？')) {
                return;
            }

            const emotion = row.emotion.trim();
            const description = emotion ? `${rootDesc}, ${emotion}` : rootDesc;

            // Resolve seed: per-line > global > random
            const globalSeed = parseInt(document.getElementById('dsb-global-seed').value);
            const lineSeed = row.seed !== '' ? parseInt(row.seed) : NaN;
            const seed = !isNaN(lineSeed) && lineSeed >= 0 ? lineSeed : (!isNaN(globalSeed) && globalSeed >= 0 ? globalSeed : -1);

            // Optimistic UI
            dsbRows[index].status = 'generating';
            dsbRenderTable([index]);

            try {
                const result = await API.post('/api/dataset_builder/generate_sample', {
                    description,
                    text: row.text.trim(),
                    dataset_name: name,
                    sample_index: index,
                    seed,
                });
                dsbRows[index].status = 'done';
                dsbRows[index].audio_url = result.audio_url;
            } catch (e) {
                dsbRows[index].status = 'error';
                console.error('Sample generation failed:', e);
            }
            dsbRenderTable([index]);
        };

        // Batch generation
        function dsbUpdateGenAllLabel() {
            const btn = document.getElementById('dsb-btn-gen-all');
            if (!btn || typeof dsbRows === 'undefined') return;
            const pending = dsbRows.filter(r => (r.text || '').trim() && r.status !== 'done').length;
            const regenable = dsbRows.filter(r =>
                (r.text || '').trim() && r.source !== 'import').length;
            if (!pending && !regenable) {
                btn.disabled = true;
                btn.innerHTML = '<i class="fas fa-info-circle me-1"></i>导入样本不参与批量生成';
                btn.classList.remove('btn-success');
                btn.classList.add('btn-outline-secondary');
                return;
            }
            btn.disabled = false;
            btn.innerHTML = pending
                ? '<i class="fas fa-play me-1"></i>生成待处理 (' + pending + ')'
                : '<i class="fas fa-redo me-1"></i>全部重新生成';
            btn.classList.toggle('btn-success', !!pending);
            btn.classList.toggle('btn-outline-success', !pending);
        }

        window.dsbGenerateAllAuto = () => {
            const pending = dsbRows.filter(r => (r.text || '').trim() && r.status !== 'done').length;
            if (!pending && !dsbRows.some(r =>
                    (r.text || '').trim() && r.source !== 'import')) {
                showToast('当前只有导入样本；批量生成不会覆盖导入音频，如需重生成请单条操作', 'info', 5000);
                return;
            }
            dsbGenerateAll(pending === 0);
        };

        window.dsbGenerateAll = async (regenAll = false) => {
            const name = dsbCurrentProject;
            const rootDesc = document.getElementById('dsb-description').value.trim();
            if (!name) { showToast('请先选择或新建数据集项目', 'warning'); return; }
            if (!rootDesc) { showToast('请先填写根音色描述', 'warning'); return; }

            const samples = dsbRows.filter(r =>
                r.text.trim() && (!regenAll || r.source !== 'import'));
            if (samples.length === 0) {
                showToast(regenAll
                    ? '没有可批量重生成的非导入样本；导入音频请单条重新生成'
                    : '请至少添加一条有文本的样本', 'warning');
                return;
            }

            const indices = regenAll
                ? dsbRows.map((_, i) => i).filter(i =>
                    dsbRows[i].text.trim() && dsbRows[i].source !== 'import')
                : dsbRows.map((r, i) => i).filter(i =>
                    dsbRows[i].text.trim() && dsbRows[i].status !== 'done');

            if (indices.length === 0) { showToast('所有样本都已生成', 'warning'); return; }
            if (regenAll && !await showConfirm(
                    `重新生成 ${indices.length} 条非导入样本？导入样本不会被覆盖。`)) return;

            // Mark as generating
            indices.forEach(i => { dsbRows[i].status = 'generating'; });
            dsbRenderTable();
            dsbBatchRunning = true;
            document.getElementById('dsb-btn-gen-all').style.display = 'none';
            document.getElementById('dsb-btn-cancel').style.display = '';
            document.getElementById('dsb-logs').style.display = '';

            const globalSeed = parseInt(document.getElementById('dsb-global-seed').value);
            const perSeeds = dsbRows.map(r => r.seed !== '' && r.seed !== undefined ? parseInt(r.seed) : -1);

            try {
                await API.post('/api/dataset_builder/generate_batch', {
                    name,
                    description: rootDesc,
                    samples: dsbRows.map(r => ({ emotion: r.emotion || '', text: r.text || '' })),
                    indices,
                    global_seed: !isNaN(globalSeed) && globalSeed >= 0 ? globalSeed : -1,
                    seeds: perSeeds,
                });

                // Start polling
                dsbStartPolling(name);
            } catch (e) {
                showToast('批量生成失败：' + e.message, 'error');
                dsbStopBatch();
            }
        };

        function dsbStartPolling(name) {
            if (dsbPolling) clearInterval(dsbPolling);
            dsbPolling = setInterval(() => dsbPollStatus(name), 2000);
        }

        async function dsbPollStatus(name, silent = false) {
            try {
                const result = await API.get(`/api/dataset_builder/status/${encodeURIComponent(name)}`);
                const serverSamples = result.samples || [];

                // Merge server state into local rows, creating missing rows
                const changed = [];
                let added = false;
                serverSamples.forEach((s, i) => {
                    if (i < dsbRows.length) {
                        const oldStatus = dsbRows[i].status;
                        const oldAudio = dsbRows[i].audio_url;
                        if (s.status) dsbRows[i].status = s.status;
                        if (s.audio_url) dsbRows[i].audio_url = s.audio_url;
                        if (dsbRows[i].status !== oldStatus || dsbRows[i].audio_url !== oldAudio) changed.push(i);
                    } else {
                        dsbRows.push({
                            emotion: s.description || '',
                            text: s.text || '',
                            seed: s.seed ?? '',
                            status: s.status || 'pending',
                            audio_url: s.audio_url || null
                        });
                        added = true;
                    }
                });

                if (added) {
                    dsbRenderTable();
                } else if (changed.length > 0) {
                    dsbRenderTable(changed);
                }

                // Update logs
                if (result.logs && result.logs.length > 0) {
                    const logsEl = document.getElementById('dsb-logs');
                    logsEl.style.display = '';
                    logsEl.innerText = result.logs.join('\n');
                    logsEl.scrollTop = logsEl.scrollHeight;
                }

                // Resume polling if server is still running (e.g. after page reload)
                if (result.running && !dsbBatchRunning) {
                    dsbBatchRunning = true;
                    dsbStartPolling(name);
                    document.getElementById('dsb-btn-gen-all').style.display = 'none';
                    document.getElementById('dsb-btn-cancel').style.display = '';
                }

                // Check if batch is done
                if (!result.running && dsbBatchRunning) {
                    dsbStopBatch();
                }

                // If not running and this was a one-time check, stop polling
                if (!result.running && silent && dsbPolling) {
                    clearInterval(dsbPolling);
                    dsbPolling = null;
                }
            } catch (e) {
                if (!silent) console.error('Poll error:', e);
                // Status endpoint may 404 if no state.json yet — ignore silently
                if (silent && dsbPolling) {
                    clearInterval(dsbPolling);
                    dsbPolling = null;
                }
            }
        }

        function dsbStopBatch() {
            dsbBatchRunning = false;
            if (dsbPolling) { clearInterval(dsbPolling); dsbPolling = null; }
            document.getElementById('dsb-btn-gen-all').style.display = '';
            document.getElementById('dsb-btn-cancel').style.display = 'none';
            dsbRenderTable();
        }

        window.dsbCancel = async () => {
            try {
                await API.post('/api/dataset_builder/cancel', {});
            } catch (e) { console.error('Cancel error:', e); }
        };

        // Import / Export
        window.dsbImport = (event) => {
            const file = event.target.files[0];
            if (!file) return;
            const reader = new FileReader();
            reader.onload = (e) => {
                try {
                    const data = JSON.parse(e.target.result);
                    if (!Array.isArray(data)) throw new Error('JSON 必须是数组');
                    dsbRows = data.map(item => ({
                        emotion: item.emotion || item.instruct || '',
                        text: item.text || '',
                        seed: item.seed ?? '',
                        status: 'pending',
                        audio_url: null,
                    }));
                    const filter = document.getElementById('dsb-emotion-filter');
                    if (filter) filter.value = '';
                    dsbUpdateEmotionFilter();
                    dsbRenderTable();
                    dsbSaveRows();
                } catch (err) {
                    showToast('导入失败：' + err.message, 'error');
                }
            };
            reader.readAsText(file);
            event.target.value = '';  // reset file input
        };

        window.dsbExport = () => {
            const data = dsbRows.map(r => {
                const entry = { emotion: r.emotion, text: r.text };
                if (r.seed !== '' && r.seed !== undefined) entry.seed = parseInt(r.seed);
                return entry;
            });
            const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            const name = dsbCurrentProject || 'dataset';
            a.download = `${name}_script.json`;
            a.click();
            URL.revokeObjectURL(url);
        };

        // Save as training dataset
        window.dsbSave = async () => {
            const name = dsbCurrentProject;
            if (!name) { showToast('请先选择或新建数据集项目', 'warning'); return; }

            const doneSamples = dsbRows.filter(r => r.status === 'done');
            if (doneSamples.length === 0) { showToast('没有已完成样本可保存，请先生成或导入样本', 'warning'); return; }

            const refIdx = parseInt(document.getElementById('dsb-ref-select').value) || 0;

            if (!await showConfirm(`将「${name}」保存为训练数据集？共 ${doneSamples.length} 条样本。`)) return;

            const statusEl = document.getElementById('dsb-save-status');
            statusEl.innerHTML = '<i class="fas fa-spinner fa-spin me-1"></i>保存中…';

            try {
                const result = await API.post('/api/dataset_builder/save', {
                    name,
                    ref_index: refIdx,
                });
                statusEl.innerHTML = `<span class="text-success"><i class="fas fa-check me-1"></i>已保存 ${result.sample_count} 条样本</span>`;
            } catch (e) {
                statusEl.innerHTML = `<span class="text-danger">保存失败：${escapeHtml(e.message)}</span>`;
            }
        };

        // Persist on input changes
        document.getElementById('dsb-description')?.addEventListener('input', dsbSaveForm);
        document.getElementById('dsb-global-seed')?.addEventListener('input', dsbSaveForm);

        async function updateSystemStats() {
            try {
                const stats = await API.get('/api/system/stats');
                const gpuEl = document.getElementById('sys-gpu-val');
                const gpuWrap = document.getElementById('sys-gpu');
                const diskEl = document.getElementById('sys-disk-val');
                const diskWrap = document.getElementById('sys-disk');

                if (stats.gpu) {
                    const used = stats.gpu.reserved_gb.toFixed(1);
                    const total = stats.gpu.total_gb.toFixed(1);
                    gpuEl.textContent = `${used}/${total} GB`;
                    if (stats.gpu.allocated_percent > 90) {
                        gpuWrap.classList.add('text-danger');
                        gpuWrap.classList.remove('text-light');
                    } else {
                        gpuWrap.classList.remove('text-danger');
                        gpuWrap.classList.add('text-light');
                    }
                } else {
                    gpuEl.textContent = 'N/A';
                }

                diskEl.textContent = `${stats.disk.free_gb} GB`;
                if (stats.disk.low_space) {
                    diskWrap.classList.add('text-danger');
                    diskWrap.classList.remove('text-light');
                } else {
                    diskWrap.classList.remove('text-danger');
                    diskWrap.classList.add('text-light');
                }
            } catch (e) { console.error('Failed to update system stats', e); }
        }

        // Reveal optional feature tabs that depend on files not always present
        // (e.g. the Preparer tab needs app/alexandria_preparer.py on disk).
        async function initOptionalFeatures() {
            try {
                const features = await API.get('/api/features');
                if (features.preparer) {
                    document.getElementById('nav-preparer').style.display = '';
                }
            } catch (e) { console.error('Failed to load feature availability', e); }
        }

        async function loadUserSettings() {
            let user = '—';
            try {
                const d = await API.get('/api/whoami');
                user = d.user || 'anonymous';
            } catch (e) {
                user = 'N/A';
            }
            document.getElementById('nav-user').textContent = user;
            document.getElementById('settings-user').textContent = user;

            let version = '—';
            try {
                const v = await API.get('/api/version');
                version = v.version || '—';
            } catch (e) {}
            document.getElementById('app-version').textContent = version;
            window.VH_PAGE_VERSION = version;
            if (typeof vhStartVersionWatch === 'function') vhStartVersionWatch();
            const sideVersion = document.getElementById('vh-sidebar-version');
            if (sideVersion) sideVersion.textContent = 'v' + version;
            const badge = document.getElementById('app-version-badge');
            if (badge) badge.textContent = version;

            let lang = 'zh';
            try { lang = localStorage.getItem('voicehub_lang') || 'zh'; } catch (e) {}
            document.querySelectorAll('.lang-btn').forEach(btn => {
                const on = btn.dataset.lang === lang;
                btn.classList.toggle('active', on);
                btn.setAttribute('aria-pressed', on ? 'true' : 'false');
            });
            const langEl = document.getElementById('settings-lang-current');
            if (langEl) langEl.textContent = lang === 'en' ? 'English' : '中文';
            vhUpdateSettingsUI();
        }

        function formatBytes(n) {
            if (!n) return '0 B';
            const units = ['B', 'KB', 'MB', 'GB', 'TB'];
            let i = 0;
            while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
            return n.toFixed(1) + ' ' + units[i];
        }

        function vhLogClientEvent(task, message) {
            try {
                fetch('/api/logs/event', {
                    method: 'POST',
                    credentials: 'same-origin',
                    headers: {'Content-Type': 'application/json'},
                    body: JSON.stringify({task, message}),
                    keepalive: true
                });
            } catch (e) {}
        }

        function setUILang(lang) {
            try { localStorage.setItem('voicehub_lang', lang); } catch (e) {}
            vhLogClientEvent('settings', '切换界面语言：' + (lang === 'en' ? 'English' : '中文'));
            location.reload();
        }

        function showCertHelp(e) {
            if (e) e.preventDefault();
            bootstrap.Modal.getOrCreateInstance(
                document.getElementById('certModal')).show();
        }

        async function showChangelog(e) {
            if (e) e.preventDefault();
            const body = document.getElementById('changelog-body');
            body.textContent = '加载中...';
            const modalEl = document.getElementById('changelogModal');
            bootstrap.Modal.getOrCreateInstance(modalEl).show();
            try {
                const r = await fetch('/api/changelog', { credentials: 'same-origin' });
                if (!r.ok) throw new Error('HTTP ' + r.status);
                const md = await r.text();
                if (window.marked && typeof window.marked.parse === 'function') {
                    body.innerHTML = marked.parse(md);
                    body.querySelectorAll('h2').forEach(h => {
                        const match = (h.textContent || '').trim()
                            .match(/^\[([^\]]+)\]\s*-\s*(.+)$/);
                        if (!match) return;
                        h.textContent = '';
                        const version = document.createElement('span');
                        version.className = 'cl-version';
                        version.textContent = 'v' + match[1];
                        const date = document.createElement('span');
                        date.className = 'cl-date';
                        date.textContent = match[2].trim();
                        h.append(version, date);
                    });
                } else {
                    body.innerHTML = '<pre class="mb-0">' + escapeHtml(md) + '</pre>';
                }
            } catch (err) {
                body.innerHTML = '<div class="text-danger">加载失败：' +
                    escapeHtml(err.message || String(err)) + '</div>';
            }
        }

        // ── 解析结果查看 ──────────────────────────────────────────
        let parsedAll = [];
        let parsedRows = [];
        let parsedGroups = [];
        let parsedPage = 0;
        let parsedScenes = [];
        let parsedView = 'table';

        function parsedChapterTitle(entry) {
            if (entry && entry.chapter_title) return entry.chapter_title;
            const raw = entry ? entry.chapter : null;
            if (raw !== null && raw !== undefined && raw !== '') return '第 ' + raw + ' 章';
            return '未分章';
        }

        function parsedBuildGroups() {
            const map = new Map();
            parsedRows.forEach(({entry, idx}) => {
                const raw = entry.chapter;
                const key = (raw === null || raw === undefined || raw === '') ? '__none__' : String(raw);
                let group = map.get(key);
                if (!group) {
                    const num = Number(raw);
                    group = {
                        key,
                        order: Number.isFinite(num) ? num : Number.MAX_SAFE_INTEGER,
                        title: parsedChapterTitle(entry),
                        rows: []
                    };
                    map.set(key, group);
                }
                group.rows.push({entry, idx});
            });
            parsedGroups = [...map.values()].sort((a, b) =>
                a.order - b.order || a.title.localeCompare(b.title));
        }

        function parsedUpdateChapterSelect() {
            const sel = document.getElementById('parsed-chapter');
            if (!sel) return;
            sel.innerHTML = parsedGroups.length
                ? parsedGroups.map(g =>
                    '<option value="' + escapeHtml(g.key) + '">' +
                    escapeHtml(g.title) + '（' + g.rows.length + '）</option>').join('')
                : '<option value="">没有匹配的章节</option>';
            sel.disabled = !parsedGroups.length;
            const group = parsedGroups[parsedPage];
            if (group) sel.value = group.key;
        }

        function parsedApplyFilter() {
            const spk = document.getElementById('parsed-speaker').value;
            const q = document.getElementById('parsed-search').value.trim().toLowerCase();
            const previous = parsedGroups[parsedPage];
            const previousKey = previous ? previous.key : '';
            parsedRows = [];
            parsedAll.forEach((entry, idx) => {
                const speaker = entry.speaker || entry.type || '未知';
                if (spk && speaker !== spk) return;
                if (q) {
                    const hay = (speaker + ' ' + (entry.text || '') + ' ' +
                        (entry.instruct || '')).toLowerCase();
                    if (!hay.includes(q)) return;
                }
                parsedRows.push({entry, idx});
            });
            parsedBuildGroups();
            let nextPage = parsedGroups.findIndex(g => g.key === previousKey);
            if (nextPage < 0) nextPage = 0;
            parsedPage = Math.min(Math.max(nextPage, 0), Math.max(parsedGroups.length - 1, 0));
            parsedUpdateChapterSelect();
            parsedRender();
        }

        function parsedRender() {
            const pages = Math.max(1, parsedGroups.length);
            if (parsedPage >= pages) parsedPage = pages - 1;
            if (parsedPage < 0) parsedPage = 0;
            const group = parsedGroups[parsedPage] || null;
            const rows = group ? group.rows : [];
            const tableView = document.getElementById('parsed-table-view');
            const sceneView = document.getElementById('parsed-scene-view');
            if (tableView) tableView.style.display = parsedView === 'scene' ? 'none' : '';
            if (sceneView) sceneView.style.display = parsedView === 'scene' ? '' : 'none';
            const tableBtn = document.getElementById('parsed-view-table');
            const sceneBtn = document.getElementById('parsed-view-scene');
            if (tableBtn) {
                tableBtn.classList.toggle('btn-secondary', parsedView === 'table');
                tableBtn.classList.toggle('btn-outline-secondary', parsedView !== 'table');
            }
            if (sceneBtn) {
                sceneBtn.classList.toggle('btn-secondary', parsedView === 'scene');
                sceneBtn.classList.toggle('btn-outline-secondary', parsedView !== 'scene');
            }
            const viewHint = document.getElementById('parsed-view-hint');
            if (viewHint) {
                viewHint.textContent = parsedScenes.length
                    ? '场景卡 ' + parsedScenes.length + ' 场'
                    : '本章暂无场景卡';
            }
            if (parsedView === 'scene' && typeof parsedRenderScene === 'function') parsedRenderScene(group);
            const body = document.getElementById('parsed-body');
            if (!rows.length) {
                body.innerHTML = '<tr><td colspan="5" class="text-center text-muted py-3">没有匹配的条目</td></tr>';
            } else {
                body.innerHTML = rows.map(({entry, idx}, i) => {
                    const speaker = entry.speaker || entry.type || '未知';
                    return '<tr>' +
                        '<td class="text-muted small" title="全局第 ' + (idx + 1) + ' 条">' + (i + 1) + '</td>' +
                        '<td><span class="badge bg-secondary">' + escapeHtml(speaker) + '</span></td>' +
                        '<td style="white-space:pre-wrap;">' + escapeHtml(entry.text || '') + '</td>' +
                        '<td class="small text-muted" style="white-space:pre-wrap;">' +
                            escapeHtml(entry.instruct || '') + '</td>' +
                        '<td class="text-nowrap">' +
                            '<button class="btn btn-sm btn-outline-primary me-1 parsed-edit" data-index="' + idx + '">编辑</button>' +
                            '<button class="btn btn-sm btn-outline-danger parsed-delete" data-index="' + idx + '">删除</button>' +
                        '</td>' +
                        '</tr>';
                }).join('');
            }
            const info = document.getElementById('parsed-page-info');
            if (group) {
                info.textContent = '第 ' + (parsedPage + 1) + '/' + pages + ' 章 · ' +
                    group.title + ' · 本章 ' + group.rows.length + ' 条 · 筛选后 ' +
                    parsedRows.length + ' 条 · 全部 ' + parsedAll.length + ' 条';
            } else {
                info.textContent = '没有匹配的条目 · 全部 ' + parsedAll.length + ' 条';
            }
            document.getElementById('parsed-prev').disabled = !group || parsedPage <= 0;
            document.getElementById('parsed-next').disabled = !group || parsedPage >= pages - 1;
            const chapterSel = document.getElementById('parsed-chapter');
            if (chapterSel && group) chapterSel.value = group.key;
        }

        async function showParsedResult(e) {
            if (e) e.preventDefault();
            bootstrap.Offcanvas.getOrCreateInstance(
                document.getElementById('parsedDrawer')).show();
            document.getElementById('parsed-summary').textContent = '加载中...';
            document.getElementById('parsed-body').innerHTML = '';
            document.getElementById('parsed-speaker').innerHTML =
                '<option value="">全部说话人</option>';
            document.getElementById('parsed-search').value = '';
            try {
                const data = await API.get('/api/annotated_script');
                parsedAll = Array.isArray(data) ? data : [];
                if (typeof parsedLoadScenes === 'function') await parsedLoadScenes();
            } catch (err) {
                parsedAll = [];
                parsedRows = [];
                parsedGroups = [];
                parsedPage = 0;
                document.getElementById('parsed-summary').innerHTML =
                    '<span class="text-danger">还没有解析结果，请先点“生成标注脚本”。</span>';
                parsedApplyFilter();
                return;
            }
            const counts = {};
            const chapterKeys = new Set();
            parsedAll.forEach(entry => {
                const speaker = entry.speaker || entry.type || '未知';
                counts[speaker] = (counts[speaker] || 0) + 1;
                chapterKeys.add(entry.chapter === null || entry.chapter === undefined ? '__none__' : String(entry.chapter));
            });
            const names = Object.keys(counts).sort();
            document.getElementById('parsed-speaker').innerHTML =
                '<option value="">全部说话人</option>' + names.map(name =>
                    '<option value="' + escapeHtml(name) + '">' +
                    escapeHtml(name) + '（' + counts[name] + '）</option>').join('');
            document.getElementById('parsed-summary').textContent =
                '共 ' + parsedAll.length + ' 条 · ' + chapterKeys.size + ' 章 · ' + names.length + ' 个说话人';
            const viewHint = document.getElementById('parsed-view-hint');
            if (viewHint) {
                viewHint.textContent = parsedScenes.length
                    ? '场景卡 ' + parsedScenes.length + ' 场'
                    : '本章暂无场景卡';
            }
            const dl = document.getElementById('parsed-download');
            if (dl._url) URL.revokeObjectURL(dl._url);
            dl._url = URL.createObjectURL(new Blob(
                [JSON.stringify(parsedAll, null, 2)],
                {type: 'application/json'}));
            dl.href = dl._url;
            parsedApplyFilter();
        }

        function openScriptEntry(index) {
            const entry = index === null ? null : parsedAll[index];
            document.getElementById('script-entry-index').value = index === null ? '' : index;
            document.getElementById('script-entry-title').textContent =
                index === null ? '新增脚本条目' : '编辑脚本条目';
            document.getElementById('script-entry-speaker').value =
                entry ? (entry.speaker || entry.type || 'NARRATOR') : 'NARRATOR';
            document.getElementById('script-entry-instruct').value =
                entry ? (entry.instruct || '') : '';
            document.getElementById('script-entry-text').value =
                entry ? (entry.text || '') : '';
            document.getElementById('script-entry-delete').style.display =
                index === null ? 'none' : '';
            bootstrap.Modal.getOrCreateInstance(
                document.getElementById('scriptEntryModal')).show();
        }

        async function saveScriptEntry() {
            const raw = document.getElementById('script-entry-index').value;
            const payload = {
                speaker: document.getElementById('script-entry-speaker').value.trim() || 'NARRATOR',
                instruct: document.getElementById('script-entry-instruct').value,
                text: document.getElementById('script-entry-text').value
            };
            try {
                if (raw === '') {
                    await API.post('/api/annotated_script/append', payload);
                } else {
                    const index = parseInt(raw, 10);
                    const res = await fetch('/api/annotated_script/' + index, {
                        method: 'PUT',
                        headers: {'Content-Type': 'application/json'},
                        body: JSON.stringify(payload)
                    });
                    await API._handleError(res);
                }
                bootstrap.Modal.getOrCreateInstance(
                    document.getElementById('scriptEntryModal')).hide();
                showToast('脚本已保存；音频分段需要重建', 'success');
                await reloadParsedData();
            } catch (e) {
                showToast('保存失败：' + e.message, 'error');
            }
        }

        async function deleteScriptEntry(index) {
            if (!await showConfirm('删除这条脚本条目？')) return;
            try {
                const res = await fetch('/api/annotated_script/' + index, {method: 'DELETE'});
                await API._handleError(res);
                bootstrap.Modal.getOrCreateInstance(
                    document.getElementById('scriptEntryModal')).hide();
                showToast('已删除；音频分段需要重建', 'success');
                await reloadParsedData();
            } catch (e) {
                showToast('删除失败：' + e.message, 'error');
            }
        }

        async function reloadParsedData() {
            try {
                const data = await API.get('/api/annotated_script');
                parsedAll = Array.isArray(data) ? data : [];
                const sel = document.getElementById('parsed-speaker');
                const current = sel.value;
                const counts = {};
                parsedAll.forEach(e => {
                    const s = e.speaker || e.type || '未知';
                    counts[s] = (counts[s] || 0) + 1;
                });
                sel.innerHTML = '<option value="">全部说话人</option>' +
                    Object.keys(counts).sort().map(n =>
                        '<option value="' + escapeHtml(n) + '">' + escapeHtml(n) +
                        '（' + counts[n] + '）</option>').join('');
                if (current && counts[current]) sel.value = current;
                const chapterKeys = new Set(parsedAll.map(e =>
                    e.chapter === null || e.chapter === undefined ? '__none__' : String(e.chapter)));
                document.getElementById('parsed-summary').textContent =
                    '共 ' + parsedAll.length + ' 条 · ' + chapterKeys.size + ' 章 · ' +
                    Object.keys(counts).length + ' 个说话人';
                parsedApplyFilter();
            } catch (e) {
                showToast('刷新解析结果失败：' + e.message, 'error');
            }
        }

        async function assembleScriptParts() {
            try {
                const r = await API.post('/api/script/assemble', {});
                showToast('已拼装 ' + r.entries + ' 条脚本', 'success');
                await reloadParsedData();
            } catch (e) {
                showToast('拼装失败：' + e.message, 'error');
            }
        }

        async function rebuildAudioChunks() {
            if (!await showConfirm('按当前脚本重建音频分段？已有分段状态会重置。')) return;
            try {
                const r = await API.post('/api/chunks/rebuild', {});
                showToast('已重建 ' + r.total + ' 个分段', 'success');
            } catch (e) {
                showToast('重建失败：' + e.message, 'error');
            }
        }

        function initParsedUI() {
            const btn = document.getElementById('btn-show-parsed');
            if (!btn) return;
            btn.addEventListener('click', showParsedResult);
            document.getElementById('parsed-add').addEventListener('click', () => openScriptEntry(null));
            document.getElementById('parsed-rebuild').addEventListener('click', rebuildAudioChunks);
            document.getElementById('parsed-assemble').addEventListener('click', assembleScriptParts);
            document.getElementById('parsed-body').addEventListener('click', (e) => {
                const edit = e.target.closest('.parsed-edit');
                if (edit) { openScriptEntry(parseInt(edit.dataset.index, 10)); return; }
                const del = e.target.closest('.parsed-delete');
                if (del) { deleteScriptEntry(parseInt(del.dataset.index, 10)); }
            });
            const sceneViewEl = document.getElementById('parsed-scene-view');
            if (sceneViewEl) {
                sceneViewEl.addEventListener('click', (e) => {
                    const edit = e.target.closest('.parsed-edit');
                    if (edit) { openScriptEntry(parseInt(edit.dataset.index, 10)); return; }
                    const del = e.target.closest('.parsed-delete');
                    if (del) { deleteScriptEntry(parseInt(del.dataset.index, 10)); }
                });
            }
            document.getElementById('script-entry-save').addEventListener('click', saveScriptEntry);
            document.getElementById('script-entry-delete').addEventListener('click', () => {
                const raw = document.getElementById('script-entry-index').value;
                if (raw !== '') deleteScriptEntry(parseInt(raw, 10));
            });
            document.getElementById('parsed-speaker').addEventListener(
                'change', parsedApplyFilter);
            document.getElementById('parsed-chapter').addEventListener('change', (e) => {
                const index = parsedGroups.findIndex(g => g.key === e.target.value);
                if (index >= 0) {
                    parsedPage = index;
                    parsedRender();
                }
            });
            document.getElementById('parsed-search').addEventListener('input', () => {
                clearTimeout(window._parsedSearchTimer);
                window._parsedSearchTimer = setTimeout(parsedApplyFilter, 200);
            });
            document.getElementById('parsed-prev').addEventListener('click', () => {
                if (parsedPage > 0) { parsedPage--; parsedRender(); }
            });
            document.getElementById('parsed-next').addEventListener('click', () => {
                if (parsedPage < parsedGroups.length - 1) { parsedPage++; parsedRender(); }
            });
        }
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', initParsedUI);
        } else {
            initParsedUI();
        }

        // ── 章节管理 ──────────────────────────────────────────────
        let CHAPTERS = [];
        let CHAPTER_META = {status: 'empty'};
        let chapterPage = 0;
        const CHAPTER_PAGE_SIZE = 50;
        let chapterSearch = '';
        let chapterEditIndex = null;
        let vhCdSelected = new Set();
        let vhCdPageIndex = 0;
        let vhCdSearchText = '';
        let VH_CD_CONTEXT = 'default';
        let VH_CD_NOVEL = '';
        const VH_CD_PAGE_SIZE = 50;

        const CHAPTER_STATUS = {
            pending: ['待生成', 'bg-secondary'],
            running: ['生成中', 'bg-warning text-dark'],
            done: ['已完成', 'bg-success'],
            failed: ['失败', 'bg-danger'],
            cancelled: ['已取消', 'bg-secondary']
        };

        function chapterStatusBadge(status) {
            const pair = CHAPTER_STATUS[status] || [status || '待生成', 'bg-secondary'];
            return '<span class="badge ' + pair[1] + '">' + pair[0] + '</span>';
        }

        function renderChapterList() {
            const tbody = document.getElementById('chapters-body');
            if (!tbody) return;
            const q = chapterSearch.trim().toLowerCase();
            const filtered = CHAPTERS.filter(c =>
                !q || (c.title || '').toLowerCase().includes(q));
            const pages = Math.max(1, Math.ceil(filtered.length / CHAPTER_PAGE_SIZE));
            if (chapterPage >= pages) chapterPage = pages - 1;
            const start = chapterPage * CHAPTER_PAGE_SIZE;
            const slice = filtered.slice(start, start + CHAPTER_PAGE_SIZE);

            tbody.innerHTML = slice.length ? slice.map(c => {
                const title = escapeHtml(c.title || '(无标题)');
                return '<tr>' +
                    '<td><input class="form-check-input chapter-select" type="checkbox" ' +
                        'data-index="' + c.index + '" ' + (c.selected ? 'checked' : '') + '></td>' +
                    '<td class="text-muted small">' + c.index + '</td>' +
                    '<td><a href="#" class="chapter-title-link" data-index="' + c.index + '">' +
                        title + '</a></td>' +
                    '<td class="small">' + (c.chars || 0) + '</td>' +
                    '<td>' + chapterStatusBadge(c.status) + '</td>' +
                    '<td>' +
                        '<button class="btn btn-sm btn-outline-secondary chapter-preview" ' +
                            'data-index="' + c.index + '">预览</button> ' +
                        '<button class="btn btn-sm btn-outline-primary chapter-edit" ' +
                            'data-index="' + c.index + '">编辑</button>' +
                    '</td></tr>';
            }).join('') : '<tr><td colspan="6" class="text-center text-muted py-3">没有章节</td></tr>';

            const selected = CHAPTERS.filter(c => c.selected).length;
            const chars = CHAPTERS.reduce((s, c) => s + (c.chars || 0), 0);
            document.getElementById('chapter-summary').textContent =
                '共 ' + CHAPTERS.length + ' 章 · 已选 ' + selected +
                ' 章 · 约 ' + chars.toLocaleString() + ' 字';
            document.getElementById('chapter-count-badge').textContent =
                CHAPTERS.length + ' 章';
            document.getElementById('chapter-page-info').textContent =
                '第 ' + (chapterPage + 1) + '/' + pages + ' 页 · ' +
                filtered.length + ' 章';
            document.getElementById('chapter-prev').disabled = chapterPage <= 0;
            document.getElementById('chapter-next').disabled = chapterPage >= pages - 1;
            const jump = document.getElementById('chapter-page-jump');
            if (jump) {
                jump.max = pages;
                if (document.activeElement !== jump) jump.value = chapterPage + 1;
            }
        }

        function jumpChapterPage() {
            const input = document.getElementById('chapter-page-jump');
            const q = chapterSearch.trim().toLowerCase();
            const total = CHAPTERS.filter(c =>
                !q || (c.title || '').toLowerCase().includes(q)).length;
            const pages = Math.max(1, Math.ceil(total / CHAPTER_PAGE_SIZE));
            let page = parseInt(input.value, 10);
            if (!Number.isFinite(page)) return;
            page = Math.min(Math.max(1, page), pages);
            chapterPage = page - 1;
            renderChapterList();
        }

        function vhApplyChapterKeyword(value) {
            if (!value) return;
            const input = document.getElementById('chapter-keyword');
            if (input) {
                input.value = value;
                input.focus();
            }
        }

        function vhSyncChapterKeywordPreset() {
            const input = document.getElementById('chapter-keyword');
            const select = document.getElementById('chapter-keyword-preset');
            if (!input || !select) return;
            const match = Array.from(select.options).find(opt => opt.value && opt.value === input.value.trim());
            select.value = match ? match.value : '';
        }

        function applyChapterData(data) {
            if (data && data.status) CHAPTER_META = data;
            CHAPTERS = (data && data.chapters) || [];
            if (data && data.keyword) {
                document.getElementById('chapter-keyword').value = data.keyword;
            }
            if (typeof vhSyncChapterKeywordPreset === 'function') vhSyncChapterKeywordPreset();
            if (data) {
                const titleToggle = document.getElementById('include-chapter-title');
                if (data.include_chapter_title !== undefined && data.include_chapter_title !== null) {
                    titleToggle.checked = !!data.include_chapter_title;
                } else {
                    titleToggle.checked = true;
                }
            }
            renderChapterList();
            if (typeof vhPopulateChapterPickers === 'function') vhPopulateChapterPickers();
            if (typeof vhUpdateRangeSummaries === 'function') vhUpdateRangeSummaries();
        }

        async function loadChapters(silent) {
            try {
                const data = await API.get('/api/chapters');
                applyChapterData(data);
            } catch (e) {
                if (!silent) showToast('加载章节失败：' + e.message, 'error');
            }
        }

        let VH_PARSE_CTRL = null;
        let VH_PARSE_HIDE_TIMER = null;

        function vhParseBusy() {
            return !!VH_PARSE_CTRL || !!VH_PARSE_HIDE_TIMER;
        }

        function vhSetParseButtons(running) {
            document.querySelectorAll('[data-parse-action]').forEach(btn => {
                if (running) {
                    if (!btn.dataset.idleHtml) btn.dataset.idleHtml = btn.innerHTML;
                    btn.classList.add('is-running');
                    btn.innerHTML = '<i class="fas fa-stop me-1"></i>停止解析';
                } else {
                    btn.classList.remove('is-running');
                    if (btn.dataset.idleHtml) {
                        btn.innerHTML = btn.dataset.idleHtml;
                        delete btn.dataset.idleHtml;
                    }
                }
            });
            if (typeof vhUpdateGlobalStop === 'function') vhUpdateGlobalStop();
        }

        function vhScheduleParseHide(startedAt) {
            if (VH_PARSE_HIDE_TIMER) clearTimeout(VH_PARSE_HIDE_TIMER);
            const remain = 1200 - (Date.now() - startedAt);
            VH_PARSE_HIDE_TIMER = setTimeout(() => {
                VH_PARSE_HIDE_TIMER = null;
                vhSetParseButtons(false);
            }, Math.max(0, remain));
        }

        function vhAbortParse() {
            if (!VH_PARSE_CTRL) return false;
            const ctrl = VH_PARSE_CTRL;
            VH_PARSE_CTRL = null;
            if (VH_PARSE_HIDE_TIMER) {
                clearTimeout(VH_PARSE_HIDE_TIMER);
                VH_PARSE_HIDE_TIMER = null;
            }
            try { ctrl.abort(); } catch (e) { /* ignore */ }
            vhSetParseButtons(false);
            showToast('已停止解析', 'info');
            return true;
        }

        function vhParseChaptersClick() {
            if (vhAbortParse()) return;
            parseChapters(false);
        }

        async function parseChapters(allowSingle) {
            if (VH_PARSE_CTRL) return;
            const keyword = document.getElementById('chapter-keyword').value.trim() || '第*章';
            const includeTitle = document.getElementById('include-chapter-title').checked;
            const ctrl = new AbortController();
            VH_PARSE_CTRL = ctrl;
            if (VH_PARSE_HIDE_TIMER) {
                clearTimeout(VH_PARSE_HIDE_TIMER);
                VH_PARSE_HIDE_TIMER = null;
            }
            vhSetParseButtons(true);
            const startedAt = Date.now();
            try {
                const data = await API.post('/api/chapters/parse', {
                    keyword: keyword,
                    allow_single: !!allowSingle,
                    include_chapter_title: includeTitle
                }, ctrl.signal);
                if (VH_PARSE_CTRL !== ctrl) return;
                if (data.status === 'no_chapters') {
                    if (await showConfirm('未识别到章节，是否继续并把整本作为一章？')) {
                        VH_PARSE_CTRL = null;
                        vhSetParseButtons(false);
                        return parseChapters(true);
                    }
                    return;
                }
                applyChapterData(data);
                if (typeof vhLoadNovels === 'function') vhLoadNovels();
                showToast('已识别 ' + data.total + ' 章', 'success');
            } catch (e) {
                if (e.name === 'AbortError') return;
                showToast('解析章节失败：' + e.message, 'error');
            } finally {
                if (VH_PARSE_CTRL === ctrl) {
                    // 请求已结束；按钮保持最少 1200ms 的停止态，避免瞬间解析看不到反馈。
                    VH_PARSE_CTRL = null;
                    vhScheduleParseHide(startedAt);
                    if (typeof vhUpdateGlobalStop === 'function') vhUpdateGlobalStop();
                }
            }
        }

        async function setChapterSelection(mode, indices, parsedOnly, selected) {
            try {
                const payload = {
                    mode: mode, indices: indices || [], parsed_only: !!parsedOnly
                };
                if (selected !== undefined && selected !== null) {
                    payload.selected = selected;
                }
                const data = await API.post('/api/chapters/selection', payload);
                applyChapterData(data);
                if (typeof vhLoadNovels === 'function') vhLoadNovels();
            } catch (e) {
                showToast('更新选择失败：' + e.message, 'error');
            }
        }

        function vhChapterStats(chapters) {
            const indices = new Set((chapters || []).map(c => c.index));
            let chunks = 0;
            let done = 0;
            let entries = 0;
            (chapters || []).forEach(c => { entries += c.entries || 0; });
            if (editorAllChunks && editorAllChunks.length) {
                editorAllChunks.forEach(chunk => {
                    if (!indices.has(chunk.chapter)) return;
                    chunks += 1;
                    if (chunk.status === 'done') done += 1;
                });
            } else {
                (chapters || []).forEach(c => {
                    chunks += c.chunk_total || 0;
                    done += c.chunk_done || 0;
                });
            }
            return {chunks, done, entries};
        }

        function vhSelectedChapters() {
            return CHAPTERS.filter(c => c.selected);
        }

        function vhChapterPickerHtml(shortLabel = false) {
            const selected = vhSelectedChapters();
            let firstLabel = '已选章节';
            if (selected.length === 1) {
                firstLabel = shortLabel
                    ? `第${selected[0].index}章`
                    : `已选章节（${selected[0].index} ${selected[0].title || ''}）`;
            } else if (selected.length) {
                firstLabel = shortLabel
                    ? `已选 ${selected.length} 章`
                    : `已选章节（${selected.length} 章）`;
            }
            const chapterOptions = CHAPTERS.map(c => shortLabel
                ? '<option value="' + c.index + '">第' + c.index + '章</option>'
                : '<option value="' + c.index + '">' + c.index + ' ' +
                    escapeHtml(c.title || '') + '</option>').join('');
            return '<option value="selected">' + escapeHtml(firstLabel) + '</option>' +
                '<option value="all">' + (shortLabel ? '全部' : '全部章节') + '</option>' +
                chapterOptions;
        }

        function vhPopulateChapterPickers() {
            ['vh-chapter-picker-3', 'vh-chapter-picker-4', 'vh-merge-scope', 'editor-chapter-scope'].forEach(id => {
                const sel = document.getElementById(id);
                if (!sel) return;
                const current = sel.value;
                sel.innerHTML = vhChapterPickerHtml(id === 'editor-chapter-scope');
                if (id === 'vh-merge-scope') {
                    sel.value = current || mergeScope || 'selected';
                    if (!sel.value) sel.value = mergeScope || 'selected';
                    if (!sel.value) sel.value = 'selected';
                    mergeScope = sel.value;
                } else {
                    sel.value = current === 'all' ? 'all' : 'selected';
                    if (!sel.value) sel.value = 'selected';
                }
            });
        }

        async function vhChapterPickerChange(select) {
            const value = select.value;
            try {
                if (value === 'all') {
                    await setChapterSelection('all', [], false);
                } else if (value === 'selected') {
                    vhPopulateChapterPickers();
                    vhUpdateRangeSummaries();
                    return;
                } else {
                    const data = await API.post('/api/chapters/selection', {
                        mode: 'set', selected_indices: [parseInt(value, 10)]
                    });
                    applyChapterData(data);
                }
                vhPopulateChapterPickers();
                if (typeof populateEditorChapterOptions === 'function' && editorAllChunks.length) {
                    populateEditorChapterOptions(editorAllChunks);
                }
                vhUpdateRangeSummaries();
                if (typeof loadChunks === 'function' && VH_STEP === 5) {
                    editorPage = 0;
                    loadChunks(true);
                }
                if (typeof loadVoices === 'function' && VH_STEP === 4) {
                    loadVoices({resetPage: true});
                }
                const modalScope = document.getElementById('merge-scope');
                if (modalScope) modalScope.value = select.value === 'all' ? 'all' : 'selected';
            } catch (e) {
                showToast('切换章节范围失败：' + e.message, 'error');
            }
        }

        function vhChaptersForMergeScope(scope) {
            if (scope === 'all') return CHAPTERS;
            if (scope === 'current') {
                if (mergeScope === 'all') return CHAPTERS;
                if (mergeScope && mergeScope !== 'selected') {
                    const cur = parseInt(mergeScope, 10);
                    return CHAPTERS.filter(c => c.index === cur);
                }
                return vhSelectedChapters();
            }
            if (scope === 'selected' || !scope) return vhSelectedChapters();
            const idx = parseInt(scope, 10);
            if (Number.isFinite(idx)) return CHAPTERS.filter(c => c.index === idx);
            return vhSelectedChapters();
        }

        function vhUpdateRangeSummaries() {
            const selected = vhSelectedChapters();
            const selStats = vhChapterStats(selected);
            const total = CHAPTERS.length;
            const el3 = document.getElementById('vh-range-info-3');
            if (el3) {
                el3.textContent = selected.length
                    ? `已选 ${selected.length}/${total} 章 · ${selStats.chunks} 段 · 已完成 ${selStats.done}`
                    : '尚未选择章节';
            }
            const el4 = document.getElementById('vh-range-info-4');
            if (el4) {
                el4.textContent = selected.length
                    ? `已选 ${selected.length}/${total} 章 · 脚本 ${selStats.entries} 条`
                    : '尚未选择章节';
            }
            const mergeEl = document.getElementById('vh-merge-scope-info');
            if (mergeEl) {
                const scope = (document.getElementById('vh-merge-scope') || {}).value || 'selected';
                const chapters = vhChaptersForMergeScope(scope);
                const stats = vhChapterStats(chapters);
                mergeEl.textContent = chapters.length
                    ? `${chapters.length} 章 · ${stats.chunks} 段 · 已完成 ${stats.done}`
                    : '尚未选择章节';
            }
        }

        function vhCdFiltered() {
            const q = vhCdSearchText.trim().toLowerCase();
            return CHAPTERS.filter(c => !q || (c.title || '').toLowerCase().includes(q));
        }

        function vhCdRender() {
            const tbody = document.getElementById('vh-cd-body');
            if (!tbody) return;
            const filtered = vhCdFiltered();
            const pages = Math.max(1, Math.ceil(filtered.length / VH_CD_PAGE_SIZE));
            if (vhCdPageIndex >= pages) vhCdPageIndex = pages - 1;
            const start = vhCdPageIndex * VH_CD_PAGE_SIZE;
            const slice = filtered.slice(start, start + VH_CD_PAGE_SIZE);
            tbody.innerHTML = slice.length ? slice.map(c => {
                const chunkText = (c.chunk_total || 0) > 0
                    ? `${c.chunk_done || 0}/${c.chunk_total}`
                    : '—';
                return '<tr>' +
                    '<td><input class="form-check-input" type="checkbox" ' +
                        (vhCdSelected.has(c.index) ? 'checked ' : '') +
                        'onchange="vhCdToggle(' + c.index + ', this.checked)"></td>' +
                    '<td class="text-muted small">' + c.index + '</td>' +
                    '<td>' + escapeHtml(c.title || '(无标题)') + '</td>' +
                    '<td class="small">' + (c.chars || 0) + '</td>' +
                    '<td>' + chapterStatusBadge(c.status) + '</td>' +
                    '<td class="small text-muted">' + chunkText + '</td>' +
                    '<td><button type="button" class="btn btn-sm btn-outline-secondary" onclick="vhCdOnly(' + c.index + ')">仅此章</button></td>' +
                    '</tr>';
            }).join('') : '<tr><td colspan="7" class="text-center text-muted py-3">没有章节</td></tr>';

            const selected = CHAPTERS.filter(c => vhCdSelected.has(c.index));
            const chars = selected.reduce((sum, c) => sum + (c.chars || 0), 0);
            const stats = vhChapterStats(selected);
            const summaryEl = document.getElementById('vh-cd-summary');
            if (summaryEl) {
                summaryEl.textContent =
                    `共 ${CHAPTERS.length} 章 · 已选 ${selected.length} 章 · 约 ${chars.toLocaleString()} 字 · ` +
                    `${stats.chunks} 段 · 已完成 ${stats.done}` +
                    (VH_CD_CONTEXT === 'pipeline' ? ' · 只处理未完成步骤' : '');
            }
            const info = document.getElementById('vh-cd-page-info');
            if (info) {
                info.textContent = `第 ${vhCdPageIndex + 1}/${pages} 页 · ${filtered.length} 章`;
            }
            const prev = document.getElementById('vh-cd-prev');
            const next = document.getElementById('vh-cd-next');
            if (prev) prev.disabled = vhCdPageIndex <= 0;
            if (next) next.disabled = vhCdPageIndex >= pages - 1;
        }

        function vhCdToggle(index, checked) {
            if (checked) vhCdSelected.add(index);
            else vhCdSelected.delete(index);
            vhCdRender();
        }

        function vhCdSelectAll(completedOnly) {
            vhCdSelected = new Set(CHAPTERS
                .filter(c => !completedOnly || c.status === 'done')
                .map(c => c.index));
            vhCdRender();
        }

        function vhCdSelectNone() {
            vhCdSelected = new Set();
            vhCdRender();
        }

        function vhCdSearch(value) {
            vhCdSearchText = value || '';
            vhCdPageIndex = 0;
            vhCdRender();
        }

        function vhCdPage(delta) {
            const filtered = vhCdFiltered();
            const pages = Math.max(1, Math.ceil(filtered.length / VH_CD_PAGE_SIZE));
            vhCdPageIndex = Math.min(Math.max(0, vhCdPageIndex + delta), pages - 1);
            vhCdRender();
        }

        function vhOpenChapterDrawer(context, novelId) {
            const audioRunning = (typeof isRenderingAll !== 'undefined' && isRenderingAll)
                || (typeof LOG_STATE !== 'undefined' && LOG_STATE.audio
                    && LOG_STATE.audio.running);
            if (Number(context) === 5 && audioRunning) {
                showToast('渲染中不能修改章节选择；可用上一章 / 下一章 / 定位章节查看', 'warning');
                return;
            }
            if (!CHAPTERS.length) {
                showToast('还没有章节列表，请先在 STEP 02 解析章节', 'warning');
                return;
            }
            VH_CD_CONTEXT = context === 'pipeline' ? 'pipeline' : 'default';
            VH_CD_NOVEL = novelId || '';
            const running = Object.keys(LOG_STATE || {}).some(task => LOG_STATE[task] && LOG_STATE[task].running);
            if (running && VH_CD_CONTEXT !== 'pipeline') {
                showToast('任务运行中：修改章节选择不会影响已启动的任务', 'info');
            }
            vhCdSelected = new Set(CHAPTERS.filter(c => c.selected).map(c => c.index));
            vhCdPageIndex = 0;
            vhCdSearchText = '';
            const search = document.getElementById('vh-cd-search');
            if (search) search.value = '';
            vhCdRender();
            const title = document.getElementById('chapterDrawerTitle');
            if (title) {
                title.textContent = VH_CD_CONTEXT === 'pipeline'
                    ? '一键转录 · 选择章节'
                    : '选择章节 · STEP ' + String(context || VH_STEP).padStart(2, '0');
            }
            const applyBtn = document.getElementById('vh-cd-apply');
            if (applyBtn) applyBtn.textContent = VH_CD_CONTEXT === 'pipeline' ? '开始转录' : '应用';
            bootstrap.Offcanvas.getOrCreateInstance(document.getElementById('chapterDrawer')).show();
        }

        async function vhCdOnly(index) {
            vhCdSelected = new Set([index]);
            vhCdRender();
            if (VH_CD_CONTEXT === 'pipeline') return;
            await vhCdApply();
        }

        async function vhCdApply() {
            const audioRunning = (typeof isRenderingAll !== 'undefined' && isRenderingAll)
                || (typeof LOG_STATE !== 'undefined' && LOG_STATE.audio
                    && LOG_STATE.audio.running);
            if (VH_STEP === 5 && audioRunning) {
                showToast('渲染中不能修改章节选择', 'warning');
                return;
            }
            if (VH_CD_CONTEXT === 'pipeline' && vhCdSelected.size === 0) {
                showToast('请至少选择一个章节', 'warning');
                return;
            }
            try {
                const data = await API.post('/api/chapters/selection', {
                    mode: 'set',
                    selected_indices: [...vhCdSelected]
                });
                applyChapterData(data);
                if (typeof vhLoadNovels === 'function') vhLoadNovels();
                const drawer = bootstrap.Offcanvas.getOrCreateInstance(document.getElementById('chapterDrawer'));
                drawer.hide();
                vhUpdateRangeSummaries();
                if (VH_CD_CONTEXT === 'pipeline') {
                    await vhStartPipeline(VH_CD_NOVEL || VH_ACTIVE);
                    return;
                }
                if (VH_STEP === 5 && editorScope === 'selected' && typeof loadChunks === 'function') {
                    editorPage = 0;
                    loadChunks(true);
                }
                if (VH_STEP === 4 && typeof loadVoices === 'function') {
                    loadVoices({resetPage: true});
                }
                showToast('已更新章节选择：' + data.selected + '/' + data.total, 'success');
            } catch (e) {
                showToast('应用章节选择失败：' + e.message, 'error');
            }
        }

        async function selectAllChapters() {
            const parsedOnly = await showConfirm('全选：是否只选择解析成功的章节？');
            if (!parsedOnly) {
                if (!await showConfirm('是否改为全选所有章节？')) return;
            }
            await setChapterSelection('all', [], parsedOnly);
        }

        async function deleteSelectedChapters() {
            const indices = CHAPTERS.filter(c => c.selected).map(c => c.index);
            if (!indices.length) {
                showToast('没有选中的章节', 'warning');
                return;
            }
            if (!await showConfirm('删除已选 ' + indices.length +
                    ' 章？删除后可通过重新解析恢复。')) return;
            try {
                const data = await API.post('/api/chapters/delete', {indices: indices});
                applyChapterData(data);
                if (typeof vhLoadNovels === 'function') vhLoadNovels();
                showToast('已删除 ' + indices.length + ' 章', 'success');
            } catch (e) {
                showToast('删除失败：' + e.message, 'error');
            }
        }

        async function openChapterModal(index) {
            try {
                const data = await API.get('/api/chapters/' + index + '/text');
                chapterEditIndex = index;
                document.getElementById('chapter-edit-title').value = data.title || '';
                document.getElementById('chapter-edit-text').value = data.text || '';
                document.getElementById('chapter-edit-prompt').value = data.prompt_append || '';
                document.getElementById('chapter-edit-meta').textContent =
                    '第 ' + index + ' 章 · ' + (data.chars || 0) + ' 字';
                bootstrap.Modal.getOrCreateInstance(
                    document.getElementById('chapterEditModal')).show();
            } catch (e) {
                showToast('加载章节失败：' + e.message, 'error');
            }
        }

        async function saveChapterEdit() {
            if (chapterEditIndex == null) return;
            const title = document.getElementById('chapter-edit-title').value.trim();
            const text = document.getElementById('chapter-edit-text').value;
            const promptAppend = document.getElementById('chapter-edit-prompt').value;
            try {
                const res = await fetch('/api/chapters/' + chapterEditIndex, {
                    method: 'PUT',
                    headers: {'Content-Type': 'application/json'},
                    body: JSON.stringify({title: title, text: text, prompt_append: promptAppend})
                });
                await API._handleError(res);
                const data = await res.json();
                applyChapterData(data);
                bootstrap.Modal.getOrCreateInstance(
                    document.getElementById('chapterEditModal')).hide();
                showToast('章节已保存', 'success');
            } catch (e) {
                showToast('保存失败：' + e.message, 'error');
            }
        }

        async function vhConfirmReparseChapters() {
            if (vhAbortParse()) return;
            if (!await showConfirm('重新解析会清空当前章节选择和生成进度，继续？')) return;
            parseChapters(false);
        }

        function initChaptersUI() {
            const parseBtn = document.getElementById('btn-parse-chapters');
            if (parseBtn) parseBtn.addEventListener('click', () => parseChapters(false));
            const reparseBtn = document.getElementById('btn-reparse-chapters');
            if (reparseBtn) reparseBtn.addEventListener('click', vhConfirmReparseChapters);
            document.getElementById('btn-chapters-all').addEventListener('click', selectAllChapters);
            document.getElementById('btn-chapters-none').addEventListener('click', () => {
                setChapterSelection('none', [], false);
            });
            document.getElementById('btn-chapters-delete').addEventListener('click', deleteSelectedChapters);
            document.getElementById('chapter-search').addEventListener('input', (e) => {
                chapterSearch = e.target.value;
                chapterPage = 0;
                renderChapterList();
            });
            document.getElementById('chapter-prev').addEventListener('click', () => {
                if (chapterPage > 0) { chapterPage--; renderChapterList(); }
            });
            document.getElementById('chapter-next').addEventListener('click', () => {
                chapterPage++; renderChapterList();
            });
            document.getElementById('chapter-go').addEventListener('click', jumpChapterPage);
            document.getElementById('chapter-page-jump').addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    jumpChapterPage();
                }
            });
            document.getElementById('include-chapter-title').addEventListener('change', async (e) => {
                try {
                    const data = await API.post('/api/chapters/options', {
                        include_chapter_title: e.target.checked
                    });
                    CHAPTER_META = data;
                } catch (err) { /* 允许在未分章时切换 */ }
            });
            document.getElementById('chapters-body').addEventListener('click', (e) => {
                const cb = e.target.closest('.chapter-select');
                if (cb) {
                    setChapterSelection('indices',
                        [parseInt(cb.dataset.index, 10)], false, cb.checked);
                    return;
                }
                const link = e.target.closest('.chapter-title-link, .chapter-preview, .chapter-edit');
                if (link) {
                    e.preventDefault();
                    openChapterModal(parseInt(link.dataset.index, 10));
                }
            });
            document.getElementById('chapter-edit-save').addEventListener('click', saveChapterEdit);
            const editorScopeSel = document.getElementById('editor-chapter-scope');
            if (editorScopeSel) {
                editorScopeSel.addEventListener('change', (e) => {
                    const value = e.target.value;
                    if (value === 'all' || value === 'selected') {
                        editorScope = value;
                        editorPage = 0;
                        loadChunks(true);
                        return;
                    }
                    editorScope = 'selected';
                    editorPage = 0;
                    vhChapterPickerChange(e.target);
                });
            }
            loadChapters(true);
        }
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', initChaptersUI);
        } else {
            initChaptersUI();
        }

        // ── 统一日志中心 ──────────────────────────────────────────
        const LOG_TASK_LABELS = {
            pipeline: '一键转录',
            script: '脚本生成',
            review: '脚本复查',
            persona: '角色音色',
            audio: '音频渲染 / 合并',
            qc: '音频质检',
            audacity_export: 'Audacity 导出',
            m4b_export: 'M4B 导出',
            lora_training: 'LoRA 训练 / 数据',
            dataset_gen: '数据集生成',
            dataset_builder: '数据集构建',
            design: '音色设计',
            preparer: '预处理',
            batch_preparer: '批量预处理',
            novel: '作品管理',
            chapters: '章节处理',
            script_edit: '脚本编辑',
            voice_config: '音色配置',
            config: '模型配置',
            settings: '系统设置',
            auth: '登录认证'
        };
        const LOG_TASK_GROUPS = [
            {label: '生成任务', items: ['pipeline', 'script', 'review', 'persona', 'audio', 'qc',
                'dataset_gen', 'dataset_builder', 'lora_training', 'preparer',
                'batch_preparer', 'design', 'audacity_export', 'm4b_export']},
            {label: '编辑与配置', items: ['novel', 'chapters', 'script_edit',
                'voice_config', 'config', 'settings']},
            {label: '系统与安全', items: ['auth']}
        ];
        const LOG_TASK_CATEGORY = (() => {
            const map = {};
            LOG_TASK_GROUPS.forEach(group => {
                const kind = group.label === '生成任务' ? 'gen'
                    : group.label === '编辑与配置' ? 'edit' : 'sys';
                group.items.forEach(task => { map[task] = kind; });
            });
            return map;
        })();
        const STOP_LABEL_EN = {
            '停止生成': 'Stop generating',
            '停止生成脚本': 'Stop generating script',
            '停止生成音色': 'Stop generating voices',
            '停止解析': 'Stop parsing',
            '停止复查': 'Stop review',
            '停止渲染': 'Stop rendering',
            '停止合并': 'Stop merging',
            '停止训练': 'Stop training',
            '停止预处理': 'Stop preparing'
        };
        let LOG_STATE = {};

        // 任务刚启动时后端可能还没在 /api/logs 上报 running；
        // 这段本地状态避免"刚变成停止又被轮询弹回去"。
        const VH_TASK_PENDING = {};
        function vhBeginTask(task) {
            // 先切到停止态，再建立“等待后端确认”的本地记录，
            // 避免乐观切换本身被误判为后端已上报 running。
            delete VH_TASK_PENDING[task];
            applyRunButtonState(task, true);
            VH_TASK_PENDING[task] = {at: Date.now(), seen: false};
            if (typeof vhUpdateGlobalStop === 'function') vhUpdateGlobalStop();
        }
        function vhEndTask(task) {
            delete VH_TASK_PENDING[task];
            applyRunButtonState(task, false);
            if (typeof vhUpdateGlobalStop === 'function') vhUpdateGlobalStop();
        }
        function vhTaskStopping(task) {
            delete VH_TASK_PENDING[task];
        }

        function applyRunButtonState(task, running) {
            if (task === 'audio' && typeof vhSetEditorChapterSelectEnabled === 'function') {
                vhSetEditorChapterSelectEnabled(!running);
            }
            if (task === 'audio' && typeof vhUpdateRenderProgress === 'function') {
                vhUpdateRenderProgress({
                    running: running,
                    logs: (typeof LOG_STATE !== 'undefined' && LOG_STATE.audio)
                        ? (LOG_STATE.audio.logs || []) : []
                });
            }
            const pending = VH_TASK_PENDING[task];
            if (running) {
                if (pending) pending.seen = true;
            } else if (pending) {
                const waited = Date.now() - pending.at;
                // 启动窗口内忽略后端的 false，等它真正上报 running 或超时
                if (!pending.seen && waited < 4000) return;
                delete VH_TASK_PENDING[task];
            }
            document.querySelectorAll('[data-run-task="' + task + '"]').forEach(btn => {
                if (running && !btn.classList.contains('is-running')) {
                    btn.dataset.idleHtml = btn.innerHTML;
                    btn.classList.add('is-running');
                    const cn = btn.dataset.stopLabel || '停止';
                    const label = document.documentElement.lang === 'en'
                        ? (STOP_LABEL_EN[cn] || 'Stop') : cn;
                    btn.innerHTML = '<i class="fas fa-stop me-1"></i>' + label;
                } else if (!running && btn.classList.contains('is-running')) {
                    btn.classList.remove('is-running');
                    if (btn.dataset.idleHtml) btn.innerHTML = btn.dataset.idleHtml;
                }
            });
        }

        function pickScriptLogTask() {
            const s = LOG_STATE.script || {}, r = LOG_STATE.review || {};
            if (s.running) return 'script';
            if (r.running) return 'review';
            if ((s.logs || []).length) return 'script';
            if ((r.logs || []).length) return 'review';
            return null;
        }

        function setLogWindow(elementId, lines) {
            const el = document.getElementById(elementId);
            if (!el) return;
            const text = (lines && lines.length) ? lines.join('\n') : '';
            if (el.innerText === text) return;
            const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 24;
            el.innerText = text;
            if (atBottom) el.scrollTop = el.scrollHeight;
        }

        function updateTabLogWindows() {
            const scriptTask = pickScriptLogTask();
            if (scriptTask) setLogWindow('script-logs', LOG_STATE[scriptTask].logs);
            if (LOG_STATE.audio) setLogWindow('audio-logs', LOG_STATE.audio.logs);
            if (LOG_STATE.persona) setLogWindow('voices-logs', LOG_STATE.persona.logs);
            if (LOG_STATE.lora_training) setLogWindow('lora-train-logs', LOG_STATE.lora_training.logs);
        }

        function buildLogTaskOptions() {
            const sel = document.getElementById('logs-task');
            if (!sel) return;
            const current = sel.value;
            sel.innerHTML = Object.keys(LOG_TASK_LABELS).map(key =>
                '<option value="' + key + '">' + LOG_TASK_LABELS[key] + '</option>').join('');
            if (current) sel.value = current;
        }

        function renderLogsModal(forceScroll) {
            const sel = document.getElementById('logs-task');
            if (!sel) return;
            Object.keys(LOG_TASK_LABELS).forEach(key => {
                const opt = sel.querySelector('option[value="' + key + '"]');
                if (!opt) return;
                const st = LOG_STATE[key];
                opt.textContent = LOG_TASK_LABELS[key] +
                    (st && st.count ? ' (' + st.count + ')' : '');
            });
            const task = sel.value || 'script';
            const st = LOG_STATE[task] || {running: false, logs: [], count: 0};
            const body = document.getElementById('logs-body');
            if (!body) return;
            const atBottom = body.scrollTop + body.clientHeight >= body.scrollHeight - 24;
            body.innerText = (st.logs && st.logs.length) ? st.logs.join('\n') : '暂无日志。';
            const auto = document.getElementById('logs-autoscroll');
            if (forceScroll || (auto && auto.checked && atBottom)) {
                body.scrollTop = body.scrollHeight;
            }
            const badge = document.getElementById('logs-status-badge');
            badge.textContent = st.running ? '运行中' : '空闲';
            badge.className = 'badge ms-2 ' + (st.running ? 'bg-warning text-dark' : 'bg-secondary');
            document.getElementById('logs-stop').disabled = !st.running;
            document.getElementById('logs-clear').disabled = !!st.running;
        }

        async function refreshLogs() {
            if (document.hidden) return;
            try {
                LOG_STATE = await API.get('/api/logs');
            } catch (e) {
                return;
            }
            let anyRunning = false;
            Object.keys(LOG_STATE).forEach(task => {
                if (LOG_STATE[task].running) anyRunning = true;
                applyRunButtonState(task, LOG_STATE[task].running);
            });
            if (typeof vhUpdateGlobalStop === 'function') vhUpdateGlobalStop();
            const dot = document.getElementById('log-running-dot');
            if (dot) dot.classList.toggle('show', anyRunning);
            updateTabLogWindows();
            if (LOG_STATE.script && LOG_STATE.script.running &&
                    typeof loadChapters === 'function') {
                const now = Date.now();
                if (!window._chapterPollAt || now - window._chapterPollAt > 4000) {
                    window._chapterPollAt = now;
                    loadChapters(true);
                }
            }
            const scriptRunning = !!(LOG_STATE.script && LOG_STATE.script.running);
            if (window._scriptWasRunning && !scriptRunning &&
                    typeof loadChapters === 'function') {
                loadChapters(true);
            }
            window._scriptWasRunning = scriptRunning;
            const modalEl = document.getElementById('logsModal');
            if (modalEl && modalEl.classList.contains('show')) renderLogsModal(false);
            if (typeof vhRenderLogRail === 'function') vhRenderLogRail(false);
        }

        async function stopTask(task) {
            vhTaskStopping(task);
            if (task === 'audio') {
                isRenderingAll = false;
                VH_MERGE_STOP = true;
            }
            const isRunning = (LOG_STATE[task] && LOG_STATE[task].running)
                || (task === 'pipeline' && VH_PIPELINE.running);
            if (isRunning) vhMarkJobStopping(task);
            try {
                const r = await API.post('/api/logs/' + task + '/stop', {});
                showToast(r.status === 'not_running' ? '任务已结束' : '正在停止任务…', 'info');
                setTimeout(refreshLogs, 600);
            } catch (e) {
                showToast('停止失败：' + e.message, 'error');
                delete VH_JOB_RECENT[task];
                vhRenderJobProgress();
            }
        }

        async function clearTaskLogs(task) {
            if (!await showConfirm('清空该任务的日志？')) return;
            try {
                await API.post('/api/logs/' + task + '/clear', {});
                await refreshLogs();
                renderLogsModal(true);
            } catch (e) {
                showToast('清空失败：' + e.message, 'error');
            }
        }

        function downloadCurrentLogs() {
            const task = document.getElementById('logs-task').value || 'script';
            const st = LOG_STATE[task] || {logs: []};
            const blob = new Blob([(st.logs || []).join('\n')], {type: 'text/plain'});
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = 'voicehub-' + task + '.log';
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 1000);
        }

        function showGlobalLogs() {
            const modalEl = document.getElementById('logsModal');
            bootstrap.Modal.getOrCreateInstance(modalEl).show();
            refreshLogs().then(() => {
                const sel = document.getElementById('logs-task');
                const running = Object.keys(LOG_STATE).find(k => LOG_STATE[k].running);
                if (running && !(LOG_STATE[sel.value] || {}).running) sel.value = running;
                renderLogsModal(true);
            });
        }

        function initLogsUI() {
            buildLogTaskOptions();
            document.getElementById('logs-task').addEventListener('change', () => {
                renderLogsModal(true);
            });
            document.getElementById('logs-refresh').addEventListener('click', () => {
                refreshLogs().then(() => renderLogsModal(false));
            });
            document.getElementById('logs-stop').addEventListener('click', async () => {
                const task = document.getElementById('logs-task').value;
                if (!await showConfirm('确定停止「' + vhTaskLabel(task) + '」？当前进度会保留。')) return;
                stopTask(task);
            });
            document.getElementById('logs-clear').addEventListener('click', () => {
                clearTaskLogs(document.getElementById('logs-task').value);
            });
            document.getElementById('logs-download').addEventListener('click', downloadCurrentLogs);
            document.addEventListener('click', async (e) => {
                const btn = e.target.closest('[data-run-task].is-running');
                if (!btn) return;
                e.preventDefault();
                e.stopPropagation();
                e.stopImmediatePropagation();
                const task = btn.dataset.runTask;
                if (!await showConfirm('确定停止「' + vhTaskLabel(task) + '」？当前进度会保留，可稍后继续。')) return;
                stopTask(task);
            }, true);
            document.addEventListener('click', (e) => {
                if (e.target.closest('[data-run-task]')) setTimeout(refreshLogs, 800);
            });
            refreshLogs();
            setInterval(refreshLogs, 2500);
        }
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', initLogsUI);
        } else {
            initLogsUI();
        }


        // ── 小说库 / 工作台 / 主题 / 右侧日志栏 ─────────────────────
        let VH_NOVELS = [];
        let VH_ACTIVE = '';
        let VH_STEP = 1;
        let VH_SCENE_MODE_NOVEL = '';
        let VH_VIEW = 'library';
        let VH_LOG_TASK = 'all';
        let VH_PIPELINE = {running: false, novel_id: '', stage: '', error: ''};
        let VH_PIPELINE_POLL = null;
        let VH_JOB_RECENT = {};
        let VH_JOB_LAST_RUNNING = {};

        const VH_STEP_TABS = {1: 'setup', 2: 'script', 3: 'script', 4: 'voices', 5: 'editor', 6: 'audio'};
        const VH_STEP_LABELS = {1: '解析配置', 2: '上传拆分章节', 3: '生成脚本', 4: '角色音色', 5: '音频编辑', 6: '合并与导出'};

        function vhStepDone(n) {
            const novel = typeof vhActiveNovel === 'function' ? vhActiveNovel() : null;
            const done = novel && novel.step_done;
            return Array.isArray(done) && done[n - 1] === true;
        }
        const VH_PHASE_RANK = {uploaded: 0, chapters: 1, script: 2, voices: 3, audio: 4, done: 5};

        function vhActiveNovel() {
            return VH_NOVELS.find(n => n.id === VH_ACTIVE) || null;
        }

        function vhChooseStep(novel) {
            if (!novel) return 1;
            const done = Array.isArray(novel.step_done) ? novel.step_done : [];
            for (let i = 0; i < 6; i += 1) {
                if (!done[i]) return i + 1;
            }
            return 6;
        }

        function vhPhaseRank(id) {
            const n = VH_NOVELS.find(x => x.id === id);
            return n ? (VH_PHASE_RANK[n.phase] || 0) : 0;
        }

        async function vhLoadNovels() {
            try {
                const data = await API.get('/api/novels');
                VH_NOVELS = data.novels || [];
                VH_ACTIVE = data.active || '';
                vhRenderNovels();
                vhUpdateWorkspaceHeader();
            } catch (e) {
                const grid = document.getElementById('vh-novel-grid');
                if (grid) grid.innerHTML = '<div class="text-danger small">加载作品失败：' + escapeHtml(e.message) + '</div>';
            }
        }

        function vhNextLabel(novel) {
            const step = vhChooseStep(novel);
            return '继续 · ' + VH_STEP_LABELS[step];
        }

        function vhRenderNovels() {
            const grid = document.getElementById('vh-novel-grid');
            if (!grid) return;
            const q = (document.getElementById('vh-novel-search')?.value || '').trim().toLowerCase();
            const list = VH_NOVELS.filter(n => !q ||
                (n.name || '').toLowerCase().includes(q) ||
                (n.source_file || '').toLowerCase().includes(q));
            const total = VH_NOVELS.length;
            const active = VH_NOVELS.filter(n => n.phase !== 'done').length;
            const month = VH_NOVELS.filter(n => (n.created_at || '').slice(0, 7) === new Date().toISOString().slice(0, 7)).length;
            const done = VH_NOVELS.filter(n => n.phase === 'done').length;
            document.getElementById('vh-stat-total').textContent = total;
            document.getElementById('vh-stat-active').textContent = active;
            document.getElementById('vh-stat-month').textContent = month;
            document.getElementById('vh-stat-rate').textContent = total ? Math.round(done / total * 100) + '%' : '0%';
            if (!list.length) {
                grid.innerHTML = '<div class="text-muted small">还没有作品，点击「创建作品」开始。</div>';
                return;
            }
            grid.innerHTML = list.map(n => {
                const rank = VH_PHASE_RANK[n.phase] || 0;
                const pipeThis = VH_PIPELINE.running && VH_PIPELINE.novel_id === n.id;
                const pipeBusy = VH_PIPELINE.running;
                const canRun = !!(n.source_file || n.chapter_count);
                const ntype = n.type || 'multi';
                const typeLabel = VH_TYPE_LABELS[ntype] || VH_TYPE_LABELS.multi;
                const pills = [1,2,3,4,5,6].map(i => {
                    const cls = (Array.isArray(n.step_done) && n.step_done[i - 1]) ? 'done' : (i === vhChooseStep(n) ? 'active' : '');
                    return '<span class="vh-stage-pill ' + cls + '">' + i + ' ' + VH_STEP_LABELS[i] + '</span>';
                }).join('');
                return '<article class="vh-novel-card" onclick="vhOpenNovel(\'' + n.id + '\')">' +
                    '<div class="vh-novel-card-tools">' +
                    '<button type="button" class="vh-card-icon" title="重命名作品" aria-label="重命名作品" onclick="event.stopPropagation();vhRenameNovel(\'' + n.id + '\')"><i class="fas fa-pen"></i></button>' +
                    '<button type="button" class="vh-card-icon is-danger" title="删除作品" aria-label="删除作品" onclick="event.stopPropagation();vhDeleteNovel(\'' + n.id + '\')"><i class="fas fa-trash"></i></button>' +
                    '</div>' +
                    '<div class="vh-novel-title-row"><h3>' + escapeHtml(n.name || '未命名作品') + '</h3>' +
                    '<span class="vh-type-chip vh-type-' + escapeHtml(ntype) + '">' + escapeHtml(typeLabel) + '</span></div>' +
                    '<div class="vh-novel-file">' + escapeHtml(n.source_file || '未上传源文件') + '</div>' +
                    '<div class="vh-novel-meta"><span>' + (n.chapter_count || 0) + ' 章</span>' +
                    '<span>' + (n.script_entries || 0) + ' 条脚本</span>' +
                    '<span>' + (n.chunk_done || 0) + '/' + (n.chunk_total || 0) + ' 分段</span>' +
                    (pipeThis ? '<span class="badge bg-info">' + escapeHtml(VH_PIPELINE.stage || '运行中') + '</span>' : '') +
                    '</div>' +
                    '<div class="vh-novel-stages">' + pills + '</div>' +
                    '<div class="vh-novel-actions">' +
                    '<button class="btn btn-sm btn-primary" onclick="event.stopPropagation();vhOpenNovel(\'' + n.id + '\')">' + vhNextLabel(n) + '</button>' +
                    '<button class="btn btn-sm ' + (pipeThis ? 'btn-outline-danger' : 'btn-outline-primary') + '" onclick="event.stopPropagation();vhRunPipeline(\'' + n.id + '\')" ' +
                    ((pipeBusy && !pipeThis) || !canRun ? 'disabled ' : '') +
                    'title="' + (canRun ? (pipeThis ? '停止一键转录' : '自动完成未完成的步骤并输出分章音频') : '请先上传源文件') + '">' +
                    '<i class="fas ' + (pipeThis ? 'fa-stop' : 'fa-bolt') + ' me-1"></i>' + (pipeThis ? '停止' : '一键转录') + '</button>' +
                    '</div></article>';
            }).join('');
        }

        function vhSetNavActive(key) {
            document.querySelectorAll('.vh-nav-item[data-nav]').forEach(b => {
                b.classList.toggle('active', b.dataset.nav === key);
            });
        }

        function vhHideTabs() {
            document.querySelectorAll('.tab-content').forEach(t => t.style.display = 'none');
        }

        window.vhScrollPageTop = () => {
            window.scrollTo({top: 0, behavior: 'smooth'});
        };

        window.vhScrollPageBottom = () => {
            const height = Math.max(
                document.documentElement.scrollHeight,
                document.body ? document.body.scrollHeight : 0);
            window.scrollTo({top: height, behavior: 'smooth'});
        };

        function vhShowLibrary() {
            VH_VIEW = 'library';
            document.getElementById('library-view').style.display = '';
            document.getElementById('workspace-head').style.display = 'none';
            vhHideToolHead();
            vhHideTabs();
            vhSetNavActive('library');
            try { history.replaceState(null, '', location.pathname); } catch (e) {}
        }

        function vhShowWorkspace() {
            VH_VIEW = 'workspace';
            document.getElementById('library-view').style.display = 'none';
            document.getElementById('workspace-head').style.display = '';
            vhSetNavActive('workspace');
            vhUpdateWorkspaceHeader();
            vhUpdateStepHead();
            vhShowStep(VH_STEP, true);
        }

        function vhUpdateWorkspaceHeader() {
            const n = vhActiveNovel();
            if (!n) return;
            const t = document.getElementById('vh-workspace-title');
            const sub = document.getElementById('vh-workspace-sub');
            const stats = document.getElementById('vh-workspace-stats');
            if (t) t.textContent = n.name || '未命名作品';
            if (sub) sub.textContent = (n.source_file ? '源文件：' + n.source_file + ' · ' : '') + (n.chapter_count || 0) + ' 章';
            if (stats) stats.textContent = '脚本 ' + (n.script_entries || 0) + ' 条 · 分段 ' + (n.chunk_done || 0) + '/' + (n.chunk_total || 0);
            const type = n.type || 'multi';
            const typeEl = document.getElementById('vh-workspace-type');
            if (typeEl) {
                typeEl.textContent = VH_TYPE_LABELS[type] || '多播';
                typeEl.className = 'vh-type-chip vh-type-' + type;
                typeEl.hidden = false;
            }
            const radio = type === 'radio_drama';
            const sceneToggle = document.getElementById('vh-scene-mode');
            if (sceneToggle && VH_SCENE_MODE_NOVEL !== n.id) {
                VH_SCENE_MODE_NOVEL = n.id;
                sceneToggle.checked = radio;
            }
            const labels = Object.assign({}, VH_STEP_LABELS,
                radio ? {4: '角色配音', 6: '多轨导出'} : {});
            document.querySelectorAll('.vh-phase-step').forEach(btn => {
                const i = parseInt(btn.dataset.step, 10);
                const done = Array.isArray(n.step_done) && n.step_done[i - 1] === true;
                const current = i === VH_STEP;
                btn.classList.toggle('done', done && !current);
                btn.classList.toggle('current', current);
                const label = btn.querySelector('.t');
                if (label) label.textContent = labels[i] || '';
                const status = btn.querySelector('.vh-phase-status');
                if (status) status.textContent = done ? '已到达' : (current ? '当前步骤' : '待进行');
            });
            if (typeof vhRefreshBgm === 'function') vhRefreshBgm();
        }

        function vhPrepareScriptSplit() {
            const scriptTab = document.getElementById('script-tab');
            if (!scriptTab || document.getElementById('chapter-step-panel')) return;
            const panel = document.createElement('div');
            panel.id = 'chapter-step-panel';
            scriptTab.insertBefore(panel, scriptTab.firstElementChild);
            const firstCard = scriptTab.querySelector('.card');
            if (firstCard) {
                const uploadBlock = firstCard.querySelector('.mb-4');
                if (uploadBlock) {
                    uploadBlock.classList.add('vh-upload-block');
                    panel.appendChild(uploadBlock);
                }
                firstCard.classList.add('script-gen-only');
            }
            const chapterCard = document.getElementById('chapter-card');
            if (chapterCard) panel.appendChild(chapterCard);
            scriptTab.querySelectorAll('.card').forEach(card => {
                if (card === firstCard) return;
                if (card.querySelector('#saved-scripts-list') || card.querySelector('#script-logs')) {
                    card.classList.add('script-gen-only');
                }
            });
        }

        let VH_VERSION_TIMER = null;
        function vhStartVersionWatch() {
            if (VH_VERSION_TIMER) return;
            if (!window.VH_PAGE_VERSION || window.VH_PAGE_VERSION === '—') return;
            VH_VERSION_TIMER = setInterval(vhCheckPageVersion, 20000);
        }
        async function vhCheckPageVersion() {
            if (document.hidden || !window.VH_PAGE_VERSION) return;
            try {
                const v = await API.get('/api/version');
                const server = v.version || '';
                if (server && server !== window.VH_PAGE_VERSION) vhShowUpdateNotice(server);
            } catch (e) { /* ignore */ }
        }
        function vhShowUpdateNotice(serverVersion) {
            if (document.getElementById('vh-update-notice')) return;
            const el = document.createElement('div');
            el.id = 'vh-update-notice';
            el.className = 'vh-update-notice';
            el.innerHTML = '<span>系统已更新到 v' + escapeHtml(serverVersion) +
                '，当前页面是旧版本，按钮行为可能不一致</span>' +
                '<button type="button" class="btn btn-sm btn-primary" onclick="location.reload()">刷新页面</button>' +
                '<button type="button" class="btn btn-sm btn-secondary" onclick="this.parentElement.remove()">稍后</button>';
            document.body.appendChild(el);
        }

        function vhUpdateGlobalStop() {
            const btn = document.getElementById('vh-global-stop');
            if (!btn) return;
            const playing = typeof VH_PLAY_RUNNING !== 'undefined' && VH_PLAY_RUNNING;
            const rendering = typeof isRenderingAll !== 'undefined' && isRenderingAll;
            const running = Object.values(LOG_STATE || {}).some(s => s && s.running);
            const parsing = typeof VH_PARSE_CTRL !== 'undefined' && !!VH_PARSE_CTRL;
            const pending = typeof VH_TASK_PENDING !== 'undefined'
                && Object.keys(VH_TASK_PENDING).length > 0;
            const active = playing || rendering || running || parsing || pending;
            btn.disabled = !active;
            btn.style.display = active ? '' : 'none';
        }

        async function vhGlobalStop() {
            if (typeof VH_PLAY_RUNNING !== 'undefined' && VH_PLAY_RUNNING) {
                vhStopPlayback();
                return;
            }
            if (typeof VH_PARSE_CTRL !== 'undefined' && VH_PARSE_CTRL) {
                vhAbortParse();
                return;
            }
            const pendingTask = typeof VH_TASK_PENDING !== 'undefined'
                ? Object.keys(VH_TASK_PENDING)[0] : null;
            if (pendingTask) {
                await stopTask(pendingTask);
                return;
            }
            if (typeof isRenderingAll !== 'undefined' && isRenderingAll) {
                await cancelRender();
                return;
            }
            const running = Object.keys(LOG_STATE || {})
                .filter(t => LOG_STATE[t] && LOG_STATE[t].running);
            if (!running.length) {
                showToast('没有正在运行的任务', 'info');
                return;
            }
            const task = running.includes('audio') ? 'audio' : running[0];
            await stopTask(task);
        }

        function vhStepPrev() {
            if (VH_STEP > 1) vhShowStep(VH_STEP - 1);
        }

        function vhStepNext() {
            if (VH_STEP < 6) vhShowStep(VH_STEP + 1);
        }

        function vhUpdateStepActions() {
            const prev = document.getElementById('vh-step-prev');
            const next = document.getElementById('vh-step-next');
            if (prev) prev.disabled = VH_STEP <= 1;
            if (next) next.disabled = VH_STEP >= 6;
        }

        async function vhEnsureAudioPlayerVisible() {
            const box = document.getElementById('audio-player-container');
            if (!box || box.style.display === 'block') return;
            try {
                const data = await API.get('/api/merged_audio');
                const audio = document.getElementById('main-audio');
                const link = document.getElementById('download-link');
                const src = (data.combined && data.combined.url)
                    ? data.combined.url
                    : ((data.chapters || [])[0] || {}).url;
                if (!src) return;
                audio.src = src + '?t=' + Date.now();
                if (link) link.href = audio.src;
                box.style.display = 'block';
            } catch (e) { /* 没有成品时保持隐藏 */ }
        }

        function vhShowStep(step, syncUrl = true) {
            VH_STEP = Math.min(6, Math.max(1, step || 1));
            VH_VIEW = 'workspace';
            vhHideToolHead();
            document.getElementById('library-view').style.display = 'none';
            document.getElementById('workspace-head').style.display = '';
            vhSetNavActive('workspace');
            vhPrepareScriptSplit();
            const tab = VH_STEP_TABS[VH_STEP];
            activateTab(tab, false);
            const panel = document.getElementById('chapter-step-panel');
            document.querySelectorAll('.script-gen-only').forEach(el => {
                el.style.display = (VH_STEP === 3 ? '' : 'none');
            });
            if (panel) {
                // STEP 02 上传拆章；STEP 03 用章节抽匣选择生成范围。
                panel.style.display = (VH_STEP === 2) ? '' : 'none';
                const uploadBlock = panel.querySelector('.vh-upload-block');
                if (uploadBlock) uploadBlock.style.display = (VH_STEP === 2 ? '' : 'none');
                const parseRow = panel.querySelector('.vh-chapter-parse-row');
                if (parseRow) parseRow.style.display = '';
            }
            const range3 = document.getElementById('vh-range-step3');
            if (range3) range3.style.display = (VH_STEP === 3) ? '' : 'none';
            if (VH_STEP !== 4 && typeof vhStopVoiceSequence === 'function') {
                vhStopVoiceSequence();
            }
            vhUpdateWorkspaceHeader();
            vhUpdateStepHead();
            vhUpdateStepActions();
            vhUpdateRangeSummaries();
            if (VH_STEP === 6) {
                vhEnsureAudioPlayerVisible();
                vhLoadLinesTable();
            }
            if (syncUrl) {
                try {
                    const u = new URL(location.href);
                    u.searchParams.set('novel', VH_ACTIVE);
                    u.searchParams.set('step', String(VH_STEP));
                    u.searchParams.delete('tool');
                    history.replaceState(null, '', u);
                } catch (e) {}
            }
        }

        const VH_TOOL_META = {
            designer: {title: '音色设计', desc: '用文字描述生成音色，保存后可作为克隆参考。'},
            pronunciation: {title: '发音词典', desc: '系统库 + 作品库；作品库优先，按目标模型生成 tts_text。'},
            'dataset-builder': {title: '数据集', desc: '构建 LoRA 训练数据集，逐条生成、试听与重生成。'},
            training: {title: '训练', desc: '使用数据集训练 LoRA 音色，管理并测试适配器。'},
            preparer: {title: '预处理', desc: '从音频构建训练数据集，自动转写并切分。'}
        };

        function vhUpdateToolHead(tab) {
            const head = document.getElementById('vh-tool-head');
            if (!head) return;
            const meta = VH_TOOL_META[tab] || {title: '高级工具', desc: ''};
            document.getElementById('vh-tool-title').textContent = meta.title;
            document.getElementById('vh-tool-desc').textContent = meta.desc;
            document.getElementById('vh-tool-extra').innerHTML =
                '<button type="button" class="btn btn-secondary" onclick="vhShowWorkspace()">' +
                '<i class="fas fa-arrow-left me-1"></i>返回工作台</button>';
            head.style.display = '';
        }

        function vhHideToolHead() {
            const head = document.getElementById('vh-tool-head');
            if (head) head.style.display = 'none';
        }

        function vhShowTool(tab) {
            VH_VIEW = 'tool';
            document.getElementById('library-view').style.display = 'none';
            document.getElementById('workspace-head').style.display = 'none';
            vhSetNavActive(tab);
            activateTab(tab, false);
            vhUpdateToolHead(tab);
            if (tab === 'designer') {
                vhCompareLoadOptions();
                if (typeof vhCompareClearResults === 'function' && !VH_COMPARE_RUNNING) {
                    vhCompareClearResults();
                }
            }
            try {
                const u = new URL(location.href);
                if (VH_ACTIVE) u.searchParams.set('novel', VH_ACTIVE);
                u.searchParams.set('tool', tab);
                u.searchParams.delete('step');
                history.replaceState(null, '', u);
            } catch (e) {}
        }

        async function vhRefreshPipelineState(notify) {
            if (document.hidden) return;
            const prev = VH_PIPELINE;
            try {
                const st = await API.get('/api/status/pipeline');
                VH_PIPELINE = {
                    running: !!st.running,
                    novel_id: st.novel_id || '',
                    stage: st.stage || '',
                    error: st.error || ''
                };
            } catch (e) {
                return;
            }
            if (prev.running && !VH_PIPELINE.running) {
                if (VH_PIPELINE.error) {
                    showToast('一键转录失败：' + VH_PIPELINE.error, 'error', 8000);
                } else {
                    showToast('一键转录完成', 'success', 6000);
                }
                vhLoadNovels();
            } else if (VH_PIPELINE.running && prev.stage !== VH_PIPELINE.stage) {
                if (VH_NOVELS.length) vhRenderNovels();
                vhRenderJobProgress();
            }
        }

        async function vhStopPipeline() {
            if (!await showConfirm('确定停止「一键转录」？当前进度会保留，稍后可继续。')) return;
            try {
                await API.post('/api/logs/pipeline/stop', {});
                showToast('正在停止一键转录…', 'info');
            } catch (e) {
                showToast('停止失败：' + e.message, 'error');
            }
        }

        async function vhRunPipeline(id) {
            if (VH_PIPELINE.running) {
                if (VH_PIPELINE.novel_id === id) {
                    await vhStopPipeline();
                } else {
                    showToast('一键转录正在运行：' + (VH_PIPELINE.stage || '处理中'), 'info');
                }
                return;
            }
            await vhOpenPipelineDrawer(id);
        }

        async function vhOpenPipelineDrawer(id) {
            try {
                if (VH_ACTIVE !== id) {
                    await API.post('/api/novels/' + encodeURIComponent(id) + '/open', {});
                    VH_ACTIVE = id;
                }
                await loadChapters(true);
            } catch (e) {
                showToast('打开作品失败：' + e.message, 'error', 8000);
                return;
            }
            if (!CHAPTERS.length) {
                if (!await showConfirm('还没有章节列表。一键转录会先自动解析章节，继续？')) return;
                await vhStartPipeline(id);
                return;
            }
            vhOpenChapterDrawer('pipeline', id);
        }

        async function vhStartPipeline(id) {
            try {
                await API.post('/api/pipeline/start', {novel_id: id});
                VH_PIPELINE = {running: true, novel_id: id, stage: '准备', error: ''};
                VH_LOG_TASK = 'pipeline';
                vhLogTaskOptions();
                const sel = document.getElementById('vh-log-task');
                if (sel) sel.value = 'pipeline';
                vhRenderLogRail(true);
                vhRenderJobProgress();
                if (window.innerWidth <= 1300) {
                    const rail = document.getElementById('vh-log-rail');
                    if (rail) rail.classList.add('is-open');
                    vhSetLogCollapsed(false);
                }
                vhRenderNovels();
                showToast('一键转录已开始，只处理未完成的步骤', 'success', 6000);
            } catch (e) {
                showToast('启动一键转录失败：' + e.message, 'error', 8000);
            }
        }

        async function vhResetNovel() {
            const id = VH_ACTIVE;
            if (!id) {
                showToast('没有打开的作品', 'warning');
                return;
            }
            const novel = typeof vhActiveNovel === 'function' ? vhActiveNovel() : null;
            const name = novel && novel.name ? novel.name : id;
            if (!await showConfirm('将清除《' + name + '》除源文件、配置和日志以外的全部内容：' +
                '章节、脚本、音色、分段音频、合并结果、已保存脚本、数据集/LoRA 产物等。' +
                '此操作不可恢复，继续？')) return;
            try {
                await API.post('/api/novels/' + encodeURIComponent(id) + '/reset', {});
                showToast('已重置，正在刷新…', 'success', 4000);
                setTimeout(() => location.reload(), 600);
            } catch (e) {
                showToast('重置失败：' + e.message, 'error', 8000);
            }
        }

        async function vhOpenNovel(id) {
            if (id === VH_ACTIVE) {
                // 已经是当前小说，直接回到工作台，避免“有任务运行不能切换”的误报。
                vhShowWorkspace();
                return;
            }
            try {
                const r = await API.post('/api/novels/' + encodeURIComponent(id) + '/open', {});
                const novel = r.novel || {};
                VH_ACTIVE = id;
                VH_NOVELS = VH_NOVELS.map(n => n.id === id ? Object.assign({}, n, novel) : n);
                const step = vhChooseStep(novel);
                window.location.href = location.pathname + '?novel=' + encodeURIComponent(id) + '&step=' + step;
            } catch (e) {
                showToast('打开作品失败：' + e.message, 'error');
            }
        }

        async function vhDeleteNovel(id) {
            const n = VH_NOVELS.find(x => x.id === id);
            if (!await showConfirm('删除作品「' + (n ? n.name : id) + '」及全部数据？不可恢复。')) return;
            try {
                const res = await fetch('/api/novels/' + encodeURIComponent(id), {method: 'DELETE'});
                await API._handleError(res);
                await vhLoadNovels();
                showToast('作品已删除', 'success');
            } catch (e) {
                showToast('删除失败：' + e.message, 'error');
            }
        }

        async function vhRenameNovel(id) {
            const n = VH_NOVELS.find(x => x.id === id);
            const current = n ? n.name : '';
            const name = (window.prompt('重命名作品', current) || '').trim();
            if (!name || name === current) return;
            try {
                const res = await fetch('/api/novels/' + encodeURIComponent(id), {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ name })
                });
                await API._handleError(res);
                await vhLoadNovels();
                showToast('已重命名：' + name, 'success');
            } catch (e) {
                showToast('重命名失败：' + e.message, 'error');
            }
        }

        const VH_TYPE_LABELS = {
            single: '单播',
            multi: '多播',
            radio_drama: '广播剧',
            short_video: '短视频'
        };
        let VH_CREATE_TYPE = 'radio_drama';
        let VH_CREATE_FILES = [];

        function vhOpenCreateNovel() {
            VH_CREATE_TYPE = 'radio_drama';
            VH_CREATE_FILES = [];
            const nameEl = document.getElementById('vh-create-name');
            if (nameEl) nameEl.value = '';
            const fileEl = document.getElementById('vh-create-file');
            if (fileEl) fileEl.value = '';
            vhRenderCreateTypes();
            vhRenderCreateFiles();
            bootstrap.Modal.getOrCreateInstance(
                document.getElementById('createNovelModal')).show();
        }

        function vhSetCreateType(type) {
            if (!VH_TYPE_LABELS[type]) return;
            VH_CREATE_TYPE = type;
            vhRenderCreateTypes();
        }

        function vhRenderCreateTypes() {
            document.querySelectorAll('#createNovelModal .vh-create-type').forEach(btn => {
                btn.classList.toggle('active', btn.dataset.type === VH_CREATE_TYPE);
            });
        }

        function vhCreateFileInput(input) {
            vhAddCreateFiles(input.files);
            input.value = '';
        }

        function vhCreateDrop(event, el) {
            event.preventDefault();
            el.classList.remove('dragover');
            vhAddCreateFiles(event.dataTransfer ? event.dataTransfer.files : null);
        }

        function vhAddCreateFiles(fileList) {
            if (!fileList) return;
            Array.from(fileList).forEach(file => {
                const ext = (file.name.split('.').pop() || '').toLowerCase();
                if (!['txt', 'md', 'epub'].includes(ext)) {
                    showToast('只支持 TXT / Markdown / EPUB：' + file.name, 'warning');
                    return;
                }
                VH_CREATE_FILES.push(file);
            });
            vhRenderCreateFiles();
        }

        function vhRenderCreateFiles() {
            const box = document.getElementById('vh-create-file-list');
            if (!box) return;
            if (!VH_CREATE_FILES.length) {
                box.innerHTML = '<span class="text-muted">未选择文件，可跳过直接创建</span>';
                return;
            }
            box.innerHTML = VH_CREATE_FILES.map((file, i) =>
                '<div class="vh-create-file">' +
                '<span class="text-muted">' + (i + 1) + '.</span>' +
                '<span class="name" title="' + escapeHtml(file.name) + '">' + escapeHtml(file.name) + '</span>' +
                '<span class="text-muted">' + formatBytes(file.size) + '</span>' +
                '<button type="button" class="btn btn-sm btn-outline-secondary" onclick="vhRemoveCreateFile(' + i + ')">移除</button>' +
                '</div>').join('');
        }

        function vhRemoveCreateFile(index) {
            VH_CREATE_FILES.splice(index, 1);
            vhRenderCreateFiles();
        }

        async function vhCreateNovel(skip) {
            const files = skip ? [] : VH_CREATE_FILES.slice();
            const nameInput = document.getElementById('vh-create-name');
            let name = (nameInput ? nameInput.value : '').trim();
            if (!name && files.length) {
                name = files[0].name.replace(/\.[^.]+$/, '');
            }
            try {
                const created = await API.post('/api/novels', {
                    name: name || '未命名作品',
                    type: VH_CREATE_TYPE
                });
                const id = created.novel.id;
                if (files.length) {
                    const fd = new FormData();
                    files.forEach(file => fd.append('files', file));
                    const res = await fetch('/api/novels/' + encodeURIComponent(id) + '/sources', {
                        method: 'POST', body: fd
                    });
                    await API._handleError(res);
                }
                await API.post('/api/novels/' + encodeURIComponent(id) + '/open', {});
                bootstrap.Modal.getOrCreateInstance(
                    document.getElementById('createNovelModal')).hide();
                window.location.href = location.pathname + '?novel=' +
                    encodeURIComponent(id) + '&step=2';
            } catch (e) {
                showToast('创建失败：' + e.message, 'error', 8000);
            }
        }

        async function vhImportNovel(input) {
            if (!input.files || !input.files.length) return;
            const file = input.files[0];
            const name = file.name.replace(/\.[^.]+$/, '');
            try {
                const created = await API.post('/api/novels', {name: name});
                const id = created.novel.id;
                await API.post('/api/novels/' + encodeURIComponent(id) + '/open', {});
                await API.upload(file);
                window.location.href = location.pathname + '?novel=' + encodeURIComponent(id) + '&step=1';
            } catch (e) {
                showToast('导入失败：' + e.message, 'error');
            } finally {
                input.value = '';
            }
        }

        function vhOpenUserMenu() {
            const el = document.getElementById('userMenu');
            if (el) bootstrap.Dropdown.getOrCreateInstance(el).show();
        }

        function vhToggleSidebar() {
            document.body.classList.toggle('sidebar-collapsed');
            try {
                localStorage.setItem('voicehub_sidebar_collapsed',
                    document.body.classList.contains('sidebar-collapsed') ? '1' : '0');
            } catch (e) {}
        }

        function vhExpandLogRail() {
            const rail = document.getElementById('vh-log-rail');
            if (!rail) return;
            if (rail.classList.contains('collapsed')) {
                vhSetLogCollapsed(false);
                document.body.classList.remove('log-wide');
                return;
            }
            document.body.classList.toggle('log-wide');
        }

        function vhToggleTheme() {
            const root = document.documentElement;
            const next = root.getAttribute('data-theme') !== 'dark' ? 'dark' : 'light';
            vhSetTheme(next);
        }

        function vhSetTheme(mode) {
            const root = document.documentElement;
            if (mode === 'light') root.removeAttribute('data-theme');
            else root.setAttribute('data-theme', 'dark');
            try { localStorage.setItem('voicehub_theme', mode === 'light' ? 'light' : 'dark'); } catch (e) {}
            vhLogClientEvent('settings', '切换主题：' + (mode === 'light' ? '浅色' : '深色'));
            vhUpdateSettingsUI();
        }

        function vhUpdateSettingsUI() {
            let lang = 'zh';
            try { lang = localStorage.getItem('voicehub_lang') || 'zh'; } catch (e) {}
            document.querySelectorAll('[data-sd-lang]').forEach(btn => {
                btn.classList.toggle('active', btn.dataset.sdLang === lang);
            });
            const dark = document.documentElement.getAttribute('data-theme') === 'dark';
            document.querySelectorAll('[data-sd-theme]').forEach(btn => {
                btn.classList.toggle('active', btn.dataset.sdTheme === (dark ? 'dark' : 'light'));
            });
            const userEl = document.getElementById('sd-user');
            if (userEl) userEl.textContent =
                (document.getElementById('nav-user') || {}).textContent || '—';
            const versionEl = document.getElementById('sd-version');
            if (versionEl) versionEl.textContent =
                (document.getElementById('app-version') || {}).textContent || '—';
        }

        async function vhLoadSettingsStorage() {
            const setText = (id, value) => {
                const el = document.getElementById(id);
                if (el) el.textContent = value || '—';
            };
            try {
                const s = await API.get('/api/storage');
                setText('sd-storage-data', s.data_dir);
                setText('sd-storage-host', s.host_data_dir || s.data_dir);
                setText('sd-storage-uploads', s.uploads);
                setText('sd-storage-audio', s.voicelines);
                setText('sd-storage-designed', s.designed_voices);
                setText('sd-storage-clone', s.clone_voices);
                setText('sd-storage-script', s.annotated_script);
                setText('sd-storage-parts', s.script_parts);
                setText('sd-storage-chapters', s.chapter_audio);
                setText('sd-storage-merged', s.merged);
                setText('sd-storage-logs', s.logs);
                setText('sd-storage-backups', s.backups);
                setText('sd-storage-docker', s.docker_dir);
                setText('sd-storage-releases', s.releases_dir);
                setText('sd-storage-config', s.config);
                const renderDisk = (barId, textId, d) => {
                    const bar = document.getElementById(barId);
                    const text = document.getElementById(textId);
                    if (d && d.total) {
                        const pct = Math.round((d.used / d.total) * 100);
                        if (bar) bar.style.width = pct + '%';
                        if (text) text.textContent =
                            `${formatBytes(d.free)} 可用 / ${formatBytes(d.total)} 总 · 已用 ${pct}%`;
                    } else {
                        if (bar) bar.style.width = '0%';
                        if (text) text.textContent = '磁盘信息不可用';
                    }
                };
                renderDisk('sd-disk-bar', 'sd-disk-text', s.disk || {});
                renderDisk('sd-root-disk-bar', 'sd-root-disk-text', s.root_disk || {});
            } catch (e) {
                ['sd-storage-data','sd-storage-host','sd-storage-uploads','sd-storage-audio',
                 'sd-storage-designed','sd-storage-clone','sd-storage-script','sd-storage-parts',
                 'sd-storage-chapters','sd-storage-merged','sd-storage-logs','sd-storage-backups',
                 'sd-storage-docker','sd-storage-releases','sd-storage-config']
                    .forEach(id => setText(id, 'N/A'));
            }
        }

        function vhOpenSettings(e) {
            if (e) e.preventDefault();
            vhUpdateSettingsUI();
            vhLoadSettingsStorage();
            ['sd-current-password','sd-new-password','sd-confirm-password'].forEach(id => {
                const el = document.getElementById(id);
                if (el) el.value = '';
            });
            const statusEl = document.getElementById('sd-password-status');
            if (statusEl) statusEl.textContent = '';
            const drop = document.getElementById('userMenu');
            if (drop && window.bootstrap) {
                const inst = bootstrap.Dropdown.getInstance(drop);
                if (inst) inst.hide();
            }
            bootstrap.Offcanvas.getOrCreateInstance(
                document.getElementById('settingsDrawer')).show();
        }

        async function vhCopySetting(id) {
            const el = document.getElementById(id);
            const text = el ? el.textContent : '';
            if (!text || text === '—') return;
            try {
                await navigator.clipboard.writeText(text);
                showToast('路径已复制', 'success');
            } catch (e) {
                showToast('复制失败，请手动选择路径', 'warning');
            }
        }

        async function vhChangePassword() {
            const current = document.getElementById('sd-current-password');
            const next = document.getElementById('sd-new-password');
            const confirm = document.getElementById('sd-confirm-password');
            const statusEl = document.getElementById('sd-password-status');
            const btn = document.getElementById('sd-password-btn');
            const currentValue = current ? current.value : '';
            const newValue = next ? next.value : '';
            const confirmValue = confirm ? confirm.value : '';
            if (!currentValue || !newValue) {
                if (statusEl) statusEl.textContent = '请填写当前密码和新密码';
                return;
            }
            if (newValue.length < 6) {
                if (statusEl) statusEl.textContent = '新密码至少 6 位';
                return;
            }
            if (newValue !== confirmValue) {
                if (statusEl) statusEl.textContent = '两次输入的新密码不一致';
                return;
            }
            if (btn) btn.disabled = true;
            if (statusEl) statusEl.textContent = '保存中…';
            try {
                await API.post('/api/settings/password', {
                    current_password: currentValue,
                    new_password: newValue
                });
                if (current) current.value = '';
                if (next) next.value = '';
                if (confirm) confirm.value = '';
                if (statusEl) statusEl.textContent = '密码已更新';
                showToast('密码已更新', 'success');
            } catch (e) {
                if (statusEl) statusEl.textContent = e.message || '修改失败';
            } finally {
                if (btn) btn.disabled = false;
            }
        }

        function vhSetLogCollapsed(collapsed) {
            const rail = document.getElementById('vh-log-rail');
            if (!rail) return;
            rail.classList.toggle('collapsed', collapsed);
            document.body.classList.toggle('log-collapsed', collapsed);
            const btn = rail.querySelector('.vh-log-head button');
            if (btn) btn.textContent = collapsed ? '+' : '−';
            try { localStorage.setItem('voicehub_log_collapsed', collapsed ? '1' : '0'); } catch (e) {}
        }

        function vhToggleLogRail(collapse) {
            const rail = document.getElementById('vh-log-rail');
            if (!rail) return;
            if (collapse === true) {
                vhSetLogCollapsed(true);
                rail.classList.remove('is-open');
                return;
            }
            // 窄屏默认把日志面板藏在右侧，首次点击先展开。
            if (window.innerWidth <= 1300 && !rail.classList.contains('is-open')) {
                vhSetLogCollapsed(false);
                rail.classList.add('is-open');
                return;
            }
            const target = !rail.classList.contains('collapsed');
            vhSetLogCollapsed(target);
            if (window.innerWidth <= 1300) rail.classList.toggle('is-open', !target);
        }

        function vhAllLogLines() {
            const rows = [];
            Object.keys(LOG_TASK_LABELS).forEach(task => {
                const st = LOG_STATE[task] || {};
                (st.logs || []).forEach(line => rows.push({task, line: String(line)}));
            });
            // 各任务日志都带 [YYYY-MM-DD HH:MM:SS] 前缀，按时间合并。
            rows.sort((a, b) => {
                const ta = (a.line.match(/^\[([^\]]+)\]/) || [])[1] || '';
                const tb = (b.line.match(/^\[([^\]]+)\]/) || [])[1] || '';
                return ta.localeCompare(tb);
            });
            return rows;
        }

        function vhLogLineHtml(entry, showType) {
            const line = typeof entry === 'string' ? entry : entry.line;
            const task = typeof entry === 'string' ? '' : entry.task;
            let level = '';
            // “0 failed / 0 失败”只是进度统计，不算错误；失败数非 0 时才会保留红色。
            const scan = line
                .replace(/\b0\s*failed\b/gi, '')
                .replace(/(?<!\d)0\s*失败/g, '');
            if (/失败|错误|异常|error|failed|exception/i.test(scan)) level = ' is-error';
            else if (/警告|warning|超时|cancel|取消/i.test(scan)) level = ' is-warn';
            let tag = '';
            if (showType && task) {
                const kind = LOG_TASK_CATEGORY[task] || 'sys';
                tag = '<span class="vh-log-type vh-type-' + kind + '">' +
                    escapeHtml(LOG_TASK_LABELS[task] || task) + '</span>';
            }
            const match = line.match(/^(\[[^\]]+\])\s*([\s\S]*)$/);
            const stamp = match
                ? '<span class="vh-log-ts">' + escapeHtml(match[1]) + '</span>'
                : '';
            const text = match ? match[2] : line;
            return '<div class="vh-log-line' + level + '">' + tag +
                '<span class="vh-log-text">' + stamp + escapeHtml(text) + '</span></div>';
        }

        function vhLogTaskOptions() {
            const sel = document.getElementById('vh-log-task');
            if (!sel) return;
            const tasks = Object.keys(LOG_TASK_LABELS);
            const current = sel.value || VH_LOG_TASK || 'all';
            let html = '<option value="all">全部</option>';
            LOG_TASK_GROUPS.forEach(group => {
                const items = group.items.filter(task => tasks.includes(task));
                if (!items.length) return;
                html += '<optgroup label="' + escapeHtml(group.label) + '">' +
                    items.map(t => '<option value="' + t + '">' + escapeHtml(LOG_TASK_LABELS[t]) + '</option>').join('') +
                    '</optgroup>';
            });
            const grouped = LOG_TASK_GROUPS.flatMap(group => group.items);
            tasks.filter(t => !grouped.includes(t)).forEach(t => {
                html += '<option value="' + t + '">' + escapeHtml(LOG_TASK_LABELS[t]) + '</option>';
            });
            sel.innerHTML = html;
            sel.value = (current === 'all' || tasks.includes(current)) ? current : 'all';
            VH_LOG_TASK = sel.value;
        }

        function vhTaskLabel(task) {
            return LOG_TASK_LABELS[task] || task;
        }

        function vhParseJobProgress(task, logs) {
            let pct = null;
            let detail = '';
            let doneCount = 0;
            let totalCount = 0;
            const rawLogs = logs || [];
            // 只统计最近一次任务启动之后的日志，避免历史日志干扰进度和用时
            let startIdx = 0;
            const startRe = /(开始执行任务|Starting batch generation|Starting merge|Two-phase persona generation)/;
            for (let i = rawLogs.length - 1; i >= 0; i -= 1) {
                if (startRe.test(String(rawLogs[i]))) {
                    startIdx = i;
                    break;
                }
            }
            const activeLogs = rawLogs.slice(startIdx);
            const recent = activeLogs.slice(-120);
            for (let i = recent.length - 1; i >= 0; i -= 1) {
                const line = String(recent[i]).replace(/^\[[^\]]+\]\s*/, '');
                let m = line.match(/Progress:\s*(\d+)\/(\d+)/i);
                if (m) {
                    if (/场景卡/.test(line)) {
                        // 场景卡阶段没有可量化的进度，避免误显示 100%
                        pct = null;
                        detail = '拆场景卡';
                    } else {
                        doneCount = Number(m[1]);
                        totalCount = Number(m[2]);
                        pct = Math.min(100, Math.round(Number(m[1]) / Math.max(1, Number(m[2])) * 100));
                        const phase = line.match(
                            /(设计音色|生成预览|读取分段|合并章节|写出整本|渲染分段)(\s+\d+\/\d+)?/);
                        detail = phase
                            ? m[1] + '/' + m[2] + ' · ' + phase[0].trim()
                            : (/场景/.test(line)
                                ? '场景 ' + m[1] + '/' + m[2]
                                : m[1] + '/' + m[2]);
                    }
                    break;
                }
                m = line.match(/\[第\s*(\d+)\/(\d+)\s*章\]/);
                if (m) {
                    pct = Math.min(100, Math.round(Number(m[1]) / Math.max(1, Number(m[2])) * 100));
                    detail = '第 ' + m[1] + '/' + m[2] + ' 章';
                    break;
                }
                // 脚本生成按章输出：[3/234] 第3章 ...（时间戳已在上方剥离）
                m = line.match(/^\[(\d+)\/(\d+)\]/);
                if (m) {
                    pct = Math.min(100, Math.round(Number(m[1]) / Math.max(1, Number(m[2])) * 100));
                    detail = m[1] + '/' + m[2] + ' 章';
                    break;
                }
                m = line.match(/(\d+)\/(\d+)\s*个分段/);
                if (m) {
                    pct = Math.min(100, Math.round(Number(m[1]) / Math.max(1, Number(m[2])) * 100));
                    detail = m[1] + '/' + m[2] + ' 段';
                    break;
                }
                m = line.match(/(?:Generating|Processing|Rendering|Batch)\s+(\d+)\/(\d+)/i);
                if (m) {
                    pct = Math.min(100, Math.round(Number(m[1]) / Math.max(1, Number(m[2])) * 100));
                    detail = m[1] + '/' + m[2];
                    break;
                }
                // 音色生成等任务的 “Persona progress: 3/12 saved”
                m = line.match(/progress:\s*(\d+)\s*\/\s*(\d+)/i);
                if (m) {
                    pct = Math.min(100, Math.round(Number(m[1]) / Math.max(1, Number(m[2])) * 100));
                    detail = m[1] + '/' + m[2];
                    break;
                }
                // 通用 X/Y 兜底：其他任务只要日志里有“已完成/总数”就换算百分比
                m = line.match(/\b(\d{1,6})\s*\/\s*(\d{1,6})\b/);
                if (m && Number(m[2]) > 0
                        && Number(m[1]) <= Number(m[2])
                        && Number(m[2]) <= 100000) {
                    doneCount = Number(m[1]);
                    totalCount = Number(m[2]);
                    pct = Math.min(100, Math.round(Number(m[1]) / Number(m[2]) * 100));
                    detail = m[1] + '/' + m[2];
                    break;
                }
            }
            const lastLine = recent.length
                ? String(recent[recent.length - 1]).replace(/^\[[^\]]+\]\s*/, '')
                : '';
            if (task === 'pipeline' && VH_PIPELINE.stage) {
                detail = VH_PIPELINE.stage + (detail ? ' · ' + detail : '');
            } else if (!detail) {
                detail = lastLine.slice(0, 90) || '运行中';
            }
            // 任务进度显示累积已用时间、当前组预计和整体预计
            const _ts = (line) => {
                const m = String(line).match(/^\[(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})\]/);
                return m ? Date.parse(m[1].replace(' ', 'T')) : NaN;
            };
            const _fmtDur = (seconds) => {
                const secs = Math.max(0, Math.round(seconds));
                const hh = Math.floor(secs / 3600);
                const mm = Math.floor((secs % 3600) / 60);
                const ss = secs % 60;
                return (hh ? hh + ':' + String(mm).padStart(2, '0') : String(mm)) +
                    ':' + String(ss).padStart(2, '0');
            };
            const t0 = activeLogs.length ? _ts(activeLogs[0]) : NaN;
            const t1 = activeLogs.length ? _ts(activeLogs[activeLogs.length - 1]) : NaN;
            if (Number.isFinite(t0) && Number.isFinite(t1) && t1 >= t0) {
                const secs = Math.round((t1 - t0) / 1000);
                detail = (detail ? detail + ' · ' : '') + '已用 ' + _fmtDur(secs);

                if (doneCount > 0 && totalCount > doneCount) {
                    // 当前模型组的开始时间
                    let groupStart = NaN;
                    for (let i = rawLogs.length - 1; i >= 0; i -= 1) {
                        const line = String(rawLogs[i]).replace(/^\[[^\]]+\]\s*/, '');
                        if (/^\[[^\]]+\]\s*开始\s+\d+\s*段/.test(line)) {
                            groupStart = _ts(rawLogs[i]);
                            break;
                        }
                    }
                    const groupBase = Number.isFinite(groupStart) && t1 >= groupStart
                        ? (t1 - groupStart) / 1000 : secs;
                    const groupRemain = groupBase * (totalCount - doneCount) / doneCount;
                    detail += ' · 分段预计 ' + _fmtDur(groupRemain);

                    // 整体任务：从最近一次 Starting background render 开始
                    let overallStart = NaN;
                    let overallTotal = 0;
                    let overallStartIdx = -1;
                    for (let i = rawLogs.length - 1; i >= 0; i -= 1) {
                        const line = String(rawLogs[i]).replace(/^\[[^\]]+\]\s*/, '');
                        const m = line.match(/Starting background render:.*total=(\d+)/);
                        if (m) {
                            overallStart = _ts(rawLogs[i]);
                            overallTotal = Number(m[1]);
                            overallStartIdx = i;
                            break;
                        }
                    }
                    if (overallStartIdx >= 0 && overallTotal > 0
                            && Number.isFinite(overallStart) && t1 >= overallStart) {
                        // 之前已完成的模型组 + 当前组已完成
                        let overallDone = doneCount;
                        for (let i = overallStartIdx + 1; i < rawLogs.length; i += 1) {
                            const line = String(rawLogs[i]).replace(/^\[[^\]]+\]\s*/, '');
                            const m = line.match(/^\[[^\]]+\]\s*完成：(\d+)\s*成功/);
                            if (m) overallDone += Number(m[1]);
                        }
                        if (overallDone > 0 && overallDone < overallTotal) {
                            const overallSecs = (t1 - overallStart) / 1000;
                            const overallRemain = overallSecs *
                                (overallTotal - overallDone) / overallDone;
                            detail += ' · 整体预计 ' + _fmtDur(overallRemain);
                        }
                    }
                }
            }
            return {pct, detail};
        }

        function vhJobFinishStatus(task) {
            const logs = ((LOG_STATE[task] || {}).logs || []).slice(-80);
            const tail = logs.join('\n');
            let status = '完成';
            let level = 'ok';
            if (task === 'pipeline' && VH_PIPELINE.error) {
                status = '失败';
                level = 'error';
            } else if (/取消|停止|中止|cancel|aborted/i.test(tail)) {
                status = '已停止';
                level = 'stop';
            } else if (/失败|错误|异常|failed|error|exception/i.test(tail)) {
                status = '失败';
                level = 'error';
            }
            const lastLine = logs.length
                ? String(logs[logs.length - 1]).replace(/^\[[^\]]+\]\s*/, '').slice(0, 90)
                : (status === '完成' ? '任务结束' : status);
            return {status, level, detail: lastLine, until: Date.now() + 120000};
        }

        function vhMarkJobStopping(task) {
            VH_JOB_RECENT[task] = {
                status: '停止中', level: 'stop', detail: '等待任务结束…',
                until: Date.now() + 120000
            };
            vhRenderJobProgress();
        }

        function vhRenderJobProgress() {
            const list = document.getElementById('vh-job-list');
            const count = document.getElementById('vh-job-count');
            if (!list) return;
            const running = Object.keys(LOG_TASK_LABELS).filter(task =>
                LOG_STATE[task] && LOG_STATE[task].running);
            if (VH_PIPELINE.running && !running.includes('pipeline')) {
                running.push('pipeline');
            }
            running.sort((a, b) => (a === 'pipeline' ? -1 : b === 'pipeline' ? 1 : 0));
            const runningSet = new Set(running);
            Object.keys(VH_JOB_LAST_RUNNING).forEach(task => {
                if (!runningSet.has(task)) VH_JOB_RECENT[task] = vhJobFinishStatus(task);
                delete VH_JOB_LAST_RUNNING[task];
            });
            running.forEach(task => {
                const record = VH_JOB_RECENT[task];
                if (!record || record.status !== '停止中') delete VH_JOB_RECENT[task];
                VH_JOB_LAST_RUNNING[task] = true;
            });
            const now = Date.now();
            Object.keys(VH_JOB_RECENT).forEach(task => {
                if (!VH_JOB_RECENT[task] || VH_JOB_RECENT[task].until < now) {
                    delete VH_JOB_RECENT[task];
                }
            });
            if (count) count.textContent = running.length + Object.keys(VH_JOB_RECENT).length;
            const runningHtml = running.map(task => {
                const info = vhParseJobProgress(task, (LOG_STATE[task] || {}).logs || []);
                const stopping = VH_JOB_RECENT[task] && VH_JOB_RECENT[task].status === '停止中';
                const width = info.pct === null ? 0 : info.pct;
                const pctText = stopping ? '停止中' : (info.pct === null ? '运行中' : info.pct + '%');
                return '<div class="vh-job-item" onclick="vhSelectLogTask(\'' + task + '\')">' +
                    '<div class="vh-job-line">' +
                    '<span class="vh-job-title">' + escapeHtml(vhTaskLabel(task)) + '</span>' +
                    '<span class="vh-job-pct">' + pctText + '</span>' +
                    (stopping ? '' : '<button type="button" class="vh-job-stop" onclick="event.stopPropagation();vhStopJob(\'' + task + '\')">停止</button>') +
                    '</div>' +
                    '<div class="vh-job-bar"><span style="width:' + width + '%"></span></div>' +
                    '<div class="vh-job-stage">' + escapeHtml(stopping ? '正在停止，等待任务结束…' : info.detail) + '</div>' +
                    '</div>';
            }).join('');
            const recentHtml = Object.keys(VH_JOB_RECENT).filter(task =>
                !runningSet.has(task)).sort((a, b) =>
                VH_JOB_RECENT[b].until - VH_JOB_RECENT[a].until).map(task => {
                const info = VH_JOB_RECENT[task];
                return '<div class="vh-job-item is-recent" onclick="vhSelectLogTask(\'' + task + '\')">' +
                    '<div class="vh-job-line">' +
                    '<span class="vh-job-title">' + escapeHtml(vhTaskLabel(task)) + '</span>' +
                    '<span class="vh-job-status is-' + info.level + '">' + escapeHtml(info.status) + '</span>' +
                    '</div>' +
                    '<div class="vh-job-stage">' + escapeHtml(info.detail) + '</div>' +
                    '</div>';
            }).join('');
            list.innerHTML = (runningHtml + recentHtml) ||
                '<div class="vh-job-empty">暂无运行任务</div>';
        }

        function vhSelectLogTask(task) {
            const sel = document.getElementById('vh-log-task');
            if (!sel) return;
            sel.value = task;
            VH_LOG_TASK = task;
            vhRenderLogRail(true);
        }

        async function vhStopJob(task) {
            if (!await showConfirm('确定停止「' + vhTaskLabel(task) + '」？当前进度会保留，可稍后继续。')) return;
            stopTask(task);
        }

        function vhRenderLogRail(forceScroll) {
            const sel = document.getElementById('vh-log-task');
            const body = document.getElementById('vh-log-rail-body');
            const badge = document.getElementById('vh-log-badge');
            if (!sel || !body) return;
            VH_LOG_TASK = sel.value || VH_LOG_TASK || 'all';
            let totalCount = 0;
            let anyRunning = false;
            Object.keys(LOG_TASK_LABELS).forEach(key => {
                const st = LOG_STATE[key];
                totalCount += (st && (st.count || (st.logs || []).length)) || 0;
                if (st && st.running) anyRunning = true;
                const opt = sel.querySelector('option[value="' + key + '"]');
                if (!opt) return;
                opt.textContent = LOG_TASK_LABELS[key] + (st && st.count ? ' (' + st.count + ')' : '');
            });
            const allOpt = sel.querySelector('option[value="all"]');
            if (allOpt) allOpt.textContent = '全部' + (totalCount ? ' (' + totalCount + ')' : '');
            let st;
            let entries;
            if (VH_LOG_TASK === 'all') {
                entries = vhAllLogLines().slice(-2000);
                st = {running: anyRunning, count: totalCount};
            } else {
                st = LOG_STATE[VH_LOG_TASK] || {running: false, logs: []};
                entries = (st.logs || []).slice(-800).map(line => ({line: String(line), task: ''}));
            }
            const atBottom = body.scrollTop + body.clientHeight >= body.scrollHeight - 24;
            const html = entries.length
                ? entries.map(entry => vhLogLineHtml(entry, VH_LOG_TASK === 'all')).join('')
                : '<div class="text-muted p-2">暂无日志。</div>';
            if (body._vhLogHtml !== html) {
                body.innerHTML = html;
                body._vhLogHtml = html;
            }
            body.scrollTop = body.scrollHeight;
            if (badge) {
                badge.textContent = st.running ? '运行中' : '空闲';
                badge.className = 'badge ' + (st.running ? 'bg-warning text-dark' : 'bg-secondary');
            }
            vhRenderJobProgress();
        }

        async function vhStopLogTask() {
            if (VH_LOG_TASK === 'all') {
                const running = Object.keys(LOG_STATE).filter(t => LOG_STATE[t] && LOG_STATE[t].running);
                if (VH_PIPELINE.running && !running.includes('pipeline')) running.push('pipeline');
                if (!running.length) {
                    showToast('当前没有运行中的任务', 'info');
                    return;
                }
                if (!await showConfirm('确定停止全部 ' + running.length + ' 个运行中的任务？')) return;
                running.forEach(t => stopTask(t));
                return;
            }
            if (VH_LOG_TASK) {
                if (!await showConfirm('确定停止「' + vhTaskLabel(VH_LOG_TASK) + '」？当前进度会保留。')) return;
                stopTask(VH_LOG_TASK);
            }
        }
        async function vhClearLogTask() {
            if (VH_LOG_TASK === 'all') {
                if (!await showConfirm('清空全部任务的日志？')) return;
                for (const task of Object.keys(LOG_TASK_LABELS)) {
                    try { await API.post('/api/logs/' + task + '/clear', {}); } catch (e) {}
                }
                await refreshLogs();
                vhRenderLogRail(true);
                return;
            }
            if (VH_LOG_TASK) await clearTaskLogs(VH_LOG_TASK);
        }
        function vhDownloadLogTask() {
            const logs = VH_LOG_TASK === 'all'
                ? vhAllLogLines().map(entry =>
                    '[' + (LOG_TASK_LABELS[entry.task] || entry.task) + '] ' + entry.line)
                : ((LOG_STATE[VH_LOG_TASK] || {}).logs || []);
            const blob = new Blob([logs.join('\n')], {type: 'text/plain'});
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = 'voicehub-' + (VH_LOG_TASK || 'all') + '.log';
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 1000);
        }

        function vhOpenPromptDrawer(e) {
            if (e) e.preventDefault();
            const body = document.getElementById('prompt-drawer-body');
            const settings = document.getElementById('promptSettings');
            if (body && settings && settings.parentElement !== body) {
                body.appendChild(settings);
                settings.classList.add('show');
                settings.style.display = 'block';
            }
            bootstrap.Offcanvas.getOrCreateInstance(
                document.getElementById('promptDrawer')).show();
        }

        // --- 故事单元提示词 ---
        let VH_STORY_ARCS = null;
        let VH_STORY_ARC_INDEX = 0;

        function vhParseChapterRange(text) {
            const out = new Set();
            (text || '').split(/[,，、\s]+/).forEach(part => {
                const m = part.match(/^(\d+)\s*[-~—]\s*(\d+)$/);
                if (m) {
                    let a = parseInt(m[1], 10), b = parseInt(m[2], 10);
                    if (a > b) [a, b] = [b, a];
                    for (let i = a; i <= b; i++) out.add(i);
                } else if (/^\d+$/.test(part)) {
                    out.add(parseInt(part, 10));
                }
            });
            return Array.from(out).sort((a, b) => a - b);
        }

        function vhFormatChapterRange(list) {
            const nums = (list || []).slice().sort((a, b) => a - b);
            if (!nums.length) return '';
            const parts = [];
            let start = nums[0], prev = nums[0];
            for (let i = 1; i < nums.length; i++) {
                if (nums[i] === prev + 1) { prev = nums[i]; continue; }
                parts.push(start === prev ? String(start) : start + '-' + prev);
                start = prev = nums[i];
            }
            parts.push(start === prev ? String(start) : start + '-' + prev);
            return parts.join(',');
        }

        function vhStoryArcChapters() {
            if (VH_STORY_ARCS && Array.isArray(VH_STORY_ARCS.chapters) && VH_STORY_ARCS.chapters.length) {
                return VH_STORY_ARCS.chapters;
            }
            return (typeof CHAPTERS !== 'undefined' ? CHAPTERS : []).map(c => ({
                index: c.index, title: c.title, selected: c.selected
            }));
        }

        function vhStoryArcChapterOptions(selected) {
            const rows = vhStoryArcChapters();
            if (!rows.length) return '<option value="1">1</option>';
            return rows.map(c => {
                const idx = c.index;
                return '<option value="' + idx + '"' + (Number(selected) === Number(idx) ? ' selected' : '') + '>' +
                    idx + ' · ' + escapeHtml(c.title || '') + '</option>';
            }).join('');
        }

        function vhCurrentStoryArc() {
            if (!VH_STORY_ARCS || !VH_STORY_ARCS.doc) return null;
            const arcs = VH_STORY_ARCS.doc.arcs || [];
            return arcs[VH_STORY_ARC_INDEX] || null;
        }

        function vhCollectStoryArcForm() {
            const arc = vhCurrentStoryArc();
            if (!arc) return;
            const val = id => {
                const el = document.getElementById(id);
                return el ? el.value : '';
            };
            arc.name = val('vh-arc-name').trim() || '未命名故事';
            arc.chapters = vhParseChapterRange(val('vh-arc-chapters'));
            arc.prompts = arc.prompts || {};
            arc.prompts.system_append = val('vh-arc-system');
            arc.prompts.user_append = val('vh-arc-user');
            arc.prompts.review_append = val('vh-arc-review');
            arc.prompts.persona_append = val('vh-arc-persona');
        }

        function vhRenderStoryArcForm() {
            const box = document.getElementById('vh-arc-form');
            if (!box) return;
            const arc = vhCurrentStoryArc();
            if (!arc) {
                box.innerHTML = '<div class="text-muted small py-3">还没有故事单元。点“新增”或载入模板。</div>';
                return;
            }
            const p = arc.prompts || {};
            box.innerHTML =
                '<div class="row g-2">' +
                '<div class="col-md-6"><label class="form-label small">故事单元名称</label>' +
                '<input class="form-control form-control-sm" id="vh-arc-name" value="' + escapeHtml(arc.name || '') + '"></div>' +
                '<div class="col-md-6"><label class="form-label small">章节范围（如 2-4,7）</label>' +
                '<input class="form-control form-control-sm" id="vh-arc-chapters" value="' + escapeHtml(vhFormatChapterRange(arc.chapters || [])) + '"></div>' +
                '<div class="col-12"><label class="form-label small">故事提示词（system 追加）</label>' +
                '<textarea class="form-control form-control-sm font-monospace" id="vh-arc-system" rows="6">' + escapeHtml(p.system_append || '') + '</textarea>' +
                '<div class="form-text">人物、关系、关键事件；不得改变旁白基调。</div></div>' +
                '<div class="col-12"><label class="form-label small">声音与人物提示词（user 追加）</label>' +
                '<textarea class="form-control form-control-sm font-monospace" id="vh-arc-user" rows="4">' + escapeHtml(p.user_append || '') + '</textarea></div>' +
                '<div class="col-12"><label class="form-label small">复查重点（review 追加）</label>' +
                '<textarea class="form-control form-control-sm font-monospace" id="vh-arc-review" rows="3">' + escapeHtml(p.review_append || '') + '</textarea></div>' +
                '<div class="col-12"><label class="form-label small">音色设计重点（persona 追加）</label>' +
                '<textarea class="form-control form-control-sm font-monospace" id="vh-arc-persona" rows="3">' + escapeHtml(p.persona_append || '') + '</textarea></div>' +
                '</div>';
        }

        function vhRenderStoryArcs() {
            const body = document.getElementById('story-arcs-body');
            if (!body) return;
            if (!VH_STORY_ARCS || !VH_STORY_ARCS.doc) {
                body.innerHTML = '<div class="text-muted">加载中…</div>';
                return;
            }
            const doc = VH_STORY_ARCS.doc;
            const arcs = doc.arcs || [];
            const narrator = doc.narrator || {};
            const arcOptions = arcs.map((a, i) =>
                '<option value="' + i + '"' + (i === VH_STORY_ARC_INDEX ? ' selected' : '') + '>' +
                escapeHtml(a.name || a.id || ('故事 ' + (i + 1))) +
                '（' + escapeHtml(vhFormatChapterRange(a.chapters || [])) + '）</option>').join('');
            const chapterRows = vhStoryArcChapters();
            const firstArcRow = chapterRows.find(c => c.arc_id) || chapterRows[0];
            const firstChapter = firstArcRow ? firstArcRow.index : 1;
            const chOptions = vhStoryArcChapterOptions(firstChapter);
            const chapterPrompts = doc.chapter_prompts || {};

            body.innerHTML =
                '<div class="d-flex flex-wrap gap-1 align-items-center mb-2">' +
                '<select class="form-select form-select-sm" id="vh-arc-select" style="max-width:360px;" onchange="vhSelectStoryArc(this.value)">' +
                (arcOptions || '<option value="">没有故事单元</option>') + '</select>' +
                '<button type="button" class="btn btn-sm btn-outline-secondary" onclick="vhAddStoryArc()"><i class="fas fa-plus me-1"></i>新增</button>' +
                '<button type="button" class="btn btn-sm btn-outline-danger" onclick="vhDeleteStoryArc()"><i class="fas fa-trash me-1"></i>删除</button>' +
                (arcs.length ? '' : '<button type="button" class="btn btn-sm btn-outline-primary" onclick="vhSeedStoryArcTemplate()"><i class="fas fa-book me-1"></i>载入《儒林外史》模板</button>') +
                '</div>' +
                '<div id="vh-arc-form" class="mb-3"></div>' +
                '<hr>' +
                '<h6 class="mb-2"><i class="fas fa-lock me-1"></i>旁白锁定（全书）</h6>' +
                '<div class="row g-2 mb-3">' +
                '<div class="col-md-6"><label class="form-label small">NARRATOR instruct 模板</label>' +
                '<input class="form-control form-control-sm" id="vh-narrator-instruct" value="' + escapeHtml(narrator.instruct || '平静、克制、略带冷意的叙述。') + '"></div>' +
                '<div class="col-md-6"><label class="form-label small">章节标题 instruct</label>' +
                '<input class="form-control form-control-sm" id="vh-narrator-title-instruct" value="' + escapeHtml(narrator.title_instruct || '平稳叙述章节标题') + '"></div>' +
                '<div class="col-12"><div class="form-check"><input class="form-check-input" type="checkbox" id="vh-narrator-lock" checked disabled>' +
                '<label class="form-check-label small" for="vh-narrator-lock">旁白锁定：生成和复查后强制使用上面的 instruct，故事单元不能覆盖</label></div></div>' +
                '</div>' +
                '<hr>' +
                '<h6 class="mb-2"><i class="fas fa-users me-1"></i>角色名统一</h6>' +
                '<div class="mb-3"><textarea class="form-control form-control-sm font-monospace" id="vh-speaker-aliases" rows="4" placeholder="每行一个：别名=规范名，例如 张乡绅=张静斋"></textarea>' +
                '<div class="form-text">生成和复查后自动替换；用于同一人物的身份、排行、昵称。</div></div>' +
                '<hr>' +
                '<h6 class="mb-2"><i class="fas fa-pen me-1"></i>章级补充</h6>' +
                '<div class="row g-2 mb-2">' +
                '<div class="col-md-6"><select class="form-select form-select-sm" id="vh-chapter-prompt-select" onchange="vhLoadChapterPrompt()">' +
                chOptions + '</select></div>' +
                '<div class="col-md-6 d-flex align-items-center gap-2">' +
                '<button type="button" class="btn btn-sm btn-outline-secondary" onclick="vhSaveChapterPrompt()">保存本章补充</button>' +
                '<span class="small text-muted">保存后清除本章脚本</span></div>' +
                '<div class="col-12"><textarea class="form-control form-control-sm font-monospace" id="vh-chapter-prompt-text" rows="3" placeholder="只写本章特例；不要重复人物表"></textarea></div>' +
                '</div>' +
                '<hr>' +
                '<h6 class="mb-2"><i class="fas fa-eye me-1"></i>提示词预览</h6>' +
                '<div class="d-flex gap-1 align-items-center mb-2">' +
                '<select class="form-select form-select-sm" id="vh-preview-chapter" style="max-width:260px;">' +
                vhStoryArcChapterOptions(firstChapter) + '</select>' +
                '<button type="button" class="btn btn-sm btn-outline-secondary" onclick="vhPreviewStoryArc()">预览拼装结果</button></div>' +
                '<pre class="small bg-body-tertiary border rounded p-2" id="vh-arc-preview" style="max-height:320px;overflow:auto;white-space:pre-wrap;"></pre>';

            vhRenderStoryArcForm();
            vhUpdateArcSelect();
            vhLoadChapterPrompt();
            const aliasEl = document.getElementById('vh-speaker-aliases');
            if (aliasEl) {
                aliasEl.value = Object.entries(doc.speaker_aliases || {})
                    .map(([k, v]) => k + '=' + v).join('\n');
            }
        }

        function vhUpdateArcSelect() {
            const sel = document.getElementById('vh-arc-select');
            if (!sel || !VH_STORY_ARCS) return;
            const arcs = (VH_STORY_ARCS.doc && VH_STORY_ARCS.doc.arcs) || [];
            sel.innerHTML = arcs.length
                ? arcs.map((a, i) => '<option value="' + i + '"' + (i === VH_STORY_ARC_INDEX ? ' selected' : '') + '>' +
                    escapeHtml(a.name || a.id || ('故事 ' + (i + 1))) +
                    '（' + escapeHtml(vhFormatChapterRange(a.chapters || [])) + '）</option>').join('')
                : '<option value="">没有故事单元</option>';
        }

        function vhSelectStoryArc(value) {
            vhCollectStoryArcForm();
            VH_STORY_ARC_INDEX = parseInt(value, 10) || 0;
            vhRenderStoryArcForm();
            vhUpdateArcSelect();
        }

        function vhAddStoryArc() {
            vhCollectStoryArcForm();
            const arcs = VH_STORY_ARCS.doc.arcs || (VH_STORY_ARCS.doc.arcs = []);
            arcs.push({
                id: 'arc-' + Date.now(),
                name: '新故事单元',
                chapters: [],
                prompts: {system_append: '', user_append: '', review_append: '', persona_append: ''}
            });
            VH_STORY_ARC_INDEX = arcs.length - 1;
            vhRenderStoryArcs();
        }

        function vhDeleteStoryArc() {
            const arcs = VH_STORY_ARCS && VH_STORY_ARCS.doc && VH_STORY_ARCS.doc.arcs;
            if (!arcs || !arcs.length) return;
            if (!window.confirm('删除当前故事单元？保存后生效。')) return;
            arcs.splice(VH_STORY_ARC_INDEX, 1);
            VH_STORY_ARC_INDEX = Math.max(0, Math.min(VH_STORY_ARC_INDEX, arcs.length - 1));
            vhRenderStoryArcs();
        }

        async function vhOpenStoryArcs() {
            try {
                VH_STORY_ARCS = await API.get('/api/story_arcs');
                VH_STORY_ARC_INDEX = 0;
                bootstrap.Offcanvas.getOrCreateInstance(
                    document.getElementById('storyArcsDrawer')).show();
                vhRenderStoryArcs();
            } catch (e) {
                showToast('加载故事单元失败：' + e.message, 'error');
            }
        }

        async function vhSaveStoryArcs() {
            if (!VH_STORY_ARCS || !VH_STORY_ARCS.doc) return;
            vhCollectStoryArcForm();
            const doc = VH_STORY_ARCS.doc;
            const val = id => {
                const el = document.getElementById(id);
                return el ? el.value : '';
            };
            doc.narrator = {
                lock: true,
                instruct: val('vh-narrator-instruct').trim() || '平静、克制、略带冷意的叙述。',
                title_instruct: val('vh-narrator-title-instruct').trim() || '平稳叙述章节标题'
            };
            const aliases = {};
            val('vh-speaker-aliases').split(/\n+/).forEach(line => {
                const m = line.split(/[=＝→>]/);
                if (m.length < 2) return;
                const a = (m[0] || '').trim();
                const b = (m.slice(1).join('=') || '').trim();
                if (a && b && a !== b) aliases[a] = b;
            });
            doc.speaker_aliases = aliases;
            try {
                const res = await API.put('/api/story_arcs', doc);
                VH_STORY_ARCS.doc = res.doc;
                showToast('故事单元已保存', 'success');
                vhRenderStoryArcs();
            } catch (e) {
                showToast('保存故事单元失败：' + e.message, 'error');
            }
        }

        async function vhSeedStoryArcTemplate() {
            try {
                const res = await API.post('/api/story_arcs/template', {});
                VH_STORY_ARCS.doc = res.doc;
                VH_STORY_ARC_INDEX = 0;
                vhRenderStoryArcs();
                showToast('已载入《儒林外史》故事单元模板', 'success');
            } catch (e) {
                showToast('载入模板失败：' + e.message, 'error');
            }
        }

        function vhLoadChapterPrompt() {
            const sel = document.getElementById('vh-chapter-prompt-select');
            const area = document.getElementById('vh-chapter-prompt-text');
            if (!sel || !area || !VH_STORY_ARCS) return;
            const prompts = (VH_STORY_ARCS.doc && VH_STORY_ARCS.doc.chapter_prompts) || {};
            area.value = prompts[sel.value] || '';
        }

        async function vhSaveChapterPrompt() {
            const sel = document.getElementById('vh-chapter-prompt-select');
            const area = document.getElementById('vh-chapter-prompt-text');
            if (!sel || !area) return;
            const index = parseInt(sel.value, 10) || 1;
            try {
                const res = await API.put('/api/story_arcs/chapter/' + index,
                    {prompt_append: area.value});
                VH_STORY_ARCS.doc = res.doc;
                showToast('第 ' + index + ' 章补充已保存', 'success');
            } catch (e) {
                showToast('保存本章补充失败：' + e.message, 'error');
            }
        }

        async function vhPreviewStoryArc() {
            const sel = document.getElementById('vh-preview-chapter');
            const out = document.getElementById('vh-arc-preview');
            if (!sel || !out) return;
            const chapter = parseInt(sel.value, 10) || 1;
            out.textContent = '加载中…';
            try {
                const data = await API.get('/api/story_arcs/preview?chapter=' + chapter);
                out.textContent =
                    '【故事单元】' + ((data.arc && (data.arc.name || data.arc.id)) || '未归属') + '\n\n' +
                    '=== system ===\n' + (data.system || '') + '\n\n' +
                    '=== user ===\n' + (data.user || '') + '\n\n' +
                    '=== review_system ===\n' + (data.review_system || '') + '\n\n' +
                    '=== persona_system ===\n' + (data.persona_system || '');
            } catch (e) {
                out.textContent = '预览失败：' + e.message;
            }
        }

        let VH_PROMPT_COPY_SOURCES = [];

        function vhRenderPromptCopySources() {
            const sel = document.getElementById('prompt-copy-source');
            const search = document.getElementById('prompt-copy-search');
            const count = document.getElementById('prompt-copy-count');
            if (!sel) return;
            const q = (search ? search.value : '').trim().toLowerCase();
            const prev = sel.value;
            const list = VH_PROMPT_COPY_SOURCES.filter(n => {
                if (!q) return true;
                const name = (n.name || '').toLowerCase();
                const id = (n.id || '').toLowerCase();
                return name.includes(q) || id.includes(q);
            });
            sel.innerHTML = list.length
                ? list.map(n => '<option value="' + escapeHtml(n.id) + '">' +
                    escapeHtml(n.name || n.id) + '</option>').join('')
                : '<option value="">没有匹配的作品</option>';
            if (list.some(n => n.id === prev)) sel.value = prev;
            sel.disabled = !list.length;
            if (count) {
                count.textContent = q
                    ? '匹配 ' + list.length + ' / ' + VH_PROMPT_COPY_SOURCES.length + ' 本'
                    : '共 ' + VH_PROMPT_COPY_SOURCES.length + ' 本';
            }
            const applyBtn = document.querySelector(
                '#promptCopyModal .modal-footer .btn-primary');
            if (applyBtn) applyBtn.disabled = !list.length;
        }

        async function vhOpenPromptCopy() {
            try {
                const data = await API.get('/api/novels');
                const active = data.active || VH_ACTIVE || '';
                const others = (data.novels || []).filter(n => n.id !== active);
                if (!others.length) {
                    showToast('没有其他作品可以复制', 'warning');
                    return;
                }
                VH_PROMPT_COPY_SOURCES = others;
                const search = document.getElementById('prompt-copy-search');
                if (search) search.value = '';
                vhRenderPromptCopySources();
                bootstrap.Modal.getOrCreateInstance(
                    document.getElementById('promptCopyModal')).show();
                setTimeout(() => { if (search) search.focus(); }, 250);
            } catch (e) {
                showToast('加载作品列表失败：' + e.message, 'error');
            }
        }

        function vhApplyPromptConfig(g, p) {
            g = g || {};
            p = p || {};
            const setValue = (elId, value) => {
                const el = document.getElementById(elId);
                if (el) el.value = value == null ? '' : value;
            };
            setValue('chunk-size', g.chunk_size ?? 3000);
            setValue('max-tokens', g.max_tokens ?? 4096);
            setValue('context-entries', g.context_entries ?? 3);
            setValue('chapter-split-chars', g.chapter_split_chars ?? 6000);
            setValue('temperature', g.temperature ?? 0.6);
            setValue('top-p', g.top_p ?? 0.8);
            setValue('top-k', g.top_k ?? 0);
            setValue('min-p', g.min_p ?? 0);
            setValue('presence-penalty', g.presence_penalty ?? 0);
            setValue('banned-tokens',
                Array.isArray(g.banned_tokens) ? g.banned_tokens.join(', ') : '');
            const merge = document.getElementById('merge-narrators');
            if (merge) merge.checked = !!g.merge_narrators;
            setValue('system-prompt', p.system_prompt || '');
            setValue('user-prompt', p.user_prompt || '');
            setValue('review-system-prompt', p.review_system_prompt || '');
            setValue('review-user-prompt', p.review_user_prompt || '');
            setValue('persona-system-prompt', p.persona_system_prompt || '');
            setValue('persona-user-prompt', p.persona_user_prompt || '');
            setValue('persona-advanced-prompt', p.persona_advanced_prompt || '');
        }

        function vhCollectPromptConfig() {
            const val = id => {
                const el = document.getElementById(id);
                return el ? el.value : '';
            };
            const num = (id, dflt) => {
                const v = parseFloat(val(id));
                return Number.isFinite(v) ? v : dflt;
            };
            const intVal = (id, dflt) => {
                const v = parseInt(val(id), 10);
                return Number.isFinite(v) ? v : dflt;
            };
            const mergeEl = document.getElementById('merge-narrators');
            return {
                generation: {
                    chunk_size: intVal('chunk-size', 3000),
                    max_tokens: intVal('max-tokens', 4096),
                    context_entries: intVal('context-entries', 3),
                    chapter_split_chars: intVal('chapter-split-chars', 6000),
                    temperature: num('temperature', 0.6),
                    top_p: num('top-p', 0.8),
                    top_k: intVal('top-k', 0),
                    min_p: num('min-p', 0),
                    presence_penalty: num('presence-penalty', 0),
                    banned_tokens: val('banned-tokens')
                        .split(',').map(s => s.trim()).filter(Boolean),
                    merge_narrators: !!(mergeEl && mergeEl.checked)
                },
                prompts: {
                    system_prompt: val('system-prompt'),
                    user_prompt: val('user-prompt'),
                    review_system_prompt: val('review-system-prompt'),
                    review_user_prompt: val('review-user-prompt'),
                    persona_system_prompt: val('persona-system-prompt'),
                    persona_user_prompt: val('persona-user-prompt'),
                    persona_advanced_prompt: val('persona-advanced-prompt')
                }
            };
        }

        function vhExportPromptConfig() {
            const data = vhCollectPromptConfig();
            const novel = typeof vhActiveNovel === 'function' ? vhActiveNovel() : null;
            const payload = {
                format: 'voicehub-prompts',
                version: 1,
                exported_at: new Date().toISOString(),
                novel: novel
                    ? {id: novel.id, name: novel.name}
                    : {id: VH_ACTIVE || '', name: ''},
                generation: data.generation,
                prompts: data.prompts
            };
            const blob = new Blob([JSON.stringify(payload, null, 2)],
                {type: 'application/json'});
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            const name = ((novel && (novel.name || novel.id)) || 'prompts')
                .replace(/[\\/:*?"<>|]/g, '_');
            const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
            a.download = 'voicehub-prompts-' + name + '-' + stamp + '.json';
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 1000);
            showToast('已导出提示词和高级设置', 'success');
        }

        async function vhImportPromptFile(input) {
            const file = input && input.files && input.files[0];
            if (input) input.value = '';
            if (!file) return;
            let data;
            try {
                data = JSON.parse(await file.text());
            } catch (e) {
                showToast('导入失败：不是有效的 JSON 文件', 'error');
                return;
            }
            const g = data.generation || {};
            const p = data.prompts || {};
            if (!Object.keys(g).length && !Object.keys(p).length) {
                showToast('文件里没有可导入的提示词或高级设置', 'warning');
                return;
            }
            if (!await showConfirm(
                '导入会覆盖当前表单中的提示词和高级设置，点击右上角「保存」后才生效，继续？')) return;
            vhApplyPromptConfig(g, p);
            showToast('已导入，点击右上角「保存」生效', 'success', 6000);
        }

        async function vhApplyPromptCopy() {
            const sel = document.getElementById('prompt-copy-source');
            const id = sel.value;
            if (!id) {
                showToast('请先选择要复制的作品', 'warning');
                return;
            }
            const sourceName = sel.options[sel.selectedIndex]
                ? sel.options[sel.selectedIndex].textContent : id;
            try {
                const data = await API.get(
                    '/api/novels/' + encodeURIComponent(id) + '/advanced_config');
                vhApplyPromptConfig(data.generation || {}, data.prompts || {});
                bootstrap.Modal.getOrCreateInstance(
                    document.getElementById('promptCopyModal')).hide();
                showToast('已从《' + sourceName + '》复制，点击右上角「保存」生效',
                    'success', 6000);
            } catch (e) {
                showToast('复制失败：' + e.message, 'error');
            }
        }

        function vhPreparePromptDrawer() {
            const link = document.querySelector('a[href="#promptSettings"]');
            if (link) {
                link.removeAttribute('data-bs-toggle');
                link.removeAttribute('href');
                link.setAttribute('role', 'button');
                link.onclick = vhOpenPromptDrawer;
            }
        }

        const VH_STEP_DESC = {
            1: 'LLM / TTS / 提示词配置，供后续解析与合成使用。',
            2: '上传原文、按关键字拆分章节，选择要制作的章节。',
            3: '逐章送模型生成标注脚本，支持失败继续与断点续跑。',
            4: '生成并调整角色音色，保证跨章节一致。',
            5: '按所选章节渲染音频、试听与合并。',
            6: '合并全书、按章输出、片头片尾与下载。'
        };
        const VH_STEP_DESC_RADIO = Object.assign({}, VH_STEP_DESC, {
            3: '先拆场景卡，逐场生成台词；失败自动回退整章生成。',
            4: '为每个角色生成并试听音色，广播剧建议逐角色确认。',
            5: '按所选章节渲染角色对白，试听后可单独重渲染。',
            6: '广播剧：合并后加配乐，或导出每个角色一轨的 Audacity 工程做音效与混音。'
        });

        function vhUpdateStepHead() {
            const kicker = document.getElementById('vh-step-kicker');
            const title = document.getElementById('vh-step-title');
            const desc = document.getElementById('vh-step-desc');
            const active = typeof vhActiveNovel === 'function' ? vhActiveNovel() : null;
            const radio = !!(active && active.type === 'radio_drama');
            const labels = radio ? Object.assign({}, VH_STEP_LABELS, {4: '角色配音', 6: '多轨导出'}) : VH_STEP_LABELS;
            if (kicker) kicker.textContent = 'STEP ' + String(VH_STEP).padStart(2, '0');
            if (title) title.textContent = labels[VH_STEP] || '';
            if (desc) {
                desc.textContent = (radio ? VH_STEP_DESC_RADIO : VH_STEP_DESC)[VH_STEP] || '';
                desc.style.display = '';
            }
            const extra = document.getElementById('vh-step-extra');
            if (extra) {
                const genBtn = document.getElementById('btn-gen-personas');
                const regenPersonaBtn = document.getElementById('btn-regen-personas');
                const genOrigin = document.getElementById('vh-gen-persona-origin');
                const saveConfigBtn = document.getElementById('btn-save-config');
                const saveConfigOrigin = document.getElementById('vh-save-config-origin');
                if (genBtn && genOrigin && genBtn.parentElement === extra) {
                    genOrigin.appendChild(genBtn);
                }
                if (regenPersonaBtn && genOrigin && regenPersonaBtn.parentElement === extra) {
                    genOrigin.appendChild(regenPersonaBtn);
                }
                if (saveConfigBtn && saveConfigOrigin && saveConfigBtn.parentElement === extra) {
                    saveConfigOrigin.appendChild(saveConfigBtn);
                }
                extra.innerHTML = '';
                if (VH_STEP === 1 && saveConfigBtn) {
                    extra.appendChild(saveConfigBtn);
                } else if (VH_STEP === 2) {
                    extra.innerHTML = '<button type="button" class="btn btn-primary" data-parse-action onclick="vhParseChaptersClick()" title="按关键字拆分章节；已有章节会保留"><i class="fas fa-layer-group me-1"></i>解析章节</button>' +
                        '<button type="button" class="btn btn-primary" data-parse-action onclick="vhConfirmReparseChapters()" title="重新解析会清空章节选择和生成进度"><i class="fas fa-rotate me-1"></i>重新解析</button>' +
                        '<button type="button" class="btn btn-outline-secondary" onclick="vhOpenStoryArcs()" title="按故事单元配置提示词；旁白全书锁定"><i class="fas fa-book-open me-1"></i>故事单元</button>' +
                        '<button type="button" class="btn btn-outline-danger" onclick="vhResetNovel()" title="清除本作品生成的章节、脚本、音色和音频，保留源文件与配置"><i class="fas fa-broom me-1"></i>重置</button>';
                    vhSetParseButtons(vhParseBusy());
                } else if (VH_STEP === 3) {
                    extra.innerHTML =
                        '<span class="small text-muted">已有章节</span>' +
                        '<select class="form-select form-select-sm" id="vh-script-existing-mode"' +
                        ' style="width:150px;" onchange="vhScriptModeChanged()"' +
                        ' title="选择已有脚本章节的处理方式">' +
                        '<option value="resume">续跑未完成</option>' +
                        '<option value="regenerate">重新生成已有</option>' +
                        '</select>' +
                        '<button type="button" class="btn btn-primary" id="btn-gen-script"' +
                        ' data-run-task="script" data-stop-label="停止生成脚本"' +
                        ' onclick="vhGenerateScriptFromMode()"' +
                        ' title="按当前提示词生成标注脚本">' +
                        '<i class="fas fa-magic me-1"></i>生成标注脚本</button>';
                } else if (VH_STEP === 4 && genBtn) {
                    const balanceBtn = document.createElement('button');
                    balanceBtn.type = 'button';
                    balanceBtn.className = 'btn btn-outline-primary';
                    balanceBtn.innerHTML = '<i class="fas fa-sliders me-1"></i>音量平衡';
                    balanceBtn.title = '按 LUFS 自动平衡角色和分段音量，可手动微调';
                    balanceBtn.onclick = () => vhOpenBalanceModal();
                    extra.appendChild(balanceBtn);
                    const playAllBtn = document.createElement('button');
                    playAllBtn.type = 'button';
                    playAllBtn.className = 'btn btn-secondary';
                    playAllBtn.id = 'btn-play-voices';
                    playAllBtn.innerHTML = '<i class="fas fa-play me-1"></i>顺序播放';
                    playAllBtn.title = '按音色列表顺序播放所有试听';
                    playAllBtn.onclick = () => vhPlayAllVoices();
                    extra.appendChild(playAllBtn);
                    if (regenPersonaBtn) {
                        regenPersonaBtn.innerHTML = '<i class="fas fa-rotate me-1"></i>重新生成全部音色';
                        regenPersonaBtn.title = '重新生成全部角色音色，覆盖现有配置和预览';
                        extra.appendChild(regenPersonaBtn);
                    }
                    genBtn.innerHTML = '<i class="fas fa-user-robot me-1"></i>生成缺失音色';
                    genBtn.title = '只为还没有音色配置的角色生成';
                    extra.appendChild(genBtn);
                } else if (VH_STEP === 5) {
                    const allChunks = (typeof editorAllChunks !== 'undefined' && editorAllChunks.length)
                        ? editorAllChunks
                        : (typeof cachedChunks !== 'undefined' ? cachedChunks : []);
                    const scopedChunks = (typeof filterEditorChunks === 'function')
                        ? filterEditorChunks(allChunks)
                        : allChunks;
                    const pending = scopedChunks.length
                        ? scopedChunks.filter(c => (c.text || '').trim() && c.status !== 'done' && !c.locked).length
                        : 0;
                    extra.innerHTML = '<div class="vh-editor-actions">' +
                        '<label class="form-check form-check-inline mb-0 vh-qc-toggle" title="生成后立即检查时长、缺失音频等异常">' +
                        '<input class="form-check-input" type="checkbox" id="vh-qc-enabled" ' +
                        ((typeof vhQcEnabled === 'function' ? vhQcEnabled() :
                            (function(){try{return localStorage.getItem('voicehub_qc_enabled') !== '0';}catch(e){return true;}})()) ? 'checked' : '') +
                        ' onchange="vhQcSetEnabled(this.checked)">' +
                        '<span class="form-check-label small">生成并检查</span></label>' +
                        '<button class="btn btn-outline-secondary btn-sm" onclick="vhDictCheckAll()" title="全书检查字典命中，只标记不生成音频">字典检查</button>' +
                        '<button class="btn btn-outline-primary" onclick="vhSaveEditorChunks()" title="保存本章的新增、删除、文本、模型等修改"><i class="fas fa-save me-1"></i>保存</button>' +
                        '<button class="btn btn-outline-warning" onclick="vhResetCurrentChapter()" title="重置当前章节的全部分段音频"><i class="fas fa-rotate-left me-1"></i>重置本章</button>' +
                        '<button class="btn btn-primary" id="btn-play-seq" onclick="vhPlayWithAutoRender()" title="预览已生成音频"><i class="fas fa-play me-1"></i>顺序播放</button>' +
                        '<button class="btn btn-secondary" id="btn-regen-all" onclick="startRender(true)" data-run-task="audio" data-stop-label="停止渲染" title="从头重新渲染全部"><i class="fas fa-redo me-1"></i>全部重新生成</button>' +
                        '<button class="btn btn-primary" id="btn-batch-fast" onclick="startRender(false)" data-run-task="audio" data-stop-label="停止渲染" title="为所有未渲染分段生成音频"><i class="fas fa-bolt me-1"></i>渲染待处理项' + (pending ? ' (' + pending + ')' : '') + '</button>' +
                        '<button class="btn btn-primary" id="btn-cancel-render" onclick="cancelRender()" style="display:none;" title="停止当前渲染"><i class="fas fa-stop me-1"></i>取消</button>' +
                        '</div>';
                } else if (VH_STEP === 6) {
                    const merged = vhStepDone(6);
                    extra.innerHTML = '<button class="btn btn-primary" id="btn-step6-merge" onclick="vhOpenMergeSettings()" data-run-task="audio" data-stop-label="停止合并" title="' +
                        (merged ? '按当前设置重新合并，缺失音频会先补渲染' : '打开合并设置并生成成品') + '">' +
                        '<i class="fas fa-' + (merged ? 'rotate' : 'file-audio') + ' me-1"></i>' +
                        (merged ? '重新合并' : '合并') + '</button>';
                } else {
                    extra.innerHTML = '';
                }
            }
        }

        function vhMoveTopNav() {
            const rightNav = document.querySelector('.navbar-console .navbar-nav.ms-auto');
            const footer = document.querySelector('.vh-sidebar-footer');
            if (rightNav && footer && rightNav.parentElement !== footer) {
                footer.prepend(rightNav);
                rightNav.classList.add('align-items-stretch');
            }
        }
        function vhHideInlineLogs() {
            // 纯日志卡片：整卡隐藏
            ['script-logs', 'voices-logs', 'audio-logs'].forEach(id => {
                const el = document.getElementById(id);
                if (!el) return;
                const card = el.closest('.card');
                if (card) card.classList.add('vh-inline-log-hidden');
                else el.classList.add('vh-inline-log-hidden');
            });
            // 嵌在功能卡片里的日志：只隐藏日志窗口，保留页面内容
            ['lora-train-logs', 'preparer-logs', 'dsb-logs'].forEach(id => {
                const el = document.getElementById(id);
                if (el) el.classList.add('vh-inline-log-hidden');
            });
        }

        async function vhInit() {
            try {
                if (localStorage.getItem('voicehub_log_collapsed') === '1') vhSetLogCollapsed(true);
            } catch (e) {}
            try {
                if (localStorage.getItem('voicehub_sidebar_collapsed') === '1') {
                    document.body.classList.add('sidebar-collapsed');
                }
            } catch (e) {}
            vhHideInlineLogs();
            vhMoveTopNav();
            vhPrepareScriptSplit();
            vhPreparePromptDrawer();
            vhLogTaskOptions();
            await vhRefreshPipelineState(false);
            await vhLoadNovels();
            const params = new URLSearchParams(location.search);
            const wanted = params.get('novel');
            const step = parseInt(params.get('step') || '0', 10);
            const tool = params.get('tool');
            const validTools = ['designer','pronunciation','dataset-builder','training','preparer','setup'];
            // 同时带 tool 和 step 时以 step 为准，避免回到工作台后刷新又被工具页抢走。
            if (wanted && wanted === VH_ACTIVE && step >= 1 && step <= 6) {
                VH_STEP = step;
                vhShowStep(VH_STEP, true);
            } else if (tool && validTools.includes(tool) && wanted === VH_ACTIVE) {
                vhShowTool(tool);
            } else if (wanted && wanted === VH_ACTIVE) {
                VH_STEP = vhChooseStep(vhActiveNovel());
                vhShowStep(VH_STEP, false);
            } else {
                vhShowLibrary();
            }
            setInterval(() => { vhRenderLogRail(false); }, 2000);
            setInterval(() => { vhRefreshPipelineState(true); }, 5000);
        }
        // Init
        loadConfig();
        const vhGwUrlInput = document.getElementById('tts-gateway-url');
        if (vhGwUrlInput) {
            vhGwUrlInput.addEventListener('change', () => vhLoadTtsModels(true));
        }
        const vhTtsModelSel = document.getElementById('tts-gateway-model');
        if (vhTtsModelSel) {
            vhTtsModelSel.addEventListener('change', () => vhUpdateDesignModelVisibility());
        }
        loadUserSettings();
        loadVoices();
        loadSavedScripts();
        loadDesignedVoices();
        dsbLoadProjects();
        initOptionalFeatures();
        updateSystemStats();
        setInterval(updateSystemStats, 10000); // Update every 10s
        vhInit();

        // 恢复上次所在标签页（切换语言刷新后仍停留在当前页）
        try {
            const savedTab = localStorage.getItem('voicehub_tab') || 'script';
            if (savedTab !== 'script') activateTab(savedTab, false);
        } catch (e) {}
        // 初始化完成后重新摆放步骤行按钮，避免直达 STEP 05/06 时按钮仍在隐藏区
        setTimeout(() => {
            if (typeof vhUpdateStepHead === 'function') vhUpdateStepHead();
        }, 0);

        // ── Preparer ──────────────────────────────────────────────
        let prepBatchQueue = [];
        let prepPoller = null;

        window.togglePrepBatchMode = () => {
            const isBatch = document.getElementById('prep-batch-mode').checked;
            document.getElementById('prep-single-area').style.display = isBatch ? 'none' : 'block';
            document.getElementById('prep-batch-area').style.display  = isBatch ? 'block' : 'none';
        };

        window.onPrepBatchFilesChange = () => {
            const files = document.getElementById('prep-batch-files').files;
            const tbody = document.getElementById('prep-batch-queue-body');
            tbody.innerHTML = '';
            prepBatchQueue = [];

            if (!files.length) {
                document.getElementById('prep-batch-queue-container').style.display = 'none';
                return;
            }
            document.getElementById('prep-batch-queue-container').style.display = 'block';

            for (let i = 0; i < files.length; i++) {
                const file = files[i];
                const row = document.createElement('tr');
                row.innerHTML = `
                    <td class="text-truncate" style="max-width:350px;">${file.name}</td>
                    <td id="prep-batch-status-${i}"><span class="badge bg-secondary">Pending</span></td>
                `;
                tbody.appendChild(row);
                prepBatchQueue.push({ audio: file.name });
            }
        };

        window.startPreparer = async () => {
            const isBatch = document.getElementById('prep-batch-mode').checked;
            if (isBatch) { return _startBatchPreparer(); }

            const audioFile = document.getElementById('prep-audio-file').files[0];
            if (!audioFile) { showToast('Audio file required', 'error'); return; }

            const btn = document.getElementById('btn-prep-start');
            btn.disabled = true;
            document.getElementById('btn-prep-cancel').style.display = 'inline-block';
            document.getElementById('preparer-progress-section').style.display = 'block';
            document.getElementById('prep-status-msg').innerHTML = '<span class="text-info">Starting…</span>';

            const config = {
                audio_filename: audioFile.name,
                output_filename: document.getElementById('prep-output').value,
                lang:            document.getElementById('prep-lang').value,
                min_confidence:  parseFloat(document.getElementById('prep-confidence').value),
                min_snr:         parseInt(document.getElementById('prep-snr').value),
            };

            const fd = new FormData();
            fd.append('config_json', JSON.stringify(config));
            fd.append('audio_file', audioFile);

            try {
                const res = await fetch('/api/preparer/start', { method: 'POST', body: fd });
                if (!res.ok) throw new Error((await res.json()).detail || res.statusText);
                _pollPreparerLogs('preparer');
            } catch (e) {
                showToast('Failed to start: ' + e.message, 'error');
                btn.disabled = false;
                document.getElementById('btn-prep-cancel').style.display = 'none';
            }
        };

        window.cancelPreparer = async () => {
            const isBatch = document.getElementById('prep-batch-mode').checked;
            const url = isBatch ? '/api/preparer/batch/cancel' : '/api/preparer/cancel';
            try { await API.post(url, {}); } catch (e) { /* ignore */ }
        };

        async function _startBatchPreparer() {
            if (!prepBatchQueue.length) { showToast('No files selected', 'warning'); return; }

            const btn = document.getElementById('btn-prep-start');
            btn.disabled = true;
            document.getElementById('btn-prep-cancel').style.display = 'inline-block';
            document.getElementById('preparer-progress-section').style.display = 'block';
            document.getElementById('prep-status-msg').innerHTML = '<span class="text-info">Starting batch…</span>';

            const tasks = prepBatchQueue.map(t => ({
                audio_filename:  t.audio,
                output_filename: `voice_dataset_${t.audio.replace(/\.[^.]+$/, '')}.zip`,
            }));
            const body = {
                tasks,
                lang:           document.getElementById('prep-lang').value,
                min_confidence: parseFloat(document.getElementById('prep-confidence').value),
                min_snr:        parseInt(document.getElementById('prep-snr').value),
            };

            try {
                await API.post('/api/preparer/batch/start', body);
                _pollPreparerLogs('batch_preparer');
            } catch (e) {
                showToast('Failed to start batch: ' + e.message, 'error');
                btn.disabled = false;
                document.getElementById('btn-prep-cancel').style.display = 'none';
            }
        }

        function _pollPreparerLogs(taskName) {
            if (prepPoller) clearInterval(prepPoller);
            const logEl = document.getElementById('preparer-logs');
            let offset = 0;

            prepPoller = setInterval(async () => {
                try {
                    const state = await API.get(`/api/status/${taskName}`);
                    const newLines = state.logs.slice(offset);
                    offset = state.logs.length;
                    newLines.forEach(line => {
                        const div = document.createElement('div');
                        div.textContent = line;
                        logEl.appendChild(div);
                    });
                    logEl.scrollTop = logEl.scrollHeight;

                    // Update batch queue status badges
                    if (taskName === 'batch_preparer' && state.tasks) {
                        state.tasks.forEach((t, i) => {
                            const el = document.getElementById(`prep-batch-status-${i}`);
                            if (!el) return;
                            const colours = { pending: 'secondary', running: 'primary', done: 'success', failed: 'danger', cancelled: 'warning' };
                            el.innerHTML = `<span class="badge bg-${colours[t.status] || 'secondary'}">${t.status}</span>`;
                        });
                    }

                    if (!state.running) {
                        clearInterval(prepPoller);
                        prepPoller = null;
                        document.getElementById('btn-prep-start').disabled = false;
                        document.getElementById('btn-prep-cancel').style.display = 'none';
                        const msg = taskName === 'preparer' ? state.status : 'Batch finished';
                        document.getElementById('prep-status-msg').innerHTML = `<span class="text-muted">${msg}</span>`;
                    }
                } catch (e) { /* network hiccup — keep polling */ }
            }, 1000);
        }
