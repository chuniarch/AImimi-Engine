# Shaders

本目录保存 Games202 作业和 FFT 海面使用的 GLSL 源码。场景或材质通过 `ShaderModule` 提供着色器源码，WebGL1 后端负责程序编译、链接和缓存。

| 功能                             | 源码目录                                                           |
| -------------------------------- | ------------------------------------------------------------------ |
| HW1 阴影                         | `lighting/shadow/`                                                 |
| HW2 二阶 PRT、天空背景           | `prt/sphericalHarmonics/order2/`、`environment/cubemapBackground/` |
| G-buffer、延迟光照和屏幕空间光照 | `deferred/`                                                        |
| HW4 球体与环境光照               | `lighting/pbr/`、`environment/`                                    |
| FFT 海面                         | `water/fftOcean/`                                                  |

多数着色器由 TypeScript 通过 Vite 的 `?raw` 导入。HW2 通过 URL 读取 PRT 与背景着色器，路径集中在 [shaderPaths.ts](_config/shaderPaths.ts)。生产构建会把 `.vert` 与 `.frag` 复制到部署目录的 `shaders/` 下。

程序描述和设备实现分别见 [ShaderModule](../rendering/resources/ShaderModule.ts) 和 [WebGL1ProgramManager](../rendering/backend/webgl1/WebGL1ProgramManager.ts)。
