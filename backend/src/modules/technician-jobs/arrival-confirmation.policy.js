const ARRIVAL_REQUEST_STATUSES = new Set([
  'ASSIGNED', 'READY_FOR_REPAIR', 'IN_PROGRESS', 'DIAGNOSED_PENDING_QUOTATION', 'OUT_OF_WARRANTY',
]);

export function isArrivalConfirmationAvailable(visitStatus, requestStatus) {
  return ARRIVAL_REQUEST_STATUSES.has(requestStatus)
    && (visitStatus === 'SCHEDULED' || visitStatus === 'IN_PROGRESS');
}

export function isArrivalConfirmationPending(assignment, visitStatus, requestStatus) {
  return assignment.assignment_status === 'ACTIVE'
    && Boolean(assignment.travel_started_at && assignment.arrival_confirmation_requested_at)
    && !assignment.arrived_at
    && isArrivalConfirmationAvailable(visitStatus, requestStatus);
}
