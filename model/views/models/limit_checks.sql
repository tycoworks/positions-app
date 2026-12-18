-- Each requested trade's check: whether its side of the limit holds with it counted, and whether it
-- needs approval.
-- depends_on: {{ ref('record') }}
SELECT
  t.id,
  CASE WHEN t.quantity > 0 THEN l.available_to_buy >= 0 ELSE l.available_to_sell >= 0 END AS fits,
  abs(t.quantity * t.price) > l.approval_over AS needs_approval,
  l.approval_wait_seconds
FROM trades AS t
JOIN {{ ref('limits') }} AS l ON l.instrument_id = t.instrument_id
WHERE t.status = 'Requested'
