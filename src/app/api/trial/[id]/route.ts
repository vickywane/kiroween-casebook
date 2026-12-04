import { NextResponse } from "next/server";
import { getTrial } from "@/lib/server/area";

/** Old Bailey trial ids look like t17840114-7. */
const TRIAL_RE = /^t\d{8}-[A-Za-z0-9-]{1,20}$/;

/**
 * GET /api/trial/{id}
 * The full proceedings of one Old Bailey trial: case name, every paragraph of
 * the transcript, everyone named and every place. Loaded when a case file is
 * opened, so the map's square responses stay small. Data changes only when
 * the build changes.
 */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!TRIAL_RE.test(id)) {
    return NextResponse.json({ error: "bad trial id" }, { status: 400 });
  }

  try {
    const body = await getTrial(id);
    if (!body) {
      return NextResponse.json({ error: "trial not found" }, { status: 404, headers: { "Cache-Control": "public, max-age=300" } });
    }
    return NextResponse.json(body, {
      headers: {
        "Cache-Control": "public, max-age=86400",
        "Netlify-CDN-Cache-Control": "public, s-maxage=604800, stale-while-revalidate=604800",
      },
    });
  } catch (e) {
    console.error("[api/trial]", id, e);
    return NextResponse.json({ error: "data unavailable" }, { status: 502, headers: { "Cache-Control": "no-store" } });
  }
}
