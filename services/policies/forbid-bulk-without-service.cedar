// Bulk vessels go only where there is the headcount and the utensils to serve them at once.
forbid (
  principal is Dispatch::Ticket,
  action == Dispatch::Action::"allocate",
  resource is Dispatch::Supply
)
when { principal.packaging == "BULK_VESSELS" && !resource.servesBulk };
