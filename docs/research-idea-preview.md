# 研究构思解析 — 阶段一：界面原型

此分支只实现前端展示及结构化数据契约。保留原项目 MIT 许可证及原文阅读、AI 聊天、翻译、文献索引等功能。

## 在 DSH 中测试

在已安装 DSH 的环境下，克隆 fork、切换到本开发分支，并按原项目 README 安装本地 bundle：

```sh
git clone -b feature/research-idea-preview https://github.com/itsok01/dsh-paper-harness.git
cd dsh-paper-harness
pnpm install
dsh plugin --profile web add link:<此目录的绝对路径>
```

建议使用独立测试 profile 与测试文献库，不覆盖现有文献台安装或用户数据。

1. 打开文献台并选择一篇论文。研究构思弹窗会首先显示。
2. 左侧是固定的研究构思图，右侧为 01/02 第一人称叙述；窄屏依次排列。
3. 点击“对照原文”可展开示例出处。按左上角“返回阅读”或 Escape 关闭。
4. 原阅读页面中点击“研究构思预览”可以再次打开弹窗。

所有论文均使用标准案例 The Narrative AI Advantage?，界面标明原型状态。**当前不调用模型、不发送文献文本、不生成当前论文的分析、不消耗模型 Token。** 原文证据展开为示例文本，不跳转 PDF 页码。

## 内容约定

- `research-idea.schema.json`：结构化输出字段；校验通过的结果才供前端渲染。
- `research-idea-example.json`：标准案例；当前 client.js 内嵌该 fixture，避免改变宿主加载机制。
- `research-idea-preview.html`：无需 DSH 的独立交互预览，阅读页仅为示意。

下一阶段将加入入库后的后台任务、DSH 模型适配、缓存、可验证的联网检索和原文定位。应在对真实文献自动发送模型输入前，提供明确的开启/关闭设置。

## 检查记录

已完成 Node.js 语法检查、JSON Schema fixture 校验、模拟 DOM/React 组件的返回、展开、原型标签检查。未在实际 DSH 环境中运行；正式安装测试仍待完成。
