# 参与拾话狐开发

## 目录与环境

| 目录 | 内容 |
| --- | --- |
| `plugin/` | 经典版，可直接加载，含隐藏的 `.kettu/listing.json`。**不是商店提交的 2.2.0 原生包** |
| `native/` | 可选本机语义引擎的源码、排序脚本、固定输入哈希，以及原生版版本号 `VERSION` |
| `plugin/sh.kettu/main.js` | 召回、摘要、设置及页面逻辑。末尾是静态汉字向量表 |
| `test/` | 基于模拟会话的回归测试 |
| `dev/` | 离线评测、向量表校验、打包和可选的宿主测试 |
| `vendor/plugin-api/` | [Kettu v0.1.109 的测试工具和类型定义](https://github.com/KettuAI/Kettu/tree/v0.1.109/packages/plugin-api)，保留上游 MIT 许可 |

建议使用 Node.js 22.13 或更新版本及 Python 3.10 或更新版本。基础测试与打包无需安装 npm 或 Python 依赖。将 `plugin/` 作为本地文件夹插件加载，修改后在插件页点 Reload。测试时使用专用的虚构项目，先确认摘要设置。

## 离线验证

```sh
node --test
node dev/eval.mjs --check   # 经典模式
node dev/eval.mjs --quality
node dev/eval.mjs --context dev --errors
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
- `eval.mjs --check` 默认不会启动本机引擎，结果只代表经典模式。改动 `native/` 或排序逻辑时，还需按[引擎说明](native/README.md)构建引擎并运行 `node dev/eval.mjs <原生插件目录> --enhanced --check`。没有真实打分、引擎中途退出或误用经典结果都会失败。CI 会在每次提交和 PR 中执行同样的检查。
- `continuity.mjs` 会在续聊排序、静默或摘要隔离不符合预期时返回失败。其余专项基准用于观察取舍。修改召回逻辑时请同时报告命中、误提示和误附摘要。
- `recall-notes.json` 存放与虚构题目对应的固定样例。评测时不生成新摘要，也不调用外部模型。
- 安装了 TypeScript 的开发机还可以运行 `tsc -p jsconfig.json`。可选的 QuickJS 宿主测试需要在本机备好对应版本的 Kettu 源码和开发依赖，运行 `node dev/host-check.mjs <Kettu 源码目录> [Kettu 依赖目录]`。

## 向量表

`python3 dev/build-zh.py --check` 按固定 SHA-256 验证内置向量表，无需下载模型。若要重建，可从[固定模型版本](https://huggingface.co/Jarbas/m2v-256-bge-large-zh-v1.5/tree/d6077ad77a6beec8b500f1112e9a68c21020fca0)取得 `model.safetensors` 和 `tokenizer.json`，放在仓库之外，运行 `python3 dev/build-zh.py <模型目录>`。脚本先验证两个输入和重新生成的表，再写入脚本末尾。请勿手工编辑表或提交原始模型。

## 提交改动

请用最小的虚构例子说明问题，补充回归测试。若改动涉及模型调用、权限、保留期限或清除行为，请在 PR 中说明数据流向和用户能够关闭它的位置。不要提交真实会话、模型账号信息、未脱敏日志或本机绝对路径。

## 维护者发布流程

每次发布包含两个包，版本号分开管理：

| 安装包 | 版本来源 | 当前候选 | 用途 |
| --- | --- | --- | --- |
| `threadtail-<版本>-native.zip` | `native/VERSION` | 2.2.0 | 商店上架，含 `native` 权限和四个平台的引擎链接 |
| `threadtail-<版本>.zip` | `plugin/plugin.json` | 1.9.9 | 不含 `native` 权限的经典版，供不愿授权的用户手动安装 |

Kettu 只按版本号判断新旧，两个包的内部名称又都是 `threadtail`。因此两者不能同号，经典版必须低于原生版，也不能沿用已经发布过的 1.9.5。`dev/release.mjs` 会检查这些条件。

### 引擎版本

引擎版本与插件版本分开，由 `native/engine.json` 锁定。文件里记录了引擎所在的 Release、四个平台的地址、大小和哈希，以及引擎源码（`native/engine.cpp`、`native/inputs.sha256`、`dev/build-engine.py`）的指纹。Kettu 按哈希判断是否要下载，因此清单沿用原文件时，已有该引擎的用户更新插件不会重新下载。重新编译会改变哈希，不能代替沿用。

| 情况 | 操作 |
| --- | --- |
| 只改 JS、文案或设置 | 无需操作，发布时自动沿用已锁定的引擎 |
| 引擎需要更新 | 先提高 `native/VERSION`，再运行 `node dev/engine.mjs new`。Release 公开后下载其中的 `programs.json`，取得新标签（`git fetch --tags`），运行 `node dev/engine.mjs lock <programs.json>` 并提交 |
| 改了上述源码，但用户无需新引擎（如只改注释） | 运行 `node dev/engine.mjs same` 并提交 |

源码有变化却没有声明，或新引擎发布后忘了锁定，测试和发布都会报错。工作流中的编译器、构建镜像等不计入指纹，仅因它们变化而需要新引擎时，也用 `new` 声明。`node dev/engine.mjs status` 可查看下次发布会构建还是沿用。

**被锁定的 Release 必须一直公开，其中的引擎文件不能替换或删除，仓库也不要改名或迁移**，否则新用户无法安装。

### 发布步骤

1. 核对两处版本号和权限，更新版本记录、插件中英文说明和商店信息，确认上游许可证齐全。保留内部名称 `threadtail`。
2. 运行上面的离线检查，再用真实引擎运行 `--enhanced --check`。
3. 推送通过检查的提交，等待 `Check ThreadTail` 通过。
4. 推送标签 `v2.2.0`（即 `v` 加 `native/VERSION`），或手动运行 `Build On-Device Engine` 并勾选 `publish_release`。工作流会构建四个平台的引擎，或下载并核对已锁定的引擎，然后组装并校验两个包，再填充一份**草稿** Release。沿用引擎时，草稿里不含引擎文件。以下情况会直接停止，不改动已有文件：标签格式或版本不符，标签或草稿指向其他提交，Release 已经公开，草稿里有本次构建没有的附件。

   同一提交可以重跑，例如上传中断之后。这时草稿里的同名附件会全部换成本次构建的文件，包内哈希与引擎保持一致。提交不同则一律拒绝，请先删除旧草稿。多余附件不会自动删除，请人工确认来源后移除，再重跑。
5. 下载草稿中的文件，核对 `SHA256SUMS.txt`，并确认要提交给商店的包：

   ```sh
   node dev/engine.mjs fetch <引擎归档所在目录>   # 仅沿用引擎时需要
   node dev/release.mjs verify native threadtail-2.2.0-native.zip <引擎归档所在目录>
   node dev/release.mjs verify classic threadtail-1.9.9.zip
   ```

6. 从干净环境试装两个包，核验默认选项、权限提示、反馈入口和多语言展示。在真实的 macOS 上确认首次启动与系统放行，CI 无法代替这一步。
7. 公开草稿 Release。本次构建了新引擎时，原生包的清单引用其中的引擎文件，公开之前 Kettu 无法下载；公开后请按[引擎版本](#引擎版本)锁定它。公开后不要替换其中任何文件，需要修改时请提高版本号。
8. 在 Kettu 的「市场 → 发布」选择「文件夹或 .zip」，提交第 5 步验证过的 `threadtail-2.2.0-native.zip`，并在预览中确认版本为 **2.2.0**、权限包含 `native`、列出四个平台。**不要选择 GitHub 仓库中的 `plugin/` 文件夹**，那是经典版。提交前可对解压后的目录运行 Kettu 的 `marketplace_check`。详见 [Kettu 发布指南](https://www.kettu.sh/zh-CN/docs/marketplace/publishing/)。
9. 在 Release 说明和反馈回复中提醒用户，从经典版切换到原生增强版需要同意 `native` 权限。选择保留经典版时，可手动安装新版经典包。

工作流不会公开 Release，也不会向 Kettu 提交版本。macOS 引擎默认没有 Developer ID 签名和公证，首次启动会被系统拦截一次，发布说明中应如实写明。
