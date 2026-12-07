# Notes on Fourier Series

## Main idea

> Fourier series write a periodic function as a sum of sines and cosines.
> — [p. 1](../Fourier%20Series.pdf#page=1&ex=a1f3c9&color=yellow&rect=113,633,423,645)

Each coefficient is a projection: $a_n = \langle f, \cos nx\rangle / \pi$.

> Orthogonality is what makes these formulas work
> — [p. 1](../Fourier%20Series.pdf#page=1&ex=b72e04&color=green&rect=88,410,336,423)

Same trick as coordinates in $\mathbb{R}^n$ with an orthonormal basis:
$$
f = \sum_{n\in\mathbb{Z}} \langle f, e_n\rangle\, e_n, \qquad e_n = \frac{e^{inx}}{\sqrt{2\pi}} .
$$

## Unsorted

> This is the Gibbs phenomenon;
> — [p. 1](../Fourier%20Series.pdf#page=1&ex=c5d8e1&color=blue&rect=71,249,525,276)

The overshoot is about $0.0895$ of the jump. Check: does Fejér averaging fix it? (Yes, Theorem 2.)
