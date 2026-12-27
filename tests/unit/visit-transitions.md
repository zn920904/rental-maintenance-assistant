# Transitions of the visit

## loading

- LOADED -> choosing
- LOADED (visit) -> booked
- LOADED (no times) -> stopped
- FAILED -> stopped, can retry
- STOPPED -> stopped

## choosing

- CHOOSE -> choosing, chosen

## choosing, chosen

- CHOOSE -> choosing, chosen
- HOLD -> choosing, holding

## choosing, holding

- HELD -> review
- TAKEN -> choosing
- FAILED -> choosing, chosen
- OUTDATED -> loading
- STOPPED -> stopped

## review

- CHANGE_TIME -> loading
- CONFIRM -> review, confirming

## review, confirming

- BOOKED -> booked
- FAILED -> review
- OUTDATED -> loading
- STOPPED -> stopped

## booked


## stopped, can retry

- RETRY -> loading

## stopped

