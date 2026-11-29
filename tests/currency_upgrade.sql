\if :before_upgrade
insert into public.bills(workspace_id,name,amount,currency,category,due_date,recurrence)
select w.id,'Upgrade fixture '||x.code,x.amount,x.code,'Other',current_date,'Once-off' from public.workspaces w
cross join (values ('USD',12.34),('ZAR',145.67)) x(code,amount)
where w.owner_id='10000000-0000-4000-a000-000000000099' and w.kind='Personal';
\else
do $$begin
  if (select count(*) from public.bills where
       (name='Upgrade fixture USD' and currency='USD' and amount=12.34)
       or (name='Upgrade fixture ZAR' and currency='ZAR' and amount=145.67))<>2
     or not exists(select from public.accounts where name='Original wallet' and opening=30 and currency='USD')
     or not exists(select from public.movements where label='Original entry' and amount=17 and currency='USD') then
    raise exception 'Existing USD or ZAR history changed during the currency upgrade';
  end if;
end;$$;
\endif
