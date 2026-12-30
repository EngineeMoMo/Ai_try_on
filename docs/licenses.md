# 许可核查清单

更新于 2026-12-30（内置款式和示例模特的图片换成了 AI 生成的，见“项目自带素材”）。目的：接入模型或对外发布前，每个组件的来源、许可和限制都有据可查。

**状态说明**：✅ 已核实（来自包元数据或官方源码页面，注明出处）；❓ 待核实（联网后到官方页面确认，**不要凭印象填写**）；⛔ 有限制。

本文是技术核查记录，不是法律意见。需要商业发布时，请让懂的人复核。

## 一、本项目依赖（已核实：包自带的许可元数据）

### 前端（`apps/mobile`）
| 包 | 版本 | 许可 |
|---|---|---|
| @dcloudio/uni-app、uni-app-plus、uni-components、uni-h5、vite-plugin-uni | 3.0.0-5030920261208003 | Apache-2.0 |
| vue | 3.5.46 | MIT |
| zod | 4.6.7 | MIT |
| @noble/ciphers | 1.3.0 | MIT |
| @noble/hashes | 1.8.0 | MIT |
| 开发依赖：typescript（Apache-2.0）、vite、vitest、vue-tsc、@vue/tsconfig、@types/node（MIT）、@dcloudio/types（Apache-2.0） | | |
| 开发依赖：axe-core（无障碍自动化扫描，**仅用于测试，不进入发布的应用**） | 4.14.1 | MPL-2.0（包元数据；未修改其源码，仅在测试里原样注入页面） |
| 开发依赖：eslint、@eslint/js、eslint-plugin-vue、typescript-eslint、globals（代码检查，**不进入发布的应用**） | 10.17.0 / 10.0.1 / 10.13.0 / 8.76.0 / 17.15.0 | MIT（包元数据） |
| 开发依赖（项目根目录）：marked（把 `docs/` 的文档转成官网里的网页，**只在生成时用，官网页面里没有它的代码**） | 18.4.2 | MIT（包元数据） |

### 后端（`services/api`）
| 包 | 版本 | 许可 |
|---|---|---|
| fastapi | 0.168.3 | MIT |
| starlette | 1.11.1 | BSD-3-Clause |
| pydantic | 2.14.4 | MIT |
| uvicorn | 0.58.0 | BSD-3-Clause |
| pillow | 13.0.0 | MIT-CMU |
| python-multipart | 0.0.37 | Apache-2.0 |
| httpx / httpx2 | 0.29.0 / 2.18.1 | BSD-3-Clause |
| 测试：pytest、anyio | 9.2.0 / 4.16.0 | MIT |

这只覆盖直接依赖。传递依赖的许可未逐个核查（❓）；发布前建议用许可扫描工具生成完整清单。

### 本机模型服务（`services/local-models/fashn-vton`）
只列 2026-12-25 升级时动到的四个包（装好以后读的包元数据）。PyTorch、torchvision 和各个模型见第二节；这个环境里其余的包没有逐个核查（❓）。

| 包 | 版本 | 许可 |
|---|---|---|
| filelock | 4.3.0 | MIT |
| transformers（只有 `model` 模式才装） | 5.25.0 | Apache-2.0 |
| kernels（transformers 从 5.25.0 起必须带，2026-12-25 新增） | 0.19.3 | Apache-2.0 |
| tomlkit（kernels 需要，2026-12-25 新增） | 0.15.3 | MIT |

### 项目自带素材
- **28 件内置款式和 4 位示例模特**（`apps/mobile/src/static/catalog/*.webp`、`apps/mobile/src/static/models/*.webp`）：2026-12-30 在开发用的电脑上用 Z-Image-Turbo 生成。模型由 Tongyi-MAI（阿里巴巴）发布，**Apache-2.0**（✅ 2026-12-30 读取从发布方页面 <https://modelscope.cn/models/Tongyi-MAI/Z-Image-Turbo> 下载的模型卡片，每个文件按页面给出的 SHA-256 核对过）。没有用任何商品图、品牌图案或真人照片；描述里要求不带文字和商标，模特是不存在的成年人。模型只在生成图片时用，不进入应用、安装包和镜像。做法见 [内置图片的来源和重做方法](pictures.md)。官网 `site/assets/garments/*-cut.webp` 是其中抠图的副本。❓ AI 生成的图片能不能主张版权，各地规定不同，没有核实；这里只确认生成它们的模型允许这样用。
- **标志**（`apps/mobile/src/static/brand/*.svg`）：本项目自己画的，没有用任何字体的字形。各种尺寸的应用图标由 `tools/assets/create-icons.mjs` 从同一张图生成。早先的 `tools/assets/create-pwa-icons.py` 已经不用。
- **界面图标**（`apps/mobile/src/components/icons.ts`）：大部分取自腾讯的 [TDesign 图标](https://github.com/Tencent/tdesign-icons)（npm 包 `tdesign-icons-svg` 0.4.8，**MIT**），只抄了用到的路径，没有把整个包装进应用。衣架、上衣、洗衣盆、收纳盒，以及放大镜里的加号和减号是本项目画的。许可原文在 `apps/mobile/src/static/licenses/tdesign-icons.txt`，会随应用一起发布。
- **字体**：只用系统自带的，不附带任何字体文件。
- **测试用的衣服插画**（`apps/mobile/e2e/fixtures/garments/*.svg`）：早先的示例插画，本项目自制，现在只用于测试，不进入应用。

### 商店名称
应用里出现“京东”“天猫”“淘宝”“亚马逊”，只用来说明链接通向哪里；没有使用它们的标志，也没有和它们合作。以后接入联盟接口时，名称、标志和商品图的用法要按各家当时的规则来，见 [挑衣服与去商店购买](shopping.md)。

## 二、AI 模型组件（接入前必须逐项核实）

| 组件 | 来源 | 许可 | 状态 | 备注 |
|---|---|---|---|---|
| CatVTON 代码与权重 | https://github.com/Zheng-Chong/CatVTON | 此前核实为 CC BY-NC-SA 4.0 | ⛔ **现在无法复核** | 2026-11-22 查询：该仓库返回 404，作者只保留了论文项目页 `CatVTON-Page`（2026-11-12 提交 “Retain paper project page only”）。许可声明已无法在官方位置再确认；HuggingFace 权重是否还在也无法确认（连不上）。见 [本地模型说明](local-ai.md) 顶部。**在作者重新发布并写明许可之前，不要使用，也不要使用许可不清的第三方复刻** |
| NVIDIA SegFormer 许可（`fashn-human-parser` 继承） | https://github.com/NVlabs/SegFormer/blob/master/LICENSE | **仅限研究或评估**（3.3 条原文：“non-commercially” means for research or evaluation purposes only） | ⛔ 已核实（2026-11-22） | 比“个人使用”更窄。**2026-12-23 起默认不安装、不加载**，只有 `YIXU_FASHN_GARMENT_TYPE=model` 才用；见 [试穿方案调研](tryon-options.md) |
| FLUX.1 [dev]（OmniTry 依赖） | https://github.com/black-forest-labs/flux/blob/main/model_licenses/LICENSE-FLUX1-dev | FLUX.1 [dev] Non-Commercial License v1.1.1 | ⛔ 已核实（2026-11-22） | 非商用，明确包含个人娱乐和业余项目；收费或面向最终用户不行 |
| DWPose / YOLOX（FASHN VTON 用） | FASHN README 与 ModelScope 副本 | Apache-2.0 | ✅ 按 FASHN README 与副本的模型卡（未读原仓库 LICENSE） | |
| 基座：`booksforcharlie/stable-diffusion-inpainting` | HuggingFace | ❓ | 待核实（连不上 HuggingFace） | 这是第三方镜像。它源自 Stable Diffusion 的 inpainting 版本；原始 CompVis Stable Diffusion 仓库的 LICENSE 是 **CreativeML Open RAIL-M**（2026-11-22 读取 GitHub 上的 LICENSE 原文：带**使用限制**的许可，不是普通开源许可）。这个镜像本身的许可没有核实；runwayml 的原仓库在 GitHub 上也查不到 |
| VAE：`stabilityai/sd-vae-ft-mse` | HuggingFace | ❓ | 待核实 | `model/pipeline.py` 需要 |
| 安全检查器 | 随 diffusers 管线 | ❓ | 待核实 | 默认启用，不要关闭；权重的许可需在 HuggingFace 上确认 |
| DensePose | https://github.com/facebookresearch/detectron2 （`projects/DensePose`） | **Apache-2.0** | ✅ 代码已核实（2026-11-22，GitHub 上的 LICENSE） | 这是代码许可；**DensePose 权重和训练数据另有条款，未核实** |
| SCHP | https://github.com/GoGoDuck912/Self-Correction-Human-Parsing | **MIT** | ✅ 代码已核实（2026-11-22，GitHub 上的 LICENSE） | 权重按所用数据集（如 ATR、LIP、Pascal-Person-Part）各有条款，未核实 |
| diffusers | https://github.com/huggingface/diffusers | **Apache-2.0** | ✅ 已核实（2026-11-22，GitHub 上的 LICENSE） | CatVTON 当时锁定的是某个 Git 分支，原仓库已不可查，无法记录具体提交 |
| PyTorch | https://github.com/pytorch/pytorch | 自定义的 BSD 风格许可（GitHub 标为 “Other”，LICENSE 文件由多段版权声明组成） | ⚠️ 已读到文件，**未逐条核对条款** | 发布前请读 LICENSE 全文 |
| torchvision | https://github.com/pytorch/vision | **BSD-3-Clause** | ✅ 已核实（2026-11-22） | CUDA 12.8 的运行包存在不等于与任何模型兼容 |

### 云服务（可选）
| 服务 | 要确认的内容 | 状态 |
|---|---|---|
| FASHN | 使用条款、价格、失败是否计费、数据是否用于训练、保留期限、是否有删除途径、境外处理 | ❓ 隐私说明里引用了其公开声明，但**未做付费验收**，请在开通前再读一遍当前条款 |

## 二·一、CatVTON 之外的候选（2026-11-22 只读取了许可，**没有评估效果、没有下载、没有试用**）
GitHub 上能找到的主流开源试穿项目，仓库里 LICENSE 文件的开头如下（来源：GitHub API 读取的 LICENSE 原文）：

| 项目 | 类型 | 代码许可 | 对本项目的含义 |
|---|---|---|---|
| levihsu/OOTDiffusion | 照片 | CC BY-NC-SA 4.0 | 非商用 |
| yisol/IDM-VTON | 照片 | CC BY-NC-SA 4.0 | 非商用 |
| vivoCameraResearch/Magic-TryOn | 视频 | CC BY-NC-SA 4.0 | 非商用 |
| nxnai/Voost | 照片（双向） | CC BY-NC-SA 4.0 | 非商用 |
| alibaba-yuanjing-aigclab/ViViD | **视频** | **Apache-2.0** | 代码许可宽松；论文是 2024 年的较早方案，效果和权重许可未核实 |
| bcmi/DCI-VTON-Virtual-Try-On | 照片 | **MIT** | 代码许可宽松；2023 年的较早方案，效果和权重许可未核实 |
| fashn-AI/tryondiffusion | 照片 | **MIT** | 这是 TryOnDiffusion 论文的非官方复现，不一定带可用的预训练权重，未核实 |
| rlawjdghek/StableVITON、zengjianhao/CAT-DM 等 | 照片 | GitHub 上没有 LICENSE 文件 | **没有许可 ≠ 可以随便用**，默认保留所有权利，需联系作者 |
| **fashn-AI/fashn-vton-1.5** | 照片，无遮罩 | **Apache-2.0**（代码与模型卡）；上游配套的 `fashn-human-parser` 继承 NVIDIA SegFormer 许可：仅限研究或评估，**默认模式已不需要它** | 详见 [试穿方案调研](tryon-options.md)：默认模式不受这条限制；`model` 模式仍只能用于评估 |
| Kunbyte-AI/OmniTry、franciszzj/Leffa | 照片 | Apache-2.0、MIT | OmniTry 要 28 GB 显存且依赖非商用的 FLUX.1-Fill-dev；Leffa 的权重（基于 VITON-HD、DressCode 训练）许可未核实 |

要点：
- **当前较强的开源方案，代码几乎都是“非商用”许可。** 自用（家庭、非商业）可以；如果以后要向别人收费或作为服务提供，就不能直接用它们。本项目现在已经有账号、套餐和支付功能，如果目标是对外提供服务，这一点要尽早决定。
- 上表只是**代码**许可。权重在 HuggingFace 等处，常常有另外的条款，而这台机器连不上，所以**一个都没核实**。
- “许可宽松”不等于“效果能用”。宽松许可的那几个是较早的方案，是否满足要求需要实际试，而试用要先能下载权重。
- 选型时的决定项：① 只自用还是要商用；② 要照片还是视频；③ 能否接受较早方案的效果；④ 愿不愿意联系作者取得授权。

## 三、核实时记录什么
每个 ❓ 在确认后补全：官方页面链接、查看日期、许可名称与版本、是否允许商用、是否要求署名/相同方式共享、有无额外使用政策（如禁止用途）。下载权重时同时记录文件大小和 SHA256。

## 三·一、2026-11-22 这次核实了什么（以及没能核实什么）
- 能访问：GitHub API（只读取了许可元数据和 LICENSE 文本）。**不能访问**：HuggingFace、archive.org、raw.githubusercontent.com，所以所有放在 HuggingFace 上的模型权重和许可页都**没有核实**。
- 代码许可（SCHP、detectron2、diffusers、torchvision）已核实；模型权重的许可是另一回事，需要逐个看权重所在页面。
- 最关键的发现：CatVTON 官方代码仓库已被作者收缩为论文页，见上表第一行。

## 四、结论（当前）
- **自用、非商业**：项目自身依赖的许可都允许；**CatVTON 本身现在不可用也无法复核许可**，不要接入。
- **商业发布或对外提供服务**：**不能**直接使用 CatVTON。需要更换为许可允许商用的方案，或取得授权；并完成上表所有 ❓。
- 生成的试穿图仅供视觉参考，不保证尺码与面料；使用本人或获得明确同意的人像。
