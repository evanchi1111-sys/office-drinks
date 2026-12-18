-- 升級 05：團的截止時間、彙總的「已付款」勾選
-- 已經在用的網站：到 Supabase → SQL Editor → New query → 貼上整份 → Run，執行一次就好（重複執行也沒關係）。
-- 還沒執行前，網站照常可用，只是不會出現「截止時間」和「已付款」。

alter table public.od_sessions add column if not exists deadline timestamptz;  -- null = 沒設截止時間
alter table public.od_orders add column if not exists paid boolean not null default false;

-- 設定／清除截止時間（跟「結束訂購」一樣不需要密碼）
create or replace function public.od_session_set_deadline(p_id text, p_deadline timestamptz)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if p_deadline is not null and (p_deadline < now() - interval '1 day' or p_deadline > now() + interval '60 days') then
    return public.od__fail('截止時間不合理，請重新選擇');
  end if;
  update public.od_sessions set deadline = p_deadline where id = p_id;
  if not found then return public.od__fail('找不到這個團'); end if;
  return jsonb_build_object('ok', true);
end $$;

-- 把某個人在這個團的訂單全部標成已付／未付（結束訂購後也能勾，收錢通常在之後）
create or replace function public.od_orders_set_paid(p_session text, p_name text, p_paid boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  update public.od_orders set paid = coalesce(p_paid, false)
  where session_id = p_session and name = left(btrim(coalesce(p_name, '')), 40);
  return jsonb_build_object('ok', true);
end $$;

grant execute on function public.od_session_set_deadline(text, timestamptz) to anon, authenticated;
grant execute on function public.od_orders_set_paid(text, text, boolean) to anon, authenticated;
