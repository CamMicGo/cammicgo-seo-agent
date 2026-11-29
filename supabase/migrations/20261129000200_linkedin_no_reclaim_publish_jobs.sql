-- A claimed comment, reply or reaction is never handed out again after 90 s (it could be published twice).
do $$
begin
 execute replace(pg_get_functiondef('public.cmg_claim_linkedin_job'::regproc), $q$not in ('send','invite','attach')$q$, $q$not in ('send','invite','attach','comment_post','reply_comment','react')$q$);
end $$;
