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
  const paidActivation = 'Review your invoice summary, pay outside Mushavo, then submit your payment reference. Paid access starts after the team approves the payment.';
  return {labels, plans, featureRows, paidActivation};
})();

if (typeof module !== 'undefined' && module.exports) module.exports = planComparison;
