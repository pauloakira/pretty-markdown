# The heat equation

Heat spreads from warm regions to cold ones. On a rod of length $L$, the temperature
$u(x,t)$ obeys

$$
\frac{\partial u}{\partial t} = \alpha \, \frac{\partial^2 u}{\partial x^2},
\qquad 0 < x < L,\; t > 0,
$$

where $\alpha > 0$ is the thermal diffusivity. With the ends held at zero,
$u(0,t) = u(L,t) = 0$, and an initial profile $u(x,0) = f(x)$.

## Separation of variables

Try $u(x,t) = X(x)\,T(t)$. Substituting and dividing by $\alpha X T$ gives

$$
\frac{T'(t)}{\alpha\,T(t)} = \frac{X''(x)}{X(x)} = -\lambda .
$$

The boundary conditions force $X(x) = \sin\!\left(\frac{n\pi x}{L}\right)$ with
$\lambda_n = \left(\frac{n\pi}{L}\right)^2$, so each mode decays like
$e^{-\alpha \lambda_n t}$.

## The solution

Summing the modes,

$$
u(x,t) = \sum_{n=1}^{\infty} b_n \,
\sin\!\left(\frac{n\pi x}{L}\right)
e^{-\alpha \left(\frac{n\pi}{L}\right)^2 t},
\qquad
b_n = \frac{2}{L}\int_0^L f(x)\,\sin\!\left(\frac{n\pi x}{L}\right)dx .
$$

High frequencies die out fastest: after a short time only the first few terms matter,
which is why heat flow *smooths* any initial profile.

## Energy

The energy $E(t) = \tfrac12\int_0^L u^2\,dx$ never grows:

$$
E'(t) = \int_0^L u\,u_t\,dx = \alpha\int_0^L u\,u_{xx}\,dx
      = -\alpha \int_0^L u_x^2\,dx \;\le\; 0 .
$$

| Quantity | Symbol | Units |
|---|---|---|
| Temperature | $u$ | K |
| Diffusivity | $\alpha$ | m²/s |
| Rod length | $L$ | m |

> **Next:** the same method on a disk leads to Bessel functions $J_0(k r)$.
