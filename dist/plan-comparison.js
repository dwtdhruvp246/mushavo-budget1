'use strict';

// Both comparison screens use this order. The public HTML can render the
// published defaults before it receives the live catalogue.
const planComparison = (() => {
  const labels = [
    'Finance analytics', 'Recurring payment schedules', 'Receipt and proof uploads',
    'Advanced reports', 'CSV export', 'Print and PDF reports', 'Member invitations',
    'Approval controls', 'Full audit history'
  ];
  const plans = {
    Free:     {features:labels.slice(0,3), item_limit:5,    included_seats:1},
    Personal: {features:labels.slice(0,6), item_limit:null, included_seats:1},
    Family:   {features:labels.slice(0,7), item_limit:null, included_seats:5},
    Business: {features:labels.slice(),    item_limit:null, included_seats:5}
  };
  function featureRows(plan, features) {
    const included = new Set(features);
    return labels.map(label => {
      const monthlyOnly = plan === 'Free' && !included.has(label) &&
        (label === 'CSV export' || label === 'Print and PDF reports');
      return {label, available: included.has(label) || monthlyOnly,
        scope: monthlyOnly ? 'Monthly bill breakdown only' : ''};
    });
  }
  function paymentInstructionsUrl(plan, cycle, currency) {
    const params = new URLSearchParams({topic:'Sales', request:'payment-instructions'});
    if (plan) params.set('plan',plan);
    if (cycle) params.set('cycle',cycle);
    if (currency) params.set('currency',currency);
    return '/contact?' + params;
  }
  const paidActivation = 'Review your invoice summary and get payment instructions before you pay outside Mushavo. Submit your payment reference. Paid access starts when the team approves the payment.';
  const annualNotice = {price:'Annual only',term:'Available with an annual subscription only.',action:'View annual pricing'};
  return {labels, plans, featureRows, paidActivation, paymentInstructionsUrl, annualNotice};
})();

if (typeof module !== 'undefined' && module.exports) module.exports = planComparison;
