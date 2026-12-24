-- Used only by the member-password edge function (service role) to find the login that belongs to a team member.
create function public.member_login_target(p_member uuid)
returns table(email text, member_role text, active boolean, login_id uuid, ever_signed_in boolean)
language sql stable security definer set search_path to '' as $$
 select m.email, m.role::text, m.active, u.id, u.last_sign_in_at is not null
 from public.team_members m left join auth.users u on lower(u.email)=lower(m.email)
 where m.id=p_member
$$;
revoke all on function public.member_login_target(uuid) from public, anon, authenticated;
grant execute on function public.member_login_target(uuid) to service_role;
