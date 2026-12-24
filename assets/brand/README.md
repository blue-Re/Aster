# Aster 品牌资产

**Aster** 取自“星（aster）”，主标记是一枚暖琥珀色四角星芒，落在深墨玻璃圆角方形中。它对应 Aster 的定位：本地优先、过程可见、把模型、工具、记忆和知识收束到同一个工作台。

## 文件

| 文件 | 用途 |
| --- | --- |
| `aster-mark.svg` | 透明底星芒主标记，适合文档、头像和水印 |
| `aster-logo-dark.svg` | 深色背景横版 Logo |
| `aster-logo-light.svg` | 浅色背景横版 Logo |
| `aster-icon-mac.svg` | macOS 图标母版（预留透明安全边距与投影） |
| `aster-icon-win.svg` | Windows / Web 图标母版（更满的圆角方形） |

## 配色

- 暖琥珀：`#E3A869`（界面主强调色）
- 星芒高光：`#FFE7C0` → `#F0B777` → `#D27D3E`
- 深墨玻璃：`#272C38` → `#151821` → `#090B10`

## 平台产物

- macOS：`apps/desktop/build/icon.icns`（16–1024，共 10 个 iconset 表示）
- Windows：`apps/desktop/build/icon.ico`（16 / 24 / 32 / 48 / 64 / 128 / 256，共 7 档）
- 通用 / 浏览器：`apps/desktop/build/icon.png`、`apps/web/public/favicon.*`、`apple-touch-icon.png`

## 重新生成

在 macOS 上执行（依赖系统自带 `sips` 与 `iconutil`）：

```bash
pnpm brand:build
```

请保留图标四周的透明区域，不要拉伸星芒、改变发光结构或把玻璃底色替换成纯色；浅色背景请使用 `aster-logo-light.svg`，深色背景使用 `aster-logo-dark.svg`。
