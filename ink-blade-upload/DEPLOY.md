# 《墨刃》公网部署指南（Render / Zeabur / Docker）

本项目已配置为**单端口生产模式**（`npm start` 在单个端口同时托管 3D 网页前端 `dist/`、WebSocket `/ws` 联机服务与 `/health` 健康检查），上传到 GitHub 后可一键部署到免费云平台，生成固定 `https://` 网址发给朋友直接浏览器开黑。

---

## 方式一：Render 免费部署（推荐，全自动读取 `render.yaml`）

### 第 1 步：把项目传到 GitHub
1. 打开 https://github.com/new 新建一个空仓库（例如命名为 `ink-blade`，Public 或 Private 均可，不要勾选 Add README）。
2. 在新建仓库页面点击 **uploading an existing file**。
3. 打开我已为你整理好的干净上传目录（不含 `node_modules`）：
   `C:\Users\Administrator\.gemini\antigravity\scratch\ink-blade-upload`
4. 全选里面的所有文件与文件夹（`Ctrl + A`），直接拖进 GitHub 上传区域，等待上传完成，点击底部绿色按钮 **Commit changes**。

### 第 2 步：在 Render 一键上线
1. 打开 https://dashboard.render.com/ ，用 GitHub 账号登录。
2. 点击右上角 **New +** → 选择 **Blueprint**（蓝图部署）。
3. 授权并选中刚才新建的 `ink-blade` 仓库 → 点击 **Connect** → 点击 **Apply**。
4. Render 会自动读取根目录的 `render.yaml`（自动执行 `npm install --include=dev && npm run build` 并以 `npm start` 启动），大约 1~2 分钟后状态变为 **Live**。
5. 页面顶部会生成一个固定公网链接，例如：
   `https://ink-blade-pvp.onrender.com`
6. 把这个链接直接发给朋友！双方打开网页 → 点顶部 **「联机 1V1」** → 一人点 **「创建房间」** 发 4 位房号、另一人点 **「加入房间」**（或双方同时点 **「快速匹配 1V1」**），服务端地址保持默认（自动走 `wss://.../ws`）即可跨网联机。

> 提示：Render 免费版如果连续 15 分钟无人访问会自动休眠，下次首次打开网页需等待约 30~50 秒唤醒，唤醒后即可流畅对战。

---

## 方式二：Zeabur 部署（国内访问与延迟更友好）

1. 完成上面「第 1 步」将代码上传到 GitHub 仓库。
2. 打开 https://zeabur.com/ 用 GitHub 登录 → 新建项目 → 选择香港/新加坡/东京节点 → **Deploy New Service → Git** → 选中 `ink-blade` 仓库。
3. Zeabur 会自动识别根目录的 `Dockerfile` 完成构建和启动。
4. 在服务的 **Networking（网络）** 中点击 **Generate Domain** 生成公网 `https://xxx.zeabur.app` 域名，发给朋友即可直接游玩。

---

## 方式三：自有 Linux 云服务器（阿里云 / 腾讯云 / Docker）

```bash
# 使用 Docker 一键部署（单端口 8787）
docker build -t ink-blade .
docker run -d --name ink-blade -p 8787:8787 --restart unless-stopped ink-blade
```

或在已安装 Node.js 20+ 的服务器上直接运行：

```bash
npm install --include=dev
npm run build
PORT=8787 npm start
```
