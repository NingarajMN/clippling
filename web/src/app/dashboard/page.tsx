import type { Metadata } from "next";
import { Suspense } from "react";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { getDashboardData, getUser } from "@/lib/data";
import { Dashboard } from "./dashboard";

export const metadata: Metadata = { title: "Dashboard" };

export default function DashboardPage() {
  return (
    <Suspense fallback={<DashboardSkeleton />}>
      <DashboardContent />
    </Suspense>
  );
}

/** Reads the session (request-time data), so it streams in behind the Suspense boundary. */
async function DashboardContent() {
  await connection();
  const user = await getUser();
  if (!user) redirect("/login?next=/dashboard");

  const data = await getDashboardData(user);
  return <Dashboard initialData={data} email={user.email ?? ""} />;
}

function DashboardSkeleton() {
  return (
    <div className="mx-auto w-full max-w-6xl animate-pulse space-y-6 px-4 py-8">
      <div className="h-10 w-48 rounded-lg bg-white/5" />
      <div className="h-40 rounded-2xl bg-white/5" />
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="aspect-[9/16] rounded-2xl bg-white/5" />
        ))}
      </div>
    </div>
  );
}
