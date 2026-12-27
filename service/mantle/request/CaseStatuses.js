// The statuses in which a customer service case, or an order change a customer asked for, is open: one on hold is. Every script that
// asks whether one is open reads them here; the requests of People, Maintenance and purchasing have sets of their own.
;({openStatuses: ["ReqSubmitted", "ReqReviewed", "ReqInProgress", "ReqWaitingCustomer", "ReqOnHold"]})
