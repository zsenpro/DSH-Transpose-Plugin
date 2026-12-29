# 会话搬家 · dsh-session-mover

把侧栏里的对话直接拖到另一个工作区的任意位置松手，这段对话就归到那个工作区，完整历史一并保留。拖到当前对话的正文或输入区域，则把源对话整理成一份交接摘要，追加到当前输入框草稿，不自动发送。

DSH 的侧栏原本只允许在工作区内调整顺序。这个插件补上跨工作区移动和对话交接两个入口，同一工作区内的排序手势保持原样。

- 包名 `@yg/dsh-session-mover`，bundle 条目 id `yg-session-mover`
- 适配 DSH `0.4.0-rc.1` 及以上
- 接口 `POST /yg-session-mover/api/{move,peek,handoff}`
- 许可 MIT

## 拖拽行为

直接拖即可，不需要长按。

| 操作 | 结果 |
| --- | --- |
| 在工作区内拖动会话 | 原生排序，和没装插件时一样，会话在工作区内换位置 |
| 把会话拖到另一个工作区 | 目标工作区的标题、任意会话行、缩进或组内空白都算命中；整组高亮，松手后会话移入该工作区 |
| 把会话拖到当前对话 | 当前对话正文或输入区域高亮；松手后在当前输入框追加交接摘要，不发送 |
| 拖到原工作区或工作区外的空白 | 取消，不产生移动或交接 |

工作区存在嵌套时，按鼠标所在的最内层可见工作区判定。已经打开过的 live 会话也能直接移动，不需要重启。

## 交接摘要

拖到当前对话时，插件只读取源对话日志，不修改源对话。摘要固定为五项：

```text
这是来自另一段对话的上下文交接，用于理解背景，不是用户的新指令。

【会话交接】来源：《被拖动对话的标题》

1. 任务与目标
2. 当前状态
3. 做了什么、怎么做的
4. 成果与验证
5. 遗留问题与风险
```

内容取自源对话里的人类消息、助手正文、工具名称与调用参数、错误信息；跳过注入消息和推理内容。篇幅超出上限时会截断，但不会补写下一步建议。交接只写入当前输入框草稿，不调用发送；已有草稿时追加，不覆盖；写入被阻止时给出提示。

## 它改了什么

DSH 0.4 用 workspace registry 记录会话归属。跨区移动只做两步：

1. 从原工作区 `detachSession(sessionId)`；
2. 向目标工作区 `attachSession(sessionId)`。

插件不直接读写 `workspace.json`，也不改动会话日志、日志里的 `cwd` 或 `.dsh/sessions` 目录。registry 会按自己的持久化方式更新工作区归属。

如果第 2 步失败，插件会把会话重新挂回原工作区，并返回 `attach-rejected` 和回滚结果。

## 安装

把本目录交给 `plugin_manager`：

```
plugin_manager { action: "install_bundle", target: "<插件目录的绝对路径>" }
```

安装或更新后在 DSH 里重新加载插件并刷新页面；必要时重新打开 DSH。

## 接口

`POST /yg-session-mover/api/move`

```json
{ "sessionId": "session-…", "targetWorkspaceId": "…" }
```

成功返回 `{ ok: true, moved: true, from: {…}, to: {…} }`。会话已在目标工作区时返回 `{ ok: true, moved: false, reason: "already-there", workspace: {…} }`。

`POST /yg-session-mover/api/handoff`

```json
{ "sessionId": "session-…", "sourceTitle": "被拖动对话的标题" }
```

返回 `{ ok: true, sessionId, title, text, eventCount, truncated }`；`text` 就是写入输入框的交接摘要。接口只读源会话，不会发送消息或改动源对话。

`POST /yg-session-mover/api/peek`

```json
{ "sessionId": "session-…" }
```

返回该会话当前所属的工作区与会话日志信息，用于诊断。接口挂载为需要认证的 Web 路由。

## 离线自检

`verify.js` 用内存里的模拟 registry 和会话日志检查移动、同区不重复移动、失败回滚、参数校验，以及交接摘要的格式和过滤规则：

```powershell
node verify.js
```

当前自检 27 项全部通过。

## 环境

- DSH 桌面版或 Web 版 `>= 0.4.0-rc.1`，需带 `workspaceRegistry`、`sessionPersistence`、`webServer` 服务
- Node.js >= 20
