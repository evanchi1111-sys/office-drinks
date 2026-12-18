-- 升級 06：開團時設定「同仁自費」或「由某位同仁請客」
-- 已經在用的網站：到 Supabase → SQL Editor → New query → 貼上整份 → Run，執行一次就好（重複執行也沒關係）。
-- 還沒執行前，網站照常可用，只是不會出現「請客／自費」的選項。

alter table public.od_sessions add column if not exists treat_by text;  -- null = 同仁自費；有名字 = 這個人請客

-- 設定／改回自費（跟「截止時間」一樣不需要密碼）
create or replace function public.od_session_set_treat(p_id text, p_name text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_name text := nullif(left(btrim(coalesce(p_name, '')), 40), '');
begin
  update public.od_sessions set treat_by = v_name where id = p_id;
  if not found then return public.od__fail('找不到這個團'); end if;
  return jsonb_build_object('ok', true);
end $$;

grant execute on function public.od_session_set_treat(text, text) to anon, authenticated;
