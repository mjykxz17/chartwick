package outcome

import (
	"cmp"
	"math"
	"slices"
)

type weighted struct{ v, w float64 }

// sample is the moves of one place in the day, some of which count for less.
type sample []weighted

// tiny is less than any difference between two moves that means something.
const tiny = 1e-12

func (s sample) total() (w float64) {
	for _, x := range s {
		w += x.w
	}
	return w
}

// sizes is the sample without the signs.
func (s sample) sizes() sample {
	out := make(sample, len(s))
	for i, x := range s {
		out[i] = weighted{math.Abs(x.v), x.w}
	}
	return out
}

// below is the share of s under v; what equals it counts half.
func (s sample) below(v float64) float64 {
	n := 0.0
	for _, x := range s {
		switch {
		case math.Abs(x.v-v) <= tiny:
			n += x.w / 2
		case x.v < v:
			n += x.w
		}
	}
	return n / s.total()
}

// up is the share of s above 0.
func (s sample) up() float64 {
	n := 0.0
	for _, x := range s {
		if x.v > 0 {
			n += x.w
		}
	}
	return n / s.total()
}

// quantile is the smallest value that has the share q of s at or under it.
func (s sample) quantile(q float64) float64 {
	sorted := slices.SortedFunc(slices.Values(s), func(a, b weighted) int { return cmp.Compare(a.v, b.v) })
	want, n := q*s.total()-1e-9, 0.0
	for _, x := range sorted {
		if n += x.w; x.w > 0 && n >= want {
			return x.v
		}
	}
	return sorted[len(sorted)-1].v
}

func median(x []float64) float64 {
	x = slices.Sorted(slices.Values(x))
	n := len(x)
	return (x[(n-1)/2] + x[n/2]) / 2
}
