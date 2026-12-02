/* 广播剧场景卡视图 */
function parsedSetView(view) {
            parsedView = view === 'scene' ? 'scene' : 'table';
            document.getElementById('parsed-view-table')
                .classList.toggle('active', parsedView === 'table');
            document.getElementById('parsed-view-table')
                .classList.toggle('btn-secondary', parsedView === 'table');
            document.getElementById('parsed-view-table')
                .classList.toggle('btn-outline-secondary', parsedView !== 'table');
            document.getElementById('parsed-view-scene')
                .classList.toggle('active', parsedView === 'scene');
            document.getElementById('parsed-view-scene')
                .classList.toggle('btn-secondary', parsedView === 'scene');
            document.getElementById('parsed-view-scene')
                .classList.toggle('btn-outline-secondary', parsedView !== 'scene');
            parsedRender();
        }

        async function parsedLoadScenes() {
            try {
                const data = await API.get('/api/script_scenes');
                parsedScenes = (data && Array.isArray(data.scenes)) ? data.scenes : [];
            } catch (e) {
                parsedScenes = [];
            }
        }

        function parsedScenesForChapter(key) {
            if (!key || key === '__none__') return [];
            return parsedScenes.filter(sc => String(sc.chapter) === String(key));
        }

        function parsedRenderScene(group) {
            const wrap = document.getElementById('parsed-scene-view');
            if (!wrap) return;
            if (!group) {
                wrap.innerHTML = '<div class="text-muted small py-3">没有匹配的章节</div>';
                return;
            }
            const scenes = parsedScenesForChapter(group.key);
            const chapterRows = parsedRows.filter(({entry}) =>
                String(entry.chapter) === String(group.key));
            if (!scenes.length) {
                wrap.innerHTML = '<div class="text-muted small py-3">' +
                    '本章暂无场景卡。用「场景卡」模式重新生成后，这里会按场展示；' +
                    '旧脚本仍可在「台词视图」查看。</div>';
                return;
            }
            const byScene = new Map();
            chapterRows.forEach(item => {
                const sid = item.entry.scene_id || '__none';
                if (!byScene.has(sid)) byScene.set(sid, []);
                byScene.get(sid).push(item);
            });
            const renderLines = (items) => {
                if (!items.length) {
                    return '<tr><td colspan="5" class="text-muted small py-2">本场没有匹配的台词</td></tr>';
                }
                return items.map(({entry, idx}, i) => {
                    const speaker = entry.speaker || entry.type || '未知';
                    return '<tr>' +
                        '<td class="text-muted small">' + (i + 1) + '</td>' +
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
            };
            let html = '';
            scenes.forEach(sc => {
                const type = sc.type === '桥' ? 'bridge' : 'drama';
                const meta = [];
                if (sc.location) meta.push('<span>地点：' + escapeHtml(sc.location) + '</span>');
                if (sc.time) meta.push('<span>时间：' + escapeHtml(sc.time) + '</span>');
                if (sc.function) meta.push('<span>功能：' + escapeHtml(sc.function) + '</span>');
                if (sc.hook) meta.push('<span>钩子：' + escapeHtml(sc.hook) + '</span>');
                if (sc.bridge_mode) meta.push('<span>桥处理：' + escapeHtml(sc.bridge_mode) + '</span>');
                if (sc.target_seconds) {
                    const mins = Math.max(1, Math.round(sc.target_seconds / 60));
                    meta.push('<span>约 ' + mins + ' 分钟</span>');
                }
                const sfx = Array.isArray(sc.sfx) ? sc.sfx : [];
                html += '<div class="parsed-scene-card">' +
                    '<div class="parsed-scene-head">' +
                        '<span class="parsed-scene-chip ' + type + '">' + escapeHtml(sc.type || '戏') + '</span>' +
                        '<h6>' + escapeHtml(sc.no || '') + ' ' + escapeHtml(sc.title || '') + '</h6>' +
                        '<span class="ms-auto small text-muted">' +
                            escapeHtml(String((byScene.get(sc.id) || []).length)) + ' 条</span>' +
                    '</div>' +
                    (meta.length ? '<div class="parsed-scene-meta">' + meta.join('') + '</div>' : '') +
                    (sfx.length ? '<div class="parsed-scene-meta">' + sfx.map(item =>
                        '<span class="parsed-scene-chip">SFX · ' +
                        escapeHtml(item.desc || item.kind || '') +
                        (item.duration_ms ? ' · ' + Math.round(item.duration_ms / 100) / 10 + 's' : '') +
                        '</span>').join('') + '</div>' : '') +
                    '<div class="table-responsive parsed-scene-lines">' +
                        '<table class="table table-sm table-hover align-middle mb-0">' +
                            '<thead class="table-light"><tr>' +
                                '<th style="width:40px;">#</th>' +
                                '<th style="width:110px;">说话人</th>' +
                                '<th>文本</th>' +
                                '<th style="width:24%;">表演指令</th>' +
                                '<th style="width:92px;">操作</th>' +
                            '</tr></thead>' +
                            '<tbody>' + renderLines(byScene.get(sc.id) || []) + '</tbody>' +
                        '</table>' +
                    '</div>' +
                '</div>';
            });
            const leftovers = byScene.get('__none') || [];
            if (leftovers.length) {
                html += '<div class="parsed-scene-card">' +
                    '<div class="parsed-scene-head">' +
                        '<span class="parsed-scene-chip">未归场</span>' +
                        '<h6>没有 scene_id 的条目</h6>' +
                        '<span class="ms-auto small text-muted">' + leftovers.length + ' 条</span>' +
                    '</div>' +
                    '<div class="table-responsive parsed-scene-lines">' +
                        '<table class="table table-sm table-hover align-middle mb-0">' +
                            '<thead class="table-light"><tr>' +
                                '<th style="width:40px;">#</th>' +
                                '<th style="width:110px;">说话人</th>' +
                                '<th>文本</th>' +
                                '<th style="width:24%;">表演指令</th>' +
                                '<th style="width:92px;">操作</th>' +
                            '</tr></thead>' +
                            '<tbody>' + renderLines(leftovers) + '</tbody>' +
                        '</table>' +
                    '</div>' +
                '</div>';
            }
            wrap.innerHTML = html;
        }
