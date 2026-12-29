# 会话搬家 · dsh-session-mover

把侧栏里的对话直接拖到另一个工作区行上松手，这段对话就归到那个工作区，完整历史一并保留。

DSH 的侧栏原本只允许在工作区内调整顺序。这个插件补上跨工作区移动的入口，同一工作区内的排序手势保持原样。

- 包名 `@yg/dsh-session-mover`，bundle 条目 id `yg-session-mover`
- 适配 DSH `0.4.0-rc.1` 及以上
- 接口 `POST /yg-session-mover/api/{move,peek}`
- 许可 MIT

## 两种拖拽

| 操作 | 结果 |
| --- | --- |
| 在工作区内拖动会话 | 原生排序，和没装插件时一样，会话在工作区内换位置 |
| 把会话拖到另一个真实工作区行上松手 | 会话移入该工作区，侧栏随即刷新 |

直接拖即可，不需要长按。拖动时目标工作区行会高亮；松手后底部提示「已移动到 <工作区名>」，侧栏随即刷新。拖回原工作区或放在空白处不会产生移动。

## 它改了什么

DSH 0.4 用 workspace registry 记录会话归属。插件只做两步：

1. 从原工作区 `detachSession(sessionId)`；
2. 向目标工作区 `attachSession(sessionId)`。

插件不直接读写 `workspace.json`，也不改动会话日志、日志里的 `cwd` 或 `.dsh/sessions` 目录。registry 会按自己的持久化方式更新工作区归属。已经打开过的 live 会话也能直接移动，不需要重启。

如果第 2 步失败，插件会把会话重新挂回原工作区，并返回 `attach-rejected` 和回滚结果。

## 安装

把本目录交给 `plugin_manager`：

```
plugin_manager { action: "install_bundle", target: "<插件目录的绝对路径>" }
```

安装后在 DSH 里重新加载插件或重新打开 DSH。

## 接口

`POST /yg-session-mover/api/move`

```json
{ "sessionId": "session-…", "targetWorkspaceId": "…" }
```

成功返回 `{ ok: true, moved: true, from: {…}, to: {…} }`。会话已在目标工作区时返回 `{ ok: true, moved: false, reason: "already-there", workspace: {…} }`。

`POST /yg-session-mover/api/peek`

```json
{ "sessionId": "session-…" }
```

返回该会话当前所属的工作区。接口挂载为需要认证的 Web 路由。

## 离线自检

`verify.js` 用内存里的模拟 registry 检查移动、同区不重复移动、失败回滚和参数校验：

```powershell
node verify.js
```

## 环境

- DSH 桌面版或 Web 版 `>= 0.4.0-rc.1`，需带 `workspaceRegistry`、`webServer` 服务
- Node.js >= 20
