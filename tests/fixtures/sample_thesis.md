# 第一章 通用科学论文排版与公式渲染示例

本章以经典状态空间估计、傅里叶分析与注意力机制等通用教科书公式为例，演示跨平台 Markdown 仿 Word 纸面编辑器的多行方程组、积分、三线表与外挂图片修改标签功能。

## 1.1 离散线性状态空间模型

考虑离散时间线性动态系统，第 $k$ 步的状态向量 $\mathbf{x}_k \in \mathbb{R}^n$、控制输入 $\mathbf{u}_k \in \mathbb{R}^m$ 与观测向量 $\mathbf{z}_k \in \mathbb{R}^p$ 满足如下方程组，如式(1-1)所示：

$$
\begin{cases}
\mathbf{x}_k = \mathbf{F}_k \mathbf{x}_{k-1} + \mathbf{B}_k \mathbf{u}_k + \mathbf{w}_k \\
\mathbf{z}_k = \mathbf{H}_k \mathbf{x}_k + \mathbf{v}_k \\
\mathbf{w}_k \sim \mathcal{N}(\mathbf{0}, \mathbf{Q}_k), \quad \mathbf{v}_k \sim \mathcal{N}(\mathbf{0}, \mathbf{R}_k)
\end{cases}
\tag{1-1}
$$

其中，$\mathbf{F}_k$ 为状态转移矩阵，$\mathbf{B}_k$ 为控制输入矩阵，$\mathbf{H}_k$ 为观测矩阵，零均值高斯白噪 $\mathbf{w}_k$ 与 $\mathbf{v}_k$ 的协方差分别为 $\mathbf{Q}_k$ 和 $\mathbf{R}_k$。卡尔曼滤波的先验协方差预测 $\mathbf{P}_{k|k-1}$ 与最优增益 $\mathbf{K}_k$ 写为式(1-2)与式(1-3)：

$$
\mathbf{P}_{k|k-1} = \mathbf{F}_k \mathbf{P}_{k-1|k-1} \mathbf{F}_k^\top + \mathbf{Q}_k
\tag{1-2}
$$

$$
\mathbf{K}_k = \mathbf{P}_{k|k-1} \mathbf{H}_k^\top \left( \mathbf{H}_k \mathbf{P}_{k|k-1} \mathbf{H}_k^\top + \mathbf{R}_k \right)^{-1}
\tag{1-3}
$$

## 1.2 频域积分与缩放点积注意力

对于绝对可积信号 $f(t) \in L^1(\mathbb{R})$，连续傅里叶变换及其逆变换定义如下，角频率 $\omega = 2\pi \nu$：

$$
\hat{f}(\omega) = \int_{-\infty}^{+\infty} f(t) e^{-j\omega t}\,\mathrm{d}t, \qquad f(t) = \frac{1}{2\pi} \int_{-\infty}^{+\infty} \hat{f}(\omega) e^{j\omega t}\,\mathrm{d}\omega
\tag{1-4}
$$

在序列建模中，给定查询矩阵 $\mathbf{Q} \in \mathbb{R}^{L \times d_k}$、键矩阵 $\mathbf{K} \in \mathbb{R}^{L \times d_k}$ 与值矩阵 $\mathbf{V} \in \mathbb{R}^{L \times d_v}$，缩放点积注意力由式(1-5)给出：

$$
\operatorname{Attention}(\mathbf{Q}, \mathbf{K}, \mathbf{V}) = \operatorname{softmax}\!\left(\frac{\mathbf{Q}\mathbf{K}^\top}{\sqrt{d_k}}\right)\mathbf{V}
\tag{1-5}
$$

当训练损失 $\mathcal{L}(\theta)$ 采用学习率 $\eta_t > 0$ 与权重衰减 $\lambda > 0$ 的目标函数时，迭代 $T$ 步的参数 $\theta_t$ 更新满足式(1-6)：

$$
\theta_{t+1} = \theta_t - \eta_t \left( \nabla_\theta \mathcal{L}(\theta_t) + \lambda \theta_t \right), \qquad t = 0, 1, \dots, T-1
\tag{1-6}
$$

![图1-1 md-word-preview 跨平台架构示意图](sample_fig.svg)

图1-1 跨平台本地核心、离线公式渲染与多端 MCP 联动架构示意图

表1-1 不同数学公式与排版渲染模式特性对比

| 渲染路径 | 启动耗时 (ms) | 大括号/积分保真度 | 依赖要求 |
| :--- | :---: | :---: | :--- |
| 离线 Temml (MathML) | $< 5$ | 原生 `Cambria Math` | 仅浏览器内置 |
| 离线 KaTeX 兜底 | $< 10$ | 高兼容 Web 字体 | 零外部网络 |
| Word / LibreOffice | $1500 \sim 4000$ | 100% 真实分页 | 本机办公套件 |

由表1-1可知，纸面编辑模式兼顾毫秒级交互速度与近似真 Word 排版效果，适合日常迭代写作；定稿前可一键切换真文档预览核对精确页码。
