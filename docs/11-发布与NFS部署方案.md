# 发布与 NFS 部署方案

记录 VoiceHub 当前的生产发布方式：**19 本地构建镜像，写入本地 releases 目录；50 只读挂载 19 的源码目录，从共享路径直接 `docker load`**。不使用 scp 上传镜像，也不在 50 上构建。

## 1. 背景与约束

- 生产 Web 在 `192.168.0.50`，容器名 `voicehub-web`，端口 `5555`。
- 开发机在 `192.168.0.19`，代码目录 `/opt/VoiceHub`。
- 50 **访问不了国外网络**：Dockerfile 里的 `apt-get` 需要 `deb.debian.org`，因此不能在 50 上直接 `docker build`。
- 旧流程在本机构建后 `docker save | gzip`，再 scp 约 242MB 到 50，每次发布都要等几分钟。
- 新流程只改变镜像交付方式：**构建仍在 19，镜像通过 NFS 让 50 只读读取**。

## 2. 拓扑

```
192.168.0.19（开发机）
  /opt/VoiceHub
  ├── alexandria/...            源码
  ├── tools/release.py          发布脚本
  └── releases/                 本地镜像包（gitignore）
        voicehub-web-<版本>.tar.gz

        │  NFS 只读导出 /opt/VoiceHub
        ▼

192.168.0.50（生产）
  /mnt/voicehub-src  ← 只读挂载 19:/opt/VoiceHub
        └── releases/voicehub-web-<版本>.tar.gz

  docker load -i /mnt/voicehub-src/releases/voicehub-web-<版本>.tar.gz
  docker rm -f voicehub-web && docker run ... voicehub-web:<版本>
```

关键点：

- 挂载方向是 **50 读 19**，50 不需要导出任何可写共享。
- 50 上的挂载是 `ro`，写入会报 `Read-only file system`。
- `docker load` 只读取归档，不需要写源文件，所以只读挂载足够。

## 3. NFS 配置（已落地）

### 3.1 19 导出

`/etc/exports`：

```
/opt/VoiceHub 192.168.0.50(ro,sync,no_subtree_check,no_root_squash)
```

服务与防火墙：

```bash
sudo systemctl enable --now nfs-server
sudo firewall-cmd --permanent --add-service=nfs --add-service=rpc-bind --add-service=mountd
sudo firewall-cmd --reload
sudo exportfs -ra
```

验证：

```bash
sudo exportfs -v
```

### 3.2 50 挂载

```bash
mkdir -p /mnt/voicehub-src
mount -t nfs4 -o ro,soft,timeo=100,retrans=3 \
  192.168.0.19:/opt/VoiceHub /mnt/voicehub-src
```

`/etc/fstab` 持久化：

```
192.168.0.19:/opt/VoiceHub /mnt/voicehub-src nfs4 ro,soft,timeo=100,retrans=3,_netdev 0 0
```

验证：

```bash
findmnt -no SOURCE,TARGET,OPTIONS /mnt/voicehub-src
cat /mnt/voicehub-src/releases/<任意文件>
```

## 4. 发布流程

### 4.1 一条命令

```bash
VOICEHUB_SSH_PASS='<50 root 密码>' \
  python3 tools/release.py --message "本次变更摘要"
```

`release.py` 执行：

1. 版本号 +1（`0.0.99 → 0.1.0`，`0.99.99 → 1.0.0`）
2. 写入 `CHANGELOG.md` 与 `alexandria/CHANGELOG.md`
3. `py_compile` 检查
4. **19 本地** `docker build -t voicehub-web:<版本> alexandria`
5. `git commit` + `git push`
6. `docker save` 写入 `/opt/VoiceHub/releases/`
7. ssh 到 50，从 `/mnt/voicehub-src/releases/` 执行 `docker load`
8. 删除旧容器，按新镜像启动 `voicehub-web`
9. 本地 releases 只保留最近 5 个 tar

### 4.2 关键路径

| 项 | 路径 | 环境变量 |
|---|---|---|
| 19 镜像包目录 | `/opt/VoiceHub/releases` | `VOICEHUB_RELEASES_DIR` |
| 50 只读可见路径 | `/mnt/voicehub-src/releases` | `VOICEHUB_REMOTE_RELEASES` |
| 50 上镜像包 | `/opt/voicehub/releases`（概念路径，不再导出） | — |
| 50 数据目录 | `/mnt/HDD/voicehub` | `VOICEHUB_PROD_DATA` |
| 50 环境文件 | `/opt/voicehub/voicehub.env` | `VOICEHUB_PROD_DIR` |

### 4.3 跳过步骤

```bash
# 只构建、提交、推送，不部署
python3 tools/release.py --message "..." --no-deploy

# 不推送 GitHub，只构建 + 部署
python3 tools/release.py --message "..." --no-push
```

`git push` 网络异常（如 504）时只告警，**不会阻断部署**；稍后手动补推即可。

## 5. 安全处理

- 50 对 19 的挂载是只读，生产无法通过该挂载改写开发机源码。
- 镜像 tar 不直接 `open()` 目标路径，而是：
  1. 在 releases 目录内 `tempfile.mkstemp` 创建随机临时文件
  2. `docker save` 写入临时文件
  3. `os.chmod(0o644)` 后 `os.replace` 原子替换目标 tar
- 这样共享目录中预置的同名文件或符号链接不会把写入引到敏感路径。
- `releases/` 已加入 `.gitignore`，镜像包不会入库。

## 6. 回滚

旧镜像包保留在 `/opt/VoiceHub/releases`（最近 5 个）。回滚时在 50 上：

```bash
docker rm -f voicehub-web
docker run -d --name voicehub-web --restart unless-stopped \
  -p 5555:5555 \
  -v /mnt/HDD/voicehub:/app/data \
  -v /opt:/hostopt:ro \
  -v /opt/voicehub/tls:/tls:ro \
  -e VOICEHUB_HOST_ROOT_PROBE=/hostopt \
  -e VOICEHUB_HOST_DOCKER_DIR=/opt/docker \
  -e VOICEHUB_HOST_RELEASES_DIR=/mnt/voicehub-src/releases \
  --env-file /opt/voicehub/voicehub.env voicehub-web:<旧版本>
```

如果旧镜像已被删除，先用对应的 tar 包 `docker load`。

## 7. 生产操作约定

- 50 是生产环境，**任何重启、构建、挂载、防火墙调整都必须先获得用户授权**。
- 发布前先确认生产没有运行中的任务（`/api/logs` 所有 `running=false`）。
- 只读检查（`docker ps`、`ls`、`findmnt`）可以用于排查，但不要为了验证方案在 50 上起临时容器或测试镜像。

## 8. 与旧流程的差异

| 项目 | 旧流程 | 新流程 |
|---|---|---|
| 构建位置 | 19 | 19（不变） |
| 镜像传输 | `docker save` → scp → 50 | 50 只读 NFS 读取本地 releases |
| 50 构建 | 否 | 否 |
| 50 可写共享 | 无 | 无 |
| 发布耗时 | 含 242MB 上传 | 省掉上传，主要耗时在本地压缩 |
| 版本包保留 | 50 `/mnt/HDD/voicehub/releases` | 19 `/opt/VoiceHub/releases`，保留 5 个 |
