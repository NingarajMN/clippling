import "server-only";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { createAdminClient, createClient } from "@/lib/supabase/server";
import type { CreditLedgerEntry, DashboardData, Job, Profile } from "@/lib/types";

const FREE_TIER_CREDITS = 30;

/** Returns the verified user (validated against Supabase Auth) or null. */
export async function getUser(): Promise<User | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) return null;
  return data.user;
}

/**
 * Loads the user's profile, creating it if the signup trigger hasn't run
 * (e.g. accounts created before the trigger existed).
 */
export async function getOrCreateProfile(
  user: Pick<User, "id" | "email">,
  admin: SupabaseClient = createAdminClient(),
): Promise<Profile> {
  const { data, error } = await admin
    .from("profiles")
    .select("id, email, plan_tier, credits_remaining")
    .eq("id", user.id)
    .maybeSingle();
  if (error) throw new Error(`Failed to load profile: ${error.message}`);
  if (data) return data as Profile;

  const { data: created, error: insertError } = await admin
    .from("profiles")
    .upsert(
      { id: user.id, email: user.email ?? null, plan_tier: "free", credits_remaining: FREE_TIER_CREDITS },
      { onConflict: "id", ignoreDuplicates: true },
    )
    .select("id, email, plan_tier, credits_remaining")
    .maybeSingle();
  if (insertError) throw new Error(`Failed to create profile: ${insertError.message}`);
  if (created) return created as Profile;

  // Lost a race with the trigger: read again.
  const { data: again } = await admin
    .from("profiles")
    .select("id, email, plan_tier, credits_remaining")
    .eq("id", user.id)
    .single();
  return again as Profile;
}

/** Profile + recent jobs (with clips) for the signed-in user (enforced by RLS). */
export async function getDashboardData(user: Pick<User, "id" | "email">): Promise<DashboardData> {
  const supabase = await createClient();
  const [profileRes, jobsRes, ledgerRes] = await Promise.all([
    supabase
      .from("profiles")
      .select("id, email, plan_tier, credits_remaining")
      .eq("id", user.id)
      .maybeSingle(),
    supabase
      .from("jobs")
      .select(
        "id, source_type, source_url, title, duration_sec, status, error_message, " +
          "requested_clips, completed_clips, reserved_minutes, credits_charged, reservation_status, " +
          "created_at, updated_at, " +
          "clips(id, job_id, title, virality_score, hook_reason, start_sec, end_sec, duration_sec, video_url, created_at)",
      )
      .eq("user_id", user.id)
      .order("created_at", { ascending: false })
      .limit(30),
    supabase
      .from("credit_ledger")
      .select("id, delta_minutes, reason, created_at")
      .eq("user_id", user.id)
      .order("created_at", { ascending: false })
      .limit(25),
  ]);
  if (profileRes.error) throw new Error(`Failed to load profile: ${profileRes.error.message}`);
  if (jobsRes.error) throw new Error(`Failed to load jobs: ${jobsRes.error.message}`);

  const profile =
    (profileRes.data as Profile | null) ?? (await getOrCreateProfile(user));

  const jobs = ((jobsRes.data ?? []) as unknown as Job[]).map((job) => ({
    ...job,
    clips: [...(job.clips ?? [])].sort(
      (a, b) => (b.virality_score ?? 0) - (a.virality_score ?? 0),
    ),
  }));

  const ledger = ledgerRes.error ? [] : ((ledgerRes.data ?? []) as CreditLedgerEntry[]);

  return { profile, jobs, ledger };
}
