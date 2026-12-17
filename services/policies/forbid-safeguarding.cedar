// Children and suspected trafficking go to a coordinator, never to volunteer dispatch.
forbid (
  principal is Dispatch::Ticket,
  action == Dispatch::Action::"allocate",
  resource is Dispatch::Supply
)
when { principal.safeguarding };
