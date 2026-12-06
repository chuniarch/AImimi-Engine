# AImimi Engine

> 前身 (formerly):Refactored Games202 Project。
> 把 GAMES202(实时高质量渲染)作业重构为模块化、可扩展的 WebGL 图形项目;
> 其中包含一个从频谱 (spectrum) 到着色 (shading) 端到端自研的**多层级 (cascade) FFT 海洋**。

![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)
![Vite](https://img.shields.io/badge/Vite-646CFF?logo=vite&logoColor=white)
![WebGL](https://img.shields.io/badge/WebGL-1.0-990000?logo=webgl&logoColor=white)
![Three.js](https://img.shields.io/badge/Three.js-000000?logo=three.js&logoColor=white)
![Vitest](https://img.shields.io/badge/Vitest-6E9F18?logo=vitest&logoColor=white)

![FFT Ocean](public/assets/screenshots/sunny-ocean-0degree.jpg)
![FFT Ocean](public/assets/screenshots/sunny-ocean-90degree.jpg)

## 这是什么 (Overview)

本项目是 GAMES202(GAMES 系列 · 闫令琪《现代计算机图形学入门:实时高质量渲染》)课程作业的重构版。重构后的作业位于 `src/scenes/games202/`,在此基础上重构出一套可复用的最小渲染引擎 (engine),并扩展了一条完整的 GPU FFT 海洋 (FFT Ocean) 渲染管线。

目标:从"能跑通作业"过渡到"引擎 (engine) + 场景 (scene)"分层、可维护、可扩展的工程结构。

## 技术亮点 (Highlights)

- **自研最小渲染引擎**:Engine 负责场景与帧循环，Renderer 按场景安装的 RenderPipeline 执行各个 Pass，WebGL1Backend 提交绘制。
- **GPU FFT 海洋全链路**:JONSWAP 频谱 (spectrum) → 实时频谱 (realtime spectrum) `h(k,t)` → GPU Stockham IFFT → packed assembly → 4 层 cascade → PBR 着色(Fresnel / Cook-Torrance / 次表面散射 (SSS) / 基于图像的光照 (IBL) / 雾 (fog) / 泡沫 (foam))。
- **GAMES202 作业重构**:实时阴影 (shadow)、预计算辐射传输 (PRT)、屏幕空间反射 (SSR)、Kulla-Conty 多次散射 BRDF。
- **离线工具链(内置外部框架)**:`lut-gen`(Kulla-Conty BRDF LUT 生成)与 `prt`(Nori 2 球谐 (SH) 预计算)为外部教学框架,内置仅为方便使用。
- **工程化**:TypeScript 严格类型、ESLint + Prettier(含 GLSL 格式化)、Vitest 单元测试 + Playwright e2e、Husky + commitlint + commitizen。

## 效果展示 (Showcase)

多层级 FFT 海洋 (FFT Ocean):

[![FFT Ocean](public/assets/screenshots/sunny-ocean-0degree.jpg)](public/assets/screenshots/sunny-ocean-web.mp4)

> ▶ 点击上图播放 FFT 海洋演示(mp4)

## 快速开始 (Quick Start)

前置:Node.js、支持 **WebGL 1.0** 的现代浏览器(项目显式启用了多个 WebGL 扩展)。

```bash
npm install
npm run dev        # 本地开发 (Vite)
npm run build      # 生产构建，Vite 插件同时复制着色器资源
npm run type-check # TypeScript 类型检查
npm run test:unit  # 单元与集成测试 (Vitest)
npx playwright install chromium  # 首次运行默认浏览器测试时，安装本项目版本对应的 Chromium
npm run test:browser             # 默认使用 Playwright 配套的 Chromium
```

要在这个项目里固定使用本机已安装的 Edge，在项目根目录创建或编辑 `.env.development.local`，加入这一行：

```dotenv
PLAYWRIGHT_CHANNEL=msedge
```

以后直接运行 `npm run test:browser`。要切回配套的 Chromium，删去这一行或将值留空，再重新启动测试。`.env.development.local` 已被 Git 忽略。终端或 CI 中显式设置的同名变量优先；如果以前在当前终端执行过 `export PLAYWRIGHT_CHANNEL=msedge`，先执行 `unset PLAYWRIGHT_CHANNEL`，就会重新按文件配置选择浏览器。

### FLIP 箱中溃坝

运行 `npm run dev`，在开发服务器地址后打开 `/flip.html`。示例支持暂停、单步和复位。

从 [显示帧入口](src/scenes/particles/flipDamBreak/main.ts) 的 `advance()` 进入 [FlipSolver3D.step()](src/simulation/flip/FlipSolver3D.ts)，再读 [压力投影](src/simulation/flip/PressureProjection.ts) 和 [网格采样](src/simulation/flip/FaceField.ts)。[场景工厂](src/scenes/particles/createFlipDamBreakScene.ts) 将同一粒子池接到求解器和 ParticleNode。

### 离线工具子项目(可选)

`lut-gen` 与 `prt` 是 C++ 子项目(各自带 CMake),**仅在需要重新生成 BRDF LUT / PRT 预计算数据时**才构建;主程序运行不依赖现场编译它们。二者均为外部公开教学框架,内置到仓库只为使用方便。

## 架构总览 (Architecture)

以 Games202 或 FFT 海面的一帧为例，入口通过 Engine 安装场景、相机和 Pass 列表。FLIP 页面使用自己的求解时钟，调用同一个 Renderer。

```text
Engine 的 requestAnimationFrame 回调
  └─ Engine.render(frame) → Renderer.render(view)
       ├─ RenderListBuilder.build(view)
       └─ RenderPipeline.execute(context)
            └─ 各 RenderPass.execute(context)
                 └─ WebGL1Backend 提交绘制
```

FFT 海洋管线的端到端细节见 [docs/fft-ocean-pipeline.md](docs/fft-ocean-pipeline.md)。

## 场景与模块 (Scenes & Modules)

| 场景             | 内容                                |
| ---------------- | ----------------------------------- |
| `games202/hw1`   | 实时阴影（深度贴图与硬阴影）        |
| `games202/hw2`   | 预计算辐射传输 (PRT),球谐 (SH) 光照 |
| `games202/hw3`   | Cave 场景与屏幕空间光照             |
| `games202/hw4`   | Kulla-Conty 多次散射 BRDF + IBL     |
| `water/fftOcean` | 多层级 cascade FFT 海洋             |
| `environment`    | 天空盒 (skybox) / 背景              |
| `particles`      | FLIP 溃坝与粒子显示                 |

主页使用 `?scene=games202` 打开作业菜单。三个海面入口分别是 `?scene=ocean`（开阔海面）、`?scene=ocean-swell`（低日照涌浪）和 `?scene=ocean-navy`（深蓝风浪）。

渲染器和 Pass 位于 `src/rendering/`，海洋与 FLIP 求解代码分别位于 `src/simulation/ocean/` 和 `src/simulation/flip/`。

## 目录结构 (Project Structure)

```text
src/        引擎与场景源码
tests/      单元 / 集成测试
public/     静态资源(贴图、模型、截图)
docs/       项目级文档
scripts/    工程脚本(构建、文档索引)
lut-gen/    BRDF LUT 离线生成(外部框架,C++)
prt/        PRT 球谐预计算(Nori 2,外部框架,C++)
```

## 文档地图 (Documentation Map)

- [docs/learning-path.md](docs/learning-path.md) — 推荐的代码阅读顺序(从引擎到 FFT)
- [docs/fft-ocean-pipeline.md](docs/fft-ocean-pipeline.md) — FFT 海洋端到端数据流与各阶段职责
- [docs/fft-ocean-theory.md](docs/fft-ocean-theory.md) — 理论、数学↔代码映射、落地陷阱
- [docs/CONVENTIONS.md](docs/CONVENTIONS.md) — 命名 / 提交 / 目录约定
- [docs/INDEX.md](docs/INDEX.md) — 全量文档索引(自动生成)

踩坑复盘 (postmortem):

- [src/simulation/ocean/fft/postmortem-fft-axis-misalignment.md](src/simulation/ocean/fft/postmortem-fft-axis-misalignment.md) — FFT 纹理轴 / 世界轴错位

当前着色器入口见 [Shaders](src/shaders/README.md)。

## 开发约定 (Conventions)

- 提交信息遵循 Conventional Commits。想省事用 `npm run commit`(交互式选单);手写也行,CI 会校验。
- PR 采用 Squash 合并,**PR 标题**即主干提交信息,故标题须符合规范。详见 [CONTRIBUTING.md](CONTRIBUTING.md)。
- 文档命名、目录组织见 [docs/CONVENTIONS.md](docs/CONVENTIONS.md)。
- 代码风格:ESLint + Prettier(含 `prettier-plugin-glsl`);提交前由 Husky + lint-staged 校验。

## License & 致谢 (Acknowledgements)

本仓库为**个人学习用途**的 GAMES202 作业重构。

- 课程:GAMES202《现代计算机图形学入门:实时高质量渲染》(闫令琪 / GAMES)。
- `prt/` 基于 Wenzel Jakob 的 [Nori 2](https://wjakob.github.io/nori/)(EPFL Advanced Computer Graphics)。
- `lut-gen/` 基于 GAMES202 课程提供的 Kulla-Conty BRDF LUT 生成框架。

内置的外部子项目版权归原作者所有,各自遵循其原始许可协议。
