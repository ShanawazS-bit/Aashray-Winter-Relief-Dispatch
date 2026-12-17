// Meal points take food runs only, and food runs go only to meal points: food never fills a bed.
forbid (
  principal is Dispatch::Ticket,
  action == Dispatch::Action::"allocate",
  resource is Dispatch::Supply
)
when {
  (principal.runType == "food" && resource.kind != "meal_point") ||
  (principal.runType != "food" && resource.kind == "meal_point")
};
