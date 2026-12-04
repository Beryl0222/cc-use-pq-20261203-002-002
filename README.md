# 席位偏好语义工作台

客服收到自由书写的中文席位留言时，可以先核对旅客、行程和表达的态度，再把带有原文依据的偏好转给订座人员。工作台保存工单与处理记录，所有交接都只是偏好说明。实际席位由订座人员按剩余席位决定。

## 本地使用

使用 Node.js 20 或更新版本。依赖已预装后，可以直接构建、测试和体验完整流程。

```sh
npm run build
npm test
npm run demo
npm start
```

服务默认监听 `127.0.0.1:3000`。可通过 `PORT` 和 `DESK_FILE` 选择本地端口与持久化文件。每份文件由一个服务进程使用。服务面向可信的本地操作员，角色由调用方传入。普通业务请求需包含 `X-Desk-User` 员工编号和 `X-Desk-Role`（`agent`、`editor`、`auditor`）。对写入操作使用 `Idempotency-Key`，原样重试会得到当时的回执。换内容提交应使用新的编号。

例如在工单登记前先预览留言：

```sh
curl -sS http://127.0.0.1:3000/analyze \
  -H 'Content-Type: application/json' -H 'X-Desk-User: desk-01' -H 'X-Desk-Role: agent' \
  -d '{"text":"小林去程请不要静音车厢","context":{"travelers":[{"id":"lin","aliases":["小林"]}],"legs":[{"id":"out","aliases":["去程"]}]}}'
```

分析结果包括候选、按旅客和行程划分的判读、需要复核的原因与相关原文。用于定位的 `start` 和 `end` 是对原文字符串的 UTF-16 半开区间。一个没有单独登记旅客或行程的对象字段用 `*` 表示。登记了多个对象而未点名时，默认覆盖该维度的全部登记项。分号、句号、感叹号、问号或换行会结束前面建立的范围。引号内的转述保留候选出处供浏览；在登记了外层发话人后，引述和转述会进一步参与代办判定（见下节）。

## 代办与转达

组团留言常由领队代述多名旅客的想法。工作台把每条席位意向的发话来源拆成三种角色：直接说话的人（外层发话人 `context.speaker`）、真正提出意向的人（`originator`）和中间转达人（`relayers`）。引述结束后的“我”按外层发话人解释；“他/她”这类无法核定到登记旅客的指代不会形成判读，只产生核实待办。

- 客服先通过 `POST /delegations` 登记受托方、委托方、允许代办的行程（`legs`）、席位事项（`topics`）和中转人（`relayers`）。
- 旅客本人直接表达的要求标记为 `self`，可以覆盖同一事项已经认领的代转达，但不改变本人没有提到的授权范围。
- 间接说法只有在整条转达关系（发话人、提出人、全部中转人以及该行程和席位事项）落在同一项有效委托内时，才形成 `delegated` 办理依据。缺一环、指代无法核定或只是询问（如“他是不是不要静音车厢”），会留下 `reference_unresolved`、`party_unregistered`、`delegation_missing`、`scope_not_authorized`、`chain_broken` 或 `question_only` 核实待办。
- 人工在 `POST /cases/:id/verifications` 核定发话来源后仍会重新核对委托权限：确认了文字不等于获得授权，未获授权的人不能据此代办。
- `POST /delegations/:id/revoke` 撤销一项委托。已签收交接保留当时的依据快照仍可追溯；未签收且实际依赖该委托的交接行会被停用，除非同一意向还有可独立成立的本人依据或其它有效委托。一次撤销只改变实际依赖它的意向，不影响别人自己的要求。订座人员通过 `GET /cases/:id/work` 重新打开工单时可以看到哪些范围仍可办理。
- 不登记 `speaker`、也不登记委托的工单完全沿用原有判读，不涉及代办的来件照常处理。

## 常用入口

| 操作 | 用法 |
| --- | --- |
| 留言预览 | `POST /analyze` 接收 `text`、可选 `context` 与词表 `version` |
| 整批预览 | `POST /intake/preview` 接收带 `id` 的 `messages` 与可选 `version`，汇总可处理、待澄清、原文待编辑和无明确意向 |
| 登记来件 | `POST /cases` 接收 `id`、`text` 与可选 `context`，保存首版及当时采用的词表 |
| 修改来件 | `POST /cases/:id/revisions` 接收当前版本号 `expected`、完整 `text` 和可选的更新范围 |
| 复核来件 | `GET /cases/:id/triage` 查看补问，`GET /cases/:id/reviews` 列出待办与已完成处理，`POST` 写入 `expected`、`key`、`action`、`reason`，确认时同时给出 `candidate`、`polarity`、`evidence` |
| 转达核实 | `GET /cases/:id/reviews` 同时返回 `verifications` 待办；`POST /cases/:id/verifications` 写入 `expected`、`verification`、`action`（`verified`/`dismissed`）、`candidate` 与 `reason`，核实时仍校验委托权限 |
| 生成交接 | `POST /cases/:id/handoffs` 接收交接 `id` 和工单版本 `expected`，每行附 `basis`（本人/委托/传闻）与委托快照。`POST /cases/:id/handoffs/:handoffId/acknowledge` 签收，`GET /cases/:id/work` 查看撤销后仍可办理的范围。已有交接可通过 `GET /cases/:id/handoffs/:handoffId` 按原版本查阅 |
| 委托管理 | `GET /delegations` 列出委托，`POST /delegations` 登记受托方、委托方、授权行程与席位事项及中转人，`POST /delegations/:id/revoke` 撤销并联动停用未签收交接 |
| 词表管理 | `GET /policies` 查看版本，维护人员用 `POST /policies` 登记完整词表，再用 `POST /policies/:version/activate` 和 `expected` 指定旧版本后启用 |
| 回归检查 | `POST /compare` 对比同条留言使用两个词表的判读和出处；工单用 `GET /cases/:id/policy-impact?version=...` |
| 语料校验 | `POST /quality/annotations` 接收 `documents`，每条含 `id`、`text`、`context` 和按标注人分开的 `ballots`。结论和原文依据均一致的记录可以转成带人工标签的语料 |
| 词表验收 | `POST /quality/score` 接收 `samples`，从人工标注计算覆盖、误判和出处命中。 `POST /quality/qualification` 接收 `from`、`to` 和 `cohorts`，可按强偏好反转、漏判、原文依据丢失和新增人工复核设定退化上限 |
| 用语覆盖 | `POST /quality/coverage` 接收 `messages`，查看未命中短句及未匹配到席位意向的修饰词 |
| 操作记录 | `GET /audit` 可按 `after`、`limit` 和 `subject` 查版本及业务操作 |

复核中的 `key` 对应分析输出，例如 `quiet/lin/out`。确认时引用的原文必须覆盖所选候选的席位表述。没有可确认的项可标记为 `dismiss` 并说明原因。工单发生修订后按新版本重新判读，历史复核和交接仍可查。现有用例与演示采用合成留言。

## 结构

`src/language` 管理规范化坐标、词表、分句与引述。`src/semantics` 处理修饰范围、旅客与行程、选项冲突、补问、发话来源与委托授权以及语料质量。`src/workbench` 提供本地接口、工单修订、委托登记与撤销、交接和操作记录，文件内的业务变更与请求回执一同原子写入。
