# 离线资源下载清单

构建机器无法访问下载地址时，开发启动或 Windows EXE 打包所需的资源可提前放入仓库 `cache/`。
每项必须给出下载地址、完整文件名和 `cache/` 下的放置路径。

路径相对仓库根目录。下载后按指定文件名保留原包，无需解压。完整构建的 npm 依赖与注册表配置见[打包说明](development.md#打包)。

## 1. Windows MinGit

| 下载地址 | 放置位置 |
| --- | --- |
| [MinGit 2.55.0.3 x64](https://github.com/git-for-windows/git/releases/download/v2.55.0.windows.3/MinGit-2.55.0.3-64-bit.zip) | `cache/mingit/MinGit-2.55.0.3-64-bit.zip` |

文件名和 SHA-256 由 [MinGit 准备脚本](../scripts/runtime/setup-mingit.js)定义。

## 2. Windows Python

| 下载地址 | 放置位置 |
| --- | --- |
| [CPython 3.12.10 x64](https://www.python.org/ftp/python/3.12.10/python-3.12.10-embed-amd64.zip) | `cache/python/python-3.12.10-embed-amd64.zip` |

表中为[准备脚本](../scripts/runtime/setup-python-runtime.js)的默认版本。显式指定其他嵌入版时，按对应版本和文件名预置。

## 3. 本地语音引擎（Windows x64）

| 下载地址 | 放置位置 |
| --- | --- |
| [Sherpa ONNX 1.13.7 运行时](https://github.com/k2-fsa/sherpa-onnx/releases/download/v1.13.7/sherpa-onnx-v1.13.7-win-x64-shared-MD-MinSizeRel.tar.bz2) | `cache/local-speech/sherpa-onnx-v1.13.7-win-x64-shared-MD-MinSizeRel.tar.bz2` |
| [Sherpa 许可证](https://raw.githubusercontent.com/k2-fsa/sherpa-onnx/v1.13.7/LICENSE) | `cache/local-speech/sherpa-onnx-LICENSE` |

默认开发启动和 Windows EXE 打包只准备语音引擎。模型权重的独立打包及下载清单见[本地语音模型发布](features/speech/local-speech-model-release.md#准备模型)。

## 4. draw.io 离线编辑器

包含 draw.io 源码的构建工作区需要以下归档，锁定提交以 [draw.io 来源清单](../plugins/extensions/drawio/upstream.json)为准。

| 下载地址 | 放置位置 |
| --- | --- |
| [draw.io 锁定源码归档](https://codeload.github.com/jgraph/drawio/tar.gz/9034053fba80a435e27d68d374bc564b83917ae9) | `cache/drawio/drawio-9034053fba80a435e27d68d374bc564b83917ae9.tar.gz` |

## 5. OpenClaw 随包 Node

首次准备 OpenClaw 运行时或重新构建时，按运行时目标选择归档。Windows EXE 使用 Windows x64。版本、目标文件名和校验值以 [`nodeRuntime.json`](../src/shared/openclaw/nodeRuntime.json) 为准。

| 下载地址                                                                          | 放置位置                                       |
| --------------------------------------------------------------------------------- | ---------------------------------------------- |
| [Windows x64](https://nodejs.org/dist/v24.22.1/node-v24.22.1-win-x64.zip)         | `cache/node/node-v24.22.1-win-x64.zip`         |
| [Windows ARM64](https://nodejs.org/dist/v24.22.1/node-v24.22.1-win-arm64.zip)     | `cache/node/node-v24.22.1-win-arm64.zip`       |
| [macOS x64](https://nodejs.org/dist/v24.22.1/node-v24.22.1-darwin-x64.tar.gz)     | `cache/node/node-v24.22.1-darwin-x64.tar.gz`   |
| [macOS ARM64](https://nodejs.org/dist/v24.22.1/node-v24.22.1-darwin-arm64.tar.gz) | `cache/node/node-v24.22.1-darwin-arm64.tar.gz` |
| [Linux x64](https://nodejs.org/dist/v24.22.1/node-v24.22.1-linux-x64.tar.gz)      | `cache/node/node-v24.22.1-linux-x64.tar.gz`    |
| [Linux ARM64](https://nodejs.org/dist/v24.22.1/node-v24.22.1-linux-arm64.tar.gz)  | `cache/node/node-v24.22.1-linux-arm64.tar.gz`  |
