#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""VoiceHub 发布脚本：版本升级 + CHANGELOG + 本机构建 + push + NFS 只读部署 50。

用法：
  VOICEHUB_SSH_PASS='<50 root 密码>' python3 tools/release.py --message "修复 xxx"
  python3 tools/release.py --message "本地验证" --no-push --no-deploy

版本规则：MAJOR.MINOR.PATCH，PATCH/MINOR 最大 99：
  0.0.99 -> 0.1.0；0.99.99 -> 1.0.0
"""
import argparse
import datetime as _dt
import gzip
import hashlib
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
APP = ROOT / "alexandria" / "app" / "app.py"
CHANGELOGS = [ROOT / "CHANGELOG.md", ROOT / "alexandria" / "CHANGELOG.md"]
IMAGE = "voicehub-web"
PROD_HOST = os.environ.get("VOICEHUB_PROD_HOST", "192.168.0.50")
PROD_USER = os.environ.get("VOICEHUB_PROD_USER", "root")
PROD_DIR = os.environ.get("VOICEHUB_PROD_DIR", "/opt/voicehub")
PROD_DATA = os.environ.get("VOICEHUB_PROD_DATA", "/mnt/HDD/voicehub")
TLS_DIR = os.environ.get("VOICEHUB_PROD_TLS", "/opt/voicehub/tls")
LOCAL_RELEASES = Path(os.environ.get("VOICEHUB_RELEASES_DIR", "/opt/VoiceHub/releases"))
REMOTE_RELEASES = os.environ.get("VOICEHUB_REMOTE_RELEASES", "/mnt/voicehub-src/releases")
SFX_HOST_DIR = os.environ.get("VOICEHUB_SFX_HOST_DIR", "/mnt/79-bak/setup/VoiceHub/sfx")


def run(cmd, **kw):
    print("+", " ".join(cmd) if isinstance(cmd, list) else cmd)
    return subprocess.run(cmd, cwd=str(ROOT), check=True, **kw)


def current_version():
    text = APP.read_text(encoding="utf-8")
    m = re.search(r'^APP_VERSION\s*=\s*"([^"]+)"', text, re.M)
    if not m:
        sys.exit("找不到 APP_VERSION")
    return m.group(1)


def next_version(v):
    major, minor, patch = [int(x) for x in v.split(".")]
    patch += 1
    if patch > 99:
        patch = 0
        minor += 1
    if minor > 99:
        minor = 0
        major += 1
    return f"{major}.{minor}.{patch}"


def set_version(ver):
    text = APP.read_text(encoding="utf-8")
    text = re.sub(r'^(APP_VERSION\s*=\s*")[^"]+(")',
                  rf"\g<1>{ver}\g<2>", text, count=1, flags=re.M)
    APP.write_text(text, encoding="utf-8")


def update_changelog(ver, message):
    entry = f"## [{ver}] - {_dt.date.today().isoformat()}\n\n- {message}\n\n"
    for p in CHANGELOGS:
        if not p.exists():
            p.write_text("# 更新日志\n\n" + entry, encoding="utf-8")
            continue
        text = p.read_text(encoding="utf-8")
        if f"## [{ver}]" in text:
            print(f"跳过已有版本条目: {p}")
            continue
        marker = re.search(r"^## \[", text, re.M)
        if marker:
            text = text[:marker.start()] + entry + text[marker.start():]
        else:
            text = text.rstrip() + "\n\n" + entry
        p.write_text(text, encoding="utf-8")


def build(ver):
    """本地构建（旧流程）。"""
    run(["docker", "build", "-f", "alexandria/Dockerfile.web",
         "-t", f"{IMAGE}:{ver}", "alexandria"])


def _github_token():
    """优先环境变量，其次本机 ~/.git-credentials；不把 token 写进仓库配置。"""
    token = os.environ.get("VOICEHUB_GIT_TOKEN", "").strip()
    if token:
        return token
    try:
        with open(os.path.expanduser("~/.git-credentials"), "r", encoding="utf-8") as f:
            for line in f:
                m = re.match(r"https://([^:@/\s]+)@github\.com", line.strip())
                if m:
                    return m.group(1)
    except OSError:
        pass
    return ""


def _push_with_token():
    """用 GIT_ASKPASS 推送（避免重定向丢凭据），token 不落到仓库配置。"""
    url = subprocess.check_output(
        ["git", "remote", "get-url", "origin"], cwd=str(ROOT),
        text=True).strip()
    m = re.match(r"https://([^@]+)@(.+)$", url)
    if m:
        token, canonical = m.group(1), m.group(2)
    else:
        token = _github_token()
        canonical = re.sub(r"^https://", "", url)
    if not token:
        run(["git", "push", "origin", "main"])
        return
    tmp = Path(tempfile.mkdtemp(prefix="voicehub-push-"))
    askpass = tmp / "askpass.sh"
    askpass.write_text(
        '#!/bin/sh\ncase "$1" in\n  *Username*) echo x-access-token ;;\n'
        '  *) echo "$GIT_TOKEN" ;;\nesac\n', encoding="utf-8")
    askpass.chmod(0o700)
    try:
        env = dict(os.environ, GIT_TOKEN=token,
                   GIT_ASKPASS=str(askpass), GIT_TERMINAL_PROMPT="0")
        run(["git", "-c", "credential.helper=", "push",
             f"https://{canonical}", "HEAD:main"], env=env)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def git_release(ver, message, do_push):
    run(["git", "add", "-A"])
    run(["git", "commit", "-m",
         f"release: {ver} {message}\n\nCo-Authored-By: Claude Code <noreply@anthropic.com>"])
    if do_push:
        try:
            _push_with_token()
        except subprocess.CalledProcessError:
            print("WARNING: git push 失败，继续部署；稍后手动 git push origin main")


def _restart_container(ver, releases):
    return (
        f"docker rm -f voicehub-web >/dev/null 2>&1 || true; "
        f"docker run -d --name voicehub-web --restart unless-stopped "
        f"-p 5555:5555 -v {PROD_DATA}:/app/data -v /opt:/hostopt:ro "
        f"-v {TLS_DIR}:/tls:ro -v {SFX_HOST_DIR}:/app/sfx:ro "
        f"-e VOICEHUB_HOST_ROOT_PROBE=/hostopt "
        f"-e VOICEHUB_HOST_DOCKER_DIR=/opt/docker "
        f"-e VOICEHUB_HOST_RELEASES_DIR={releases} "
        f"--env-file {PROD_DIR}/voicehub.env {IMAGE}:{ver}; "
        f"sleep 4; curl -sk -o /dev/null -w '%{{http_code}}' "
        f"https://127.0.0.1:5555/login"
    )


def _save_compressed(image, target_file):
    """docker save | pigz -1（无 pigz 时回退 gzip）。"""
    save = subprocess.Popen(["docker", "save", image],
                            stdout=subprocess.PIPE, cwd=str(ROOT))
    if shutil.which("pigz"):
        comp = subprocess.Popen(["pigz", "-1", "-c"],
                                stdin=save.stdout, stdout=target_file)
        save.stdout.close()
        rc_comp = comp.wait()
        rc_save = save.wait()
        return rc_save == 0 and rc_comp == 0
    gz = gzip.GzipFile(fileobj=target_file, mode="wb")
    shutil.copyfileobj(save.stdout, gz)
    gz.close()
    return save.wait() == 0


def _prune_local_images(keep=3):
    try:
        out = subprocess.check_output(
            ["docker", "images", "voicehub-web",
             "--format", "{{.CreatedAt}}|{{.Tag}}"],
            text=True, cwd=str(ROOT))
    except subprocess.CalledProcessError:
        return
    rows = [line.split("|", 1) for line in out.splitlines() if "|" in line]
    rows.sort(reverse=True)
    for _created, tag in rows[keep:]:
        if tag and tag != "<none>":
            subprocess.run(["docker", "rmi", f"voicehub-web:{tag}"],
                           cwd=str(ROOT), stdout=subprocess.DEVNULL,
                           stderr=subprocess.DEVNULL)


def _prune_remote_images_cmd(keep=3):
    return (
        f"docker images voicehub-web --format '{{{{.CreatedAt}}}}|{{{{.Tag}}}}' "
        f"| sort -r | tail -n +{keep + 1} | cut -d'|' -f2 "
        f'| while read t; do [ -n "$t" ] && [ "$t" != "<none>" ] '
        f'&& docker rmi "voicehub-web:$t" >/dev/null 2>&1 || true; done'
    )


def _sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def deploy(ver):
    """本机构建并写入本地 releases；50 只读通过 NFS 读取该 tar 并 docker load。"""
    password = os.environ.get("VOICEHUB_SSH_PASS")
    if not password:
        sys.exit("部署需要 VOICEHUB_SSH_PASS（50 root 密码）")
    env = dict(os.environ, SSHPASS=password)
    LOCAL_RELEASES.mkdir(parents=True, exist_ok=True)
    tar = LOCAL_RELEASES / f"{IMAGE}-{ver}.tar.gz"
    tmp_name = None
    try:
        # 先写随机临时文件再原子替换，避免共享/可写目录里的预置符号链接。
        fd, tmp_name = tempfile.mkstemp(
            prefix=f".{IMAGE}-{ver}-", suffix=".tar.gz", dir=str(LOCAL_RELEASES))
        with os.fdopen(fd, "wb") as f:
            if not _save_compressed(f"{IMAGE}:{ver}", f):
                sys.exit("docker save / pigz 失败")
        os.chmod(tmp_name, 0o644)
        os.replace(tmp_name, tar)
        tmp_name = None
        digest = _sha256_file(tar)
        remote = (
            f"test -f {REMOTE_RELEASES}/{tar.name} || "
            f"{{ echo '镜像未出现在 {REMOTE_RELEASES}'; exit 4; }}; "
            f"echo '{digest}  {REMOTE_RELEASES}/{tar.name}' | sha256sum -c - || exit 5; "
            f"docker load -i {REMOTE_RELEASES}/{tar.name}; "
            + _restart_container(ver, REMOTE_RELEASES) + "; "
            + _prune_remote_images_cmd(3)
        )
        run(["sshpass", "-e", "ssh", "-o", "StrictHostKeyChecking=no",
             f"{PROD_USER}@{PROD_HOST}", remote], env=env)
        # 本地保留最近 5 个镜像包
        tars = sorted(LOCAL_RELEASES.glob(f"{IMAGE}-*.tar.gz"),
                      key=lambda path: path.stat().st_mtime, reverse=True)
        for old in tars[3:]:
            try:
                old.unlink()
            except OSError:
                pass
        _prune_local_images(3)
    finally:
        if tmp_name and os.path.exists(tmp_name):
            try:
                os.remove(tmp_name)
            except OSError:
                pass


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--message", required=True, help="本次变更摘要")
    ap.add_argument("--set-version", help="强制使用指定版本（首次发布用）")
    ap.add_argument("--no-push", action="store_true")
    ap.add_argument("--no-deploy", action="store_true")
    args = ap.parse_args()

    old = current_version()
    ver = args.set_version or next_version(old)
    print(f"版本：{old} -> {ver}")
    set_version(ver)
    update_changelog(ver, args.message)
    run([sys.executable, "-m", "py_compile", str(APP)])
    build(ver)
    git_release(ver, args.message, not args.no_push)
    if not args.no_deploy:
        deploy(ver)
    print(f"完成：{ver}")


if __name__ == "__main__":
    main()
