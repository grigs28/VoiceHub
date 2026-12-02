#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""VoiceHub 发布脚本：版本升级 + CHANGELOG + 本机构建 + push + NFS 部署 50。

用法：
  VOICEHUB_SSH_PASS='<50 root 密码>' python3 tools/release.py --message "修复 xxx"
  python3 tools/release.py --message "本地验证" --no-push --no-deploy

版本规则：MAJOR.MINOR.PATCH，PATCH/MINOR 最大 99：
  0.0.99 -> 0.1.0；0.99.99 -> 1.0.0
"""
import argparse
import datetime as _dt
import gzip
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
PROD_RELEASES = os.environ.get("VOICEHUB_PROD_RELEASES", "/opt/voicehub/releases")
RELEASES_MOUNT = os.environ.get("VOICEHUB_RELEASES_MOUNT", "/mnt/voicehub-releases")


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


def _push_with_token():
    """从 origin URL 取 token，用 GIT_ASKPASS 推送（避免重定向丢凭据）。"""
    url = subprocess.check_output(
        ["git", "remote", "get-url", "origin"], cwd=str(ROOT),
        text=True).strip()
    m = re.match(r"https://([^@]+)@(.+)$", url)
    if not m:
        run(["git", "push", "origin", "main"])
        return
    token, canonical = m.group(1), m.group(2)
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
        f"-v {TLS_DIR}:/tls:ro "
        f"-e VOICEHUB_HOST_ROOT_PROBE=/hostopt "
        f"-e VOICEHUB_HOST_DOCKER_DIR=/opt/docker "
        f"-e VOICEHUB_HOST_RELEASES_DIR={releases} "
        f"--env-file {PROD_DIR}/voicehub.env {IMAGE}:{ver}; "
        f"sleep 4; curl -sk -o /dev/null -w '%{{http_code}}' "
        f"https://127.0.0.1:5555/login"
    )


def deploy(ver):
    """本机构建后，把镜像 tar 写入 50 共享的 /opt/voicehub/releases，再让 50 就地 load。"""
    password = os.environ.get("VOICEHUB_SSH_PASS")
    if not password:
        sys.exit("部署需要 VOICEHUB_SSH_PASS（50 root 密码）")
    env = dict(os.environ, SSHPASS=password)
    mount = Path(RELEASES_MOUNT)
    if not mount.is_dir():
        sys.exit(f"NFS 未挂载：{mount}；请先把 50:{PROD_RELEASES} 挂载到该目录")
    tar = mount / f"{IMAGE}-{ver}.tar.gz"
    tmp_name = None
    try:
        # 不在共享目录直接 open 目标路径：先写带随机名的临时文件，再原子替换，
        # 避免共享目录里的符号链接/预置文件把写入引到别处。
        fd, tmp_name = tempfile.mkstemp(
            prefix=f".{IMAGE}-{ver}-", suffix=".tar.gz", dir=str(mount))
        with os.fdopen(fd, "wb") as f:
            p = subprocess.Popen(["docker", "save", f"{IMAGE}:{ver}"],
                                 stdout=subprocess.PIPE, cwd=str(ROOT))
            gz = gzip.GzipFile(fileobj=f, mode="wb")
            shutil.copyfileobj(p.stdout, gz)
            gz.close()
            if p.wait() != 0:
                sys.exit("docker save 失败")
        os.chmod(tmp_name, 0o644)
        os.replace(tmp_name, tar)
        tmp_name = None
        remote = (
            f"test -f {PROD_RELEASES}/{tar.name} || "
            f"{{ echo '镜像未出现在 {PROD_RELEASES}'; exit 4; }}; "
            f"docker load -i {PROD_RELEASES}/{tar.name}; "
            f"ls -t {PROD_RELEASES}/{IMAGE}-*.tar.gz 2>/dev/null | tail -n +6 | xargs -r rm -f; "
            + _restart_container(ver, PROD_RELEASES)
        )
        run(["sshpass", "-e", "ssh", "-o", "StrictHostKeyChecking=no",
             f"{PROD_USER}@{PROD_HOST}", remote], env=env)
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
