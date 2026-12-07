-- AFTER creating TWO confirmed email/password users in Authentication > Users.
-- Copy this file to setup.local.sql (gitignored); fill UUIDs locally.
-- Never commit the filled file. Run only in Supabase SQL Editor.
do $$
declare
  v_vova uuid := 'REPLACE_WITH_VOVA_USER_UUID';
  v_olya uuid := 'REPLACE_WITH_OLYA_USER_UUID';
  v_list uuid := gen_random_uuid();
begin
  if v_vova = v_olya then raise exception 'Two different users required'; end if;
  -- Deliberately fails if either account is already assigned; safe against accidental reassignment.
  insert into public.shopping_members(user_id,list_id,display_name) values
    (v_vova,v_list,'Вова'), (v_olya,v_list,'Оля');
end $$;
