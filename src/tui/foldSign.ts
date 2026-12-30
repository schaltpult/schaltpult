// The fold marker of every folding row: `▾` unfolded, `▸` folded, two
// columns wide with its space so wrapping and click targets do not move.

export const foldSign = (unfolded: boolean): string => (unfolded ? "▾ " : "▸ ");
