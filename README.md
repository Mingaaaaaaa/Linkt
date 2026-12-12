
#  *Linkt*  
**Transform Links into Dynamic Diagrams with AI & Collaboration**  


### ✨ **Core Innovations**  

#### **1. 链接智能解析，自动生成可视化图表**  
- **从数据链接到交互图表**  
  粘贴任意数据源链接（如Airtable、Google Sheets、网页URL），Linkt自动解析内容并生成**动态图表**，支持实时数据更新与阈值警报。  
- **深度内容提取**  
  结合AI理解网页正文、论文PDF或会议记录，生成**知识图谱**或**时间线视图**，点击图表元素可溯源至原文段落。  

#### **2. 自然语言驱动设计**  
- **对话式绘图**  
  输入“将用户登录流程转换为React代码流程图”或“根据上周销售数据绘制预测趋势”，AI即时生成可编辑的图表草稿。  
- **设计智能顾问**  
  实时分析布局，提示“按钮颜色不符合品牌规范”或“此流程图缺少异常处理节点”，并提供一键优化建议。  

#### **3. 场景化插件生态**  
- **垂直领域工具箱**  
  - **教育插件**：绘制DNA结构时，自动关联3D模型与生物学注释。  
  - **工程插件**：电路图合规性检查，标记短路风险或能耗热点。  
- **企业级扩展**  
  支持私有插件市场，无缝集成内部系统（如CRM数据拉取、JIRA工单生成甘特图）。  

#### **4. 高效协作体验**  
- **基于 webTransport 通信**
  
  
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

### AI 逐帧绘图

AI 把需求拆解为 `create / update / move / delete / wait` 步骤，由 [player.ts](src/canvas/components/ai/frame/player.ts) 在画布上逐帧回放，支持暂停、单步、倍速、撤销与协作同步。相关代码位于 `src/canvas/components/ai/frame/`。

> 说明：`ai` SDK（内含 zod 与各提供商 schema）体积较大，已改为按需加载；但各模型提供商的客户端模块仍会进入首屏 chunk。

### 模型接入方式

模型配置是**全局设置**，不在 AI 对话界面里展示：从主菜单「模型设置」进入，或在 AI 对话框显示「尚未配置模型」时点「去配置」。保存后本机所有 AI 功能共用一份配置。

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
