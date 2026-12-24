# 本地照片模型：核实结果与部署门槛

> ## ⚠️ 2026-11-22 重要更新：CatVTON 官方代码仓库已不在原地址
> 本文下面“已从官方源码核实”的内容，是**此前**从 `https://github.com/Zheng-Chong/CatVTON` 读到的。现在（2026-11-22，通过 GitHub API 查询）：
> - 该仓库返回 **404**，作者账号下只剩 `Zheng-Chong/CatVTON-Page`，它的 README 只有 580 字节，写明“这是论文的官方项目页，只提供项目概览和论文链接”。
> - 该仓库最近两次提交（2026-11-12）的说明是 “Retain paper project page only” 和 “Use neutral project page description”：作者主动把仓库收缩成了只保留论文页。**原因不明，我不做猜测。**
> - 因此：**没有官方源码可以审查或锁定提交**；**原来的许可声明无法再在官方位置复核**；HuggingFace 上的权重（`zhengchong/CatVTON`）是否还在，这台机器连不上 HuggingFace，**无法确认**。
> - 网上还有第三方复刻（例如 ComfyUI 封装），它们的 GitHub 许可字段多为空。**不要把来源不明或许可不清的复刻接入本项目。**
>
> 其他开源方案的许可线索见 [许可清单](licenses.md) 的“CatVTON 之外的候选”：效果较好的几个（OOTDiffusion、IDM-VTON 等）代码也是 CC BY-NC-SA 4.0（非商用），许可宽松的（ViViD、DCI-VTON）是较早的方案，效果未评估。
>
> **2026-11-22 已完成替代方案调研：见 [AI 试穿方案调研](tryon-options.md)。** 结论：自用首选 FASHN VTON v1.5（无遮罩、约 2.3 GB、Apache-2.0）；它配套的人体解析模型仅限研究或评估，2026-12-23 起默认模式不再需要它；对外收费首选商用云 API。
>
> 下一步需要你来决定（见 [待办清单](todo.md) 的 P2）：等作者重新发布并明确许可、联系作者取得许可，或者重新选型一个许可清楚的试穿方案。在此之前，本文的部署步骤**不要执行**。已验证的 PyTorch/Blackwell 事实和本项目定义的 `/health`、`/photo` 接口仍然有效，与具体模型无关。

## 当前状态
**2026-11-22 更新：已评估运行 FASHN VTON v1.5（不是 CatVTON）。** 权重（约 2.5 GB）来自魔搭副本，大小和 SHA256 已核对魔搭的清单；用作者自带的示例图在 RTX 5070 Ti 上实际生成过图片，也通过了真实 API + worker 的端到端任务。实现和复现步骤见 `services/local-models/fashn-vton/README.md`，结果见 [AI 试穿方案调研](tryon-options.md) 的“评估结果”。仍然**没有假模型服务**：没有启动模型服务时试穿入口显示“不可用”。下面的 CatVTON 内容只是历史记录，不要照着执行。

（以下是更早时的记录）RTX 5070 Ti 约16GB显存已通过 `nvidia-smi` 核实。

## 已从官方源码核实
- CatVTON 的 `requirements.txt` 锁定 `torch==2.4.0`、`torchvision==0.19.0`，并且diffusers来自Git分支而非固定release。不能原样装到5070 Ti后声称支持Blackwell。
- PyTorch官方2.7发布说明介绍了Blackwell/CUDA 12.8支持；官方CUDA 12.8索引确有Windows `cp312-cp312-win_amd64` wheels（含2.8/2.9系列）。这只证明运行包存在，不证明CatVTON兼容性已测试。
- `app.py` 加载 `booksforcharlie/stable-diffusion-inpainting`、`zhengchong/CatVTON`，自动mask需要DensePose与SCHP权重。
- `model/pipeline.py` 还需要 `stabilityai/sd-vae-ft-mse`，默认启用安全检查器；不能只下载attention权重就启动。
- 推理入口接受人物、服装和mask。手工mask可用于定位推理兼容问题，但不能冒充已经完成自动人物分割。
- CatVTON项目采用CC BY-NC-SA 4.0。基座、VAE和预处理的许可还需分别核查；不适合默认商业发布。

## 实际阻塞
本次访问 `https://huggingface.co/api/models/zhengchong/CatVTON` 连接超时；没有获得经过核实的权重版本、清单和校验。GitHub网页偶发超时，但官方GitHub API可以读源码。未转向来源不明的权重镜像，未改变系统代理、证书或网络配置。

因此未执行盲目的多GB下载，也没有安装旧torch去污染全局环境。视频权重不在已确认的下载范围内。

## 网络恢复后的执行顺序
1. 在独立目录审查并锁定官方源码提交；记录代码/基座/VAE/attention/DensePose/SCHP来源与许可。
2. 在D盘创建独立模型venv与cache，安装已核实的Blackwell运行包组合。先运行CUDA小张量测试，确认架构和CUDA kernel确实支持5070 Ti。
3. 只获取照片必要权重，不下载数据集或视频权重，记录实际大小与SHA256。
4. 用已授权的官方样例分别测试手工mask推理与自动mask预处理，记录峰值显存、耗时和真实输出。
5. 接入本项目定义的私有模型接口；只有模型成功加载才可报告ready。
6. 人工检查人物、衣物颜色/图案/轮廓、肢体和非目标区域。任何未通过项明确记录，不将结果解释为真实尺码。

## 已定义的本地模型接口（不是已部署服务）
`GET /health`：

```json
{"ready": false, "modes": ["photo_tryon"], "reason": "模型尚未加载"}
```

`POST /photo`：multipart `person`、`garment`、`category`（`tops`/`bottoms`/`one-pieces`），成功返回PNG/JPEG字节。类别分别映射CatVTON `upper`/`lower`/`overall`。限制图片大小与像素、单GPU串行、localhost绑定。模型服务不可直接公开到公网。

衣物图的来路：抠过图的衣服（透明背景）由接口铺成白底，四周留 6% 白边；其他照片原样传入，背景和长宽比都不固定。如果你接的模型会自己补边，请先用背景本身的颜色把图铺成模型要的比例：FASHN VTON 用黑色补边，黑边曾被当成衣服的一部分（见 [AI 试穿方案调研](tryon-options.md) 的“衣物图的黑边”一条）。

上装和下装一起试不需要模型服务做任何改动：worker 先用下装调用一次，再把得到的图当作人物图、用上装调用一次。

后端用 `YIXU_LOCAL_MODEL_URL` 指向实际服务，主动检查ready。不配置或连接失败时，衣橱正常，试穿不可用。

## 来源
- https://github.com/Zheng-Chong/CatVTON
- https://api.github.com/repos/Zheng-Chong/CatVTON/contents/requirements.txt
- https://api.github.com/repos/Zheng-Chong/CatVTON/contents/app.py
- https://api.github.com/repos/Zheng-Chong/CatVTON/contents/model/pipeline.py
- https://api.github.com/repos/Zheng-Chong/CatVTON/contents/model/cloth_masker.py
- https://pytorch.org/blog/pytorch-2-7/
- https://download.pytorch.org/whl/cu128/torch/
- https://huggingface.co/zhengchong/CatVTON
