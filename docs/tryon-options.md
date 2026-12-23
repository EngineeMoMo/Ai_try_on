# AI 试穿方案调研（2026-11-22，2026-12-23 更新）

CatVTON 官方代码仓库已经不在了（见 [本地模型说明](local-ai.md) 顶部），所以重新调研了替代方案。每一条都标明来源，以及“已核实”还是“只是搜索结果里这么说”。

> **2026-12-23 更新：人体解析组件的许可问题已经绕开。** 默认的“平铺/挂拍”模式不再需要它，见结论第 2 条和“要特别说清楚的许可点”。

## 结论先说

1. **自己电脑上跑（自用、非商业）：最合适的是 FASHN VTON v1.5。** 它是 FASHN（我们已经接入的云试穿服务的那家公司）2026 年 2 月开源的模型：约 9.7 亿参数、权重约 2 GB、**不需要人体遮罩**、类别正好是 `tops / bottoms / one-pieces`（和我们定义的 `/photo` 接口一致）。代码和模型卡写的是 Apache-2.0。16 GB 显存按参数量看很宽裕（没有实测）。
2. **许可上的坑已经绕开（2026-12-23）：** 上游流程会加载一个“人体解析”小模型（`fashn-human-parser`，约 244 MB），它继承了 NVIDIA SegFormer 的许可，**仅限研究或评估**。实际测试发现，衣物图是平铺或挂拍时，它的结果从头到尾没有被用到。所以现在默认不安装、不加载它，生成的图和原来完全一样。只有把“穿在人身上的衣物图”当输入时才需要它，那时仍然只能用于评估。
3. **如果以后要向别人收费：不要自己部署这些开源模型**（怎么接入商业 API，见 [接入商业试穿API](commercial-api-integration.md)）（效果好的几乎都是非商用许可）。走**商用云 API**：我们已经实现了 FASHN 云 API；国内用户可以考虑阿里云百炼的 AI 试衣。
4. **权重怎么拿：** HuggingFace 这台机器仍连不上，但 **ModelScope（魔搭，阿里的模型平台）能连上，并且有 FASHN 这三个组件的副本**。副本是魔搭系统自动同步的，不是作者本人上传的，所以**拿到后要对照作者公布的哈希**，这一步现在做不了（需要 HuggingFace）。

## 评估结果（2026-11-22，已实测）

你选了“自用，下载评估”，所以已经在开发机上把 FASHN VTON v1.5 跑起来了。**这是一次可行性评估，不是画质验收**：只用了作者自带的示例照片（一位合成的模特）和项目自己的示意插画，**没有用真实的衣物照片，也没有用任何真人照片**。

**环境与来源**
- Windows 11、RTX 5070 Ti（16 GB，评估时已有约 2.5 GB 被别的程序占用）、Python 3.12.10、PyTorch 2.9.1+cu128。上游源码固定到提交 `7c0f10af3f91ad4048fe9729c470a13ef905d25a`（2026-02-01，来自 GitHub 的压缩包，没有 `git clone`）。
- 权重来自魔搭副本，共 15 个文件，**大小和 SHA256 全部与魔搭清单一致**（这只能说明下载没有损坏；**不能证明**和作者在 HuggingFace 上的文件一致，见上文）。四个主要文件的 SHA256：
  - `fashn-vton-1.5/model.safetensors`：`d6cd38286885bc29fa487ea9383f80ffeb95862e7747c630d42c5d3c05bdd35a`
  - `fashn-human-parser/model.safetensors`：`e43c8c8a9b04f28798f0a4630cf18caa2cdb27a0d454fae43a5716e6f7078244`
  - `DWPose/yolox_l.onnx`：`7860ae79de6c89a3c1eb72ae9a2756c0ccfbe04b7791bb5880afabd97855a411`
  - `DWPose/dw-ll_ucoco_384.onnx`：`724f4ff2439ed61afb86fb8a1951ec39c6220682803b4a8bd4f598cd913b1843`
- **Blackwell 兼容性（我之前担心的）：没有问题。** 这版 PyTorch 的 CUDA 内核包含 `sm_120`，小张量 bf16 运算和整个模型推理都正常。

**速度和显存**（输出都是 576×864 的 PNG）

| 设置 | 耗时 | 说明 |
|---|---|---|
| 20 步 | 约 15–16 秒 | 肉眼看和 30 步几乎一样（细节略有不同） |
| **30 步（默认）** | **约 22 秒**；第一次约 37 秒（含预热） | |
| 50 步 | 约 35–37 秒 | |

- 加载模型约 5.5 秒；加载后显存约 3.6 GB，推理峰值约 3.0 GB（PyTorch 统计）。**16 GB 的显卡绰绰有余**，还能同时开别的程序。
- 固定随机种子时，两次运行的输出**逐字节相同**（`cmp` 核对）。

**我看了输出图后的观察（主观，只看了这几张）**

| 输入 | 观察 |
|---|---|
| 作者示例：黑色印花 T 恤（穿在模特身上的衣物照）→ 示例模特 | 很自然：图案和文字保留，纹身、帽子、靴子、背景都没变，裤子没被改动 |
| 项目的针织衫插画（平铺风格）→ 上装 | 合理：变成了米白色针织衫 |
| 项目的牛仔裤插画 → 下装 | 合理：换成了蓝色裤子，鞋袜保留；裤脚形状有些不自然 |
| 项目的连衣裙插画 → 连衣裙 | **有瑕疵**：把裙子穿到了一位穿长裤的男模特身上，裙摆下面还露出原来的裤腿。这个测试组合本身就不合适，但说明“穿着不同类型的衣物时，原衣服会残留” |

**这次评估没有回答的问题**：真实的衣物照片（拍摄角度、光线、褶皱）效果如何；不同体型、肤色、姿势、手和脸的表现；人物照片质量差时会怎样。这些要你用自己的衣物照片和**本人（或已获明确同意的人）的照片**来评估。把照片放进一个文件夹，运行 `evaluate.py --person ... --garment ... --category ... --type flat-lay` 就能看到结果。

**评估中发现的问题（都已处理）**
1. 姿态检测用的 ONNX Runtime GPU 版现在针对 CUDA 13，而 PyTorch 是 CUDA 12.8 版，所以它会悄悄退回 CPU 并刷一堆错误。姿态检测在 CPU 上每张图约 1 秒，对总耗时没有影响，所以改成**明确使用 CPU 版**，不再刷错误。
2. 人体解析模型默认从 HuggingFace 下载（这台机器会失败）：已用包装方式改成读本地目录，**没有修改上游源码**，并设置了离线环境变量。
3. 上游流程总是加载人体解析模型。当时认为它的许可限制无法绕开；**2026-12-23 已解决**：平铺模式用一个占位替身代替它，见下文“要特别说清楚的许可点”。

**已经做好的集成**（`services/local-models/fashn-vton/`）
- `server.py`：实现本项目定义的 `GET /health`、`POST /photo`；只监听本机；上传有大小和像素限制并必须能解码；一次只生成一张；图片不落盘、不写日志；绑定非本机地址必须设置口令。`tests/` 里的测试不需要显卡。
- `e2e_through_api.py`：真实 API + 真实 worker + 真实模型服务，从上传到下载结果的完整任务，**12 项检查全部通过**，端到端约 23 秒；没有本人同意的提交被拒绝；**模型服务停掉后，API 显示“不可用”，新任务返回 503**，不会返回假结果。
- 衣物照片默认按“平铺/挂拍”处理（`YIXU_FASHN_GARMENT_TYPE=flat-lay`）；穿在人身上的衣物图要设为 `model`，并另外安装人体解析组件（仅限评估）。
- **上装和下装一起试（2026-12-23）**：先换下装，再在那张图上换上装，耗时约为单件的两倍。两种顺序都试过：先上后下时，腰部会露出一条原来的裤子；先下后上没有这个问题。裤脚和靴子之间仍会露出一点原来的裤子，背景也有轻微变化；单独试下装时也是这样，属于模型本身的局限。只用了一位合成模特和示意插画，没有用真实照片。
- **还没做**：开机自启和进程守护；穿搭台里的帽子、围巾、鞋子**不支持**试穿（模型只支持上装、下装、连衣裙）；应用里的衣物照片是否适合直接送入模型（背景、裁剪）要用真实照片试。

## 我们的约束

| 项目 | 情况 |
|---|---|
| 显卡 | RTX 5070 Ti，16 GB 显存（`nvidia-smi` 核实） |
| 网络 | 能访问：GitHub API、ModelScope、GHCR、阿里云百炼接口域名、FASHN 接口域名。**不能访问：HuggingFace、archive.org** |
| 使用场景 | 目前是家庭自用；但项目已经有账号、套餐和支付功能，如果以后要对外收费，许可要求会完全不同 |
| 接口 | 本项目定义的本地模型接口：`POST /photo`，输入人物图、衣物图、类别（`tops` / `bottoms` / `one-pieces`），返回 PNG/JPEG |

## 候选一览

### 自己部署的开源模型

| 方案 | 代码许可（已核实：读了仓库 LICENSE） | 显存/大小 | 要不要遮罩 | 权重在哪 | 对我们的意义 |
|---|---|---|---|---|---|
| **FASHN VTON v1.5** | Apache-2.0；模型卡也写 Apache-2.0；上游配套的人体解析模型“仅限研究或评估”，**默认模式已不需要它** | 972M 参数；try-on 权重 1.94 GB | **不需要**（默认无遮罩） | HuggingFace；**ModelScope 有副本** | 自用首选；商用见上 |
| Leffa | MIT | 未核实 | 需要（用 SCHP + DensePose 生成） | HuggingFace（ModelScope 上查不到） | 代码许可宽松；权重基于 VITON-HD、DressCode 数据集训练，这两个数据集的条款我**没读**，权重许可**未核实** |
| OmniTry | Apache-2.0 | **至少 28 GB 显存**（README 原文） | 不需要 | HuggingFace；ModelScope 有 | **我们的 16 GB 显卡跑不了**；而且依赖的 FLUX.1-Fill-dev 是**非商用**许可（核实：BFL 的 LICENSE-FLUX1-dev） |
| OOTDiffusion、IDM-VTON、FitDiT、Magic-TryOn、Voost | **CC BY-NC-SA 4.0（非商用）** | 未核实 | 各不相同 | HuggingFace | 自用可以；**不能商用** |
| ViViD（视频）、DCI-VTON | Apache-2.0、MIT | 未核实 | — | — | 较早的方案（2023–2024），效果和权重许可未评估；ViViD 是视频试穿 |
| CatVTON | 官方仓库已不在 | — | — | — | 见 [本地模型说明](local-ai.md) |

### 云 API（按张计费，不用自己的显卡）

价格都来自**搜索结果摘要，没有在官方页面核实**（阿里云的文档页是前端渲染，我这边读不到正文；其他站点是第三方评测）。**开通前请以官方页面为准。**

| 服务 | 价格（搜索结果） | 要点 | 对我们的意义 |
|---|---|---|---|
| **FASHN API**（已实现，见 `providers.py`） | 约 $0.075/张起（v1.6，1 credit/张）；失败不计费 | 官方 API，商用；数据保留政策在其文档的 “Data Retention & Privacy” 页，**我没读到** | 现成可用，需要账号和 API Key；境外处理 |
| **阿里云百炼 AI 试衣** `aitryon` / `aitryon-plus` | 0.20 元/张 / 0.50 元/张；赠送 400 张（90 天内）；失败不计费 | 支持上装、下装、连衣裙；**输入图必须是公网可访问的 http(s) 地址，不支持本地路径**；结果图链接 **24 小时**有效；百炼有 48 小时的临时存储，**但文档没说临时地址能不能用于试衣接口** | 国内可用、价格低；**但人物照片要先放到公网地址**，和我们“素材不公开”的设计冲突，需要单独设计（比如签名临时地址） |
| Google Vertex AI `virtual-try-on-001` | 约 $0.06/张（多个第三方都这么写，**官方价格页未确认**） | 需要 Google Cloud 项目；有来源称该接口计划 2027-01-20 下线（**只有一个来源，未核实**） | 国内访问不便，不优先 |
| Amazon Nova Canvas 虚拟试穿 | 约 $0.04–0.08/张（AWS 示例，**不是专门的试穿价**） | 部分区域可用；需要 AWS 账号 | 国内访问不便，不优先 |

## FASHN VTON v1.5 的详细情况

**已核实（来源：GitHub 仓库和 ModelScope 上的文件清单，2026-11-22）**
- 仓库 `fashn-AI/fashn-vton-1.5`：Apache-2.0，README 说明“最小推理代码”；模型卡：MMDiT 架构，972M 参数，**输出分辨率 576×864**，bf16，类别 `tops / bottoms / one-pieces`，支持“穿在模特身上的衣物图”和“平铺的衣物图”，默认无遮罩。论文页写着 “coming soon”，**效果没有同行评审，也没有我们自己的测试**。
- 默认模式需要前两样，`model` 模式三样都要：

| 组件 | 大小 | 许可 | ModelScope 副本 |
|---|---|---|---|
| try-on 权重 `model.safetensors` | 1,943,668,048 字节 | Apache-2.0 | `fashn-ai/fashn-vton-1.5`（sha256 前缀 `d6cd38286885bc29`） |
| DWPose 姿态模型（`yolox_l.onnx` 217 MB、`dw-ll_ucoco_384.onnx` 134 MB） | 约 351 MB | Apache-2.0（README 说明） | `fashn-ai/DWPose` |
| 人体解析 `fashn-human-parser`（SegFormer-B4 微调）；**只有 `model` 模式需要** | 256,146,352 字节 | **NVIDIA Source Code License for SegFormer：仅限研究或评估** | `fashn-ai/fashn-human-parser`（许可标为 other） |

  合计约 **2.5 GB**。
- 上游代码**总是**加载人体解析（`pipeline.py` 的构造函数加载它，推理时对人物图和衣物图都调用），但只有衣物图是“穿在人身上”时才读取它的结果。我们的加载器在平铺模式里换成一个占位替身：替身的结果一旦被读取就会报错，所以不会悄悄生成错误的图（2026-12-23 实测）。

**没有核实 / 风险**
- 作者官方发布的哈希：**拿不到**（需要 HuggingFace）。魔搭上的副本是 `systemd` 账号用 ModelScope SDK 同步的，**不是作者本人上传**；它大概率是原样复制，但我无法证明。
- 576×864 的输出分辨率比较低，实际画质要看你自己的照片。

## 要特别说清楚的许可点

NVIDIA 的 SegFormer 许可（读了 GitHub 上的 LICENSE 原文，3.3 条）：
> The Work and any derivative works thereof only may be used or intended for use non-commercially. … As used herein, “non-commercially” means for research or evaluation purposes only.

也就是说，它对“非商业”的定义是**仅限研究或评估**，比“个人使用”更窄，长期放在家里用也是灰色地带。

**现在的做法（2026-12-23）：默认不用它。**
- 在真实显卡上，禁止加载它的程序包和专用依赖后，针织衫、牛仔裤、连衣裙三个例子的结果与原来完全相同。
- 衣橱里的照片多是平铺或挂拍，走的就是这个默认模式。
- 只有设置 `YIXU_FASHN_GARMENT_TYPE=model`（衣物图是穿在人身上拍的）才会加载它，那时上面的限制仍然有效：评估可以，长期使用是灰色地带，对外提供服务或收费不行。
- 以前下载的解析权重还在 `services/local-models/fashn-vton/models/fashn-human-parser/`，默认模式不读它，要不要删由你决定。

剩下的试穿权重和姿态模型按作者的说明是 Apache-2.0。我不是律师，对外收费之前仍请自行确认。

相比之下，FLUX.1 [dev] 的非商用许可对“非商业”的写法宽得多，明确包含“个人娱乐、业余爱好项目”（读了 LICENSE 原文），但只要涉及收费或面向最终用户就不行（OmniTry 因为显存不够本来就不适用）。

## 各场景的建议

| 你的目标 | 建议 |
|---|---|
| **家里自用** | 用 FASHN VTON v1.5 的默认（平铺/挂拍）模式，约 2.3 GB 权重。人体解析的许可限制不再适用；还差用真实照片确认画质 |
| **不想折腾显卡和环境，按张付费可以** | 直接用已有的 FASHN 云 API，或评估阿里云百炼（国内便宜，但图片要公网地址） |
| **以后要向别人收费** | 首选**商用云 API**：有厂商支持和明确的服务条款。我们已有 FASHN 适配；阿里云百炼是第二个值得做的适配 |
| **要视频试穿** | 开源里只有 Apache-2.0 的 ViViD（较早）和非商用的 Magic-TryOn；没有成熟的宽松许可方案。不建议现在投入 |

## 要你决定的事

> **进展：** 第 1、2 项你已经决定了（只自用；同意下载评估），评估见上面的“评估结果”。第 3 项已解决（2026-12-23）：默认模式不再使用人体解析模型。

1. **目标是只自用，还是以后会收费？** 这决定能不能走自托管。
2. **同意我从 ModelScope 下载约 2.5 GB 做评估吗？** 它是魔搭的同步副本，不是作者本人上传，不是我之前说的“来源不明的镜像”，但也不是原始来源，所以需要你点头。我只会下载上面表里三个组件，记录大小和 SHA256，并且不覆盖任何现有环境（独立目录、独立虚拟环境）。
3. ~~人体解析的许可怎么处理？~~ 已解决，见上面的进展。

## 来源（均为 2026-11-22 读取）

- FASHN VTON v1.5 仓库与许可：<https://github.com/fashn-AI/fashn-vton-1.5>（`LICENSE`、`README.md`、`pyproject.toml`、`src/fashn_vton/pipeline.py`、`scripts/download_weights.py`）
- fashn-human-parser：<https://github.com/fashn-AI/fashn-human-parser>
- NVIDIA SegFormer 许可：<https://github.com/NVlabs/SegFormer/blob/master/LICENSE>
- ModelScope 副本：<https://modelscope.cn/models/fashn-ai/fashn-vton-1.5>、<https://modelscope.cn/models/fashn-ai/DWPose>、<https://modelscope.cn/models/fashn-ai/fashn-human-parser>
- Leffa（MIT）：<https://github.com/franciszzj/Leffa>；OmniTry（Apache-2.0，28 GB 显存）：<https://github.com/Kunbyte-AI/OmniTry>；FLUX.1 [dev] 许可：<https://github.com/black-forest-labs/flux/blob/main/model_licenses/LICENSE-FLUX1-dev>
- 非商用许可的仓库（读取了 LICENSE）：[OOTDiffusion](https://github.com/levihsu/OOTDiffusion)、[IDM-VTON](https://github.com/yisol/IDM-VTON)、[FitDiT](https://github.com/BoyuanJiang/FitDiT)、[Magic-TryOn](https://github.com/vivoCameraResearch/Magic-TryOn)、[Voost](https://github.com/nxnai/Voost)
- 阿里云百炼 AI 试衣（搜索结果摘要，页面正文未能读取）：<https://help.aliyun.com/zh/model-studio/outfitanyone-api>、<https://help.aliyun.com/zh/model-studio/aitryon-plus-api>、<https://help.aliyun.com/zh/model-studio/billing-for-outfitanyone>
- Google 与 AWS、FASHN API 价格（第三方摘要，**未在官方页面核实**）：<https://docs.fashn.ai/api-reference/tryon-v1-6>、<https://fashn.ai/products/api>
