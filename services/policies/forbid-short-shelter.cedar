// A shelter must have a bed for everyone in the group: never split a group across shelters.
forbid (
  principal is Dispatch::Ticket,
  action == Dispatch::Action::"allocate",
  resource is Dispatch::Supply
)
when { resource.kind == "shelter_bed" && resource.available < context.quantityNeeded };
