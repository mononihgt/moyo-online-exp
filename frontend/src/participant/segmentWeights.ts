export function parseWeightPercent(value: string): number | null {
  if (!/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > 100) return null;
  return parsed;
}

export function evenWeightPercentages(count: number): number[] {
  if (count <= 0) return [];
  return distributeEvenly(100, count);
}

export function redistributionForWeightEdit(
  baselineWeights: readonly number[],
  editedIndex: number,
  editedValue: number,
): number[] {
  const count = baselineWeights.length;
  if (count === 0) return [];
  if (count === 1) return [100];
  const result = new Array<number>(count).fill(0);
  result[editedIndex] = editedValue;
  const otherIndices: number[] = [];
  for (let index = 0; index < count; index += 1) {
    if (index !== editedIndex) otherIndices.push(index);
  }
  const allocations = allocateLargestRemainder(
    otherIndices.map((index) => baselineWeights[index]),
    100 - editedValue,
  );
  otherIndices.forEach((index, position) => {
    result[index] = allocations[position];
  });
  return result;
}

export function percentagesFromServerWeights(
  weights: number[],
): number[] {
  if (weights.length === 0) return [];
  if (weights.length === 1) return [100];
  if (weights.reduce((sum, weight) => sum + weight, 0) === 100) return weights;
  // 旧回合可能保存的是比例数值，例如 7 和 3。
  return allocateLargestRemainder(weights, 100);
}

export function formatEvenSharePercent(count: number): string {
  if (count <= 0) return "";
  const rounded = Math.round((100 / count) * 100) / 100;
  return `${rounded}%`;
}

function distributeEvenly(total: number, count: number): number[] {
  if (count <= 0) return [];
  if (total <= 0) return Array.from({ length: count }, () => 0);
  const base = Math.floor(total / count);
  const remainder = total - base * count;
  return Array.from(
    { length: count },
    (_, index) => base + (index < remainder ? 1 : 0),
  );
}

function allocateLargestRemainder(
  weights: readonly number[],
  total: number,
): number[] {
  if (weights.length === 0) return [];
  if (total <= 0) return weights.map(() => 0);
  const sum = weights.reduce((accumulator, value) => accumulator + value, 0);
  if (sum <= 0) return distributeEvenly(total, weights.length);
  const entries = weights.map((weight, index) => {
    const numerator = weight * total;
    return {
      index,
      base: Math.floor(numerator / sum),
      remainder: numerator % sum,
    };
  });
  let leftover =
    total - entries.reduce((accumulator, entry) => accumulator + entry.base, 0);
  const target = entries.map((entry) => entry.base);
  const order = [...entries].sort(
    (left, right) =>
      right.remainder - left.remainder || left.index - right.index,
  );
  for (let cursor = 0; leftover > 0 && cursor < order.length; cursor += 1) {
    target[order[cursor].index] += 1;
    leftover -= 1;
  }
  return target;
}
