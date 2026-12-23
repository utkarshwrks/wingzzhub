import type { Metadata } from "next";

import { PageHeader } from "@/components/ui/page-header";
import { LandingScreen } from "@/features/ai-practice/landing";
import { HISTORY_PAGE } from "@/features/ai-practice/seed";
import { featureGate } from "@/features/home/locked";
import { seed } from "@/features/home/server-load";
import { call, serverApi } from "@/lib/api/server";
import { requireMe } from "@/lib/auth/guard";

export const metadata: Metadata = { title: "AI practice" };

export default async function AiPracticePage() {
  const me = await requireMe();
  const gate = featureGate(me.features, "ai_practice");
  if (gate) return gate;

  // Both asked at once, so the page arrives with the tool and the history
  // already drawn. If either cannot be had, the screen asks in the browser
  // and shows "coming soon" or "try again" itself.
  const api = await serverApi();
  const [status, sessions] = await Promise.all([
    seed(() => call(() => api.GET("/api/v1/ai/status"))),
    seed(() =>
      call(() =>
        api.GET("/api/v1/ai/sessions", { params: { query: { limit: HISTORY_PAGE, offset: 0 } } }),
      ),
    ),
  ]);

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="AI practice"
        description="Practise interviews and speaking with an AI coach, and get feedback straight away."
      />
      <LandingScreen initial={{ status, sessions }} />
    </div>
  );
}
