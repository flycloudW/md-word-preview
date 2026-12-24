# 第二章 边值问题与正则化反演建模示例

本章以经典静电边值问题与离散线性反演为例，演示跨平台纸面编辑器的多行方程组、曲面积分、行内公式、学术三线表与插图修改标签功能。

## 2.1 控制方程与边界条件

在静态无源各向同性介质区域 $\Omega \subset \mathbb{R}^3$ 内，电场强度 $\mathbf{E}(\mathbf{r})$、电位移矢量 $\mathbf{D}(\mathbf{r})$ 与标量电势 $\varphi(\mathbf{r})$ 满足如下静态麦克斯韦方程组，如式(2-1)所示：

$$
\begin{cases}
\nabla \times \mathbf{E}(\mathbf{r}) = \mathbf{0} \\
\nabla \cdot \mathbf{D}(\mathbf{r}) = 0 \\
\mathbf{E}(\mathbf{r}) = -\nabla \varphi(\mathbf{r}) \\
\mathbf{D}(\mathbf{r}) = \varepsilon_0 \varepsilon_r(\mathbf{r}) \mathbf{E}(\mathbf{r})
\end{cases}
\tag{2-1}
$$

其中，$\varepsilon_0 = 8.854 \times 10^{-12}\ \text{F/m}$ 为真空介电常数，$\varepsilon_r(\mathbf{r})$ 为空间相对介电常数分布。联立式(2-1)消去场矢量可得广义拉普拉斯方程：

$$
\nabla \cdot \left[\varepsilon_0 \varepsilon_r(\mathbf{r}) \nabla \varphi(\mathbf{r})\right] = 0, \qquad \mathbf{r} \in \Omega
\tag{2-2}
$$

在介质交界面 $\Gamma_{\text{int}}$ 上满足电势与法向通量连续条件，边界激励施加狄利克雷条件：

$$
\begin{cases}
\left.\varphi(\mathbf{r})\right|_{\Gamma_i} = V_i \\
\left.\varphi(\mathbf{r})\right|_{\Gamma_k} = 0, \quad k \neq i
\end{cases}
\tag{2-3}
$$

利用高斯定理，第 $i$ 激励边界与第 $j$ 检测边界间的互电容 $C_{ij}$ 由曲面积分给出：

$$
C_{ij} = -\frac{1}{V_i} \iint_{\Gamma_j} \varepsilon_0 \varepsilon_r(\mathbf{r}) \nabla \varphi_i(\mathbf{r}) \cdot \mathrm{d}\mathbf{S}
\tag{2-4}
$$

当激励边界总数为 $N_e$ 时，独立互电容通道数满足 $M = N_e(N_e - 1)/2$。

## 2.2 线性化灵敏度与正则化求解

在一阶微扰假设下，归一化观测向量 $\mathbf{y} \in \mathbb{R}^M$ 与离散参数向量 $\mathbf{x} \in \mathbb{R}^N$ 满足线性模型 $\mathbf{y} = \mathbf{A}\mathbf{x} + \mathbf{e}$，其中 $\mathbf{A} \in \mathbb{R}^{M \times N}$ 为灵敏度矩阵，$\mathbf{e} \sim \mathcal{N}(\mathbf{0}, \sigma^2 \mathbf{I})$ 为测量噪声。

采用带 $\ell_1$ 与 $\ell_2$ 混合正则化的目标函数求解病态反问题：

$$
\hat{\mathbf{x}} = \arg\min_{\mathbf{x} \ge \mathbf{0}} \left\{ \frac{1}{2} \|\mathbf{A}\mathbf{x} - \mathbf{y}\|_2^2 + \lambda_1 \|\mathbf{x}\|_1 + \frac{\lambda_2}{2} \|\mathbf{L}\mathbf{x}\|_2^2 \right\}
\tag{2-5}
$$

对应的近端梯度迭代更新格式写为式(2-6)：

$$
\mathbf{x}^{(k+1)} = \operatorname{prox}_{\eta \lambda_1 \|\cdot\|_1 + \iota_{\ge 0}}\!\left(\mathbf{x}^{(k)} - \eta \left[\mathbf{A}^\top(\mathbf{A}\mathbf{x}^{(k)} - \mathbf{y}) + \lambda_2 \mathbf{L}^\top\mathbf{L}\mathbf{x}^{(k)}\right]\right)
\tag{2-6}
$$

![图2-1 公开示例系统流程示意图](sample_fig.svg)

图2-1 公开示例系统正演与反演求解流程示意图

表2-1 不同正则化策略的示例数值对比

| 算法名称 | 相对误差 $\text{RE}$ | 相关系数 $\text{CC}$ | 单次耗时 (ms) |
| :--- | :---: | :---: | :---: |
| 线性反投影 (LBP) | $0.421$ | $0.684$ | $1.2$ |
| Tikhonov 正则化 | $0.285$ | $0.812$ | $8.5$ |
| 近端稀疏展开 | $0.146$ | $0.931$ | $14.3$ |

由表2-1可见，引入结构先验与非负约束后，误差 $\text{RE}$ 与相关性 $\text{CC}$ 均有明显改善。
