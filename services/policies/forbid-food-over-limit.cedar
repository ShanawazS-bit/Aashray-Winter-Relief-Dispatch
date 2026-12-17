// A meal point must be able to take every portion. (The pickup window is checked in code.)
forbid (
  principal is Dispatch::Ticket,
  action == Dispatch::Action::"allocate",
  resource is Dispatch::Supply
)
when {
  principal.runType == "food" &&
  resource.available < context.quantityNeeded
};
