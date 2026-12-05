class OrderService:
    def process_order(self, order):
        def apply_discount(total):
            if order.coupon:
                return total * (1 - order.coupon / 100)
            return total

        return apply_discount(order.total)

    def list_orders(self, customer_id):
        return []
