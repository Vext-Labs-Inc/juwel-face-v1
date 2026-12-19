/* Return-from-checkout decisions for the Face upgrade sheet.
   The ?checkout= query is not payment. paid and pending come from
   GET /api/checkout?session_id= (Stripe status and payment_status) or from
   the signed-in account plan, which face-session reads from the entitlement
   store. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.JuwelUpgradeReturn = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  function planLabel(plan) {
    if (plan === "pro_monthly") return "Pro monthly";
    if (plan === "pro_yearly") return "Pro yearly";
    if (plan === "pro") return "Pro";
    return null;
  }

  function decide(input) {
    const src = input && typeof input === "object" ? input : {};
    const account = src.account && typeof src.account === "object" ? src.account : null;
    const status = src.status && typeof src.status === "object" ? src.status : null;
    const checkout = src.checkout == null ? "" : String(src.checkout);
    const signedIn = !!(account && account.name);
    const hasPlan = signedIn && account.plan === "pro";
    const sessionPaid = !!(status && status.paid === true);
    const paid = sessionPaid || hasPlan;
    const pending = !paid && !!(status && (status.pending === true || status.state === "open" || status.state === "pending"));
    const label = planLabel((status && status.plan) || (hasPlan ? "pro" : ""));
    const nextBilling = status && typeof status.next_billing_date === "string" && status.next_billing_date
      ? status.next_billing_date
      : null;
    let banner = "idle";
    let message = "";
    if (paid) {
      banner = "paid";
      const parts = ["You're on Pro."];
      if (label) parts.push(label + ".");
      if (nextBilling) parts.push("Next billing date " + nextBilling + ".");
      message = parts.join(" ");
    } else if (pending) {
      banner = "pending";
      message = "Confirming your payment.";
    } else if (checkout === "cancel") {
      banner = "cancel";
      message = "Checkout was canceled. Nothing was charged.";
    }
    const showCheckout = !paid && !pending;
    return {
      banner: banner,
      message: message,
      planLabel: paid ? label : null,
      nextBillingDate: paid ? nextBilling : null,
      showResume: showCheckout && (checkout === "cancel" || checkout === "success"),
      showStart: showCheckout,
      showPortal: hasPlan || (signedIn && sessionPaid),
    };
  }

  return { decide: decide, planLabel: planLabel };
});
