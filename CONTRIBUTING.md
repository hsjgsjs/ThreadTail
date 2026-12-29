# 参与拾话狐开发

## 目录与环境

| 目录 | 内容 |
| --- | --- |
| `plugin/` | Kettu 直接加载和上架的目录，含隐藏的 `.kettu/listing.json` |
| `plugin/sh.kettu/main.js` | 召回、摘要、设置及页面逻辑。末尾是静态汉字向量表 |
| `test/` | 基于模拟会话的回归测试 |
| `dev/` | 离线评测、向量表校验、打包和可选的宿主测试 |
| `vendor/plugin-api/` | [Kettu v0.1.109 的测试工具和类型定义](https://github.com/KettuAI/Kettu/tree/v0.1.109/packages/plugin-api)，保留上游 MIT 许可 |

建议使用 Node.js 22.13 或更新版本及 Python 3.10 或更新版本。基础测试与打包无需安装 npm 或 Python 依赖。将 `plugin/` 作为本地文件夹插件加载，修改后在插件页点 Reload。测试时使用专用的虚构项目，先确认摘要设置。

## 离线验证

```sh
node --test
node dev/eval.mjs --check
python3 dev/build-zh.py --check
node dev/continuity.mjs
node dev/everyday.mjs
node dev/paraphrases.mjs
node dev/paraphrases.mjs --titles
node dev/title-recall.mjs
node dev/recall.mjs all
node dev/long-questions.mjs
```

- `node --test` 在模拟宿主内检查项目边界、临时会话、脱敏、首句与中途召回、手动摘要、删除清理和设置变更。涉及日期时请分别在 `UTC`、`Asia/Shanghai`、`America/Los_Angeles` 时区运行。
- `eval.mjs --check` 对照固定基线，检查多轮召回时机、误提示和误附摘要。用 `--errors` 定位具体轮次，用 `--review` 导出主模型对照评分表。详见[召回与打扰评测](docs/EVALUATION.zh-CN.md)。
- `continuity.mjs` 会在续聊排序、静默或摘要隔离不符合预期时返回失败。其余专项基准用于观察取舍。修改召回逻辑时请同时报告命中、误提示和误附摘要。
- `recall-notes.json` 存放与虚构题目对应的固定样例。评测时不生成新摘要，也不调用外部模型。
- 安装了 TypeScript 的开发机还可以运行 `tsc -p jsconfig.json`。可选的 QuickJS 宿主测试需要在本机备好对应版本的 Kettu 源码和开发依赖，运行 `node dev/host-check.mjs <Kettu 源码目录> [Kettu 依赖目录]`。

## 向量表

`python3 dev/build-zh.py --check` 按固定 SHA-256 验证内置向量表，无需下载模型。若要重建，可从[固定模型版本](https://huggingface.co/Jarbas/m2v-256-bge-large-zh-v1.5/tree/d6077ad77a6beec8b500f1112e9a68c21020fca0)取得 `model.safetensors` 和 `tokenizer.json`，放在仓库之外，运行 `python3 dev/build-zh.py <模型目录>`。脚本先验证两个输入和重新生成的表，再写入脚本末尾。请勿手工编辑表或提交原始模型。

## 提交改动

请用最小的虚构例子说明问题，补充回归测试。若改动涉及模型调用、权限、保留期限或清除行为，请在 PR 中说明数据流向和用户能够关闭它的位置。不要提交真实会话、模型账号信息、未脱敏日志或本机绝对路径。

## 维护者发布流程

1. 在 `plugin/plugin.json` 核对版本和权限，保留内部名称 `threadtail`，以便 ZIP 用户原位更新。更新版本记录、插件中英文说明和商店信息。确认上游许可证齐全。首次公开时，核对 `author`、`repository` 和商店的 `homepage`，配置 Issues 和私密报告入口并验证反馈链接。
2. 运行上面的检查，再运行 `python3 dev/package.py`。安装包和 SHA-256 校验文件位于 `dist/`。这个脚本只允许加入规定的插件文件。
3. 从干净副本试装，核验默认选项、隐私提示、反馈入口和多语言展示。请对 `plugin/` 运行 Kettu 的 `marketplace_check`。
4. 推送通过检查的提交并等待 GitHub Actions 通过。用与清单一致的 `vX.Y.Z` 标签发布 GitHub Release，单独附上安装 ZIP 和对应的 `.sha256` 文件。源码归档用于审阅。
5. 在 Kettu 的「市场 → 发布」选择 GitHub 仓库中的 `plugin/` 文件夹，核对待上传的文件、发布者、可见性并提交审核。详见 [Kettu 发布指南](https://www.kettu.sh/zh-CN/docs/marketplace/publishing/)。自动检查不会创建 Release 或向 Kettu 提交版本。
