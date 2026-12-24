-- Synthetic age boundaries for the disposable runner. Use labels instead of
-- database IDs. The runner separately checks the real read-only query against
-- the migrated schema before substituting these temporary tables.
set time zone 'Africa/Harare';
set datestyle='ISO, YMD';
create temp table closures(id text,kind text,status text,workspace_id text,created_at date);
create temp table closure_events(request_id text,action text,at timestamptz);
create temp table workspaces(id text,owner_id text);
create temp table tickets(id text,status text,created_at timestamptz);
create temp table ticket_messages(ticket_id text,created_at timestamptz);
create temp table enquiries(id text,status text,topic text,created_at timestamptz);
create temp table invoices(id text,status text,created_at timestamptz,payment_date date,reviewed_at timestamptz);
insert into closures values
  ('historic','account','Completed',null,'2010-01-01'),
  ('recent','workspace','Completed','linked','2010-01-01'),
  ('cancelled','account','Cancelled',null,'2010-01-01'),
  ('transfer','transfer','Completed','active','2010-01-01');
insert into closure_events values
  ('historic','Scheduled','2010-01-01'),('historic','Completed','2012-02-28 23:00:00+00'),
  ('recent','Scheduled','2010-01-01'),('recent','Completed',current_date-1),
  ('cancelled','Cancelled','2010-01-02'),('transfer','Completed','2010-01-20');
insert into workspaces values ('linked',null),('detached',null),('active','owner');
insert into tickets values ('old','Closed','2010-01-01'),('reply','Closed','2010-01-01'),
  ('open','Open','2010-01-01');
insert into ticket_messages values ('old','2011-04-02'),('reply',current_date-1);
insert into enquiries values ('support','Closed','Support','2010-01-01'),
  ('privacy','Closed','Privacy','2010-01-01');
insert into invoices values ('approved','Approved','2010-01-01','2010-01-03','2010-01-04'),
  ('later','Approved','2010-01-01','2010-01-02',current_date-10),
  ('declined','Declined','2010-01-01','2010-01-02','2010-01-03');
