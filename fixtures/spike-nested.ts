/**
 * Sidenote rendering spike fixture.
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
