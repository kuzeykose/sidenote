export interface SpikeBlockSpec {
  id: string;
  needle: string;
  summary: string;
  detail: string;
}

export const SPIKE_FIXTURE_MARK = 'Sidenote rendering spike fixture';

export const SPIKE_FIXTURE_SOURCE = `/**
 * ${SPIKE_FIXTURE_MARK}.
 * Nested processOrder > applyDiscount, charge;
 * listOrders is a same-depth sibling.
 */

export function processOrder(order: Order): Receipt {
  const items = order.items.filter((item) => {
    return item.qty > 0;
  });

  function applyDiscount(total: number): number {
    if (order.coupon) {
      return total * (1 - order.coupon.percent / 100);
    }
    return total;
  }

  function charge(total: number): Receipt {
    return gateway.charge(order.customerId, total);
  }

  const subtotal = items.reduce((sum, item) => {
    return sum + item.price * item.qty;
  }, 0);
  return charge(applyDiscount(subtotal));
}

export function listOrders(customerId: string): Order[] {
  return db.orders.findMany({ where: { customerId } });
}

export interface Order {
  customerId: string;
  coupon?: { percent: number };
  items: { price: number; qty: number }[];
}

type Receipt = { ok: true };

declare const gateway: {
  charge(id: string, total: number): Receipt;
};
declare const db: {
  orders: { findMany(query: unknown): Order[] };
};
`;

export const SPIKE_BLOCK_SPECS: SpikeBlockSpec[] = [
  {
    id: 'processOrder',
    needle: 'export function processOrder',
    summary: 'Takes an order, discounts it, and charges the customer.',
    detail:
      'Filters zero-qty line items, applies coupon math, then charges.\nNaming follows the checkout vocabulary in this module.\nInputs: Order with items, optional coupon, customerId.',
  },
  {
    id: 'applyDiscount',
    needle: 'function applyDiscount',
    summary: 'Applies the coupon percent when one is present.',
    detail:
      'Multiplies the running total by (1 − percent/100) when a coupon exists.\npercent is a 0–100 figure, not a fraction.\nInputs: the pre-discount total.',
  },
  {
    id: 'charge',
    needle: 'function charge',
    summary: 'Sends the discounted total to the payment gateway.',
    detail:
      'Forwards customerId and the already-discounted total.\nDoes not retry or log; the gateway owns that.\nInputs: customerId from the order, discounted total.',
  },
  {
    id: 'listOrders',
    needle: 'export function listOrders',
    summary: 'Loads every stored order for this customer id.',
    detail:
      'Thin wrapper around the orders table filter.\nNo pagination in this fixture.\nInputs: customerId.',
  },
];

export interface LocatedSpikeBlock {
  id: string;
  startLine: number;
  endLine: number;
  depth: number;
  summary: string;
  detail: string;
  firstLineChars: number;
  lastLineChars: number;
}

export function locateSpikeBlocks(
  source: string,
  specs: readonly SpikeBlockSpec[] = SPIKE_BLOCK_SPECS,
  tabSize = 4,
): LocatedSpikeBlock[] {
  const found: Array<LocatedSpikeBlock & { depth: number }> = [];

  for (const spec of specs) {
    const range = findBraceBlock(source, spec.needle);
    if (!range) {
      continue;
    }
    found.push({
      id: spec.id,
      startLine: range.startLine,
      endLine: range.endLine,
      depth: 0,
      summary: spec.summary,
      detail: spec.detail,
      firstLineChars: visibleCount(lineAt(source, range.startLine), tabSize),
      lastLineChars: visibleCount(lineAt(source, range.endLine), tabSize),
    });
  }

  return found.map((block) => ({
    ...block,
    depth: found.filter(
      (other) =>
        other.id !== block.id &&
        other.startLine <= block.startLine &&
        other.endLine >= block.endLine &&
        !(other.startLine === block.startLine && other.endLine === block.endLine),
    ).length,
  }));
}

export function findBraceBlock(
  source: string,
  needle: string,
): { startLine: number; endLine: number } | undefined {
  const idx = source.indexOf(needle);
  if (idx < 0) {
    return undefined;
  }
  const brace = source.indexOf('{', idx);
  if (brace < 0) {
    return undefined;
  }
  let depth = 0;
  let end = brace;
  for (let i = brace; i < source.length; i++) {
    const char = source[i];
    if (char === '{') {
      depth += 1;
    } else if (char === '}') {
      depth -= 1;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  return {
    startLine: source.slice(0, idx).split('\n').length - 1,
    endLine: source.slice(0, end).split('\n').length - 1,
  };
}

function lineAt(source: string, line: number): string {
  return source.split('\n')[line] ?? '';
}

function visibleCount(text: string, tabSize: number): number {
  let count = 0;
  for (const char of text) {
    count += char === '\t' ? tabSize - (count % tabSize) : 1;
  }
  return count;
}
