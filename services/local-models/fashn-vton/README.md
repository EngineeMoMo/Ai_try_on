# 本地照片试穿服务（FASHN VTON v1.5）

这是 [AI 试穿方案调研](../../../docs/tryon-options.md) 里选出来做**评估**的方案，实现了 [本地模型说明](../../../docs/local-ai.md) 定义的接口（`GET /health`、`POST /photo`）。

> **许可提醒**：默认的“平铺/挂拍”模式只用到试穿模型和姿态模型，按作者的说明都是 Apache-2.0。上游还配了一个人体解析模型（`fashn-human-parser`），它继承 NVIDIA SegFormer 许可，**仅限研究或评估**。默认模式不需要安装它，也不会加载它；只有衣物图是穿在人身上拍的（`YIXU_FASHN_GARMENT_TYPE=model`）才需要。详见调研文档里的“许可”一节。

## 目录

| 路径 | 说明 | 是否进版本库 |
|---|---|---|
| `server.py` | HTTP 服务（本项目写的） | 是 |
| `fashn_loader.py` | 从本地文件加载模型，不联网；默认模式用占位替身代替人体解析（本项目写的） | 是 |
| `garment_page.py` | 把纯色背景的衣物图铺到模型的 2:3 画布上，避免补出来的黑边被当成衣服（本项目写的） | 是 |
| `evaluate.py` | 用作者自带的示例图跑一遍并记录耗时和显存 | 是 |
| `requirements.txt` / `requirements-gpu.txt` | 默认模式需要的依赖 | 是 |
| `requirements-parser.txt` | 可选：只有 `model` 模式需要的人体解析依赖 | 是 |
| `verify_weights.py` | 按清单核对大小和 SHA256，并排好目录 | 是 |
| `tests/` | HTTP 层、衣物图画布、加载器和权重核对的测试（不需要显卡和权重） | 是 |
| `third-party/fashn-vton-1.5/` | 上游源码，固定提交见 `third-party/PINNED_COMMIT.txt` | 否 |
| `models/` | 权重（默认模式约 2.3 GB，加上人体解析约 2.5 GB）、下载清单和校验和 | 否 |
| `.venv/` | 独立的 Python 环境（CUDA 13.0 版 PyTorch） | 否 |
| `evaluation/` | 评估输出 | 否 |

## 从零搭建（Windows，Git Bash）

在 `services/local-models/fashn-vton` 目录运行。**不会改动系统环境。**

```bash
python -m venv .venv
.venv/Scripts/python.exe -m pip install --only-binary=:all: "pip==26.3" "setuptools==84.2.1"
.venv/Scripts/python.exe -m pip install --only-binary=:all: -r requirements-gpu.txt
.venv/Scripts/python.exe -m pip install -r requirements.txt
.venv/Scripts/python.exe -m pip check
```

只有要用 `model` 模式（衣物图是穿在人身上拍的，**仅限研究或评估**）时，再装这一份，并下载 `fashn-human-parser` 的权重：

```bash
.venv/Scripts/python.exe -m pip install -r requirements-parser.txt
```

上游源码（固定到评估时的提交）：

```bash
SHA=$(cat third-party/PINNED_COMMIT.txt)
curl -L -o src.tar.gz "https://api.github.com/repos/fashn-AI/fashn-vton-1.5/tarball/$SHA" && mkdir -p third-party && tar xzf src.tar.gz -C third-party && rm src.tar.gz
```

（解压出的目录名带提交前缀，需要改名为 `third-party/fashn-vton-1.5`。）

权重来自魔搭（ModelScope），因为这台机器连不上 HuggingFace。魔搭的副本是它的 `systemd` 账号同步的，**不是作者本人上传**；`models/modelscope-manifest.json` 记录了每个文件的大小和 SHA256（魔搭给出的值）。下载后核对（没有人体解析权重时会跳过它，这是正常的）：

```bash
.venv/Scripts/python.exe verify_weights.py
```

能连上 HuggingFace 时，请把 `models/SHA256SUMS.txt` 与作者在 HuggingFace 上公布的哈希对照一遍。

## 评估

```bash
.venv/Scripts/python.exe evaluate.py
```

默认使用作者自带的示例照片（随 Apache-2.0 代码发布）。示例里的衣物是穿在人身上的，所以这条命令需要人体解析；用自己的平铺或挂拍照片时加上 `--type flat-lay` 就不需要。结果和耗时在 `evaluation/`。**自己的照片请只用本人或已获得明确同意的人的照片。**

## 运行服务

```bash
.venv/Scripts/python.exe server.py
```

只监听 `127.0.0.1:9000`。再让主 API 指向它：

服务在解析上传之前只接收一项图片任务，覆盖上传、解码和生成全过程。繁忙时返回 `429` 和 `Retry-After: 3`，该请求没有开始生成；主 API 会明确提示繁忙。健康检查仍可响应。解码与生成在工作线程执行，异常会释放准入名额。不要通过增加同一 GPU 上的模型进程数绕过此限制；长时间运行和多类别效果需要另做验证。

```bash
YIXU_LOCAL_MODEL_URL=http://127.0.0.1:9000
```

可调环境变量：`YIXU_FASHN_STEPS`（默认 30 步）、`YIXU_FASHN_GUIDANCE`（1.5）、`YIXU_FASHN_SEED`（42）、`YIXU_FASHN_GARMENT_TYPE`（`flat-lay` 或 `model`，默认 `flat-lay`：衣橱里的衣物照片多是平铺或挂拍；穿在人身上的衣物图要用 `model`，需要先装 `requirements-parser.txt`）、`YIXU_MODEL_HOST` / `YIXU_MODEL_PORT`。绑定到非本机地址必须设置 `YIXU_LOCAL_MODEL_TOKEN`。

## 测试（不需要显卡）

在项目根目录：

```bash
PYTHONPATH=services/local-models/fashn-vton services/api/.venv/Scripts/python.exe -m pytest services/local-models/fashn-vton/tests -q
```
