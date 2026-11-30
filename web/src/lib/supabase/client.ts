import { createBrowserClient } from "@supabase/ssr";

/** Supabase client for Client Components (runs in the browser, uses the anon key + user session cookies). */
export function createClient() {
  return createBrowserClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
  );
}
