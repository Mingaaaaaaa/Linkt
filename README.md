# Linkt

## Mission：Interactive Modeling —— 交互式建模与推演

让人把想法变成可以操作的模型，改变条件，看清结果，再用事实验证判断。

例如，团队约定「取消订单后退券」。如果取消时券已过期，该怎么办？
Linkt 的目标是让团队在图上试出这个缺口，确认规则，并用同一个场景检验实际系统。

**当前能力**：支持语音转写、AI 逐帧绘图、编辑与回放。回放能重现绘图过程，
还不能根据新条件重新推演结果。

**设计原则**：让规则和场景独立于画布。优先复用现有工具，只有在真实场景中
能复现关键限制，且社区方案无法解决时，才自研相应能力。

阅读 [Linkt 的产品定位](docs/PRODUCT_VISION.md)，了解应用场景、设计取舍和待验证的方向。

---

## 开发说明

### 常用命令

```bash
pnpm install     # 安装依赖（Node >= 22.12）
pnpm dev         # 本地开发（Rsbuild 2，支持热更新）
pnpm build       # 生产构建
pnpm typecheck   # TypeScript 类型检查
pnpm test        # 逐帧绘图核心逻辑测试（tsx 运行，无需浏览器）
pnpm check       # Biome 格式化 + lint + 导入整理
```

### UI 设计系统

- 设计令牌集中在 [src/styles/design-system.css](src/styles/design-system.css)：颜色、圆角、阴影、动效、字体等均为 CSS 变量，组件中通过 `var(--lk-*)` 引用，不要再写死十六进制颜色。
- 通用组件类：`.lk-btn` / `.lk-icon-btn` / `.lk-input` / `.lk-select` / `.lk-modal` / `.lk-menu` / `.lk-chip` / `.lk-switch` 等。
- 弹窗统一使用 [src/ui/Modal.tsx](src/ui/Modal.tsx)；图标统一使用 [src/canvas/components/Icons.tsx](src/canvas/components/Icons.tsx) 与 [src/ui/icons.tsx](src/ui/icons.tsx)。
- 主题：支持 浅色 / 深色 / 跟随系统，在主菜单「外观 → 主题」切换；未单独设置画布颜色时，画布底色会跟随主题。

### 画板对话

点工具栏的「AI 助手」打开侧栏。可以先提问，再要求新增或修改。默认引用选中的图形，其次是上次作品。选择「不引用」后不会发送画板截图。引用视口或整板时，模型会收到未锁定图形的截图和定位信息。修改这些存量图形前需要确认。

支持粘贴和拖入图片或文本文件。每轮最多 4 个附件，单张图片不超过 5 MB，单个文本文件不超过 32 KB。附件随本轮请求发送给所选模型。语音识别结果只填入输入框。历史与附件按画板保存在当前浏览器的 IndexedDB 中，不参与协作同步。

侧栏收到完整步骤就开始绘制。引用整个画板或当前视口时，先收完方案，再确认已有图形的改动。停止会保留已完成的步骤。回放和撤销只针对当前绘制任务，刷新或编辑画板后不能回放旧任务。

点击「对话设置」可选择自动微调上限（新用户默认关闭）。

### AI 逐帧绘图

AI 把需求拆解为 `create / update / move / delete / wait` 步骤，由 [player.ts](src/canvas/components/ai/frame/player.ts) 在画布上逐帧回放，支持暂停、单步、倍速、撤销与协作同步。相关代码位于 `src/canvas/components/ai/frame/`。

> 说明：`ai` SDK（内含 zod 与各提供商 schema）体积较大，已改为按需加载；但各模型提供商的客户端模块仍会进入首屏 chunk。

### 模型接入方式

模型配置是**全局设置**。从主菜单或侧栏模型列表底部的「模型设置」进入。未配置时，点击侧栏的「配置模型」。保存后本机所有 AI 功能共用一份配置。

不绑定固定供应商。用户只需要填写三样东西：

| 字段 | 说明 |
| --- | --- |
| API 地址 | 服务根路径，如 `https://api.deepseek.com/v1`、`https://openrouter.ai/api/v1` |
| API Key | 对应服务的密钥 |
| 模型名 | 如 `deepseek-chat`、`gpt-4o-mini`、`claude-sonnet-4-20250514` |

外加一个**接口格式**选择：

- **OpenAI 兼容**：走 `/chat/completions`，覆盖 OpenAI、DeepSeek、OpenRouter、硅基流动、Ollama、vLLM 等绝大多数服务
- **Anthropic**：走 `/v1/messages`

地址会自动归一化（去掉末尾斜杠、误粘贴的 `/chat/completions`，Anthropic 去掉末尾 `/v1`），配置保存在浏览器 `localStorage` 的 `linkt_ai_connection` 中。旧版本按供应商存储的 Key 会在首次读取时自动迁移。
