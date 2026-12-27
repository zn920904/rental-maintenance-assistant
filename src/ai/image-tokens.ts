import type { Size } from "@/domain/image";

// Claude reads an image in squares of 28 pixels, one token each. These are the limits of the default
// model, Claude Haiku 4.5; newer models read more detail. A larger image is made smaller by Claude.
const SQUARE = 28;
const MAX_EDGE = 1568;
const MAX_TOKENS = 1568;

const squares = (side: number) => Math.ceil(side / SQUARE);
const fits = ({ width, height }: Size) =>
  squares(Math.max(width, height)) * SQUARE <= MAX_EDGE && squares(width) * squares(height) <= MAX_TOKENS;

// The size at which the model sees the image, and about how many tokens that costs.
export function imageTokens(original: Size): Size & { tokens: number } {
  const long = Math.max(original.width, original.height);
  const scaled = (edge: number): Size => {
    const side = (value: number) => (value === long ? edge : Math.max(1, roundHalfEven((value * edge) / long)));
    return { width: side(original.width), height: side(original.height) };
  };
  // The longest edge that still fits
  let low = 1;
  let high = long;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (fits(scaled(middle))) low = middle;
    else high = middle - 1;
  }
  const seen = scaled(low);
  return { ...seen, tokens: squares(seen.width) * squares(seen.height) };
}

function roundHalfEven(value: number) {
  const down = Math.floor(value);
  if (value - down !== 0.5) return Math.round(value);
  return down % 2 === 0 ? down : down + 1;
}
