insert into auth.users (id,email,raw_user_meta_data)
values ('a0000000-0000-0000-0000-000000000001','admin@example.test','{"full_name":"Test Admin"}');
update public.profiles set role='admin',active=true where id='a0000000-0000-0000-0000-000000000001';
