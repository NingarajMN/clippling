export type JobStatus = "queued" | "processing" | "done" | "partial" | "failed";
export type SourceType = "youtube" | "upload";
export type CaptionStyle = "classic" | "clean" | "neon";
export type ReservationStatus = "none" | "reserved" | "settled" | "released";

export type CreditLedgerEntry = {
  id: string;
  delta_minutes: number;
  reason: string;
  created_at: string;
};

export type Profile = {
  id: string;
  email: string | null;
  plan_tier: string;
  credits_remaining: number;
};

export type Clip = {
  id: string;
  job_id: string;
  title: string | null;
  virality_score: number | null;
  hook_reason: string | null;
  start_sec: number | null;
  end_sec: number | null;
  duration_sec: number | null;
  video_url: string | null;
  created_at: string;
};

export type Job = {
  id: string;
  source_type: SourceType;
  source_url: string;
  title: string | null;
  duration_sec: number | null;
  status: JobStatus;
  error_message: string | null;
  requested_clips?: number | null;
  completed_clips?: number | null;
  reserved_minutes?: number | null;
  credits_charged?: number | null;
  reservation_status?: ReservationStatus | null;
  created_at: string;
  updated_at: string | null;
  clips: Clip[];
};

export type DashboardData = {
  profile: Profile;
  jobs: Job[];
  ledger?: CreditLedgerEntry[];
};

export const ACTIVE_STATUSES: JobStatus[] = ["queued", "processing"];
