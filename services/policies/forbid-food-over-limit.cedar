// Food past its time limit (config, computed in code) is never dispatched,
// and a meal point must be able to take every portion.
forbid (
  principal is Dispatch::Ticket,
  action == Dispatch::Action::"allocate",
  resource is Dispatch::Supply
)
when {
  principal.runType == "food" &&
  (context.minutesSinceCooked >= context.maxFoodMinutes || resource.available < context.quantityNeeded)
};
