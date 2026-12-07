# Floor and dual-rate staff can open a tournament and a table

`ROLE_ROUTE_ACCESS` let floor and dual-rate staff list tournaments and tables
but not open one: `/commander/td/...` and `/commander/table/...` were missing,
so the screen asked for a manager PIN. Both are added for those two roles only.
