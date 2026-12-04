// A pretend supplier (SIMULATED). It accepts an order and sends back a confirmation
// and an invoice number, like a real supplier's order desk would. Payment is a normal
// invoice (net 30). No money moves and nothing is sent anywhere.

export interface SupplierReply {
  confirmation: string;
  invoice_number: string;
  payment_terms: string;
  is_simulated: true;
}

let counter = 0;

export function sendOrderToMockSupplier(order: {
  order_id: string;
  supplier_id: string;
  part_id: string;
  quantity: number;
  total_usd: number;
  payment_terms: string | null;
}): SupplierReply {
  counter++;
  const stamp = new Date().toISOString().replace(/\D/g, "").slice(0, 14);
  return {
    confirmation: `${order.supplier_id} confirms ${order.quantity} x ${order.part_id} for $${order.total_usd} (order ${order.order_id}). SIMULATED.`,
    invoice_number: `SIM-INV-${stamp}-${counter}`,
    payment_terms: order.payment_terms ?? "Invoice, net 30",
    is_simulated: true,
  };
}
