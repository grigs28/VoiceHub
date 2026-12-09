"""发音词典 API：系统库、作品库、试算和命中扫描。

词典数据：
- 系统库：<data_dir>/pronunciation_system.json（全局，首次运行从内置种子复制）
- 作品库：<novel_dir>/pronunciation.json（当前作品）

网关协议见 /opt/vLLM/ImageHub/docs/TTS多模型API调用说明.md。
"""

import re
import uuid
from typing import List, Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

import pronunciation as pron


class EntryIn(BaseModel):
    id: str = ""
    text: str = ""
    pinyin: str = ""
    homophone: str = ""
    priority: int = 0
    enabled: bool = True
    apply: bool = True
    substitute: bool = True
    note: str = ""
    source: str = ""


class EntryDelete(BaseModel):
    ids: List[str] = []


class EntryImport(BaseModel):
    entries: List[EntryIn] = []
    replace: bool = False


class PreviewRequest(BaseModel):
    text: str = ""
    model: str = ""


class ScanRequest(BaseModel):
    model: str = ""
    limit: int = 200


def _clean_entry(payload: EntryIn, scope: str, existing: Optional[dict] = None) -> dict:
    text = (payload.text or "").strip()
    if not text:
        raise HTTPException(400, "词条不能为空")
    if len(text) > 32:
        raise HTTPException(400, "词条最多 32 个字符")
    pinyin = re.sub(r"\s+", " ", (payload.pinyin or "").strip().lower())
    tokens = pron._tokens(pinyin)
    if pinyin and not tokens:
        raise HTTPException(400, "拼音格式不正确，示例：jian4 sheng1")
    if payload.apply and pinyin and len(tokens) != len(pron.pinyin_positions(text)):
        raise HTTPException(400, "拼音音节数必须与词条字数一致（标点不计）")
    homophone = (payload.homophone or "").strip()
    if homophone and len(homophone) != len(text):
        raise HTTPException(400, "同音字长度必须与词条字数一致")
    entry = dict(existing or {})
    entry.update({
        "id": payload.id or entry.get("id") or f"{scope}_{uuid.uuid4().hex[:12]}",
        "text": text,
        "pinyin": pinyin,
        "homophone": homophone,
        "priority": max(0, min(1000, int(payload.priority or 0))),
        "enabled": bool(payload.enabled),
        "apply": bool(payload.apply),
        "substitute": bool(payload.substitute),
        "note": (payload.note or "").strip()[:500],
        "source": payload.source or entry.get("source") or scope,
    })
    entry.setdefault("updated_at", pron._now())
    entry["updated_at"] = pron._now()
    return entry


def _filter(entries, q="", apply_only=False):
    q = (q or "").strip().lower()
    out = []
    for entry in entries:
        if apply_only and not entry.get("apply", True):
            continue
        if q:
            hay = " ".join(str(entry.get(k) or "") for k in
                           ("text", "pinyin", "homophone", "note", "source")).lower()
            if q not in hay:
                continue
        out.append(entry)
    return out


def _upsert(entries, entry):
    for index, current in enumerate(entries):
        same_id = entry.get("id") and current.get("id") == entry.get("id")
        same_text = current.get("text") == entry.get("text")
        if same_id or same_text:
            entries[index] = entry
            return "updated"
    entries.append(entry)
    return "created"


def create_pronunciation_router(manager) -> APIRouter:
    router = APIRouter()

    def data_dir():
        return manager.data_dir

    def novel_dir():
        return manager.novel_dir()

    @router.get("/api/pronunciation/capabilities")
    def capabilities():
        return {"modes": pron.PRON_MODES}

    @router.get("/api/pronunciation/stats")
    def stats():
        system = pron.load_system(data_dir())
        project = pron.load_project(novel_dir())
        return {
            "system": len(system),
            "system_apply": sum(1 for e in system if e.get("apply", True)),
            "project": len(project),
            "project_apply": sum(1 for e in project if e.get("apply", True)),
            "novel_dir": novel_dir(),
        }

    @router.get("/api/pronunciation/lookup")
    def lookup(text: str = ""):
        return {"items": pron.lookup_pinyin(text)}

    @router.get("/api/pronunciation/system")
    def list_system(q: str = "", apply_only: bool = False,
                    limit: int = 50, offset: int = 0):
        entries = _filter(pron.load_system(data_dir()), q, apply_only)
        limit = max(1, min(500, int(limit or 50)))
        offset = max(0, int(offset or 0))
        return {"entries": entries[offset:offset + limit], "total": len(entries),
                "apply_total": sum(1 for e in entries if e.get("apply", True))}

    @router.get("/api/pronunciation/system/export")
    def export_system():
        return {"version": 1, "entries": pron.load_system(data_dir())}

    @router.post("/api/pronunciation/system/save")
    def save_system_entry(payload: EntryIn):
        entries = pron.load_system(data_dir())
        existing = next((e for e in entries if
                         (payload.id and e.get("id") == payload.id)
                         or (payload.text and e.get("text") == payload.text.strip())), None)
        entry = _clean_entry(payload, "system", existing)
        action = _upsert(entries, entry)
        pron.save_system(data_dir(), entries)
        manager.clear_dict_marks()
        return {"ok": True, "action": action, "entry": entry}

    @router.post("/api/pronunciation/system/delete")
    def delete_system_entries(payload: EntryDelete):
        ids = set(payload.ids or [])
        entries = [e for e in pron.load_system(data_dir())
                   if e.get("id") not in ids and e.get("text") not in ids]
        pron.save_system(data_dir(), entries)
        manager.clear_dict_marks()
        return {"ok": True, "remaining": len(entries)}

    @router.post("/api/pronunciation/system/import")
    def import_system(payload: EntryImport):
        entries = [] if payload.replace else pron.load_system(data_dir())
        created = updated = skipped = 0
        for item in payload.entries:
            try:
                entry = _clean_entry(item, "system")
            except HTTPException:
                skipped += 1
                continue
            if _upsert(entries, entry) == "created":
                created += 1
            else:
                updated += 1
        pron.save_system(data_dir(), entries)
        manager.clear_dict_marks()
        return {"ok": True, "created": created, "updated": updated,
                "skipped": skipped, "total": len(entries)}

    @router.get("/api/pronunciation/project")
    def list_project(q: str = "", apply_only: bool = False,
                     limit: int = 50, offset: int = 0):
        entries = _filter(pron.load_project(novel_dir()), q, apply_only)
        limit = max(1, min(500, int(limit or 50)))
        offset = max(0, int(offset or 0))
        return {"entries": entries[offset:offset + limit], "total": len(entries),
                "apply_total": sum(1 for e in entries if e.get("apply", True))}

    @router.get("/api/pronunciation/project/export")
    def export_project():
        return {"version": 1, "entries": pron.load_project(novel_dir())}

    @router.get("/api/pronunciation/project/recommended")
    def recommended():
        return {"entries": pron.recommended_project_entries()}

    @router.post("/api/pronunciation/project/save")
    def save_project_entry(payload: EntryIn):
        entries = pron.load_project(novel_dir())
        existing = next((e for e in entries if
                         (payload.id and e.get("id") == payload.id)
                         or (payload.text and e.get("text") == payload.text.strip())), None)
        entry = _clean_entry(payload, "project", existing)
        action = _upsert(entries, entry)
        pron.save_project(novel_dir(), entries)
        manager.clear_dict_marks()
        return {"ok": True, "action": action, "entry": entry}

    @router.post("/api/pronunciation/project/delete")
    def delete_project_entries(payload: EntryDelete):
        ids = set(payload.ids or [])
        entries = [e for e in pron.load_project(novel_dir())
                   if e.get("id") not in ids and e.get("text") not in ids]
        pron.save_project(novel_dir(), entries)
        manager.clear_dict_marks()
        return {"ok": True, "remaining": len(entries)}

    @router.post("/api/pronunciation/project/import")
    def import_project(payload: EntryImport):
        entries = [] if payload.replace else pron.load_project(novel_dir())
        created = updated = skipped = 0
        for item in payload.entries:
            try:
                entry = _clean_entry(item, "project")
            except HTTPException:
                skipped += 1
                continue
            if _upsert(entries, entry) == "created":
                created += 1
            else:
                updated += 1
        pron.save_project(novel_dir(), entries)
        manager.clear_dict_marks()
        return {"ok": True, "created": created, "updated": updated,
                "skipped": skipped, "total": len(entries)}

    @router.post("/api/pronunciation/project/import_recommended")
    def import_recommended():
        entries = pron.load_project(novel_dir())
        created = updated = 0
        for item in pron.recommended_project_entries():
            entry = _clean_entry(EntryIn(**item), "project")
            if _upsert(entries, entry) == "created":
                created += 1
            else:
                updated += 1
        pron.save_project(novel_dir(), entries)
        manager.clear_dict_marks()
        return {"ok": True, "created": created, "updated": updated,
                "total": len(entries)}

    @router.post("/api/pronunciation/preview")
    def preview(payload: PreviewRequest):
        text = (payload.text or "").strip()
        if not text:
            raise HTTPException(400, "请输入要试算的文本")
        if len(text) > 5000:
            raise HTTPException(400, "试算文本最多 5000 字")
        model = (payload.model or "").strip()
        result = pron.preview(data_dir(), novel_dir(), text, model)
        return {"ok": True, **result}

    @router.post("/api/pronunciation/scan")
    def scan(payload: ScanRequest):
        model = (payload.model or "").strip()
        chunks = manager.load_chunks() or []
        result = pron.scan_chunks(data_dir(), novel_dir(), chunks, model,
                                  limit=max(1, min(1000, int(payload.limit or 200))))
        return {"ok": True, **result}

    return router
