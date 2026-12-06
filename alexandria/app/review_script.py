import os
import sys
import json
import re
import argparse
from openai import OpenAI

META_KEYS = ("chapter", "chapter_title", "scene_id", "mode", "rate", "pause_after")


def _copy_meta(dst, src):
    for key in META_KEYS:
        if src.get(key) is not None:
            dst[key] = src.get(key)
from review_prompts import REVIEW_SYSTEM_PROMPT, REVIEW_USER_PROMPT
from generate_script import clean_json_string, repair_json_array, salvage_json_entries
from story_arcs import (
    load_doc as load_story_arcs,
    compose_review_system as compose_arc_review,
    enforce_narrator,
    normalize_speakers,
)


def _is_section_break(text):
    """Check if text looks like a chapter heading or section title."""
    stripped = text.strip()
    # "CHAPTER ONE", "CHAPTER II", "Chapter Three", etc.
    if re.match(r'(?i)^chapter\b', stripped):
        return True
    # All-caps short text = likely a title ("A SCANDAL IN BOHEMIA", "THE RED-HEADED LEAGUE")
    if stripped == stripped.upper() and len(stripped) < 80 and stripped.isascii():
        return True
    return False


def merge_consecutive_narrators(entries, max_merged_length=800):
    """Merge consecutive NARRATOR entries that share the same instruct value.

    Skips merging across section/chapter breaks. Caps merged text at
    max_merged_length characters to avoid creating overly long TTS entries.
    """
    if not entries:
        return entries, 0

    merged = []
    merges = 0
    i = 0
    while i < len(entries):
        entry = entries[i]

        if entry.get("speaker") != "NARRATOR" or _is_section_break(entry.get("text", "")):
            merged.append(entry)
            i += 1
            continue

        # Start a narrator run — accumulate consecutive NARRATORs with same instruct
        combined_text = entry["text"]
        instruct = entry.get("instruct", "")
        run_count = 1
        j = i + 1

        while j < len(entries):
            next_entry = entries[j]
            if next_entry.get("speaker") != "NARRATOR":
                break
            if next_entry.get("instruct", "") != instruct:
                break
            # 不跨场景合并，否则场景视图的 scene_id 会被抹掉
            if next_entry.get("scene_id") != entry.get("scene_id"):
                break
            if _is_section_break(next_entry.get("text", "")):
                break
            candidate = combined_text + " " + next_entry["text"]
            if len(candidate) > max_merged_length:
                break
            combined_text = candidate
            run_count += 1
            j += 1

        merged_entry = {
            "speaker": "NARRATOR",
            "text": combined_text,
            "instruct": instruct
        }
        _copy_meta(merged_entry, entry)
        merged.append(merged_entry)
        if run_count > 1:
            merges += run_count - 1
        i = j

    return merged, merges


def apply_chapter_meta(corrected, originals):
    """把原条目的 chapter / scene_id 等元数据带回复查后的条目。"""
    if not corrected or not originals:
        return corrected
    if len(corrected) == len(originals):
        for entry, original in zip(corrected, originals):
            _copy_meta(entry, original)
        return corrected

    by_text = {(o.get("text") or "").strip(): o for o in originals}
    last = originals[0]
    for entry in corrected:
        found = by_text.get((entry.get("text") or "").strip())
        if found:
            last = found
        _copy_meta(entry, last)
    return corrected


def review_batch(client, model_name, batch_entries, batch_num, total_batches,
                 previous_tail=None, source_context=None, max_retries=2,
                 system_prompt=None, user_prompt_template=None,
                 max_tokens=8000, temperature=0.4, top_p=0.8, top_k=20,
                 min_p=0, presence_penalty=0.0, banned_tokens=None):
    """Send a batch of script entries through the LLM for review and correction."""
    sys_prompt = system_prompt or REVIEW_SYSTEM_PROMPT
    usr_template = user_prompt_template or REVIEW_USER_PROMPT

    # Build context
    context_parts = []
    context_parts.append(f"Batch {batch_num} of {total_batches}.")

    if previous_tail:
        context_parts.append("\nPrevious batch ended with:")
        for entry in previous_tail:
            context_parts.append(json.dumps(entry, ensure_ascii=False))

    # Optional extra context (e.g. source snippet or surrounding entries)
    if source_context:
        context_parts.append(f"\nADDITIONAL REVIEW CONTEXT:\n{source_context}")

    context = "\n".join(context_parts)
    batch_json = json.dumps(batch_entries, indent=2, ensure_ascii=False)
    user_prompt = usr_template.format(context=context, batch=batch_json)
    if "不要翻译成英文或拼音" not in sys_prompt:
        sys_prompt += ("\n\n【语言要求（必须遵守）】角色名保持原文中文，不要翻译成英文或拼音"
                       "（“乔桑”不要写成 QIAO SANG）；只有 NARRATOR 标签保留英文。")

    for attempt in range(max_retries + 1):
        try:
            response = client.chat.completions.create(
                model=model_name,
                messages=[
                    {"role": "system", "content": sys_prompt},
                    {"role": "user", "content": user_prompt}
                ],
                temperature=temperature,
                top_p=top_p,
                presence_penalty=presence_penalty,
                max_tokens=max_tokens,
                extra_body={
                    k: v for k, v in {
                        "top_k": top_k,
                        "min_p": min_p,
                        "banned_tokens": banned_tokens if banned_tokens else None,
                    }.items() if v is not None
                }
            )

            choice = response.choices[0]
            text = choice.message.content.strip()
            finish_reason = choice.finish_reason
            usage = getattr(response, 'usage', None)

            # Log raw response
            log_dir = os.path.join(os.path.dirname(__file__), "..", "logs")
            os.makedirs(log_dir, exist_ok=True)
            log_path = os.path.join(log_dir, "review_responses.log")
            with open(log_path, "a", encoding="utf-8") as lf:
                lf.write(f"\n{'='*80}\n")
                lf.write(f"BATCH {batch_num}/{total_batches} | attempt {attempt + 1} | finish_reason={finish_reason}\n")
                if usage:
                    lf.write(f"tokens: prompt={getattr(usage, 'prompt_tokens', '?')} completion={getattr(usage, 'completion_tokens', '?')}\n")
                lf.write(f"{'─'*80}\n")
                lf.write(text)
                lf.write(f"\n{'='*80}\n")

            print(f"  finish_reason={finish_reason}", end="")
            if usage:
                print(f" | tokens: prompt={getattr(usage, 'prompt_tokens', '?')} completion={getattr(usage, 'completion_tokens', '?')}", end="")
            print()

            if finish_reason == "length":
                print(f"  WARNING: Response was truncated (hit max_tokens={max_tokens}). Consider increasing max_tokens or reducing batch size.")

        except Exception as e:
            print(f"Error calling LLM API (attempt {attempt + 1}): {e}")
            if attempt < max_retries:
                continue
            return None

        # Clean and parse JSON response
        json_text = clean_json_string(text)

        if not json_text:
            print(f"Warning: Could not find JSON array in batch {batch_num} response (attempt {attempt + 1})")
            if attempt < max_retries:
                print("Retrying...")
                continue
            print(f"Response preview: {text[:300]}...")
            return None

        entries = repair_json_array(json_text)

        if entries and len(entries) > 0:
            if attempt > 0:
                print(f"  Succeeded on retry {attempt + 1}")
            return entries

        print(f"Warning: Could not parse batch {batch_num} response as JSON (attempt {attempt + 1})")

        if attempt < max_retries:
            print("Retrying...")

        # Last resort
        salvaged = salvage_json_entries(json_text)
        if salvaged:
            print(f"Regex-salvaged {len(salvaged)} entries from malformed response")
            return salvaged

    return None


def _build_review_batches(entries, batch_size):
    """按 scene_id 分批，禁止一个批次跨场景，避免复查把整场并进相邻场。"""
    batches = []
    current = []
    for entry in entries:
        if current:
            same_scene = entry.get("scene_id") == current[-1].get("scene_id")
            if len(current) >= batch_size or not same_scene:
                batches.append(current)
                current = []
        current.append(entry)
    if current:
        batches.append(current)
    return batches


def normalize_text(text):
    """Normalize text for comparison: lowercase, collapse whitespace, strip punctuation."""
    text = text.lower()
    text = re.sub(r'[^\w\s]', '', text)
    text = re.sub(r'\s+', ' ', text).strip()
    return text


def _char_count(text):
    """按中文字符数统计，避免把“条目数”误当成“词数”。"""
    return len(re.sub(r"\s+", "", normalize_text(text or "")))


def check_text_loss(original_entries, corrected_entries, threshold=0.95, upper_bound=None):
    """Check if corrected entries lost or gained significant text.

    中文剧本不能按空格分词：模型合并条目时，字符数不变但条目数会下降。
    这里按字符数比较，避免把合法合并误判为丢文本。

    Returns (passed, original_chars, corrected_chars, ratio).
    """
    orig_chars = sum(_char_count(e.get("text", "")) for e in original_entries)
    corr_chars = sum(_char_count(e.get("text", "")) for e in corrected_entries)

    if not orig_chars:
        return True, 0, 0, 1.0

    ratio = corr_chars / orig_chars
    if upper_bound is None:
        upper_bound = 1.0 + (1.0 - threshold)
    passed = threshold <= ratio <= upper_bound
    return passed, orig_chars, corr_chars, ratio


def diff_entries(original, corrected):
    """Compare original and corrected entries, return a summary dict."""
    stats = {
        "text_changed": 0,
        "speaker_changed": 0,
        "instruct_changed": 0,
        "entries_original": len(original),
        "entries_corrected": len(corrected),
    }

    # Compare entry-by-entry up to the shorter length
    compare_len = min(len(original), len(corrected))
    for i in range(compare_len):
        orig = original[i]
        corr = corrected[i]
        if orig.get("text") != corr.get("text"):
            stats["text_changed"] += 1
        if orig.get("speaker") != corr.get("speaker"):
            stats["speaker_changed"] += 1
        if orig.get("instruct") != corr.get("instruct"):
            stats["instruct_changed"] += 1

    return stats


def main():
    parser = argparse.ArgumentParser(description="Review and fix annotated audiobook script")
    parser.add_argument("--source", help="Path to original source text for comparison (mode 2, not yet implemented)")
    parser.add_argument("--context-window", type=int, default=0,
                        help="If > 0, review each entry with +/- N neighboring entries for better segmentation and speaker fixes")
    parser.add_argument("--story-arcs-file", help="story_arcs.json path for per-story review prompts.")
    parser.add_argument("--chapters", default="",
                        help="Comma-separated chapter indices to review; other chapters are kept unchanged.")
    args = parser.parse_args()

    # Locate annotated_script.json
    script_path = os.path.join(os.path.dirname(__file__), "..", "annotated_script.json")
    if not os.path.exists(script_path):
        print("Error: annotated_script.json not found. Generate a script first.")
        sys.exit(1)

    with open(script_path, "r", encoding="utf-8") as f:
        entries = json.load(f)

    print(f"Loaded {len(entries)} script entries for review")

    chapter_filter = None
    review_entries = entries
    if args.chapters.strip():
        try:
            chapter_filter = {int(x) for x in args.chapters.split(",") if x.strip()}
        except ValueError:
            chapter_filter = None
        if chapter_filter:
            review_entries = [
                e for e in entries
                if isinstance(e.get("chapter"), int) and e.get("chapter") in chapter_filter
            ]
            print(f"Chapter filter: {sorted(chapter_filter)} -> "
                  f"{len(review_entries)}/{len(entries)} entries")

    # Load source text if provided (mode 2 prep)
    source_text = None
    if args.source:
        if os.path.exists(args.source):
            with open(args.source, "r", encoding="utf-8") as f:
                source_text = f.read()
            print(f"Loaded source text: {len(source_text)} chars")
        else:
            print(f"Warning: Source file not found: {args.source}")

    # Load config
    config_path = (os.environ.get("ALEXANDRIA_CONFIG_PATH")
                   or os.path.join(os.path.dirname(__file__), "config.json"))
    config = {}
    if os.path.exists(config_path):
        try:
            with open(config_path, "r", encoding="utf-8") as f:
                config = json.load(f)
        except Exception as e:
            print(f"Warning: Failed to load config.json: {e}")
    else:
        print("Warning: config.json not found. Using defaults.")

    llm_config = config.get("llm", {})
    base_url = llm_config.get("base_url", "http://localhost:11434/v1")
    api_key = llm_config.get("api_key", "local")
    model_name = llm_config.get("model_name", "local-model")

    # Load custom review prompts or use defaults from review_prompts.txt
    prompts_config = config.get("prompts", {})
    review_sys = prompts_config.get("review_system_prompt") or REVIEW_SYSTEM_PROMPT
    review_usr = prompts_config.get("review_user_prompt") or REVIEW_USER_PROMPT
    arcs_doc = load_story_arcs(getattr(args, "story_arcs_file", None))

    def review_system_for(batch):
        if not getattr(args, "story_arcs_file", None):
            return review_sys
        chapters = []
        seen = set()
        for entry in batch or []:
            chapter = entry.get("chapter")
            if chapter is None:
                continue
            try:
                chapter = int(chapter)
            except (TypeError, ValueError):
                continue
            if chapter not in seen:
                seen.add(chapter)
                chapters.append(chapter)
        return compose_arc_review(review_sys, arcs_doc, chapters)

    generation_config = config.get("generation", {})
    batch_size = generation_config.get("review_batch_size", 25)
    max_tokens = generation_config.get("max_tokens", 8000)
    temperature = generation_config.get("temperature", 0.4)
    top_p = generation_config.get("top_p", 0.8)
    top_k = generation_config.get("top_k", 20)
    min_p = generation_config.get("min_p", 0)
    presence_penalty = generation_config.get("presence_penalty", 0.0)
    banned_tokens = generation_config.get("banned_tokens", [])

    print(f"Connecting to: {base_url}")
    print(f"Using model: {model_name}")
    print(f"Batch size: {batch_size} entries, Max tokens: {max_tokens}")
    if banned_tokens:
        print(f"Banned tokens: {banned_tokens}")

    client = OpenAI(base_url=base_url, api_key=api_key)

    all_corrected = []
    total_stats = {
        "text_changed": 0,
        "speaker_changed": 0,
        "instruct_changed": 0,
        "entries_added": 0,
        "entries_removed": 0,
        "batches_failed": 0,
    }

    if args.context_window and args.context_window > 0:
        window = max(1, args.context_window)
        total_batches = max(1, (len(review_entries) + batch_size - 1) // batch_size)
        print(f"Contextual review mode enabled: batching ~{batch_size} entries per LLM call with +/-{window} neighbors")

        previous_tail = None
        for batch_index, start in enumerate(range(0, len(review_entries), batch_size), 1):
            end = min(len(review_entries), start + batch_size)
            batch = review_entries[start:end]
            before = review_entries[max(0, start - window):start]
            after = review_entries[end:min(len(review_entries), end + window)]

            print(f"\nReviewing batch {batch_index}/{total_batches} ({len(batch)} entries)...")

            contextual_lines = [
                "Contextual batch review mode.",
                "The 'SCRIPT ENTRIES TO REVIEW' below is your TARGET BATCH.",
                "Use the following PREVIOUS and NEXT entries for context, but DO NOT include them in your output. Only return the corrected TARGET BATCH.",
            ]
            if before:
                contextual_lines.append("\n--- PREVIOUS ENTRIES (Context Only) ---")
                contextual_lines.extend(json.dumps(e, ensure_ascii=False) for e in before)
            if after:
                contextual_lines.append("\n--- NEXT ENTRIES (Context Only) ---")
                contextual_lines.extend(json.dumps(e, ensure_ascii=False) for e in after)

            corrected = review_batch(
                client, model_name, batch, batch_index, total_batches,
                previous_tail=None,  # contextual mode uses explicit before/after window instead
                source_context="\n".join(contextual_lines),
                system_prompt=review_system_for(batch),
                user_prompt_template=review_usr,
                max_tokens=max_tokens,
                temperature=temperature,
                top_p=top_p,
                top_k=top_k,
                min_p=min_p,
                presence_penalty=presence_penalty,
                banned_tokens=banned_tokens
            )

            if corrected is None:
                print(f"  FAILED — keeping original entries for batch {batch_index}")
                all_corrected.extend(batch)
                total_stats["batches_failed"] += 1
                previous_tail = batch[-2:] if len(batch) >= 2 else batch
                continue

            passed, orig_text, corr_text, ratio = check_text_loss(batch, corrected, threshold=0.95, upper_bound=1.15)
            if not passed:
                print(f"  WARNING: Text length mismatch (loss or gain)! Word ratio: {ratio:.2f} (acceptable range: 0.95-1.15)")
                print(f"  Original chars: {orig_text}, Corrected chars: {corr_text}")
                print(f"  Keeping original entries for batch {batch_index} to prevent data corruption.")
                all_corrected.extend(batch)
                total_stats["batches_failed"] += 1
                previous_tail = batch[-2:] if len(batch) >= 2 else batch
                continue

            stats = diff_entries(batch, corrected)
            entry_diff = len(corrected) - len(batch)

            if entry_diff > 0:
                total_stats["entries_added"] += entry_diff
            elif entry_diff < 0:
                total_stats["entries_removed"] += abs(entry_diff)

            total_stats["text_changed"] += stats["text_changed"]
            total_stats["speaker_changed"] += stats["speaker_changed"]
            total_stats["instruct_changed"] += stats["instruct_changed"]

            changes = stats["text_changed"] + stats["speaker_changed"] + stats["instruct_changed"]
            if changes > 0 or entry_diff != 0:
                print(f"  Changes: {stats['text_changed']} text, {stats['speaker_changed']} speaker, {stats['instruct_changed']} instruct", end="")
                if entry_diff > 0:
                    print(f", +{entry_diff} entries (split)")
                elif entry_diff < 0:
                    print(f", {entry_diff} entries (merge)")
                else:
                    print()
            else:
                print("  No changes")

            corrected = apply_chapter_meta(corrected, batch)
            if getattr(args, "story_arcs_file", None):
                corrected = enforce_narrator(corrected, arcs_doc)
                corrected = normalize_speakers(corrected, arcs_doc)
            all_corrected.extend(corrected)
            previous_tail = corrected[-2:] if len(corrected) >= 2 else corrected
    else:
        # Split entries into batches，按场景分批，避免跨场合并
        batches = _build_review_batches(review_entries, batch_size)

        total_batches = len(batches)
        print(f"Split into {total_batches} batches of ~{batch_size} entries")

        previous_tail = None

        for i, batch in enumerate(batches, 1):
            print(f"\nReviewing batch {i}/{total_batches} ({len(batch)} entries)...")

            corrected = review_batch(
                client, model_name, batch, i, total_batches,
                previous_tail=previous_tail,
                source_context=None,  # Mode 2: would pass source text chunk here
                system_prompt=review_system_for(batch),
                user_prompt_template=review_usr,
                max_tokens=max_tokens,
                temperature=temperature,
                top_p=top_p,
                top_k=top_k,
                min_p=min_p,
                presence_penalty=presence_penalty,
                banned_tokens=banned_tokens
            )

            if corrected is None:
                print(f"  FAILED — keeping original entries for batch {i}")
                all_corrected.extend(batch)
                total_stats["batches_failed"] += 1
                previous_tail = batch[-2:] if len(batch) >= 2 else batch
                continue

            # Text-loss safety check
            passed, orig_text, corr_text, ratio = check_text_loss(batch, corrected)
            if not passed:
                print(f"  WARNING: Text length mismatch (loss or gain)! Word ratio: {ratio:.2f} (acceptable range: 0.95-1.05)")
                print(f"  Original chars: {orig_text}, Corrected chars: {corr_text}")
                print(f"  Keeping original entries for batch {i} to prevent data corruption.")
                all_corrected.extend(batch)
                total_stats["batches_failed"] += 1
                previous_tail = batch[-2:] if len(batch) >= 2 else batch
                continue

            # Diff stats
            stats = diff_entries(batch, corrected)
            entry_diff = len(corrected) - len(batch)

            if entry_diff > 0:
                total_stats["entries_added"] += entry_diff
            elif entry_diff < 0:
                total_stats["entries_removed"] += abs(entry_diff)

            total_stats["text_changed"] += stats["text_changed"]
            total_stats["speaker_changed"] += stats["speaker_changed"]
            total_stats["instruct_changed"] += stats["instruct_changed"]

            changes = stats["text_changed"] + stats["speaker_changed"] + stats["instruct_changed"]
            if changes > 0 or entry_diff != 0:
                print(f"  Changes: {stats['text_changed']} text, {stats['speaker_changed']} speaker, {stats['instruct_changed']} instruct", end="")
                if entry_diff > 0:
                    print(f", +{entry_diff} entries (splits)")
                elif entry_diff < 0:
                    print(f", {entry_diff} entries (merges)")
                else:
                    print()
            else:
                print(f"  No changes")

            corrected = apply_chapter_meta(corrected, batch)
            if getattr(args, "story_arcs_file", None):
                corrected = enforce_narrator(corrected, arcs_doc)
                corrected = normalize_speakers(corrected, arcs_doc)
            all_corrected.extend(corrected)
            previous_tail = corrected[-2:] if len(corrected) >= 2 else corrected

    if chapter_filter:
        kept = [
            e for e in entries
            if not (isinstance(e.get("chapter"), int) and e.get("chapter") in chapter_filter)
        ]
        combined = all_corrected + kept
        combined.sort(key=lambda e: e.get("chapter") if isinstance(e.get("chapter"), int) else 10**9)
        all_corrected = combined
        print(f"Chapter filter: kept {len(kept)} untouched entries; "
              f"merged result has {len(all_corrected)} entries")

    # Post-processing: merge consecutive NARRATOR entries with same instruct
    merge_narrators_enabled = generation_config.get("merge_narrators", False)
    narrator_merges = 0
    if merge_narrators_enabled:
        pre_merge_count = len(all_corrected)
        all_corrected, narrator_merges = merge_consecutive_narrators(all_corrected, max_merged_length=800)
        if narrator_merges > 0:
            print(f"\nPost-processing: merged {narrator_merges} consecutive narrator entries "
                  f"({pre_merge_count} -> {len(all_corrected)} entries)")
    else:
        print("\nNarrator merging: disabled (enable in Setup > Advanced)")

    # Write corrected script
    with open(script_path, "w", encoding="utf-8") as f:
        json.dump(all_corrected, f, indent=2, ensure_ascii=False)

    # Delete chunks.json so editor regenerates
    chunks_path = os.path.join(os.path.dirname(__file__), "..", "chunks.json")
    _real_chunks = os.path.realpath(chunks_path) if os.path.islink(chunks_path) else chunks_path
    if os.path.exists(_real_chunks):
        os.remove(_real_chunks)
        print("Cleared old chunks.json")

    # Final summary
    total_changes = (total_stats["text_changed"] + total_stats["speaker_changed"] +
                     total_stats["instruct_changed"] + total_stats["entries_added"] +
                     total_stats["entries_removed"] + narrator_merges)

    print(f"\n{'='*60}")
    print(f"Review complete: {len(entries)} -> {len(all_corrected)} entries")
    print(f"  Text changed:    {total_stats['text_changed']}")
    print(f"  Speaker changed: {total_stats['speaker_changed']}")
    print(f"  Instruct changed:{total_stats['instruct_changed']}")
    print(f"  Entries added:   {total_stats['entries_added']}")
    print(f"  Entries removed: {total_stats['entries_removed']}")
    print(f"  Narrators merged:{narrator_merges}")
    if total_stats["batches_failed"] > 0:
        print(f"  Batches failed:  {total_stats['batches_failed']}")
    print(f"  Total changes:   {total_changes}")
    print(f"{'='*60}")

    if total_changes == 0:
        print("No issues found -- script looks clean.")
    else:
        print(f"Fixed {total_changes} issues across {total_batches} batches.")

    print(f"Output saved to: {script_path}")
    print("Task review completed successfully.")


if __name__ == "__main__":
    main()
