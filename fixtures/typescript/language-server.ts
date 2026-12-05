export interface Order {
  customerId: string;
  total: number;
  coupon?: { percent: number };
}

export class OrderService {
  processOrder(order: Order): number {
    function applyDiscount(total: number): number {
      if (order.coupon) {
        return total * (1 - order.coupon.percent / 100);
      }
      return total;
    }

    const charge = (total: number): number => {
      return total;
    };

    return charge(applyDiscount(order.total));
  }

  listOrders(customerId: string): Order[] {
    return [];
  }
}

export function standalone(label: string): string {
  function nestedInStandalone(): string {
    return label.toUpperCase();
  }

  return nestedInStandalone();
}

export const arrowRoot = (x: number): number => {
  const innerArrow = (y: number): number => {
    return y + x;
  };
  return innerArrow(1);
};
