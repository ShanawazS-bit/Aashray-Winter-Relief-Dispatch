// Supply may be allocated to a ticket when it is open, in stock, close enough and still safe.
// Values such as distance and time left are computed in code and passed as context.
permit (
  principal is Dispatch::Ticket,
  action == Dispatch::Action::"allocate",
  resource is Dispatch::Supply
)
when {
  resource.active &&
  resource.available >= 1 &&
  context.distanceMeters <= 12000 &&
  context.secondsUntilUnsafe > 0
};
